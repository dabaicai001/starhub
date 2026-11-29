#!/usr/bin/env node
/**
 * StarHub 纯插件化(bundle 形态)冒烟:一次性 profile + 宿主进程 boot。
 *
 * 与 `smoke-dsh-desktop.mjs`(验 provisioning)的差别在于**它证的是另一条安装
 * 路径**:profile 里没有 provisioning 产物、没有 `STARHUB_GO_SIDECAR` 环境变量、
 * patch 里没有任何绝对路径,只有
 *
 *   1. `dsh.profile.bundles` 里多一个 `@starhub/dsh-plugin`,
 *   2. `<profile>/node_modules/@starhub/dsh-plugin` 指向 dist-plugin 的链接
 *      (本地目录安装时 pnpm 建的就是它),
 *   3. 该包自己的 `cordis.patch.yml`。
 *
 * 断言:
 *   - 工作台 `GET /starhub-react/` 由**包内 dist** 提供(host-static 自解析);
 *   - `get_assets` 和 SQLite 连接测试均成功，分别验证包内 Rust 和 Go sidecar;
 *   - 未知命令回 `method not found`(错误通路);
 *   - `GET /starhub/api/events` 是 SSE 流;
 *   - `GET /plugins/@starhub/dsh-plugin/client.js` 不是 404(客户端半边被
 *     `dsh.client` 扫描并下发)。
 *   - AI 用户画像的宿主设置和浏览器模块都只加载一份。
 *
 * 用法:
 *   node scripts/smoke-plugin-bundle.mjs [--bundle <dir>] [--keep] [--port <n>] [--timeout <ms>]
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { USER_PROFILE } from './build-plugin-bundle.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 启动总预算(冷启动:Node + 首次物化 profile + sidecar ping)。 */
const DEFAULT_TIMEOUT_MS = 90_000

