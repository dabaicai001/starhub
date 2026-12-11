#!/usr/bin/env node
/**
 * StarHub 纯插件化(DSH bundle 形态)组装脚本。
 *
 * 目标产物是一个**自包含的 DSH 组合包**:在 dsh 插件页「添加插件」里粘贴它的
 * tarball 地址或文件路径即可安装。脚本将十个 StarHub 内置插件、AI 用户画像、
 * 工作台 dist 和两个 sidecar 二进制装入组合包，并生成 package.json 和 cordis.patch.yml。
 *
 * 形态约束(见 docs/纯插件化-适配清单.md):
 * 1. **安装无需下载依赖**:DSH 提供 `@deepseek-ai/*` 运行时，AI 用户画像以
 *    npm bundled dependency 随 tarball 交付，沿用独立包的模块名和设置行 ID;
 * 2. **零 peer 声明**:dsh 的兼容门只校验 `@deepseek-ai/dsh*` 的 peer;`workspace:^`
 *    在非 workspace 安装下既不可解析又会被判不兼容,本产物一个都不声明;
 * 3. **资产包内自解析**:sidecar 落在 bridge 模块同级的 `sidecar/`(Rust 侧按 exe
 *    同级兄弟名找 Go 侧),dist 落在 host-static 模块同级的 `dist/`——patch 里
 *    不出现任何机器相关绝对路径;
 * 4. **客户端注册 id = 安装包名**:`client.js` 由 tsdown 在构建期把**源包名**
 *    (`@deepseek-ai/dsh-starhub-client-nav`)烙进 `__ModuleLoader__.load({ id })`
 *    与样式标签,而宿主 boot 图按**安装包名**(本 bundle 名)建行,加载器只认
 *    同一个 id——不一致就 "loaded without registering",插件启用被回滚。组装时
 *    把产物里的源包名整体改写成 bundle 名(源码不动,workspace 内开发仍用它)。
 *
 * 用法:
 *   node scripts/build-plugin-bundle.mjs [--out <dir>] [--name <pkg>] [--version <x.y.z>]
 *     [--sidecar-rust <path>] [--sidecar-go <path>] [--window-dist <dir>] [--dry-run]
 */
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** StarHub 自己的包根(P1 起插件源码在仓库根的 packages/starhub,不再在 vendor 里)。 */
const starhubRoot = repoRoot
/** 工作台 app(P1 起在仓库根的 apps/starhub-workbench)。 */
const workbenchApp = join(repoRoot, 'apps', 'starhub-workbench')
const require = createRequire(import.meta.url)

/**
 * 组装进 bundle 的十个 StarHub 内置插件。
 *
 * `row` 是 patch 行的 id(与 `profiles/starhub-desktop/cordis.patch.yml` 一致,
 * 用户覆盖与插件页开关都按 id 认,不许改名);`license` 承载每行的展示文案。
 */
const PLUGINS = [
  {
    short: 'client-nav', row: 'client-nav', idPrefix: 'starhub',
    entry: 'lib/index.js',
    title: { zh: 'StarHub 工作台导航', en: 'StarHub workbench navigation' },
    description: {
      zh: '把 StarHub 工具/工作台/直播入口注册进 DSH 侧栏与主面板。',
      en: 'Registers the StarHub tools, workbench, and live entries into the DSH sidebar and main panel.',
    },
  },
  {
    short: 'host-static', row: 'starhub-host-static',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 工作台静态资源', en: 'StarHub workbench assets' },
    description: {
      zh: '在 /starhub-react 托管 React 工作台(数据库 / SSH / Docker 面板)。',
      en: 'Serves the React workbench (database, SSH, Docker panels) at /starhub-react.',
    },
  },
  {
    short: 'tool-context', row: 'starhub-tool-context',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 工具上下文', en: 'StarHub tool context' },
    description: {
      zh: '把当前选中的 StarHub 工具与资产注入 agent 请求上下文。',
      en: 'Injects the selected StarHub tool and asset into agent request context.',
    },
  },
  {
    short: 'bridge', row: 'starhub-bridge',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 桥接', en: 'StarHub bridge' },
    description: {
      zh: 'spawn Rust/Go sidecar,提供 StarHub API、事件流与直播帧通道。',
      en: 'Spawns the Rust and Go sidecars and provides the StarHub API, event stream, and live frame channel.',
    },
    config: { healthTimeoutMs: 15000 },
  },
  {
    short: 'tools', row: 'starhub-tools',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 工具面', en: 'StarHub tools' },
    description: {
      zh: '把 sidecar 的方法面注册为模型工具(starhub_*)。',
      en: 'Registers the sidecar method surface as model tools (starhub_*).',
    },
  },
  {
    short: 'approval-bridge', row: 'starhub-approval-bridge',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 审批桥接', en: 'StarHub approval bridge' },
    description: {
      zh: '把审批请求按 StarHub 风险门路由(桌面壳自带审批 UI 时只做判定)。',
      en: 'Routes approval requests through the StarHub risk gate.',
    },
    config: { answerer: false, ownsPermissionSettings: false },
  },
  {
    short: 'data-access-guard', row: 'starhub-data-access-guard',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 数据访问闸门', en: 'StarHub data access guard' },
    description: {
      zh: 'AI 未经用户显式 @ 引用终端/数据库资产时,拒绝其访问数据(默认硬拒绝,可改为审批)。',
      en: 'Denies AI access to terminal/database data unless the user explicitly @-referenced the asset (hard deny by default, approval optional).',
    },
    config: { enabled: true, mode: 'deny' },
  },
  {
    short: 'session-registry', row: 'starhub-session-registry',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 会话注册表', en: 'StarHub session registry' },
    description: {
      zh: '消费 sidecar 推送的会话注册表并暴露给宿主。',
      en: 'Consumes the session registry pushed by the sidecar.',
    },
  },
  {
    short: 'domain-events', row: 'starhub-domain-events',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 域事件', en: 'StarHub domain events' },
    description: {
      zh: '消费 sidecar 推送的领域事件(资产、连接、任务状态)。',
      en: 'Consumes domain events pushed by the sidecar.',
    },
  },
  {
    short: 'live-context', row: 'starhub-live-context',
    entry: 'lib/types/index.js', title: { zh: 'StarHub 直播上下文', en: 'StarHub live context' },
    description: {
      zh: '把直播/接管快照注入 agent 上下文。',
      en: 'Injects live and takeover snapshots into agent context.',
    },
  },
]

