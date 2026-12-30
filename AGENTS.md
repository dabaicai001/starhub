# AGENTS.md — StarHub 协作指引

写给 AI Agent 和人类贡献者:读完这份文件就能上手改这个仓库。架构级变更请同步更新 `docs/` 与本文件。

## 项目是什么

StarHub 是 DevOps 桌面应用,单一窗口整合:数据库客户端(MySQL / PostgreSQL / SQLite / Redis / ClickHouse / SQL Server / Elasticsearch)、SSH 终端、SFTP、Docker 面板、Android 真机、AI 助手。

**StarHub 不是桌面项目,是上游 DeepSeek Harness Electron 壳的外部插件集**:桌面壳、品牌/签名/更新栈都是上游的,StarHub 交付「插件 + 两个 sidecar 子进程 + 静态资产」三件套。

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/dabaicai001/starhub |
| 主分支 | `main` |
| 协议 | MIT |
| 当前版本 | v0.153.18(**资产工作台统一骨架屏与微动效**。新增共享 `Skeleton` 组件（扫光使用 token 混色、`prefers-reduced-motion` 下退化为静态块），接入 DB 库表树与占位预览、Redis 键列表与值编辑器、ES 连接/索引/搜索/文档/映射、Docker 连接/容器/镜像/日志/统计、SSH 终端连接中；原来的纯文字"加载中"改为保留可读状态文案的骨架屏。页面入场、弹窗/遮罩、toast、页签、按钮、输入框补上 `--ds-transition-duration*` 的淡入与颜色/边框过渡，所有交互控件补 `focus-visible` 焦点环；Docker 概览改成卡片式统计、Redis 未选 Key 空态加图标卡片、ES 面板与表格表面收圆、DB 占位图标统一为 56px 卡片。仍只用 `--dsw-*` token，不新增断点（窄宽度沿用既有 container/media query），`prefers-reduced-motion` 下动效关闭。相关 5 个工作台文件 294 项既有用例与新增 `Skeleton` 2 项用例通过，`build:window` 通过；全量 vitest 本机内存不足，以 GitHub CI 为准。) |

## 架构一句话

三层进程:**上游 Electron 壳** 跑 dsh Host(Node)进程 → Host 里的 **starhub-bridge 插件** spawn 两个 sidecar:**Rust sidecar(`sidecar-rust/`,ssh/sftp/android 契约层 + 直播帧枢纽)** 与 **Go Sidecar(`sidecar/`,数据库/中间件适配)**,均经 stdio 换行分帧 JSON-RPC 通话 → **前端**是 DSH 主壳 + StarHub React 工作台(`packages/starhub/client-nav` 的客户端半边 + `apps/starhub-workbench` 的独立资产入口)。

## 目录结构

```
starhub/
├── sidecar-rust/           # Rust sidecar(M1 起域逻辑的新家)
│   └── crates/
│       ├── starhub-sidecar      # 二进制 + stdio JSON-RPC 方法面(模型面 + ui.* 面)
│       ├── starhub-live         # 直播/接管帧枢纽(M3):本地 WS + Android 帧源
│       ├── starhub-contract     # 领域事件 schema + 模型可读能力文本
│       └── starhub-domain-{ssh,db,android}
│
├── sidecar/                 # Go 1.25 Sidecar — 数据库/中间件代理
│   ├── main.go               # stdio JSON-RPC server 入口
│   ├── adapters/             # mysql / postgres / sqlite / redis / clickhouse / mssql /
│   │                         # elasticsearch / broker(Kafka/NSQ)/ docker(+compose,+ssh)/ csv / backup
│   ├── pool/  rpc/           # 连接池 / JSON-RPC 协议
│   └── bin/                  # 构建输出 starhub-sidecar[.exe]
│
├── packages/                # StarHub 自有 workspace(源码根;官方 @deepseek-ai/dsh-* 从 node_modules 解析)
│   ├── starhub/             # 发布组合的 10 个自有插件:approval-bridge / bridge / client-nav /
│   │                        # data-access-guard / domain-events / host-static / live-context /
│   │                        # session-registry / tool-context / tools
│   └── shims/client-runtime # @deepseek-ai/dsh-client-runtime 兼容垫片(上游已删该包,整体是 StarHub 的)
│
├── apps/starhub-workbench/  # React 工作台独立资产入口(Vite,产物 dist-starhub-react/,base=/starhub-react/)
├── profiles/starhub-desktop # profile 组合模板(cordis.patch.yml;bundle 的行 id 以它为准)
├── pnpm-workspace.yaml      # StarHub 自己的工作区(packages/*/*、apps/*)
├── .npmrc                   # node-linker=hoisted(声明文件可移植性)
├── tsconfig.{base,base.client,host,client}.json  # 两个编译聚合面,官方包从 node_modules 解析
│
│   # 上游 DeepSeek Harness 不随仓库交付:宿主运行时、客户端包、cordis 全部
│   # 按官方已发布 npm 包消费(@deepseek-ai/dsh@0.2.2-rc.3 是根 devDependency)。
│
├── scripts/
│   ├── build-plugin-bundle.mjs  # 纯插件形态:拼出自包含 bundle(→ dist-plugin/,--pack 出 .tgz)
│   ├── smoke-plugin-bundle.mjs  # 纯插件形态:pnpm 安装 + 官方宿主冒烟(含画像)
│   ├── publish-plugin-bundle.mjs # 把 bundle 发到注册表(插件页原地更新)
│   ├── build-client-bundle.mjs  # client-nav 客户端半边(esbuild + CSS Modules 内联)
│   ├── clean-lib.mjs         # 清各包 lib/ 与工作台 dist/
│   ├── build-sidecar.*       # Go sidecar 构建
│   ├── build-window.mjs      # React 工作台构建(Vite Node API)
│   ├── bump-version.mjs      # 版本号同步
│   ├── migrate-tauri-data.mjs # 旧 Tauri 数据导入(用户机器老数据)
│   ├── cargo-sidecar.bat     # Windows 上跑 sidecar-rust 的 cargo(MSVC + 工具链)
│   └── cargo-sidecar.mjs     # 上面的跨平台包装:Windows 转 .bat,其它平台直调 cargo
│
├── dist-starhub-react/      # React 工作台产物(gitignore)
├── dist-plugin/             # 纯插件 bundle 组装产物(gitignore;plugin:bundle 产出,--pack 另出 .tgz)
├── docs/                    # 技术方案 / 设计系统 / 踩坑记录 / 已知坑索引 / 发布适配清单
├── test-sftp/               # SSH/SFTP stub + 桥兼容验收脚本
└── tests/                   # node --test 单测(utils、AI 上下文/滚动/记忆、SSH prompt/cwd/后台任务、bundle 组装、workflow YAML)
```

