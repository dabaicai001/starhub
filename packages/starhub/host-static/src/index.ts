/**
 * @deepseek-ai/dsh-starhub-host-static — StarHub dist server over a webserver
 * prefix route (StarHub-local package, not upstream). It serves the standalone
 * React workbench window app at `/starhub-react` from the `starhub-window` Vite
 * build in repo `dist-starhub-react/`. Tools instance clicks load this entry in
 * the dsh shell's StarHub workbench panel (an in-shell same-origin iframe since
 * the de-Tauri M2 step 6; before that, an independent window/tab).
 *
 * A miss on a GET falls back to the prefix's index.html with 200; traversal
 * outside the dist root is 403; non-GET/HEAD is 405. The dist must use vite
 * base `/starhub-react/` so bare asset URLs do not escape to the dsh fallback.
 *
 * It also claims the `/starhub/api` prefix as a *diagnostic* fallback: when the
 * bridge is loaded its exact routes always win, so only an unhandled API path
 * (typo → 404) or a bridge that never loaded (→ 503 naming the missing
 * companion plugin) reaches this handler. Without it those requests fall to the
 * host's SPA static seat and surface as a bodyless 405.
 *
 * Location resolution order (first hit wins): the `windowDist` Config field
 * (what the M4 provisioning script writes into the profile patch), then
 * `STARHUB_WINDOW_DIST`, then the `dist/` shipped beside this module (how an
 * installed bundle carries its own workbench), then repo `dist-starhub-react`;
 * a missing dist fails loud at plugin load.
 *
 * @module @deepseek-ai/dsh-starhub-host-static
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'

/** Stable Cordis plugin name. */
export const name = 'starhub-host-static'

/** Service required before the prefix route can be claimed. */
export const inject = ['webServer']

/**
 * Plugin config. `windowDist` is the deployment-varying dist location: the M4
 * provisioning script writes the absolute path of the dist it installed, so an
 * installed shell never depends on a StarHub checkout being present.
 */
export const Config: z<{ windowDist?: string }> = z.object({
  windowDist: z.string().default(''),
})

/** apply 收到的已解析配置。 */
export interface HostStaticConfig {
  windowDist?: string
}

/** URL prefix for the standalone React workbench window app (matches its vite base). */
export const WINDOW_PREFIX = '/starhub-react'

/**
 * 桥接插件占用的 API 前缀。
 *
 * bridge 正常加载时 `POST /starhub/api/invoke` 与 `GET /starhub/api/events` 是它的
 * exact 路由(精确匹配优先),根本走不到这里;只有当 bridge 没加载/没启动时,
 * 请求才会落到本插件的兜底上——那时回答 503 + 说明,而不是让 DSH 的静态兜底
 * 回一个没有 body 的 405(用户只看到 "host bridge unavailable (405)")。
 */
export const BRIDGE_API_PREFIX = '/starhub/api'

/**
 * 工作台 API 依赖的同包兄弟插件及其入口(相对插件包根)。
 *
 * 组合包里每个插件是 `<包>/<插件短名>/lib/types/index.js`;这些入口缺失时
 * 宿主侧 import 直接失败,`starhub-bridge` 连 apply 都跑不到——工作台就只能看到
 * 405。安装被中断(pnpm EPERM、手工替换漏拷)时正是这个形态。
 */
const COMPANION_PLUGINS: readonly { readonly name: string; readonly entry: string }[] = [
  { name: 'starhub-bridge', entry: join('bridge', 'lib', 'types', 'index.js') },
  { name: 'starhub-approval-bridge', entry: join('approval-bridge', 'lib', 'types', 'index.js') },
]

/**
 * 找出同包内缺失的兄弟插件入口(安装完整性自检)。
 *
 * 从本模块所在目录向上探最多四层,先找到「至少有一个兄弟入口」的那层作为插件
 * 包根,再报出这层里仍然缺的那些。一个兄弟都找不到时返回空数组:那是单插件
 * 开发布局或别的安装形态,没有足够信息判断,不该误报。
 * @param moduleDir - 本模块所在目录(测试可注入);缺省用 import.meta.url。
 * @returns 缺失的插件名;空数组表示齐全或无法判断。
 */