/** 客户端半边所在的行(唯一一个 `dsh.client` 声明者)。 */
const CLIENT_PLUGIN = 'client-nav'

/** client-nav 声明的包级依赖边(信息性,原样搬运)。 */
const CLIENT_INJECT = [
  '@deepseek-ai/dsh-client-runtime',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-input-trigger',
  '@deepseek-ai/dsh-client-ui-workspace',
]

/** 产物默认名与输出目录。 */
const DEFAULT_NAME = '@starhub/dsh-plugin'
const DEFAULT_OUT = join(repoRoot, 'dist-plugin')

// DSH Loader 按行 ID 挂载插件。两种安装方式声明同一行，Settings 沿用原有命名空间。
/**
 * 随包交付的 AI 用户画像版本：从根 `package.json` 锁定的发布包地址里解析，
 * 不再写死。0.7.0 升级时这里还是 `0.6.2`，release 打包直接拒绝出包
 * (`构建需要 @starhub/dsh-user-profile@0.6.2`)。
 * @returns 画像插件的语义化版本号。
 */
function lockedProfileVersion() {
  const rootPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const spec = rootPackage.devDependencies?.['@starhub/dsh-user-profile'] ?? ''
  const match = /starhub-dsh-user-profile-(\d+\.\d+\.\d+)(?:-[a-z0-9-]+)?\.tgz$/u.exec(spec)
  if (match === null) {
    throw new Error(`无法从锁定的画像发布包里解析版本：${spec === '' ? '(缺少 devDependency)' : spec}`)
  }
  return match[1]
}

const USER_PROFILE = { name: '@starhub/dsh-user-profile', row: 'starhub-user-profile', version: lockedProfileVersion() }

/**
 * DSH 运行时范围(npm `engines.dsh`)。
 *
 * 0.2.1 起本包可用;插件的「更新」能力(插件页 Versions / Update)需要
 * 0.2.2-rc.1 及以上,且只对**从注册表安装**的第三方 bundle 生效。范围放宽到
 * 0.2.1,是为了让仍随旧 DSH 发货的用户还能安装;更新提示由 DSH 自己按运行时
 * 能力决定,不靠这里卡死。
 */
const DSH_ENGINE_RANGE = '>=0.2.1'

/** 发布仓库(用于 package.json repository / homepage)。 */
const REPOSITORY_URL = 'https://github.com/dabaicai001/starhub'

/** 当前构建平台:包内是平台相关的 sidecar 二进制,npm 与 dsh 都要按这个声明。 */
const BUILD_OS = process.platform
const BUILD_ARCH = process.arch === 'arm64' ? 'arm64' : 'x64'

/** 两个 sidecar 在包内的落地名(Rust 侧按这个名字找 Go 兄弟进程)。 */
const SIDECAR_NAMES = {
  rust: process.platform === 'win32' ? 'starhub-sidecar-rust.exe' : 'starhub-sidecar-rust',
  go: process.platform === 'win32' ? 'starhub-sidecar.exe' : 'starhub-sidecar',
}

/**
 * Rust sidecar 在 Linux 上的构建目标目录(cargo-sidecar.mjs 注入 `--target`,
 * 踩坑 #85):musl 静态让发布物不再绑构建机的 glibc——gnu 二进制在 ubuntu-24.04
 * runner 上链接出来要求 GLIBC ≥ 2.39,Ubuntu 22.04(glibc 2.35)启动即拒。
 * macOS / Windows 没有 target 目录,二进制直接在 `target/{release,debug}` 下。
 */
