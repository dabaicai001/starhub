/**
 * 「停止生成」真链路验收:工具插件 → 桥兼容层 → 真 Rust sidecar → 本地 fixture。
 *
 * 覆盖两个入口共用的取消链:
 *   1. 运行中的命令点停止 → exec 通道真的关掉(fixture 报 closed);
 *   2. 排队中的命令点停止 → 命令根本没下发(fixture 没有 exec 记录);
 *   3. 停止之后用户终端连接仍然可用(下一条命令照常执行);
 *   4. ES/DB 侧(Go sidecar 一跳)在途查询点停止 → 立刻回 [EXEC_ABORTED],
 *      不等 Go 侧答完(v0.153.4 修的「ES 命令停不了」)。
 *
 * 用法:npm run verify:ai-cancel(先 npm run sidecar-rust:build)
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import * as plugin from '../packages/starhub/tools/src/index.ts'
import { createBridgePeer } from '../packages/starhub/bridge/src/compat.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'starhub-cancel-'))
const localPython = join(root, 'test-sftp', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const python = process.env.PYTHON ?? (existsSync(localPython) ? localPython : 'python')
const rustName = `starhub-sidecar-rust${process.platform === 'win32' ? '.exe' : ''}`
// Linux 的 debug 构建落在 musl 目标目录下(cargo-sidecar.mjs 注入 --target,踩坑 #85)。
const rustDefault = [
  join(root, 'sidecar-rust', 'target', 'debug', rustName),
  join(root, 'sidecar-rust', 'target',
    process.arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl',
    'debug', rustName),
].find(path => existsSync(path)) ?? join(root, 'sidecar-rust', 'target', 'debug', rustName)
const binary = process.argv[2] ?? rustDefault
const children = []
const ctx = new Context()
let transport
let lines
const deadline = setTimeout(() => {
  for (const child of children) child.kill()
}, 60_000)

try {
  if (!existsSync(binary)) {
    console.error(`找不到 sidecar 二进制: ${binary}\n先跑 npm run sidecar-rust:build`)
    process.exit(2)
  }
  const server = spawn(python, [join(root, 'test-sftp/cancel_server.py')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  children.push(server)
  lines = createInterface({ input: server.stdout })
  const events = []
  const waiters = new Set()
  lines.on('line', line => {
    const event = JSON.parse(line)
    events.push(event)
    for (const waiter of waiters) waiter()
  })
  const waitFor = (predicate) => {
    const current = events.find(predicate)
    if (current) return Promise.resolve(current)
    return new Promise((resolve, reject) => {
      const check = () => {
        const event = events.find(predicate)
        if (event) { waiters.delete(check); resolve(event) }
      }
      waiters.add(check)
      server.once('exit', () => reject(new Error('SSH fixture exited before observation')))
    })
  }
  const { port } = await waitFor(event => typeof event.port === 'number')
  const assets = join(dir, 'assets.json')
  writeFileSync(assets, JSON.stringify({
    assets: [{
      id: 'test-ssh', type: 'ssh', name: 'cancel fixture',
      config: { host: '127.0.0.1', port, username: 'test', password: 'test', usePasswordAuth: true },
    }, {
      // ES 资产:真连不上没关系 —— Go sidecar 是同协议的假进程(见下方 wrapper),
      // 这一路验的是「在途 RPC 能否被停止信号打断」,不是真 ES。
      id: 'test-es', type: 'db', name: 'es fixture',
      config: { dbType: 'elasticsearch', host: '127.0.0.1', port: 9200 },
    }],
  }))
  // 假 Go sidecar:让 db.es.search 故意慢 5s,停止必须发生在它还在飞的时候。
  const fakeGo = join(root, 'sidecar-rust/crates/starhub-domain-db/tests/fixtures/fake-go-sidecar.py')
  const goWrapper = join(dir, process.platform === 'win32' ? 'fake-go-sidecar.cmd' : 'fake-go-sidecar.sh')
  writeFileSync(goWrapper, process.platform === 'win32'
    ? `@echo off\r\n"${python}" "${fakeGo}" %*\r\n`
    : `#!/bin/sh\nexec "${python}" "${fakeGo}" "$@"\n`)
  if (process.platform !== 'win32') chmodSync(goWrapper, 0o755)
  const child = spawn(binary, [], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: {
      ...process.env,
      STARHUB_ASSETS_FILE: assets,
      STARHUB_SECRETS_FILE: '',
      STARHUB_KNOWN_HOSTS_FILE: join(dir, 'known-hosts.json'),
      STARHUB_SETTINGS_FILE: join(dir, 'settings.json'),
      STARHUB_AUDIT_FILE: join(dir, 'audit.json'),
      STARHUB_ALERTS_FILE: join(dir, 'alerts.json'),
      STARHUB_CACHE_DIR: join(dir, 'cache'),
      STARHUB_GO_SIDECAR: goWrapper,
      FAKE_GO_DELAY_METHOD: 'db.es.search',
      FAKE_GO_DELAY_MS: '5000',
    },
  })
  children.push(child)
  transport = new JsonRpcLineTransport(child.stdout, child.stdin)
  // 终端会话(id 无 dsh: 前缀)遇到未知主机密钥会发交互确认,这里按前端的方式应答。
  transport.onNotification((method, params) => {
    if (method !== 'starhub/domain-event') return
    const event = params.event
    if (typeof event !== 'string' || !event.startsWith('ssh:hostkey-confirm:')) return
    void transport.request('ui.ssh_hostkey_response', {
      id: event.slice('ssh:hostkey-confirm:'.length), allowed: true, persist: false,
    })
  })
  transport.start()
  await transport.request('ping', {})
  const connected = await transport.request('ui.ssh_connect', {
    id: 'terminal',
    assetId: 'test-ssh',
    config: { host: '127.0.0.1', port, username: 'test', auth: { Password: 'test' } },
  })
  assert.equal(connected.connected, true)

  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.provide('sdk-transport', createBridgePeer(transport))
  await ctx.plugin(plugin)
  const tool = ctx.tools.get('ssh_exec')
  assert.ok(tool, 'ssh_exec 工具已注册')
  const invoke = (command, signal, sessionId) => tool.execute(
    { assetId: 'test-ssh', command },
    { agent: { session: { id: sessionId } }, signal },
  )

  // 1) 运行中的命令:点停止 → 执行通道关闭(不是只有界面停了)
  const first = new AbortController()
  const running = invoke('hold', first.signal, 'main-chat').then(() => null, error => error)
  await waitFor(event => event.event === 'exec' && event.command === 'hold')
  // 2) 排队中的命令:还在等会话锁就点停止 → 命令绝不下发
  const queued = new AbortController()
  const waiting = invoke('must-not-run', queued.signal, 'ssh-assistant').then(() => null, error => error)
  queued.abort()
  assert.match(String(await waiting), /EXEC_ABORTED|AbortError/)
  first.abort()
  assert.match(String(await running), /EXEC_ABORTED|AbortError/)
  await waitFor(event => event.event === 'closed' && event.command === 'hold')
  // 3) 停止只中断那一条执行通道:终端连接仍然可用
  const after = await invoke('probe', new AbortController().signal, 'main-chat')
  assert.match(String(after.text), /still-connected/)
  assert.equal(events.some(event => event.command === 'must-not-run'), false)

  // 4) ES(Go sidecar 一跳):在途查询点停止 → 立刻回 [EXEC_ABORTED]
  await transport.request('bind_asset_context', { assetId: 'test-es', sessionId: 'main-chat' })
  const esTool = ctx.tools.get('es_search')
  assert.ok(esTool, 'es_search 工具已注册')
  const es = new AbortController()
  const searchStarted = Date.now()
  const searching = esTool.execute(
    { index: 'logs', query: '{"query":{"match_all":{}}}' },
    { agent: { session: { id: 'main-chat' } }, signal: es.signal },
  ).then(value => ({ value }), error => ({ error }))
  // 等它真的进到 Go RPC(假 sidecar 要睡 5s)
  await new Promise(resolve => setTimeout(resolve, 400))
  const stoppedAt = Date.now()
  es.abort()
  const settle = await searching
  const abortDelay = Date.now() - stoppedAt
  assert.ok(settle.error, `停止后必须失败: ${JSON.stringify(settle.value)}`)
  assert.match(String(settle.error), /EXEC_ABORTED/)
  assert.ok(
    abortDelay < 3000,
    `停止必须立刻返回,不能等 Go 侧那 5s 的应答(实际 ${abortDelay}ms,全程 ${Date.now() - searchStarted}ms)`,
  )
  // 停止后这条链路仍然可用(换一个不做慢动作的 ES 方法)
  const indices = await ctx.tools.get('es_list_indices').execute(
    {}, { agent: { session: { id: 'main-chat' } }, signal: new AbortController().signal },
  )
  assert.match(String(indices.text), /logs-2026/, '停止后 ES 链路仍然可用')

  console.log('PASS: running exec closed; queued exec never dispatched; terminal connection still usable; in-flight ES search stopped immediately')
} finally {
  clearTimeout(deadline)
  await ctx.fiber.dispose()
  transport?.close()
  lines?.close()
  await Promise.all(children.map(async child => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }))
  rmSync(dir, { recursive: true, force: true })
}