function parseArgs(argv) {
  const values = {
    bundle: join(repoRoot, 'dist-plugin'), keep: false, port: 0, timeout: DEFAULT_TIMEOUT_MS, spec: null,
    standaloneSpec: null,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => {
      index += 1
      const value = argv[index]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个值`)
      return value
    }
    switch (arg) {
      case '--bundle': values.bundle = resolve(next()); break
      case '--spec': values.spec = next(); break
      case '--standalone-spec': values.standaloneSpec = next(); break
      case '--keep': values.keep = true; break
      case '--port': values.port = Number.parseInt(next(), 10); break
      case '--timeout': values.timeout = Number.parseInt(next(), 10); break
      case '--help': console.log(usage()); process.exit(0)
      default: throw new Error(`未知参数 ${arg}`)
    }
  }
  return values
}

function usage() {
  return [
    'Usage: node scripts/smoke-plugin-bundle.mjs [flags]',
    '',
    '  --bundle <dir>   已组装好的 bundle 目录,缺省 dist-plugin。',
    '  --spec <spec>    改用真 pnpm 安装(`pnpm add <spec>`,缺省用 --bundle 的目录拷贝),',
    '                   传 tarball 路径即可复刻插件页的安装动作。',
    '  --standalone-spec <spec>  再安装一份独立 AI 用户画像，验证同一 profile 内共存。',
    '  --keep           冒烟结束后保留临时 DSH_HOME(排查用)。',
    '  --port <n>       webserver 端口,缺省 0(内核分配)。',
    '  --timeout <ms>   启动总预算,缺省 90000。',
    '',
  ].join('\n')
}

/** 抢一个空闲端口(绑定后立刻关,交给宿主进程)。 */
function pickPort() {
  return new Promise((resolvePick, rejectPick) => {
    const server = createServer()
    server.once('error', rejectPick)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolvePick(port))
    })
  })
}

/** 等 HTTP 端点就绪(任何响应都算,401 也算——那是 token 认证在工作)。 */
async function waitForHttp(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' })
    } catch {
      if (Date.now() > deadline) return null
      await new Promise(r => setTimeout(r, 300))
    }
  }
}

/**
 * 从宿主输出里取 webserver 的登录 token(CLI 打印 `dsh web: http://…/?token=…`)。
 * @param read - 返回当前已捕获输出的函数。
 * @param timeoutMs - 等待上限。
 * @returns token,或超时后的 null。
 */
async function waitForToken(read, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = /[?&]token=([A-Za-z0-9_-]{8,})/.exec(read())
    if (found !== null) return found[1]
    if (Date.now() > deadline) return null
    await new Promise(r => setTimeout(r, 200))
  }
}

/**
 * 挑一个能跑 dsh CLI 的入口,并固定用当前 Node。
 *
 * 解析顺序:
 * 1. `STARHUB_DSH_CLI` 环境变量(指定任意已装的 dsh 入口);
 * 2. 根 workspace 的 `@deepseek-ai/dsh`(官方精确版本,根 devDependency)——
 *    这才是「装进官方宿主」的验收形态。
 *
 * 品牌 Electron 安装包与自建 `dsh-runtime/` 已在 v0.143.0 退役,所以没有第三条
 * 兜底:找不到官方入口就 fail loud,而不是悄悄退回一棵已删除的 vendor 树。
 *
 * Node 要求 ≥24.2:CLI 入口用 `import.meta.main` 自决是否执行。
 * @returns `{ executable, cliBin }`。
 */
function resolveNode() {
  const officialCli = join(repoRoot, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const fromEnv = process.env.STARHUB_DSH_CLI
  const cliBin =
    fromEnv !== undefined && fromEnv !== ''
      ? resolve(fromEnv)
      : officialCli

  if (!existsSync(cliBin)) {
    console.error(`[plugin-smoke] 找不到 dsh CLI:${cliBin}`)
    console.error('             先跑 pnpm install(根 workspace 装了官方 @deepseek-ai/dsh),')
    console.error('             或用 STARHUB_DSH_CLI 指向任一已安装的 dsh 入口。')
    process.exit(1)
  }
  console.log(`[plugin-smoke] dsh CLI: ${cliBin}`)
  console.log(`[plugin-smoke] node    ${process.execPath}`)
  return { executable: process.execPath, cliBin }
}

/**
 * 物化一次性 profile:三个文件 + 一个 node_modules 链接。
 *
 * 这份 profile 刻意**不跑 pnpm**——「本地目录安装」在 dsh 里就是 profile 依赖
 * 记一条 `file:` 加一个链接,本脚本复刻的正是它落盘后的样子。
 * @param home - 一次性 DSH_HOME。
 * @param bundleDir - 组装好的 bundle 绝对路径。
 * @param bundleName - 清单中声明的安装包名。
 * @param port - webserver 端口。
 * @returns profile 目录。
 */
function materializeProfile(home, bundleDir, bundleName, port, installed = false) {
  const profileDir = join(home, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })

  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-web',
    private: true,
    dependencies: installed ? {} : { [bundleName]: `file:${bundleDir}` },
    dsh: { profile: { bundles: installed
      ? ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
      : ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', bundleName] } },
  }, undefined, 2)}\n`)

  writeFileSync(join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')

  writeFileSync(join(profileDir, 'cordis.patch.yml'), [
    '# 冒烟用用户层:只给 webserver 定端口,不碰 StarHub 行(它们来自 bundle 层)。',
    '- id: webserver',
    '  config:',
    '    host: 127.0.0.1',
    `    port: ${port}`,
    '',
  ].join('\n'))

  if (installed) return profileDir

  const installDir = join(profileDir, 'node_modules', bundleName)
  mkdirSync(dirname(installDir), { recursive: true })
  // 关键:落成**真实目录**而不是链接。
  //
  // pnpm 安装(注册表 / git / tarball)把包解开在 `<profile>/node_modules/.pnpm/…`,
  // realpath 在 profile 树内;而「本地目录路径」安装是 link,realpath 指向仓库外,
  // Node 默认按 realpath 解析 → 行模块里的 `@deepseek-ai/*` 裸 import 不会被 dsh
  // 的运行时解析层接管,插件会 "failed to import"。这里复刻的是 pnpm 安装后的布局。
  cpSync(bundleDir, installDir, { recursive: true })

  return profileDir
}

/**
 * 真跑一次 `pnpm add <spec>` 并复刻 `install_bundle` 的选入动作。
 *
 * 这就是插件页「安装」做的事:在 profile 目录里 pnpm add,成功后把新依赖里声明了
 * `dsh.bundle.patch` 的包名追加进 `dsh.profile.bundles`。
 * @param profileDir - profile 目录。
 * @param spec - 安装 spec(tarball 绝对路径 / 包名 / git 地址)。
 * @param bundleName - 清单中声明的安装包名。
 * @throws 当 pnpm 非零退出时。
 */
function installSpec(profileDir, spec, bundleName) {
  const { spawnSync } = require$('node:child_process')
  if (/["\r\n]/.test(spec)) throw new Error(`安装 spec 含引号或换行,拒绝拼命令: ${spec}`)
  // Windows 上 pnpm 是 .cmd,不经 shell 起不来;spec 已拒绝引号/换行,命令串只多一层双引号。
  const added = spawnSync(`pnpm add ${JSON.stringify(spec)}`, {
    cwd: profileDir,
    encoding: 'utf8',
    shell: true,
  })
  if (added.status !== 0 || added.error !== undefined) {
    throw new Error(`pnpm add ${spec} 失败:\n${added.error?.message ?? ''}\n${added.stdout ?? ''}\n${added.stderr ?? ''}`)
  }
  const manifestPath = join(profileDir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = manifest.dsh.profile.bundles
  if (!bundles.includes(bundleName)) bundles.push(bundleName)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
}

/** `createRequire` 的薄封装(脚本按 ESM 跑,这里只在需要内置模块时借用)。 */
function require$(specifier) {
  return createRequire(import.meta.url)(specifier)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const node = resolveNode()
  console.log(`[plugin-smoke] node   ${node.executable}`)
  console.log(`[plugin-smoke] cli    ${node.cliBin}`)
  console.log(`[plugin-smoke] bundle ${options.bundle}`)

  // ── 1. 前置校验 ──
  for (const [label, path] of [
    ['dsh CLI', node.cliBin],
    ['bundle package.json', join(options.bundle, 'package.json')],
    ['bundle patch', join(options.bundle, 'cordis.patch.yml')],
    ['bundle 工作台 dist', join(options.bundle, 'host-static', 'dist', 'index.html')],
    ['bundle Rust sidecar', join(options.bundle, 'bridge', 'sidecar',
      process.platform === 'win32' ? 'starhub-sidecar-rust.exe' : 'starhub-sidecar-rust')],
    ['bundle Go sidecar', join(options.bundle, 'bridge', 'sidecar',
      process.platform === 'win32' ? 'starhub-sidecar.exe' : 'starhub-sidecar')],
  ]) {
    if (!existsSync(path)) {
      console.error(`plugin-smoke: 前置校验失败 — ${label} 缺失: ${path}`)
      console.error('             先跑 npm run plugin:bundle 组装产物')
      process.exit(1)
    }
  }

  const bundleName = JSON.parse(readFileSync(join(options.bundle, 'package.json'), 'utf8')).name
  if (typeof bundleName !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(bundleName)) {
    throw new Error('组装产物的 package.json 缺少有效包名')
  }
  const port = options.port === 0 ? await pickPort() : options.port
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'starhub-plugin-smoke-'))
  const profileDir = materializeProfile(home, options.bundle, bundleName, port, options.spec !== null)
  console.log(`[plugin-smoke] DSH_HOME ${home}`)
  console.log(`[plugin-smoke] profile  ${profileDir}`)
  console.log(`[plugin-smoke] port     ${port}`)
  if (options.spec !== null) {
    console.log(`[plugin-smoke] 安装     pnpm add ${options.spec}`)
    installSpec(profileDir, options.spec, bundleName)
  }
  if (options.standaloneSpec !== null) installSpec(profileDir, options.standaloneSpec, USER_PROFILE.name)

  // ── 2. boot 宿主进程(刻意不设 STARHUB_GO_SIDECAR / STARHUB_WINDOW_DIST) ──
  const env = {
    ...process.env,
    DSH_HOME: home,
    DSH_TELEMETRY_DISABLED: '1',
    STARHUB_ASSETS_FILE: join(home, 'starhub-assets.json'),
    STARHUB_SECRETS_FILE: join(home, 'starhub-assets.secrets.json'),
  }
  // An empty string is still a configured binary path to the Rust sidecar.
  delete env.STARHUB_GO_SIDECAR
  delete env.STARHUB_WINDOW_DIST
  const child = spawn(node.executable, [node.cliBin, 'web', '--no-open'], {
    cwd: home,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  })
  const logTail = []
  const remember = (chunk) => {
    logTail.push(chunk.toString('utf8'))
    if (logTail.length > 200) logTail.shift()
  }
  child.stdout.on('data', remember)
  child.stderr.on('data', remember)

  let failures = 0
  const check = (label, condition, detail) => {
    if (condition) {
      console.log(`  ok   ${label}`)
    } else {
      failures += 1
      console.log(`  FAIL ${label} — ${detail}`)
    }
  }
  const diagnosticLog = () => logTail.join('').replace(/([?&]token=)[^\s&]+/g, '$1[redacted]')

  try {
    const ready = await waitForHttp(port, options.timeout)
    if (ready === null) throw new Error(`webserver 在 ${options.timeout}ms 内未就绪\n${diagnosticLog()}`)
    console.log(`[plugin-smoke] webserver 就绪(GET / → ${ready.status})`)

    // ① host-static:工作台 dist 来自包内(没有 windowDist / env 注入)
    const workbench = await fetch(`http://127.0.0.1:${port}/starhub-react/`)
    const workbenchText = await workbench.text()
    check('GET /starhub-react/ 由包内 dist 提供',
      workbench.status === 200 && workbenchText.includes('<html'),
      `status=${workbench.status} body=${workbenchText.slice(0, 120)}`)

    const invoke = (cmd, args = {}) => fetch(`http://127.0.0.1:${port}/starhub/api/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd, args }),
      signal: AbortSignal.timeout(options.timeout),
    }).then(response => response.json())

    // ② get_assets 只经过 Rust；实际测试 SQLite 才会启动并验证包内 Go sidecar。
    const assets = await invoke('get_assets')
    const sqlite = await invoke('db_sqlite_test', { params: { filePath: join(home, 'smoke.db') } })
    check('包内 Rust/Go sidecar 可列资产并连接 SQLite',
      assets?.ok === true && Array.isArray(assets.result) && assets.result.length === 0
        && sqlite?.ok === true && sqlite.result?.ok === true,
      JSON.stringify({ assets, sqlite }).slice(0, 300))

    // ③ 错误通路
    const bogusBody = await invoke('definitely_not_a_command')
    check('未知命令 → {ok:false,error} 且含 method not found',
      bogusBody?.ok === false && String(bogusBody.error).includes('method not found'),
      JSON.stringify(bogusBody).slice(0, 200))

    // ④ 工作台事件面:SSE 共享连接
    const events = await fetch(`http://127.0.0.1:${port}/starhub/api/events`, {
      headers: { accept: 'text/event-stream' },
    })
    const eventsType = events.headers.get('content-type') ?? ''
    check('GET /starhub/api/events 是 SSE 流',
      events.status === 200 && eventsType.includes('text/event-stream'),
      `status=${events.status} type=${eventsType}`)
    await events.body?.cancel()

    // ⑤ 客户端半边:`dsh.client` 扫描把行并入 boot 图(window.__DSH_BOOT__)
    const token = await waitForToken(() => logTail.join(''), 20_000)
    if (token === null) {
      check('取到 webserver 登录 token', false, 'CLI 未打印 ?token=')
    } else {
      const login = await fetch(`http://127.0.0.1:${port}/?token=${token}`, { redirect: 'manual' })
      const cookie = (login.headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ')
      const page = await fetch(`http://127.0.0.1:${port}/`, { headers: cookie === '' ? {} : { cookie } })
      const html = await page.text()
      check(`客户端半边进入 boot 图(HTML 含 ${bundleName})`,
        page.status === 200 && html.includes(bundleName),
        `status=${page.status} 含包名=${html.includes(bundleName)}`
        + (page.status === 404
          ? '(索引路由不可用:宿主安装树里没有 apps/web/dist——检查官方 @deepseek-ai/dsh 安装是否完整)'
          : ''))
      const profileModules = [...html.matchAll(/"id"\s*:\s*"([^"]+)"/g)]
        .filter(([, id]) => id === USER_PROFILE.name)
      check('AI 用户画像只加载一个浏览器模块', profileModules.length === 1, `模块数=${profileModules.length}`)

      const settings = await fetch(`http://127.0.0.1:${port}/api/settings/describe`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'settings/describe', payload: { args: {} } }),
        signal: AbortSignal.timeout(options.timeout),
      })
      const settingsBody = await settings.json()
      const profiles = settingsBody.result?.value?.namespaces?.filter(entry => entry.ns === USER_PROFILE.row) ?? []
      const profile = JSON.parse(profiles[0]?.value?.document ?? 'null')
      check('AI 用户画像只有一份可编辑设置，学习与 SSH 摘要默认关闭',
        profiles.length === 1 && profiles[0].autoGenerate === false
        && profile?.enabled === false && profile.autoLearn === false && profile.sshSummary === false,
        `HTTP ${settings.status}，画像设置数=${profiles.length}`)
    }
  } catch (error) {
    failures += 1
    console.log(`  FAIL 冒烟异常 — ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    child.kill()
    await new Promise((r) => {
      if (child.exitCode !== null) { r(); return }
      child.once('exit', r)
      setTimeout(() => { child.kill('SIGKILL'); r() }, 5000).unref()
    })
  }

  if (options.keep) {
    console.log(`[plugin-smoke] --keep:DSH_HOME 保留在 ${home}`)
  } else {
    rmSync(home, { recursive: true, force: true })
  }
  console.log(`[plugin-smoke] 结果:${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
  if (failures !== 0) console.log(diagnosticLog())
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(`smoke-plugin-bundle: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