const RUST_LINUX_TARGET = process.platform === 'linux'
  ? (process.arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl')
  : ''

/** Rust sidecar 的构建目录(release / debug);Linux 时多一层 musl 目标目录。 */
function rustBuildDir(profile) {
  return RUST_LINUX_TARGET === ''
    ? join(repoRoot, 'sidecar-rust', 'target', profile)
    : join(repoRoot, 'sidecar-rust', 'target', RUST_LINUX_TARGET, profile)
}

/** StarHub 图标(原创:圆角方形 + 四角星,64×64 视口,无外部引用)。 */
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="StarHub">
  <defs>
    <linearGradient id="starhub-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2f6bff"/>
      <stop offset="1" stop-color="#12b5a5"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="56" height="56" rx="14" fill="url(#starhub-bg)"/>
  <path d="M32 13l4.9 12.6L49 30.5l-12.1 4.9L32 48l-4.9-12.6L15 30.5l12.1-4.9z" fill="#ffffff"/>
  <circle cx="32" cy="30.5" r="3.4" fill="#0d2340"/>
</svg>
`

function parseArgs(argv) {
  const values = {
    out: DEFAULT_OUT,
    name: DEFAULT_NAME,
    version: null,
    sidecarRust: join(rustBuildDir('release'), SIDECAR_NAMES.rust),
    sidecarGo: join(repoRoot, 'sidecar', 'bin', SIDECAR_NAMES.go),
    windowDist: join(repoRoot, 'dist-starhub-react'),
    dryRun: false,
    pack: false,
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
      case '--out': values.out = resolve(next()); break
      case '--name': values.name = next(); break
      case '--version': values.version = next(); break
      case '--sidecar-rust': values.sidecarRust = resolve(next()); break
      case '--sidecar-go': values.sidecarGo = resolve(next()); break
      case '--window-dist': values.windowDist = resolve(next()); break
      case '--dry-run': values.dryRun = true; break
      case '--pack': values.pack = true; break
      case '--help': console.log(usage()); process.exit(0)
      default: throw new Error(`未知参数 ${arg}`)
    }
  }
  return values
}

function usage() {
  return [
    'Usage: node scripts/build-plugin-bundle.mjs [flags]',
    '',
    '  --out <dir>           产物目录,缺省 dist-plugin。',
    '  --name <pkg>          bundle 包名,缺省 @starhub/dsh-plugin。',
    '  --version <x.y.z>     包版本,缺省取仓库 package.json 版本。',
    '  --sidecar-rust <path> Rust sidecar 二进制,缺省 Linux 为 musl 目标目录的 release(缺失回退同目录 debug),其余平台 target/release。',
    '  --sidecar-go <path>   Go sidecar 二进制,缺省 sidecar/bin/starhub-sidecar[.exe]。',
    '  --window-dist <dir>   React 工作台 dist,缺省 dist-starhub-react。',
    '  --pack                额外用 npm pack 打出 .tgz(pnpm 安装会把包解进 profile,',
    '                        而「本地目录路径」在 dsh 里是 link,行模块的 @deepseek-ai/*',
    '                        裸 import 会解析失败——所以正式安装走包名或这个 tarball)。',
    '  --dry-run             只做前置校验与计划打印,不落盘。',
    '',
  ].join('\n')
}

/** 取 YAML 解析器(根 devDependency 的 js-yaml;vendor 树已随 v0.143.0 删除)。 */
function loadYamlParser() {
  for (const candidate of [
    join(repoRoot, 'node_modules', 'js-yaml'),
  ]) {
    try {
      return require(candidate)
    } catch {
      // 试下一个候选
    }
  }
  return null
}

/**
 * Rust sidecar 的缺省候选:release 缺失时用 debug 构建(开发机常见)。
 * Linux 的候选只认 musl 目标目录:打包机上若有旧 gnu release,绝不能静默装回
 * ——那正是踩坑 #85(发布物绑上构建机 glibc)的复发路径。
 */
function resolveRustSidecar(configured) {
  if (existsSync(configured)) return configured
  const debug = join(rustBuildDir('debug'), SIDECAR_NAMES.rust)
  return existsSync(debug) ? debug : configured
}

/** 生成 patch 全文(纯 insert,不覆盖任何上游行)。 */
function renderPatch(packageName) {
  const lines = [
    '# StarHub 组合包(DSH bundle)的插件层。',
    '#',
    '# 只 insert StarHub 自己的行;上游行(webserver / permission / session-query-sqlite)',
    '# 一律不动——「装一个业务插件顺手改全局审批与检索语义」不该是默认行为。',
    '# 行的 id 是公共标识:用户覆盖与插件页开关都按 id 认,改名等于破坏既有覆盖。',
    '- insert:',
  ]
  for (const plugin of PLUGINS) {
    const name = plugin.short === CLIENT_PLUGIN ? packageName : `${packageName}/${plugin.short}`
    lines.push(`    - id: ${plugin.row}`)
    lines.push(`      name: '${name}'`)
    if (plugin.config !== undefined) {
      lines.push('      config:')
      for (const [key, value] of Object.entries(plugin.config)) {
        lines.push(`        ${key}: ${value}`)
      }
    }
  }
  lines.push(`    - id: ${USER_PROFILE.row}`, `      name: '${USER_PROFILE.name}'`)
  lines.push('')
  return lines.join('\n')
}

/**
 * 生成 bundle 的 package.json(exports 覆盖每个行模块 + 客户端半边 + 展示资源)。
 *
 * 清单同时是**分发包**与**可更新包**的契约:
 * - 不能带 `private: true`——npm 拒绝发布私有包,而 DSH 只给「从注册表按本名安装」
 *   的第三方 bundle 提供 Versions/Update(`plugin-manager` 的 `updateRefusal`);
 * - `engines.dsh` 让 DSH 在列版本时判兼容(不兼容的版本会标出来而不是装炸);
 * - `os` / `cpu` 与 `dsh.bundle.platforms` 说明包内 sidecar 的平台,避免在
 *   mac/Linux 上装出一个跑不起来的包;
 * - `files` 必须带上 README(插件页的详情文档)与全部运行时段。
 * @param packageName - 安装后的包名(bundle 名,也是客户端注册 id)。
 * @param version - 包版本(语义化版本,npm 与更新比较都用它)。
 * @returns 写入产物的 package.json 对象。
 */
function renderManifest(packageName, version) {
  const clientPlugin = PLUGINS.find(plugin => plugin.short === CLIENT_PLUGIN)
  if (clientPlugin === undefined) throw new Error(`PLUGINS 缺少客户端半边宿主 ${CLIENT_PLUGIN}`)
  const exports = {
    '.': `./${CLIENT_PLUGIN}/${clientPlugin.entry}`,
    './client': `./${CLIENT_PLUGIN}/lib/client.js`,
    './package.json': './package.json',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  }
  for (const plugin of PLUGINS) {
    exports[`./${plugin.short}`] = `./${plugin.short}/${plugin.entry}`
    exports[`./${plugin.short}/locale/*.json`] = `./${plugin.short}/locale/*.json`
    exports[`./${plugin.short}/icon`] = './icon.svg'
    exports[`./${plugin.short}/package.json`] = `./${plugin.short}/package.json`
  }
  return {
    name: packageName,
    version,
    type: 'module',
    description:
      'StarHub:DevOps 工作台(数据库 / SSH / Docker / Android / AI 助手)作为 DSH 组合包安装',
    license: 'MIT',
    repository: { type: 'git', url: `git+${REPOSITORY_URL}.git` },
    homepage: `${REPOSITORY_URL}#readme`,
    keywords: ['dsh', 'dsh-plugin', 'starhub', 'devops', 'database', 'ssh', 'docker'],
    engines: { dsh: DSH_ENGINE_RANGE },
    os: [BUILD_OS],
    cpu: [BUILD_ARCH],
    publishConfig: { access: 'public' },
    dependencies: { [USER_PROFILE.name]: USER_PROFILE.version },
    bundleDependencies: [USER_PROFILE.name],
    exports,
    dsh: {
      bundle: {
        patch: './cordis.patch.yml',
        // DSH 0.2.2 起按这个字段在插件页隐藏/拒绝不支持的平台;值与 process.platform 对齐。
        platforms: [BUILD_OS],
      },
      client: { platform: 'web', inject: [...CLIENT_INJECT] },
    },
    files: [
      'README.md',
      '*.js',
      'cordis.patch.yml',
      'icon.svg',
      'locale/*.json',
      ...PLUGINS.flatMap(plugin => [`${plugin.short}/lib/**`, `${plugin.short}/locale/*.json`]),
      'host-static/dist/**',
      'bridge/sidecar/**',
    ],
  }
}

/**
 * 生成包内 README(DSH 插件页的详情文档)。
 *
 * 插件页优先读 `locale/<lang>.json` 的 `meta.detail` 指向的 Markdown,否则读
 * 包根 README。README 直接随包分发,所以它必须讲清「从注册表装才能原地更新」
 * 这条 DSH 0.2.2 起的分发差异,而不是让用户去猜为什么没有 Update 按钮。
 * @param packageName - 安装包名(注册表 spec 用)。
 * @param version - 包版本。
 * @returns README.md 全文。
 */
function renderBundleReadme(packageName, version) {
  return `# StarHub DSH 插件

StarHub 把 DevOps 工作台(数据库客户端、SSH/SFTP、Docker 面板、Android 真机、
AI 助手)作为**一个 DSH 组合包**装进当前 profile。本包 \`${packageName}@${version}\`
自带两个 sidecar 可执行文件与 React 工作台静态资源,不依赖 StarHub 仓库检出。

## 安装

- 在「插件 → 添加插件」粘贴当前平台的 Release \`.tgz\` 地址或本地绝对路径。
- 如果 Windows x64 的对应版本已发布到注册表，也可填写包名 \`${packageName}@${version}\` 以使用原地更新。

## 更新

DSH 0.2.2-rc.1 起,插件页只给「从注册表按本名安装」的第三方 bundle 显示
**Versions / Update**:打开插件卡片即可检查新版本并原地更新,失败会回滚到原版本。
从本地目录、git 或 tarball 安装的包不显示该区块,需卸载后重装。

> 更新会替换整个包(含两个 sidecar)。运行中的 sidecar 在插件卸载时由桥关闭;
> 更新后按 DSH 提示重启或等待 HMR 重组合。

## 要求

- DSH \`${DSH_ENGINE_RANGE}\`;原地更新需要 0.2.2-rc.1 及以上。
- 当前包只含 **${BUILD_OS} / ${BUILD_ARCH}** 的 sidecar 二进制。

## 组件

包内有一个导航入口和八个宿主模块，分别处理静态资源、工具上下文、桥接、工具面、
审批桥、会话注册表、域事件和直播上下文。

包内包含 AI 用户画像 ${USER_PROFILE.version}，可在兼容的 DSH 中打开「设置 → AI 用户画像」查看、编辑特质并启用学习。自动学习与 SSH 服务器摘要默认关闭。
[独立安装包](https://github.com/dabaicai001/starhub-user-profile/releases)也可单独使用。同一个 DSH profile 中的两种安装方式共用画像设置。

## 数据与权限

插件以宿主用户权限运行,会启动两个常驻 sidecar 进程并监听本地回环端口(直播帧
通道)。连接凭据与资产数据保存在 DSH profile 的 StarHub 数据文件中,不随包体分发。
`
}

/**
 * 把产物里客户端半边的注册 id 从**源包名**改写成 **bundle 包名**。
 *
 * `client.js` 由 tsdown 的 clientBundle 预设在构建期把源包名
 * (`@deepseek-ai/dsh-starhub-client-nav`)烙进 `__ModuleLoader__.load({ id })`、
 * 样式 `data-plugin` 标签与 tagId;而宿主给安装包下发的 boot 图行 id 是声明
 * `dsh.client` 的**安装包名**。加载器按行 id 等注册,两者不一致时脚本明明执行了
 * 却报 "loaded without registering",插件启用被整体回滚(见
 * packages/client/modules/src/client/system.ts 的 arrive())。
 * 只改产物:源码保持源包名(workspace 内开发与上游流仍按它解析)。
 * @param outDir - 组装产物目录。
 * @param packageName - bundle 包名(安装后的包名)。
 * @throws 当 client.js 里找不到源包名时(上游构建格式变了,需要跟进)。
 */
async function rewriteClientRegistrationId(outDir, packageName) {
  const sourceName = JSON.parse(await readFile(
    join(starhubRoot, 'packages', 'starhub', CLIENT_PLUGIN, 'package.json'), 'utf8',
  )).name
  if (sourceName === packageName) return
  const clientFile = join(outDir, CLIENT_PLUGIN, 'lib', 'client.js')
  const code = await readFile(clientFile, 'utf8')
  if (!code.includes(sourceName)) {
    throw new Error(`${CLIENT_PLUGIN}/lib/client.js 未含源包名 ${sourceName},注册 id 改写无从下手`)
  }
  await writeFile(clientFile, code.split(sourceName).join(packageName), 'utf8')
}

/**
 * 校验:每个 exports 目标存在、patch 可解析且每行 name 有对应导出,并满足
 * 「npm 可发布 + DSH 可更新」的清单约束。
 * 拼出来的包如果在安装后才炸(缺文件、非法 YAML),用户已经在插件页点过安装了,
 * 所以这里 fail loud 要趁早。
 */
async function assertBundle(outDir, manifest, patchText, packageName) {
  const problems = []
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    if (subpath.includes('*')) continue
    const abs = join(outDir, target)
    if (!existsSync(abs)) problems.push(`exports["${subpath}"] 目标缺失: ${target}`)
  }
  // 分发包不带 sourcemap / tsc 缓存:体积白占,且 `.tsbuildinfo` 还带本机绝对路径。
  // 漏一个就白打十几 MB,所以在组装期就拦住(CI 的 tar 内容校验是第二道)。
  for (const file of await listFilesRecursive(outDir)) {
    if (file.endsWith('.map')) problems.push(`产物里不应有 sourcemap: ${file.slice(outDir.length + 1)}`)
    if (file.endsWith('.tsbuildinfo')) problems.push(`产物里不应有 tsc 缓存: ${file.slice(outDir.length + 1)}`)
  }
  // 客户端半边必须按安装包名注册:boot 图按包名建行,加载器只认
  // `__ModuleLoader__.load({ id })` 里的同一个 id,不一致就是
  // "loaded without registering"(只在用户点启用时才炸,所以必须在组装期拦住)。
  const clientJs = await readFile(join(outDir, CLIENT_PLUGIN, 'lib', 'client.js'), 'utf8')
  const registered = /\b__ModuleLoader__\.load\(\s*\{\s*id:\s*"([^"]+)"/.exec(clientJs)
  if (registered === null) {
    problems.push(`${CLIENT_PLUGIN}/lib/client.js 没有 __ModuleLoader__.load 注册调用`)
  } else if (registered[1] !== packageName) {
    problems.push(`客户端注册 id 是 "${registered[1]}",应为安装包名 "${packageName}"`)
  }
  const yaml = loadYamlParser()
  if (yaml === null) {
    console.warn('[bundle] 未找到 js-yaml,patch 语法校验跳过')
  } else {
    let document
    try {
      document = yaml.load(patchText)
    } catch (error) {
      problems.push(`cordis.patch.yml 不是合法 YAML: ${error.message}`)
    }
    if (Array.isArray(document)) {
      const rows = document.flatMap(entry => (Array.isArray(entry?.insert) ? entry.insert : []))
      for (const row of rows) {
        const name = row?.name
        if (typeof name !== 'string') { problems.push(`行 ${row?.id} 缺少 name`); continue }
        if (row.id === USER_PROFILE.row && name === USER_PROFILE.name) continue
        const sub = name === packageName ? '.' : `./${name.slice(packageName.length + 1)}`
        if (manifest.exports[sub] === undefined) {
          problems.push(`行 ${row.id} 的模块 ${name} 没有对应 exports["${sub}"]`)
        }
      }
    } else {
      problems.push('cordis.patch.yml 顶层必须是数组')
    }
  }
  if (problems.length > 0) {
    throw new Error(`组装校验失败:\n  - ${problems.join('\n  - ')}`)
  }
  const publishProblems = publishabilityProblems(manifest, outDir)
  if (publishProblems.length > 0) {
    throw new Error(`发布校验失败(包能装但发不出去/更新不了):\n  - ${publishProblems.join('\n  - ')}`)
  }
}

