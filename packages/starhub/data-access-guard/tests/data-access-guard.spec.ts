/**
 * StarHub 数据访问闸门单测:未显式 @ 引用终端/数据库资产时,数据工具必须
 * 被拒绝(默认 deny)或升级审批(ask),非数据工具与已引用资产不受影响。
 *
 * 判定事实来自 sidecar 的 `starhub/session.binding`;这里用真实 cordis
 * Context + 假 transport 钉住 host 侧策略面。
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { JsonRpcTransportPeer } from '@deepseek-ai/dsh-sdk-protocol'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import * as guard from '../src/index.ts'

/** sidecar 查询结果:一个会话的绑定。 */
type BindingReply = { binding: { assetId: string; assetType: string } | null }

/**
 * 挂一个只含本插件的 context,并按会话 id 回放绑定。
 * @param options - 插件配置 + 会话绑定表 + 是否提供 transport。
 * @returns 已挂载的 context。
 */
async function mounted(options: {
  config?: guard.DataAccessGuardConfig
  bindings?: Record<string, { assetId: string; assetType: string }>
  withTransport?: boolean
} = {}): Promise<Context> {
  const ctx = new Context()
  const bindings = options.bindings ?? {}
  if (options.withTransport !== false) {
    const transport = {
      async request(method: string, params: object): Promise<unknown> {
        if (method !== guard.SESSION_BINDING_METHOD) throw new Error(`unexpected method: ${method}`)
        const sessionId = (params as { sessionId?: string }).sessionId ?? ''
        const reply: BindingReply = { binding: bindings[sessionId] ?? null }
        return reply
      },
      notify(): void {},
    }
    ctx.provide('sdk-transport', transport as unknown as JsonRpcTransportPeer)
  }
  await ctx.plugin(guard, options.config ?? {})
  return ctx
}

/** 以 dsh-tools 调用点同形的方式跑一次 tools/pre-execute 瀑布。 */
function gate(ctx: Context, sessionId: string, tool: string): Promise<PreToolDecision> {
  return ctx.waterfall(
    'tools/pre-execute',
    { name: tool, arguments: {}, agent: { session: { id: sessionId } } } as never,
    () => Promise.resolve({ kind: 'allow' } as PreToolDecision),
  )
}

describe('classifyDataAccess', () => {
  it('maps terminal tools to ssh and database tools to db', () => {
    expect(guard.expectedAssetTypeFor('ssh_exec')).toBe('ssh')
    expect(guard.expectedAssetTypeFor('sftp_download')).toBe('ssh')
    expect(guard.expectedAssetTypeFor('db_query')).toBe('db')
    expect(guard.expectedAssetTypeFor('redis_exec')).toBe('db')
    expect(guard.expectedAssetTypeFor('es_search')).toBe('db')
    expect(guard.expectedAssetTypeFor('docker_exec')).toBeNull()
    expect(guard.expectedAssetTypeFor('android_exec')).toBeNull()
    expect(guard.expectedAssetTypeFor('read_file')).toBeNull()
  })

  it('explains a missing or mismatched reference', () => {
    expect(guard.accessDenialReason('ssh_exec', undefined)).toContain('没有显式引用的终端资产')
    expect(guard.accessDenialReason('db_query', undefined)).toContain('没有显式引用的数据库资产')
    expect(guard.accessDenialReason('ssh_exec', { assetId: 'd1', assetType: 'db' }))
      .toContain('不匹配')
    expect(guard.accessDenialReason('db_query', { assetId: 'a1', assetType: 'ssh' }))
      .toContain('不匹配')
    expect(guard.accessDenialReason('ssh_exec', { assetId: 'a1', assetType: 'ssh' })).toBeNull()
    expect(guard.accessDenialReason('db_query', { assetId: 'd1', assetType: 'db' })).toBeNull()
  })
})

describe('deny mode (default)', () => {
  it('denies terminal and database tools without an explicit reference', async () => {
    const ctx = await mounted()
    for (const tool of ['ssh_exec', 'sftp_list', 'db_query', 'redis_exec', 'es_search']) {
      const decision = await gate(ctx, 'plain-chat', tool)
      expect(decision).toMatchObject({ kind: 'deny' })
      expect((decision as { reason: string }).reason).toContain('@')
    }
  })

  it('allows a tool only when the referenced asset type matches', async () => {
    const ctx = await mounted({
      bindings: {
        'ssh-bound': { assetId: 'a1', assetType: 'ssh' },
        'db-bound': { assetId: 'd1', assetType: 'db' },
      },
    })
    expect(await gate(ctx, 'ssh-bound', 'ssh_exec')).toEqual({ kind: 'allow' })
    expect(await gate(ctx, 'db-bound', 'db_query')).toEqual({ kind: 'allow' })
    // 引用的是另一类资产:仍然拒绝,并指出不匹配。
    expect(await gate(ctx, 'ssh-bound', 'db_query')).toMatchObject({ kind: 'deny' })
    expect(await gate(ctx, 'db-bound', 'ssh_exec')).toMatchObject({ kind: 'deny' })
  })

  it('leaves non-data tools and unknown sessions of other domains alone', async () => {
    const ctx = await mounted()
    expect(await gate(ctx, 'plain-chat', 'read_file')).toEqual({ kind: 'allow' })
    expect(await gate(ctx, 'plain-chat', 'docker_logs')).toEqual({ kind: 'allow' })
  })

  it('fails closed when the transport is missing', async () => {
    const ctx = await mounted({ withTransport: false })
    expect(await gate(ctx, 'plain-chat', 'ssh_exec')).toMatchObject({ kind: 'deny' })
  })

  it('can be disabled entirely', async () => {
    const ctx = await mounted({ config: { enabled: false } })
    expect(await gate(ctx, 'plain-chat', 'ssh_exec')).toEqual({ kind: 'allow' })
  })
})

describe('ask mode', () => {
  it('upgrades an unreferenced call to an approval request', async () => {
    const ctx = await mounted({ config: { mode: 'ask' } })
    const decision = await gate(ctx, 'plain-chat', 'db_query')
    expect(decision.kind).toBe('ask')
    expect((decision as { displayReason?: unknown }).displayReason).toBeDefined()
  })

  it('keeps a downstream ask unchanged and allows a referenced call', async () => {
    const ctx = await mounted({
      config: { mode: 'ask' },
      bindings: { 'ssh-bound': { assetId: 'a1', assetType: 'ssh' } },
    })
    expect(await gate(ctx, 'ssh-bound', 'ssh_exec')).toEqual({ kind: 'allow' })
    expect(await gate(ctx, 'plain-chat', 'ssh_exec')).toMatchObject({ kind: 'ask' })
  })
})