export function missingCompanionPlugins(moduleDir: string = dirname(fileURLToPath(import.meta.url))): string[] {
  const roots: string[] = []
  let dir = resolve(moduleDir)
  for (let depth = 0; depth < 4; depth += 1) {
    roots.push(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const root = roots.find(candidate => COMPANION_PLUGINS.some(plugin => existsSync(join(candidate, plugin.entry))))
  if (root === undefined) return []
  return COMPANION_PLUGINS
    .filter(plugin => !existsSync(join(root, plugin.entry)))
    .map(plugin => plugin.name)
}

/**
 * 构造 `/starhub/api` 的兜底处理器(只有具名路由没接住的请求会到这里)。
 *
 * 桥在岗时这是客户端调错了路径(404 + 中文说明);桥不在岗时是安装/启动问题
 * (503 + 缺哪个插件),两者都给 `{ok:false,error}` JSON,工作台据此显示可行动
 * 的文案而不是裸 HTTP 码。
 * @param isBridgeLoaded - 运行期判定桥服务(`sdk-transport`)是否已提供。
 * @param missingPlugins - 缺失的兄弟插件名(安装自检结果)。
 * @returns node:http 请求处理器。
 */
export function bridgeApiFallbackHandler(
  isBridgeLoaded: () => boolean,
  missingPlugins: () => readonly string[] = () => [],
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    let path = BRIDGE_API_PREFIX
    try {
      path = new URL(req.url ?? '/', 'http://x').pathname
    } catch {
      // 畸形 URL:保留前缀即可,下面的文案不依赖具体路径。
    }
    const loaded = isBridgeLoaded()
    const missing = missingPlugins()
    const error = loaded
      ? `未知的 StarHub 工作台 API:${path}`
      : `StarHub 宿主桥未加载:${path} 落到了静态兜底(HTTP 503)。`
        + `${missing.length === 0 ? '' : `缺少插件文件:${missing.join('、')};`}`
        + '请重启 DSH;若仍然失败,说明插件安装不完整,请重装 StarHub 插件包。'
    const payload = `${JSON.stringify({ ok: false, error })}\n`
    res.writeHead(loaded ? 404 : 503, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(payload)),
      'cache-control': 'no-store',
    })
    res.end(payload)
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
}

/** Vite 内容哈希资产可以长期缓存;文件改名即换 URL,不会读到旧内容。 */
const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'

/** 入口 HTML 必须每次回源,否则升级后仍加载旧资产清单。 */
const CACHE_REVALIDATE = 'no-cache'

/**
 * 是否是 Vite 产出的内容哈希资产(`assets/<name>-<hash>.<ext>`)。
 *
 * 只对带哈希的文件发 immutable:其他文件(如 `favicon.svg`)可能同名换内容,
 * 长期缓存会让升级后的工作台读到旧图。
 * @param relPath - 相对 dist 根的路径(已解码、已去掉前缀)。
 * @returns 可长期缓存时为 true。
 */
export function isImmutableAsset(relPath: string): boolean {
  const normalized = relPath.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!normalized.startsWith('assets/')) return false
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  return /-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+$/.test(base)
}


/**
 * Locate the StarHub repo root by walking up from this module (built:
 * packages/starhub/host-static/lib/) to the directory holding
 * `vendor/deepseek-harness`.
 * @returns the absolute repo root, or undefined outside a StarHub checkout.
 */
