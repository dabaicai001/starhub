/**
 * StarHub 数据访问闸门(2026-12-02 产品需求;StarHub 本地包,不在上游)。
 *
 * 规则:AI 自己运行时,未经用户**显式 `@` 引用**的终端/数据库资产,
 * 不得调用终端/数据库数据工具(ssh_* / sftp_* / db_* / redis_* / es_*)。
 *
 * ## 「显式 @」的事实来源
 *
 * 判定不读 host 侧 settings,而是查询 sidecar 的 **会话 → 资产绑定**:
 * `bind_asset_context` 由 `@` 资产 pick、工作台「引用终端 / 引用 SQL 结果」、
 * SSH 页面助手写入,子代理沿父链继承(`SessionBindings::resolve`)。这样本门
 * 与工具执行点解析目标资产用的是同一份状态,不会出现「host 认为已引用、
 * sidecar 解析不到」的两套事实漂移。
 *
 * ## 门的语义
 *
 * 1. 工具不属于数据族 → 原样放行(不介入 Docker / Android / 全局工具);
 * 2. 本会话绑定存在且资产类型与工具族匹配 → 原样放行,既有审批策略不变
 *    (写操作仍由 approval-bridge 升级 ask);
 * 3. 无绑定 / 绑定类型不匹配 → 按配置处理:
 *    - `deny`(默认):返回 `kind: 'deny'`,模型收到「请用户先 @ 引用」的原因,
 *      不弹审批卡;
 *    - `ask`:`kind: 'ask'`,由 dsh 审批 UI 让用户当场批准。
 *
 * 未授权时**硬覆盖**下游的 `ask`:未引用是首要原因,弹一张注定「批准了也
 * 没有目标资产」的卡没有意义。
 *
 * 查询失败(transport 缺失 / sidecar 报错)按 fail closed 处理:视为无授权。
 *
 * @module @deepseek-ai/dsh-starhub-data-access-guard
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { JsonRpcTransportPeer } from '@deepseek-ai/dsh-sdk-protocol'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'starhub-data-access-guard'

/**
 * 不声明 cordis 依赖:`tools/pre-execute` 由 tools 服务派发,但没有 tools 的
 * 组合(或测试替身)里注册监听器也无害;真正的数据工具也不存在。
 */

/** 桥方法名:查询一个会话的资产绑定(沿 subagent 父链)。 */
export const SESSION_BINDING_METHOD = 'starhub/session.binding'

/** 数据访问工具族:终端(SSH/SFTP)与数据库(SQL/Redis/ES)。 */
export type DataToolFamily = 'ssh' | 'db'

/** 终端数据工具:命令执行、会话状态、SFTP 读写。 */
const SSH_DATA_TOOLS: ReadonlySet<string> = new Set([
  'ssh_exec',
  'ssh_exec_background',
  'ssh_wait_task',
  'sftp_list',
  'sftp_stat',
  'sftp_upload',
  'sftp_download',
])

/** 数据库数据工具:SQL / Redis / Elasticsearch。 */
const DB_DATA_TOOLS: ReadonlySet<string> = new Set([
  'db_query',
  'redis_exec',
  'es_list_indices',
  'es_cluster_health',
  'es_get_mapping',
  'es_search',
  'es_get_document',
  'es_count',
  'es_index_document',
  'es_delete_document',
  'es_delete_index',
])

/** 一侧的会话资产绑定(与 sidecar `starhub/session.binding` 的线形状一致)。 */
export interface SessionBinding {
  /** 资产 id。 */
  readonly assetId: string
  /** 资产大类 id(ssh / db / docker / local)。 */
  readonly assetType: string
  /** 绑定的终端页 SSH 会话 id(可选)。 */
  readonly terminalSessionId?: string
}

/** 插件配置(`设置 → 插件 → StarHub 数据访问闸门` 可改)。 */
export interface DataAccessGuardConfig {
  /** 是否启用闸门;关闭后退回上游原有行为(默认 true)。 */
  readonly enabled?: boolean
  /** 未显式 @ 时的处理:deny 直接拒绝(默认),ask 升级为人工审批。 */
  readonly mode?: 'deny' | 'ask'
}

/** Plugin Config:设置页自动生成表单的字段(默认值与中文说明)。 */
export const Config = z.object({
  enabled: z.boolean().default(true).description(
    '启用后,AI 未经用户显式 @ 引用终端/数据库资产时不能调用终端与数据库数据工具。',
  ),
  mode: z.union([z.const('deny'), z.const('ask')]).default('deny').description(
    '未显式 @ 时的处理:deny = 直接拒绝(默认);ask = 弹审批卡,用户批准后本次放行。',
  ),
})

/**
 * 工具 → 它需要的数据资产类型;非数据族返回 null。
 * @param toolName - 模型请求的工具名。
 * @returns ssh / db,或 null(本门不介入)。
 */
export function expectedAssetTypeFor(toolName: string): DataToolFamily | null {
  if (SSH_DATA_TOOLS.has(toolName)) return 'ssh'
  if (DB_DATA_TOOLS.has(toolName)) return 'db'
  return null
}