/**
 * 判断 DSH 0.2.2-rc.1 的插件页会不会把本包标成 `updatable`。
 *
 * 这是对上游 `plugin-manager` 里 `updateRefusal()` 的**最小复刻**,只用于在
 * 发布前/诊断时回答「为什么没有 Update 按钮」:
 * - 必须是第三方 profile 依赖(不是随安装出货的 Official bundle);
 * - 依赖 spec 必须是**按本名**的注册表 spec(不能是 tarball / git / 本地路径,
 *   也不能是 `npm:` 别名);
 * - 包必须声明语义化版本,且不带插件管理(本包不带)。
 *
 * 上游还会检查 `readOnlyReason`、安装来源与运行时,这些只有运行中的 DSH 才知道;
 * 这里覆盖的是**包与依赖 spec 侧**我们能控的部分。
 * @param manifest - 包清单(package.json 对象)。
 * @param dependencySpec - profile `dependencies` 里保存的 spec(如 `@starhub/dsh-plugin@1.2.3`)。
 * @returns `{ updatable: true }` 或 `{ updatable: false, reason }`。
 */
function assessUpdateEligibility(manifest, dependencySpec) {
  if (manifest.dsh?.bundle === undefined) {
    return { updatable: false, reason: '清单没有 dsh.bundle.patch,不是 DSH 组合包' }
  }
  if (!isSemverVersion(manifest.version)) {
    return { updatable: false, reason: `版本 "${String(manifest.version)}" 不是语义化版本` }
  }
  if (manifest.dependencies?.['@deepseek-ai/dsh-plugin-manager'] !== undefined) {
    return { updatable: false, reason: '包携带插件管理,DSH 不允许替换' }
  }
  if (typeof dependencySpec !== 'string' || dependencySpec === '') {
    return { updatable: false, reason: 'profile 没有记录依赖' }
  }
  if (/^(?:\.{0,2}[/\\]|[A-Za-z]:[/\\])/.test(dependencySpec)) {
    return { updatable: false, reason: `依赖 spec "${dependencySpec}" 是本地路径,不是注册表 spec` }
  }
  const at = dependencySpec.lastIndexOf('@')
  const specName = at > 0 ? dependencySpec.slice(0, at) : dependencySpec
  const range = at > 0 ? dependencySpec.slice(at + 1) : ''
  if (specName !== manifest.name) {
    return {
      updatable: false,
      reason: `依赖 spec "${dependencySpec}" 不是按本名 ${manifest.name} 记录的(别名/链接/tarball 都不行)`,
    }
  }
  if (/^(?:file|link|git|git\+|https?|ssh|npm):/i.test(dependencySpec)) {
    return { updatable: false, reason: `依赖 spec "${dependencySpec}" 不是注册表 spec` }
  }
  if (range.includes(':')) {
    return { updatable: false, reason: `依赖范围 "${range}" 带协议(如 npm: 别名),DSH 不视为可更新` }
  }
  return { updatable: true }
}

