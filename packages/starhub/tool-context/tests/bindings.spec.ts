/**
 * 会话级工具上下文:按会话保存的绑定读取(aload 两个终端页/助手互不覆盖),
 * 以及升级前单槽存量的兜底。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { describe, expect, it } from 'vitest'
import {
  apply, parseBindings, readToolContextFor, type Config, type ToolContextBinding,
} from '../src/index.ts'

/** 构造一份测试用 Config(Volatile 只需要 get)。 */
function makeConfig(values: {
  legacy?: { sessionId?: string; subcategory?: string; assetId?: string; assetName?: string }
  bindings?: Record<string, string>
} = {}): Config {
  const legacy = values.legacy ?? {}
  return {
    sessionId: { get: () => legacy.sessionId ?? '' },
    subcategory: { get: () => legacy.subcategory ?? '' },
    assetId: { get: () => legacy.assetId ?? '' },
    assetName: { get: () => legacy.assetName ?? '' },
    routePrefix: { get: () => '' },
    assetType: { get: () => '' },
    dbType: { get: () => '' },
    bindings: { get: () => values.bindings ?? {} },
  }
}

/** 一条绑定条目的 JSON 形态。 */
function entry(value: Partial<ToolContextBinding>): string {
  return JSON.stringify({ subcategory: '', assetId: '', assetName: '', routePrefix: '', assetType: '', dbType: '', updatedAt: 0, ...value })
}

describe('parseBindings', () => {
  it('parses every well-formed entry and skips malformed ones', () => {
    const parsed = parseBindings({
      s1: entry({ assetId: 'a1' }),
      s2: '{not json',
      s3: JSON.stringify(['array-is-not-a-binding']),
    })
    expect(Object.keys(parsed)).toEqual(['s1'])
    expect(parsed.s1?.assetId).toBe('a1')
  })

  it('treats an absent value as no bindings', () => {
    expect(parseBindings(undefined)).toEqual({})
  })
})