StarHub 安装包也随包交付独立仓库 [starhub-user-profile](https://github.com/dabaicai001/starhub-user-profile) 发布的画像插件。构建用根锁文件固定发布包，组合包与独立包沿用相同的模块名和设置行 ID。画像源码与独立发行由子项目维护。

发布时保留锁定的 DSH 构建基线，并用 npm `latest` 额外验收新组合包。`.github/workflows/dsh-compatibility.yml` 每日用官方 `latest` 和 `alpha` 验收最新发布的 Linux 包。

## 技术栈速查

- **前端**:React + TypeScript 5(strict)+ Vite 8;xterm.js 6(终端)、CodeMirror 6(SQL)、zmodem.js;单测 Vitest 4(jsdom 用例 per-file pragma)
- **Rust**:tokio、russh 0.62 + russh-sftp 2、serde、thiserror/anyhow;sidecar-rust 是独立 workspace(零 tauri 依赖,`cargo tree` 不应出现 tauri crate,也不应出现 aws-lc-sys——Linux musl 静态构建的头号风险点,rustls 树统一 ring,见踩坑 #85)
- **Go**:go-sql-driver/mysql、jackc/pgx、modernc.org/sqlite(纯 Go)、go-redis、clickhouse-go、go-mssqldb、go-elasticsearch、docker/docker、zerolog
- **Node**:上游 dsh Host(desktop profile)+ starhub-bridge 插件。**仓库根是 StarHub 自己的 pnpm workspace**(`packages/*/*` + `apps/*`),devDependencies 只有工具链(typescript / tsx / esbuild / vite / js-yaml);每个 StarHub 包按需声明官方 `@deepseek-ai/dsh-*@0.2.2-rc.3`(编译期类型与运行期宿主供给)与 `@deepseek-ai/cordis@~4.1.0` / `@deepseek-ai/schemastery@~3.19.0`。根 `scripts/` 与 `tests/` 只 import node 内置模块。

**铁律 — 新功能一律以 dsh 插件形式注入,不改上游。** 新能力落在 `packages/starhub/*`,经槽位系统(`ctx.slots.register` / `slots.inject`)或 Cordis 服务(`ctx.provide` / `ctx.get`)接入。上游(v0.143.0 起)**只按官方已发布 npm 包消费**,仓库里没有上游源码,也就不存在「改内核」这条路;需要上游改动时走上游 Issue,或在插件侧用公开扩展点表达。不新增 Vue 系依赖。

## 关键命令

```bash
pnpm install                 # 唯一的安装器:根 workspace(StarHub 自有包 + 官方 @deepseek-ai/dsh-*)

npm run build:lib            # Host 面:编译 StarHub 宿主模块 → lib/types/
npm run build:lib:client     # Client 面:client-nav 的 tsc + 自建客户端半边(lib/client.js / lib/index.js)
npm run build:window         # 构建 React 工作台(→ dist-starhub-react/)
npm run clean:lib            # 清掉上面几步的产物
npm run sidecar:build        # Go Sidecar(加 :release 为 release 构建)
npm run sidecar-rust:build   # Rust sidecar(scripts/cargo-sidecar.mjs:Windows 转 .bat 加载 MSVC,其它平台直调 cargo;Linux build 注入 musl 静态目标)

npm run test:utils           # node --test 纯逻辑套件;其余套件见 package.json scripts
npm run test:starhub         # StarHub 自有 vitest 套件(插件与工作台 app 的 tests/)
npm run test:plugin-bundle   # bundle 组装/行清单/图标单测
npm run plugin:bundle        # 纯插件形态:组装 dist-plugin/(加 --pack 出 .tgz,粘进 dsh 插件页)
npm run plugin:pack          # 同上并打 tarball(Windows PowerShell 下 `npm run x -- --pack` 会被吞参,故单列一个脚本)
npm run plugin:publish       # 把组装好的 bundle 发到注册表(DSH 0.2.2+ 插件页原地更新;先 --dry-run 验)
npm run smoke:plugin-bundle  # 纯插件形态:真 pnpm 安装 + 官方宿主冒烟(含画像设置与客户端加载)
npm run verify:bridge-compat # 真 sidecar 二进制 ↔ 桥兼容层全工具面验收
npm run verify:ai-cancel     # 「停止生成」真链路验收:运行中关闭通道 / 排队中不下发 / 连接仍可用 / 在途 ES 查询立刻停

npm run version              # 版本号同步(见下)
```

> 发布物只有插件 tarball 与 npm 包,安装路径 = 官方 DSH + 装插件。

## 开发约定

**提交信息**:Conventional Commits + emoji 前缀:`✨ feat` / `🐛 fix` / `📝 docs` / `🔧 chore` / `⬆️ upgrade` / `⚡ perf` / `✅ test` / `🎨 style` / `♻️ refactor` / `🗑️ remove`,格式 `<emoji> <type>(scope): <subject>`。一次 commit 只装一个主题。

**分支**:`main` 主干;`feat/<name>` / `fix/<name>` / `docs/<name>` / `refactor/<name>` / `release/v<x.y.z>`。

**代码风格**:TS `strict`、禁 `any`(用 `unknown`);Rust 过 `cargo fmt` + `clippy`;Go 过 `gofmt`;公共 API 写文档注释;面向用户文案走 i18n,禁硬编码;全仓库 UTF-8 无 BOM。

## 版本与提交纪律(强制)

1. **改完立即 commit + push**:工作区不允许长期挂未提交改动;不把自己的改动和用户已有的未提交改动塞进同一个 commit(diff 不干净时只 commit 自己审过的部分,其余明确告知用户)。
2. **代码或构建链改动必须升版**,纯文档改动(docs/、README 正文、注释)免升版。判断标准:会不会改变打包产物或用户可感知行为?不会 → 免升版;拿不准 → 升。
3. **升版同步四处**:`package.json`、`CHANGELOG.md`、`AGENTS.md`(本节「当前版本」)、`README.md`(版本 badge)。`npm run version` 一键搞定。
4. **版本号规则**:主版本 = 架构不兼容变更;次版本 = 新功能;修订版 = bug 修复 / 小改进 / 构建脚本调整。
5. **CHANGELOG**:改动在 `[未发布]` 下补条目,发布时移到 `[x.y.z] - YYYY-MM-DD` 下。
6. **tag 与 Release**:`release.yml` 由 `v*.*.*` tag 触发;一次 push 最多触发 3 个 tag,超出静默丢弃;多版本只在最后推最新 tag,单个推(`git tag vX.Y.Z && git push origin vX.Y.Z`);纯文档修订版不打 tag。

## 测试

| 层 | 工具 | 命令 |
|---|---|---|
| 前端纯逻辑 | node --test | `npm run test:utils` 等(见 package.json scripts) |
| 前端组件 | Vitest 4 | `npm run test:starhub`(根 workspace:`packages/starhub/*/tests` + `apps/*/tests`;需要 DOM 的用例靠文件首行 `// @vitest-environment jsdom`) |
| Rust | cargo test | `npm run sidecar-rust:test`(Windows)/ `cargo test --manifest-path sidecar-rust/Cargo.toml` |
| Go | go test | `cd sidecar && go test ./...` |
| 发布链 | node --test + 冒烟 | `npm run test:plugin-bundle` + `npm run smoke:plugin-bundle`(装进一次性 profile,官方 dsh 宿主) |

## 文档维护(强制)

架构级变更必须同步:`docs/技术方案.md`、`CHANGELOG.md`、本文件。已知坑沉淀到 `docs/踩坑记录.md`,主题索引在 `docs/已知坑索引.md`。

## 协作 Tips

- **改文档前先读**:`docs/技术方案.md` 是事实来源,代码与文档冲突时先更新文档。
- **跨域改动要协调**:加数据库支持 = `sidecar/adapters/` + 技术方案文档 + 技术栈表;加 SSH 能力同理。
- **安全 / 性能 / 架构决策**先开 Issue 讨论,不独自拍板。
- **不确定时**优先遵循 `docs/技术方案.md`;文档没写的沿用主流方案 + 开 Issue 提案,不凭直觉造新架构。

---

*最后更新: 2026-12-30 (v0.153.18)*