/** 是否是带可选预发布/构建后缀的语义化版本(不引 semver 依赖)。 */
function isSemverVersion(value) {
  return typeof value === 'string'
    && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)
}

/**
 * 校验「可发布」:能否 `npm publish` 出去是更新链路的第一道门。
 *
 * 与 {@link assessUpdateEligibility} 分开:前者是 npm 侧约束(`private` 必须去掉、
 * `files` 要带 README),后者是 DSH 侧约束(依赖 spec 形态)。
 * @param manifest - 包清单。
 * @param outDir - 组装产物目录(检查 README 是否真的落了盘)。
 * @returns 问题列表(空表示通过)。
 */
function publishabilityProblems(manifest, outDir) {
  const problems = []
  if (manifest.private === true) problems.push('package.json 是 private: true,npm 拒绝发布且 DSH 无法从注册表更新')
  if (!isSemverVersion(manifest.version)) problems.push(`version "${String(manifest.version)}" 不是语义化版本`)
  if (typeof manifest.license !== 'string' || manifest.license === '') problems.push('缺少 license 字段')
  if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh === '') {
    problems.push('缺少 engines.dsh:DSH 列版本时无法判断兼容性')
  }
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') problems.push('dsh.bundle.patch 必须指向 ./cordis.patch.yml')
  const platforms = manifest.dsh?.bundle?.platforms
  if (!Array.isArray(platforms) || platforms.length === 0) {
    problems.push('dsh.bundle.platforms 为空:DSH 无法在插件页隐藏不支持的平台')
  } else if (!Array.isArray(manifest.os) || manifest.os.length === 0
    || platforms.some(platform => !manifest.os.includes(platform))) {
    problems.push('dsh.bundle.platforms 与 npm os 字段不一致')
  }
  if (!Array.isArray(manifest.cpu) || manifest.cpu.length === 0) problems.push('缺少 npm cpu 字段')
  if (!existsSync(join(outDir, 'README.md'))) problems.push('缺少 README.md(插件页详情文档会读它)')
  // 每个插件的宿主入口与 locale 必须真的在产物里:漏一个(例如新加的插件忘了先
  // build:lib)宿主侧 import 就失败,插件在用户机器上「已启用但从不生效」。
  for (const plugin of PLUGINS) {
    if (!existsSync(join(outDir, plugin.short, plugin.entry))) {
      problems.push(`${plugin.short} 缺少入口 ${plugin.entry}(先跑 npm run build:lib)`)
    }
    for (const locale of Object.keys(plugin.title)) {
      if (!existsSync(join(outDir, plugin.short, 'locale', `${locale}.json`))) {
        problems.push(`${plugin.short} 缺少 locale/${locale}.json`)
      }
    }
  }
  for (const required of ['README.md', 'cordis.patch.yml', 'bridge/sidecar/**', 'host-static/dist/**']) {
    if (!manifest.files.includes(required)) problems.push(`files 白名单缺少 ${required}`)
  }
  if (manifest.dependencies?.[USER_PROFILE.name] !== USER_PROFILE.version
      || Object.keys(manifest.dependencies).length !== 1
      || manifest.bundleDependencies?.length !== 1 || !manifest.bundleDependencies.includes(USER_PROFILE.name)
      || manifest.peerDependencies !== undefined) {
    problems.push('分发包只允许声明随包交付的 AI 用户画像依赖，DSH 提供其余运行时模块')
  }
  return problems
}