function findRepoRoot(): string | undefined {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    if (existsSync(join(dir, 'vendor', 'deepseek-harness'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * Resolve a served dist root for one prefix. An explicit source wins and is
 * strict; otherwise the package-local candidates are tried first, then repo
 * roots. The index must reference assets under the prefix's vite base so bare
 * URLs don't escape to the dsh fallback — a wrong-base index is rejected loud
 * (explicit) or skipped (candidate).
 * @param prefix - the vite base the dist must use (`/starhub` / `/starhub-react`).
 * @param envVar - env var or Config value naming an explicit dist root, or undefined.
 * @param fallbackDirs - repo-root-relative candidates in preference order.
 * @param emptyMessage - thrown when no qualifying dist exists at all.
 * @param localDirs - absolute package-local candidates, tried before the repo roots.
 * @returns the absolute dist root containing a matching index.html.
 * @throws when no qualifying dist exists.
 */
export function resolveDist(
  prefix: string, envVar: string | undefined, fallbackDirs: readonly string[], emptyMessage: string,
  localDirs: readonly string[] = [],
): string {
  const fromEnv = envVar !== undefined && envVar !== '' ? envVar : undefined
  const candidates: Array<{ dir: string; strict: boolean }> = fromEnv !== undefined
    ? [{ dir: resolve(fromEnv), strict: true }]
    : (() => {
      const repoRoot = findRepoRoot()
      const repo = repoRoot === undefined ? [] : fallbackDirs.map(d => join(repoRoot, d))
      return [...localDirs, ...repo].map(dir => ({ dir, strict: false }))
    })()
  for (const { dir: distRoot, strict } of candidates) {
    const distIndex = join(distRoot, 'index.html')
    if (!existsSync(distIndex)) continue
    if (readFileSync(distIndex, 'utf8').includes(`${prefix}/assets/`)) return distRoot
    if (strict) {
      throw new Error(
        `starhub-host-static: ${distIndex} 资源引用未带 ${prefix}/ 前缀;` +
        `请用对应 vite base 构建,或把 ${envVar} 指向正确 dist`,
      )
    }
  }
  throw new Error(emptyMessage)
}

/**
 * Package-local dist candidates shipped inside an installed bundle, nearest
 * ancestor first: a bundle carries the workbench dist beside this module so an
 * installed plugin needs no provisioning script to inject an absolute path.
 * @returns absolute candidate dist roots.
 */
function pluginLocalDirs(): string[] {
  const dirs: string[] = []
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 4; depth += 1) {
    dirs.push(join(dir, 'dist'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirs
}

/**
 * Resolve the standalone React window app dist root.
 *
 * Precedence: the `windowDist` Config field (provisioning-installed layout),
 * then `STARHUB_WINDOW_DIST`, then the dist shipped beside this module (bundle
 * install), then repo `dist-starhub-react`.
 * @param config - resolved plugin config.
 * @returns absolute dist root.
 */
export function resolveWindowDistRoot(config: HostStaticConfig = {}): string {
  const configured = config.windowDist?.trim() ?? ''
  return resolveDist(
    WINDOW_PREFIX,
    configured !== '' ? configured : process.env.STARHUB_WINDOW_DIST,
    ['dist-starhub-react'],
    'starhub-host-static: 未找到 StarHub React window dist(先构建 starhub-window,或用 STARHUB_WINDOW_DIST / windowDist 配置指定)',
    pluginLocalDirs(),
  )
}

/**
 * Serve one GET/HEAD request under a prefix from the dist root.
 *
 * A path with no file extension falls back to index.html with 200 (SPA routing
 * and embed query entries). A missing path that looks like a file (has an
 * extension) is a 404 instead: returning index.html for a stale hashed asset
 * makes the browser cache an HTML document as JavaScript, and the workbench
 * fails with a misleading syntax error after an upgrade.
 * @param relPath - decoded pathname with the prefix already stripped.
 * @param res - the node:http response to write.
 * @param distRoot - absolute dist root directory.
 * @param distIndex - absolute path of index.html inside distRoot.
 * @param method - request method; HEAD writes headers only.
 */
export async function serveStatic(
  relPath: string, res: ServerResponse, distRoot: string, distIndex: string, method: 'GET' | 'HEAD' = 'GET',
): Promise<void> {
  const target = resolve(normalize(join(distRoot, relPath)))
  // Traversal rejection mirrors frontend-static: resolve() emits backslash
  // paths on Windows, so the boundary check must use `sep`.
  if (target !== distRoot && !target.startsWith(distRoot + sep)) {
    res.writeHead(403)
    res.end()
    return
  }
  const send = (body: Buffer, contentType: string, cacheControl: string): void => {
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': String(body.byteLength),
      'cache-control': cacheControl,
    })
    res.end(method === 'HEAD' ? undefined : body)
  }
  const serveIndex = async (): Promise<void> => {
    send(await readFile(distIndex), MIME['.html']!, CACHE_REVALIDATE)
  }
  if (target === distRoot || target === distIndex) {
    await serveIndex()
    return
  }
  try {
    const body = await readFile(target)
    const immutability = isImmutableAsset(relPath) ? CACHE_IMMUTABLE : CACHE_REVALIDATE
    send(body, MIME[extname(target)] ?? 'application/octet-stream', immutability)
  } catch {
    // A missing file-like path must not turn into index.html (see above).
    if (extname(target) !== '') {
      res.writeHead(404, { 'cache-control': CACHE_REVALIDATE })
      res.end()
      return
    }
    await serveIndex()
  }
}

/**
 * Build a static-file handler for one prefix route: 405 for non-GET/HEAD,
 * 400 for a malformed pathname, SPA fallback for extension-less misses, and
 * 403 on traversal outside the dist root.
 * @param prefix - the prefix the pathname is sliced by.
 * @param distRoot - absolute dist root.
 * @param distIndex - absolute index.html within the dist root.
 * @returns the node:http request handler.
 */
export function staticHandler(
  prefix: string, distRoot: string, distIndex: string,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    /* node:http always sets url on server requests. */
    const rawPath = new URL(req.url ?? '/', 'http://x').pathname
    let relativePath: string
    try {
      relativePath = decodeURIComponent(rawPath).slice(prefix.length)
    } catch {
      // A malformed percent escape is a client error, not an index.html hit.
      res.writeHead(400)
      res.end()
      return
    }
    await serveStatic(relativePath, res, distRoot, distIndex, req.method)
  }
}

/**
 * Claim the React workbench prefix route. The workbench entry is a production
 * entry point (loaded by the shell's StarHub workbench panel iframe), so a
 * missing build prevents plugin startup instead of silently registering an
 * unusable fallback.
 * @param ctx - plugin context carrying the webServer service.
 * @param config - resolved plugin config (dist location).
 */
export function apply(ctx: Context, config: HostStaticConfig = {}): void {
  const distRoot = resolveWindowDistRoot(config)
  const distIndex = join(distRoot, 'index.html')
  const missing = missingCompanionPlugins()
  if (missing.length > 0) {
    // 宿主侧 import 失败时 bridge 的 apply 根本不会跑,插件页只显示 enabled 而没有
    // 报错;这里用一行警告把「安装不完整」钉在宿主控制台的启动日志里。
    ctx.logger('starhub-host-static').warn(
      `StarHub 插件安装不完整:缺少 ${missing.join('、')} 的宿主代码,`
      + `${BRIDGE_API_PREFIX}/* 只能回答 503(工作台连接列表、数据库面板等请求都会失败)。`
      + '请重装 StarHub 插件包,或先重启 DSH。',
    )
  }
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix', path: WINDOW_PREFIX, handler: staticHandler(WINDOW_PREFIX, distRoot, distIndex),
    }),
    'starhub-host-static: /starhub-react prefix route',
  )
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: BRIDGE_API_PREFIX,
      handler: bridgeApiFallbackHandler(() => ctx.get('sdk-transport') !== undefined, () => missing),
    }),
    'starhub-host-static: /starhub/api bridge-absent fallback',
  )
}
