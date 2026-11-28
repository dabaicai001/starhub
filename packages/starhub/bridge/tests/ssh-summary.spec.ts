import { describe, expect, it } from 'vitest'
import { observeSshConnections } from '../src/ssh-summary.ts'

describe('StarHub SSH server summary bridge', () => {
  it('observes successful workbench connections and leaves remote I/O to subscribers', async () => {
    const calls: { method: string; args: object }[] = []
    let output = 'starhub-summary:missing\n'
    const { service, transport } = observeSshConnections({
      async request(method, args) {
        calls.push({ method, args })
        return method === 'ui.ssh_connect' ? { connected: true } : output
      },
      notify() {},
    })
    const discovered: string[] = []
    const off = service.subscribe(connection => { discovered.push(connection.assetId) })
    await transport.request('ui.ssh_connect', { id: 'terminal', assetId: 'server' })
    expect(discovered).toEqual(['server'])
    expect(calls).toHaveLength(1)
    expect(service.get('other-server', 'terminal')).toBeUndefined()
    const connection = service.get('server', 'terminal')!
    expect(await connection.read()).toBeNull()
    const stored = JSON.stringify({ note: "it's a server" })
    output = `starhub-summary:${Buffer.from(stored).toString('base64')}\n`
    expect(await connection.read()).toBe(stored)
    output = 'starhub-summary:conflict\n'
    expect(await connection.write(stored, '{}')).toBe(false)
    output = 'starhub-summary:saved\n'
    expect(await connection.write(stored, '{}')).toBe(true)
    expect(calls.filter(call => call.method === 'ui.ssh_exec').every(call =>
      (call.args as { id: string }).id === 'terminal')).toBe(true)

    off()
    await transport.request('ui.ssh_connect', { id: 'terminal', assetId: 'new-server' })
    await expect(connection.read()).rejects.toThrow('SSH connection changed')
    expect(discovered).toEqual(['server'])
    await transport.request('ui.ssh_disconnect', { id: 'terminal' })
    expect(service.list()).toEqual([])
  })
})