/**
 * 源码树里是否有比产物更新的文件(按扩展名过滤)。
 *
 * 组装型打包脚本不重 build,gitignore 的产物新旧用 `git status` 看不见;
 * 源码比产物新即说明产物是改动前的,装进包就是「改了但没生效」。
 * @param root - 源码根目录(不存在时视为无源码,返回 false)。
 * @param extensions - 参与的扩展名(含点,如 `.rs`)。
 * @param artifact - 产物路径。
 * @returns 有任一源码文件比产物新时为 true。
 */
async function sourcesNewerThan(root, extensions, artifact) {
  if (!existsSync(root)) return false
  const artifactMs = (await stat(artifact)).mtimeMs
  for (const file of await listFilesRecursive(root)) {
    if (!extensions.includes(extname(file))) continue
    if ((await stat(file)).mtimeMs > artifactMs) return true
  }
  return false
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const version = options.version ?? JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')).version
  const rustSidecar = resolveRustSidecar(options.sidecarRust)
  const profileManifestPath = require.resolve(`${USER_PROFILE.name}/package.json`)
  const profileManifest = JSON.parse(await readFile(profileManifestPath, 'utf8'))
  if (profileManifest.name !== USER_PROFILE.name || profileManifest.version !== USER_PROFILE.version) {
    throw new Error(`构建需要 ${USER_PROFILE.name}@${USER_PROFILE.version}，请检查锁定的画像发布包`)
  }

  // ── 前置校验:缺一项就 fail loud,不产出半套 ──
  const problems = []
  for (const plugin of PLUGINS) {
    const source = join(starhubRoot, 'packages', 'starhub', plugin.short)
    if (!existsSync(join(source, plugin.entry))) {
      problems.push(`插件产物缺失: packages/starhub/${plugin.short}/${plugin.entry}(先跑 npm run build:lib)`)
    }
  }
  if (!existsSync(join(starhubRoot, 'packages', 'starhub', CLIENT_PLUGIN, 'lib', 'client.js'))) {
    problems.push('客户端半边缺失: packages/starhub/client-nav/lib/client.js(先跑 npm run build:lib:client)')
  } else {
    // plugin:bundle 只组装不重 build,client.js 静默装旧代码是最阴的坑
    // (界面「改了但没生效」)。src 比产物新即 fail loud,逼一次重 build。
    const clientJs = join(starhubRoot, 'packages', 'starhub', CLIENT_PLUGIN, 'lib', 'client.js')
    let srcNewest = 0
    for (const file of await listFilesRecursive(join(starhubRoot, 'packages', 'starhub', CLIENT_PLUGIN, 'src'))) {
      srcNewest = Math.max(srcNewest, (await stat(file)).mtimeMs)
    }
    if (srcNewest > (await stat(clientJs)).mtimeMs) {
      problems.push(
        '客户端 client.js 比 src/ 旧(plugin:bundle 不自动重 build):先跑 ' +
        'npm run build:lib:client')
    }
  }
  // 宿主半边(每个插件的 lib/)同样是组装输入:src 比 lib 新即 fail loud。
  // 2026-10-12 起补:改完 bridge 的 workbench.ts 若忘了 build:lib:host,包里还是旧宿主代码。
  for (const plugin of PLUGINS) {
    const source = join(starhubRoot, 'packages', 'starhub', plugin.short)
    const libDir = join(source, 'lib')
    if (!existsSync(libDir) || !existsSync(join(source, 'src'))) continue
    let pluginSrcNewest = 0
    for (const file of await listFilesRecursive(join(source, 'src'))) {
      pluginSrcNewest = Math.max(pluginSrcNewest, (await stat(file)).mtimeMs)
    }
    let libNewest = 0
    for (const file of await listFilesRecursive(libDir)) {
      libNewest = Math.max(libNewest, (await stat(file)).mtimeMs)
    }
    if (pluginSrcNewest > libNewest) {
      problems.push(
        `插件宿主产物比 src/ 旧(packages/starhub/${plugin.short}/lib):先跑 npm run build:lib(host + client)`)
    }
  }
  if (!existsSync(join(options.windowDist, 'index.html'))) {
    problems.push(`工作台 dist 缺失: ${options.windowDist}(先跑 npm run build:window)`)
  } else {
    // 工作台 dist 同样是 gitignore 的组装输入:它比源码旧时,包里的独立工作台页
    // (/starhub-react/,每个资产页的 iframe 内容)会停在旧代码——2026-10-12 实测:
    // 发出 0.133.x 时 dist 还是两天前的构建,新菜单/新图标在 iframe 页里根本不存在。
    // 只扫 src/ 目录:packages/starhub/* 下的 node_modules 是 pnpm 符号链接,
    // 递归进去会打转(listFilesRecursive 跟随链接)→ 栈溢出。
    const windowSources = [join(workbenchApp, 'src')]
    for (const entry of await readdirSafe(join(starhubRoot, 'packages', 'starhub'))) {
      windowSources.push(join(starhubRoot, 'packages', 'starhub', entry, 'src'))
    }
    let windowSrcNewest = 0
    for (const root of windowSources) {
      if (!existsSync(root)) continue
      for (const file of await listFilesRecursive(root)) {
        if (!['.ts', '.tsx', '.css'].includes(extname(file))) continue
        windowSrcNewest = Math.max(windowSrcNewest, (await stat(file)).mtimeMs)
      }
    }
    if (windowSrcNewest > (await stat(join(options.windowDist, 'index.html'))).mtimeMs) {
      problems.push(
        `工作台 dist 比源码旧(${options.windowDist}):先跑 npm run build:window`)
    }
  }
  if (!existsSync(rustSidecar)) {
    problems.push(`Rust sidecar 缺失: ${rustSidecar}(先跑 npm run sidecar-rust:build)`)
  } else if (await sourcesNewerThan(join(repoRoot, 'sidecar-rust', 'crates'), ['.rs', '.toml'], rustSidecar)) {
    // 旧 sidecar 二进制比源码旧 = 模型看到的方法面与仓库不符(删了的能力还在)。
    // release 目录里常有上一次构建的 exe,resolveRustSidecar 优先取它,必须拦。
    problems.push(
      `Rust sidecar 二进制比 sidecar-rust/crates 的源码旧(${rustSidecar}):先跑 npm run sidecar-rust:build:release`)
  }
  if (!existsSync(options.sidecarGo)) {
    problems.push(`Go sidecar 缺失: ${options.sidecarGo}(先跑 npm run sidecar:build)`)
  } else if (await sourcesNewerThan(join(repoRoot, 'sidecar'), ['.go'], options.sidecarGo)) {
    problems.push(
      `Go sidecar 二进制比 sidecar/ 的源码旧(${options.sidecarGo}):先跑 npm run sidecar:build`)
  }
  if (problems.length > 0) {
    console.error('build-plugin-bundle: 前置校验失败:')
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }

  const manifest = renderManifest(options.name, version)
  const patchText = renderPatch(options.name)
  const distIndex = await readFile(join(options.windowDist, 'index.html'), 'utf8')
  if (!distIndex.includes('/starhub-react/assets/')) {
    console.error('build-plugin-bundle: 工作台 dist 未按 vite base /starhub-react/ 构建,host-static 会拒绝加载')
    process.exit(1)
  }

  console.log('[bundle] 组装计划:')
  console.log(`  产物      ${options.out}`)
  console.log(`  包名      ${options.name}@${version}`)
  console.log(`  插件行    ${PLUGINS.length} 个 StarHub 行 + AI 用户画像 ${USER_PROFILE.version}`)
  console.log(`  客户端     ./client → ${CLIENT_PLUGIN}/lib/client.js`)
  console.log(`  工作台    ${options.windowDist} → host-static/dist(不含 sourcemap)`)
  console.log(`  sidecar   ${basename(rustSidecar)} + ${basename(options.sidecarGo)} → bridge/sidecar/`)
  console.log(`  平台      ${BUILD_OS}/${BUILD_ARCH}${RUST_LINUX_TARGET === '' ? '' : `,Rust sidecar ${RUST_LINUX_TARGET}(静态)`}(dsh.bundle.platforms 与 npm os/cpu)`)
  console.log(`  资产名    starhub-dsh-plugin-${version}-${platformTag()}.tgz`)
  console.log(`  更新      ${assessUpdateEligibility(manifest, `${options.name}@${version}`).updatable
    ? `注册表安装 ${options.name}@${version} 后,DSH 0.2.2+ 插件页可原地更新`
    : '不可更新(见发布校验)'}`)
  if (options.dryRun) {
    console.log('[bundle] --dry-run:不落盘')
    return
  }

  // ── 落盘:先清空产物目录,保证重跑刷新而不是留残留 ──
  await rm(options.out, { recursive: true, force: true })
  await mkdir(options.out, { recursive: true })

  for (const plugin of PLUGINS) {
    const source = join(starhubRoot, 'packages', 'starhub', plugin.short)
    // 不带 sourcemap / 类型声明 / tsc 构建缓存:运行时只要 .js。`.tsbuildinfo`
    // 还带本机绝对路径,发到注册表既泄露路径又白占体积(实测每个插件几十 KB)。
    await cp(join(source, 'lib'), join(options.out, plugin.short, 'lib'), {
      recursive: true,
      filter: entry => !/(?:\.map|\.tsbuildinfo|\.d\.ts)$/.test(entry),
    })
    const packageJson = {
      name: `${options.name}/${plugin.short}`,
      version,
      private: true,
      type: 'module',
      description: plugin.description.zh,
      main: plugin.entry,
      exports: { '.': `./${plugin.entry}`, './locale/*.json': './locale/*.json', './icon': './icon.svg' },
    }
    await writeFile(
      join(options.out, plugin.short, 'package.json'),
      `${JSON.stringify(packageJson, undefined, 2)}\n`,
    )
    for (const [locale, title] of Object.entries(plugin.title)) {
      const dir = join(options.out, plugin.short, 'locale')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${locale}.json`), `${JSON.stringify({
        meta: { title, description: plugin.description[locale] },
      }, undefined, 2)}\n`)
    }
  }

  // 客户端注册 id 改写必须在 assertBundle 之前完成(自检会校验它)。
  await rewriteClientRegistrationId(options.out, options.name)
  await cp(dirname(profileManifestPath), join(options.out, 'node_modules', USER_PROFILE.name), { recursive: true })

  // 工作台 dist:sourcemap 是开发产物(单次构建里占 ~七成体积),分发包不带。
  await cp(options.windowDist, join(options.out, 'host-static', 'dist'), {
    recursive: true,
    filter: source => !source.endsWith('.map'),
  })
  await mkdir(join(options.out, 'bridge', 'sidecar'), { recursive: true })
  await cp(rustSidecar, join(options.out, 'bridge', 'sidecar', SIDECAR_NAMES.rust))
  await cp(options.sidecarGo, join(options.out, 'bridge', 'sidecar', SIDECAR_NAMES.go))
  await chmodSidecars(join(options.out, 'bridge', 'sidecar'))

  await mkdir(join(options.out, 'locale'), { recursive: true })
  await writeFile(join(options.out, 'locale', 'zh.json'), `${JSON.stringify({
    meta: {
      title: 'StarHub',
      description: 'DevOps 工作台:数据库客户端、SSH/SFTP、Docker 面板、Android 真机与 AI 助手。',
    },
  }, undefined, 2)}\n`)
  await writeFile(join(options.out, 'locale', 'en.json'), `${JSON.stringify({
    meta: {
      title: 'StarHub',
      description: 'DevOps workbench: database clients, SSH/SFTP, Docker panel, Android devices, and an AI assistant.',
    },
  }, undefined, 2)}\n`)
  await writeFile(join(options.out, 'icon.svg'), ICON_SVG)
  await writeFile(join(options.out, 'cordis.patch.yml'), patchText)
  await writeFile(join(options.out, 'README.md'), renderBundleReadme(options.name, version))
  await writeFile(join(options.out, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)

  await assertBundle(options.out, manifest, patchText, options.name)

  console.log('[bundle] 完成')
  if (options.pack) {
    const packed = await packTarball(options.out, version)
    console.log(`[bundle] tarball: ${packed}`)
    console.log('[bundle] 在 dsh 插件页「添加插件」里粘贴下面任一个:')
    console.log(`  本地文件  ${packed}`)
    const url = releaseAssetUrl(version, basename(packed))
    if (url !== null) console.log(`  Release   ${url}(推 tag 后由 release.yml 发布)`)
    console.log(`  注册表    ${options.name}@${version}(需已发布本平台版本)`)
  } else {
    console.log('[bundle] 在 dsh 插件页「添加插件」里粘贴这个绝对路径:')
    console.log(`  ${options.out}`)
    console.log('[bundle] 注意:本地目录安装是 link,行模块的 @deepseek-ai/* 裸 import 解析不到,')
    console.log('         插件会 failed to import;要真装请用 --pack 出的 tarball 或已发布的包名。')
  }
  const eligibility = assessUpdateEligibility(manifest, `${options.name}@${version}`)
  if (!eligibility.updatable) console.warn(`[bundle] 警告:DSH 不会把本包标记为可更新——${eligibility.reason}`)
}

/**
 * POSIX 上给两个 sidecar 加可执行位。
 *
 * Windows 的 exe 不关心权限位,但 Linux/macOS 上 tar 包解出来若没有 +x,桥 spawn
 * 会直接 EACCES——那是「装完工作台能开、工具全报错」级别的故障。
 * @param dir - sidecar 目录。
 */
async function chmodSidecars(dir) {
  if (process.platform === 'win32') return
  const { chmod } = await import('node:fs/promises')
  for (const file of await readdirSafe(dir)) {
    await chmod(join(dir, file), 0o755)
  }
}

/** 产物平台标记(资产名里必须带,因为包内是平台相关的二进制)。 */
function platformTag() {
  const os = { win32: 'win', linux: 'linux', darwin: 'mac' }[process.platform] ?? process.platform
  return `${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
}

/**
 * Release 资产 URL(推 tag 后由 `release.yml` 上传同名资产)。
 * @param version - 包版本(去掉前缀 v)。
 * @param assetName - 资产文件名。
 * @returns https URL,或在读不到 GitHub remote 时返回 null。
 */
function releaseAssetUrl(version, assetName) {
  const spawnSync = createRequire(import.meta.url)('node:child_process').spawnSync
  const remote = spawnSync('git', ['config', '--get', 'remote.origin.url'], { encoding: 'utf8' })
  const match = /github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?\s*$/.exec(remote.stdout ?? '')
  if (match === null) return null
  const [, owner, repo] = match
  return `https://github.com/${owner}/${repo}/releases/download/v${version}/${assetName}`
}

/**
 * 用 npm pack 打 tarball,并改名成**带平台标记**的资产名。
 *
 * package.json 的 `files` 已覆盖 lib / dist / sidecar / locale / patch;`private: true`
 * 只挡发布,不挡 pack。包内是平台相关的二进制(两个 sidecar),所以资产名必须带
 * 平台:GitHub Release 上同一个 tag 只能有一个同名资产,不带平台会互相覆盖,而
 * 「粘贴的 URL」必须能唯一指到本平台那一份。
 * @param outDir - 组装好的 bundle 目录。
 * @param version - 包版本(资产名与 Release tag 都用它)。
 * @returns 生成的 .tgz 绝对路径。
 * @throws 当 npm pack 非零退出或未产出 tarball 时。
 */
async function packTarball(outDir, version) {
  const { spawnSync } = await import('node:child_process')
  const { rename } = await import('node:fs/promises')
  const before = new Set(await readdirSafe(repoRoot))
  // Windows 上 npm 是 .cmd,不经 shell 起不来;命令串里只有脚本自己算出的绝对路径。
  const packed = spawnSync(`npm pack --pack-destination ${JSON.stringify(repoRoot)}`, {
    cwd: outDir,
    encoding: 'utf8',
    shell: true,
  })
  if (packed.status !== 0) {
    throw new Error(`npm pack 失败:\n${packed.stdout ?? ''}\n${packed.stderr ?? ''}`)
  }
  const produced = (await readdirSafe(repoRoot)).filter(name => name.endsWith('.tgz') && !before.has(name))
  if (produced.length === 0) throw new Error('npm pack 未产出新的 .tgz')
  const source = join(repoRoot, produced[produced.length - 1])
  const assetName = `starhub-dsh-plugin-${version}-${platformTag()}.tgz`
  const target = join(repoRoot, assetName)
  await rm(target, { force: true })
  await rename(source, target)
  return target
}

/** 读目录项(不存在当空目录)。 */
async function readdirSafe(dir) {
  try {
    const { readdir } = await import('node:fs/promises')
    return await readdir(dir)
  } catch {
    return []
  }
}

/**
 * 递归列出目录下的文件绝对路径(组装期自检用;目录不存在当空)。
 * @param dir - 起始目录。
 * @returns 文件绝对路径列表。
 */
async function listFilesRecursive(dir) {
  const files = []
  for (const entry of await readdirSafe(dir)) {
    const full = join(dir, entry)
    const kind = await pathKindOf(full)
    if (kind === 'dir') files.push(...await listFilesRecursive(full))
    else if (kind === 'file') files.push(full)
  }
  return files
}

/** `'dir' | 'file' | 'missing'`。 */
async function pathKindOf(path) {
  try {
    const { stat } = await import('node:fs/promises')
    const info = await stat(path)
    return info.isDirectory() ? 'dir' : 'file'
  } catch {
    return 'missing'
  }
}

// 作为脚本运行时才组装;被测试 import 时只导出纯函数(renderPatch / renderManifest)。
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`build-plugin-bundle: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}

export {
  PLUGINS,
  USER_PROFILE,
  CLIENT_PLUGIN,
  ICON_SVG,
  DSH_ENGINE_RANGE,
  BUILD_OS,
  BUILD_ARCH,
  renderManifest,
  renderPatch,
  renderBundleReadme,
  assessUpdateEligibility,
  isSemverVersion,
  publishabilityProblems,
  rewriteClientRegistrationId,
  SIDECAR_NAMES,
}