describe('turn target', () => {
  it('uses the referenced terminal for the whole turn and accepts a new target next turn', async () => {
    type Target = { assetId: string; terminalSessionId?: string }
    type Step = (payload: { agent: Agent; turn: number; signal: AbortSignal }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
    let step!: Step
    let target!: (agent: Agent) => Target | undefined
    const agent = { session: { id: 's1' } } as unknown as Agent
    const bindings = { s1: entry({ assetId: 'a1', terminalSessionId: 'a1__first', pinTarget: true }) }
    apply({
      on: (_event: string, listener: Step) => { step = listener },
      provide: (_name: string, read: (agent: Agent) => Target | undefined) => { target = read },
    } as unknown as Context, makeConfig({ bindings }))
    const signal = new AbortController().signal
    const next = async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] })
    await step({ agent, turn: 1, signal }, next)
    expect(target(agent)).toEqual({ assetId: 'a1', terminalSessionId: 'a1__first' })
    bindings.s1 = entry({ assetId: 'a1', terminalSessionId: 'a1__second', pinTarget: true })
    await step({ agent, turn: 1, signal }, next)
    expect(target(agent)).toEqual({ assetId: 'a1', terminalSessionId: 'a1__first' })
    await step({ agent, turn: 2, signal: new AbortController().signal }, next)
    expect(target(agent)).toEqual({ assetId: 'a1', terminalSessionId: 'a1__second' })
  })

  it('keeps an asset-level SSH reference without a pinned terminal, and no DB equivalent', async () => {
    type Target = { assetId: string; terminalSessionId?: string; database?: string }
    type Step = (payload: { agent: Agent; turn: number; signal: AbortSignal }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
    let step!: Step
    let target!: (agent: Agent) => Target | undefined
    const bindings: Record<string, string> = {
      ssh: entry({ subcategory: 'terminal', assetId: 'a1', assetType: 'ssh' }),
      db: entry({ subcategory: 'database', assetId: 'd1', assetType: 'db', dbType: 'mysql' }),
    }
    apply({
      on: (_event: string, listener: Step) => { step = listener },
      provide: (_name: string, read: (agent: Agent) => Target | undefined) => { target = read },
    } as unknown as Context, makeConfig({ bindings }))
    const next = async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] })
    const ssh = { session: { id: 'ssh' } } as unknown as Agent
    await step({ agent: ssh, turn: 1, signal: new AbortController().signal }, next)
    expect(target(ssh)).toEqual({ assetId: 'a1' })
    const db = { session: { id: 'db' } } as unknown as Agent
    await step({ agent: db, turn: 1, signal: new AbortController().signal }, next)
    expect(target(db)).toBeUndefined()
  })

  it('injects an unchanged selection once, again after a surface replacement, and again when it changes', async () => {
    type Step = (payload: { agent: Agent; turn: number; signal: AbortSignal }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
    let step!: Step
    const bindings: Record<string, string> = {
      s1: entry({ subcategory: 'terminal', assetId: 'a1', assetName: 'web-1', routePrefix: '/ssh', assetType: 'ssh' }),
    }
    apply({
      on: (_event: string, listener: Step) => { step = listener },
      provide: () => undefined,
    } as unknown as Context, makeConfig({ bindings }))
    const next = async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] })
    const session = { id: 's1', surface: { contentGeneration: 1 } }
    const agent = { session } as unknown as Agent
    const call = async (turn: number) => step(
      { agent, turn, signal: new AbortController().signal }, next,
    )
    const count = (decision: PreStepDecision | undefined): number =>
      (decision as unknown as { messages: unknown[] }).messages.length

    expect(count(await call(1))).toBe(1)
    expect(count(await call(1))).toBe(0)
    session.surface.contentGeneration = 2
    expect(count(await call(1))).toBe(1)
    bindings.s1 = entry({ subcategory: 'terminal', assetId: 'a1', assetName: 'web-2', routePrefix: '/ssh', assetType: 'ssh' })
    expect(count(await call(2))).toBe(1)
    expect(count(await call(2))).toBe(0)
  })
})

describe('readToolContextFor', () => {
  it('keeps two sessions on their own asset instead of overwriting one slot', () => {
    const config = makeConfig({
      bindings: {
        'ssh-assistant-1': entry({ subcategory: 'terminal', assetId: 'a1', assetName: 'web-1', routePrefix: '/ssh', assetType: 'ssh' }),
        'ssh-assistant-2': entry({ subcategory: 'database', assetId: 'd1', assetName: 'mysql-1', routePrefix: '/db/mysql', assetType: 'db', dbType: 'mysql' }),
      },
    })
    expect(readToolContextFor(config, 'ssh-assistant-1')).toMatchObject({ assetId: 'a1', assetName: 'web-1', subcategory: 'terminal' })
    expect(readToolContextFor(config, 'ssh-assistant-2')).toMatchObject({ assetId: 'd1', dbType: 'mysql', subcategory: 'database' })
    expect(readToolContextFor(config, 'other-session')).toEqual({ sessionId: '' })
  })

  it('falls back to the pre-upgrade single slot only for its own session', () => {
    const config = makeConfig({ legacy: { sessionId: 'old-session', subcategory: 'terminal', assetId: 'a0', assetName: 'legacy-host' } })
    expect(readToolContextFor(config, 'old-session')).toMatchObject({ assetId: 'a0', assetName: 'legacy-host' })
    expect(readToolContextFor(config, 'another')).toEqual({ sessionId: '' })
  })

  it('prefers the per-session binding over a stale legacy slot', () => {
    const config = makeConfig({
      legacy: { sessionId: 's1', assetId: 'stale' },
      bindings: { s1: entry({ assetId: 'fresh', assetName: 'fresh-host' }) },
    })
    expect(readToolContextFor(config, 's1')).toMatchObject({ assetId: 'fresh', assetName: 'fresh-host' })
  })
})