/** 数据族的中文名(拒绝文案用)。 */
function familyLabel(family: DataToolFamily): string {
  return family === 'ssh' ? '终端' : '数据库'
}

/**
 * 判定一次数据工具调用是否缺少显式引用。
 * @param toolName - 模型请求的工具名。
 * @param binding - 本会话的资产绑定(查询失败时 undefined)。
 * @returns 放行返回 null;拒绝返回模型可读原因。
 */
export function accessDenialReason(
  toolName: string,
  binding: SessionBinding | undefined,
): string | null {
  const family = expectedAssetTypeFor(toolName)
  if (family === null) return null
  if (binding === undefined) {
    return `数据访问被拒绝:当前会话没有显式引用的${familyLabel(family)}资产。`
      + `请让用户先在${familyLabel(family)}页面用 @ 引用目标资产(或点「引用到对话」)后重试;`
      + '未经用户显式引用的终端/数据库数据访问已被禁用。'
  }
  if (binding.assetType !== family) {
    const actual = binding.assetType === 'ssh' ? '终端' : binding.assetType === 'db' ? '数据库' : binding.assetType
    return `数据访问被拒绝:当前会话显式引用的是${actual}资产(${binding.assetId}),`
      + `与本次${familyLabel(family)}数据工具不匹配。`
      + `请让用户 @ 引用对应的${familyLabel(family)}资产后重试。`
  }
  return null
}

/** 审批模式下的审批卡文案(中英双语,审批 UI 按 locale 取)。 */
const ASK_DISPLAY_REASON = {
  en: 'The AI wants to use terminal/database data without an explicit @ reference. '
    + 'Approve only if you trust this call.',
  zh: 'AI 请求访问未经显式 @ 引用的终端/数据库数据。仅在你信任本次调用时批准。',
} as const

/**
 * 查询一个会话的资产绑定。transport 缺失或 sidecar 报错一律视为无绑定
 * (fail closed),不让策略因通道异常而放行。
 * @param ctx - plugin context carrying the lazily resolved sdk-transport.
 * @param sessionId - 发起调用的 agent 会话 id。
 * @param onError - 查询失败时的诊断回调(插件内用 logger,测试里可省)。
 * @returns 绑定;无绑定或查询失败为 undefined。
 */
export async function lookupSessionBinding(
  ctx: Context,
  sessionId: string,
  onError?: (message: string) => void,
): Promise<SessionBinding | undefined> {
  const transport = ctx.get('sdk-transport') as JsonRpcTransportPeer | undefined
  if (transport === undefined) {
    onError?.('starhub-data-access-guard requires sdk-transport (starhub-bridge or sdk-jsonrpc-server) in the same composition')
    return undefined
  }
  let result: unknown
  try {
    result = await transport.request(SESSION_BINDING_METHOD, { sessionId })
  } catch (error) {
    onError?.(`查询会话资产绑定失败: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
  if (typeof result !== 'object' || result === null) return undefined
  const binding = (result as Record<string, unknown>).binding
  if (typeof binding !== 'object' || binding === null) return undefined
  const record = binding as Record<string, unknown>
  const assetId = record.assetId
  const assetType = record.assetType
  if (typeof assetId !== 'string' || assetId === '' || typeof assetType !== 'string' || assetType === '') {
    return undefined
  }
  return {
    assetId,
    assetType,
    ...(typeof record.terminalSessionId === 'string' && record.terminalSessionId !== ''
      ? { terminalSessionId: record.terminalSessionId }
      : {}),
  }
}

/**
 * 注册闸门:在 `tools/pre-execute` 上按会话绑定放行或拒绝数据工具。
 * `enabled: false` 时完全不挂监听器(退回上游行为)。
 * @param ctx - plugin context;监听器随插件 fiber 卸载。
 * @param config - 已解析配置(设置页可改,缺省 deny)。
 */
export function apply(ctx: Context, config: DataAccessGuardConfig = {}): void {
  if (config.enabled === false) return
  const mode = config.mode === 'ask' ? 'ask' : 'deny'
  const logger = ctx.logger(name)

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (expectedAssetTypeFor(exec.name) === null) return decision
    const agent = exec.agent
    // 没有 agent 会话就没有可验证的显式引用:fail closed。
    if (agent === undefined) {
      return {
        kind: 'deny',
        reason: `数据访问被拒绝:${exec.name} 没有可校验的会话上下文。`,
      }
    }
    const sessionId = String(agent.session.id)
    const binding = await lookupSessionBinding(ctx, sessionId, message => { logger.warn(message) })
    const reason = accessDenialReason(exec.name, binding)
    if (reason === null) return decision
    if (mode === 'deny') return { kind: 'deny', reason }
    // ask 模式:已有更严格的下游决策(deny / ask)保持原样,只把 allow 升级。
    if (decision.kind !== 'allow') return decision
    return {
      kind: 'ask',
      reason,
      displayReason: ASK_DISPLAY_REASON,
    }
  })
}
