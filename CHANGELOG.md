# 更新日志 (Changelog)

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

## [未发布]

---

## [0.153.18] - 2026-12-30

### 变更

- **资产工作台统一骨架屏与微动效**。新增共享 `Skeleton` 组件（扫光使用 token 混色、`prefers-reduced-motion` 下退化为静态块），接入 DB 库表树与占位预览、Redis 键列表与值编辑器、ES 连接/索引/搜索/文档/映射、Docker 连接/容器/镜像/日志/统计、SSH 终端连接中；原来的纯文字"加载中"改为保留可读状态文案的骨架屏。页面入场、弹窗/遮罩、toast、页签、按钮、输入框补上 `--ds-transition-duration*` 的淡入与颜色/边框过渡，所有交互控件补 `focus-visible` 焦点环；Docker 概览改成卡片式统计、Redis 未选 Key 空态加图标卡片、ES 面板与表格表面收圆、DB 占位图标统一为 56px 卡片。仍只用 `--dsw-*` token，不新增断点（窄宽度沿用既有 container/media query），`prefers-reduced-motion` 下动效关闭。相关 5 个工作台文件 294 项既有用例与新增 `Skeleton` 2 项用例通过，`build:window` 通过；全量 vitest 本机内存不足，以 GitHub CI 为准。

## [0.153.17] - 2026-12-29

### 新增

- **连接中心交互升级：收藏、最近使用、一键引用给 AI、搜索快捷键与空态引导**。资产行新增「引用给 AI」快捷按钮（原先只在右键菜单里）；收藏经 `update_asset` 的 `favorite` 字段持久化并在各分组内置顶，右键/更多菜单可收藏或取消收藏；打开过的连接按本机 localStorage 记录为「最近使用」快捷行（最多 4 个，不依赖 sidecar 尚未写入的 `last_used_at`）。搜索框支持按 `/` 聚焦、回车打开首个匹配；空连接列表改为三步引导（新建连接 → 打开工作台 → 在对话里 `@` 引用资产）。新增文案全部走中英字典。
- **工作台加载失败可诊断**。iframe 加载失败时除「重试」外，新增「复制诊断信息」与可展开的诊断详情（资产 id、标题、URL、状态与时间），不必再靠猜或看控制台；空页簿与页签的无障碍文案也改走字典。

### 修复

- **连接搜索在输入法合成态下不再误触回车**。中文/日文输入法选词时按 Enter 只提交候选词，不打开首个匹配；搜索框在 `isComposing` 期间忽略 Enter/Escape。

## [0.153.16] - 2026-12-29

### 性能

- **live-context / tool-context 快照改为按会话变更抑制,不再每个模型步重复追加同一份上下文**。pre-step 注入的 user message 会进入会话历史并被后续每轮请求携带:此前 `starhub-live-context` 每步最多 4000 字符、`starhub-tool-context` 每步一条选择快照,即使内容没变也反复追加,既占上下文又破坏可复用请求前缀。现在两者按会话记录上次注入的文本与 `session.surface.contentGeneration`:文本未变且 surface 未发生替换时跳过注入;压缩/替换导致 generation 变化时立即重发;选中的工具/资产清空后重新选择也会重发。连续 20 步未变化兜底重发一次(兼容不暴露 generation 的宿主)。`live-context` 30 项、`tool-context` 16 项用例通过(各新增变更抑制、替换后重发与 20 步兜底用例);`docs/技术方案.md` 与两个包 README 已同步。

## [0.153.15] - 2026-12-29

### 性能

- **StarHub 工作台首屏不再携带整套 markdown / KaTeX / Shiki 渲染栈**。工作台只用到 `ui-primitives` 的图标、`Menu` 和 `writeClipboard`,此前从包总入口导入会把未使用的 Markdown 渲染器、KaTeX 与 Shiki(以及 79 个动态语言包)一起打进入口 chunk。现在 Vite 把裸包名别名到裁剪入口 `apps/starhub-workbench/src/primitives.ts`,构建后还扫描产物,发现渲染栈标记即 fail loud。入口 JS 从 1.19 MB 降到 263 KB(gzip 约 322 KB → 83 KB),工作台资产从 5.66 MB / 81 个文件降到 1.55 MB / 22 个文件(gzip 约 1.08 MB → 0.43 MB),公开的 `/starhub-react/` 首屏与每个资产页 iframe 都更轻。`tsc -b`、`build:window`、1195 项前端测试与 13 项 bundle 单测通过。

## [0.153.14] - 2026-12-28

### 新增

- **AI 用户画像 0.11.1：长期记忆按项目隔离**。每条记忆新增项目归属（git 主仓库目录名或非 git 的会话工作区目录名，小写；linked worktree 通过 `.git`/`commondir` 归到主仓库）：新提取的记忆自动归属当前项目，检索只取当前项目（精确匹配）、标签精确命中当前项目的跨项目条目与手工全局记忆；不再用前缀猜测，`starhub` 与 `starhub-user-profile` 各自独立，无 `cwd` 的会话也不会看到其他项目记忆。提取时给模型的已知记忆、同文去重、经历折叠和语义整理都按项目分组，未归属旧条目在回填前不注入、不参与折叠/整理。记忆文档升到 `version: 4`，升级后后台按记忆自带的会话哈希回查会话 `cwd` 为旧记忆补上项目（查不到会话时按项目标签与同标签分布判断，仍无法判断的保持未归属；新项目/标签变化立即重试，否则每 60 秒重试），整理与提取写回基于最新文档，不覆盖并发回填。设置页每条记忆显示「项目: xxx」或「全局」。新增 `tests/project-scope.test.ts`，79 项测试通过，并在 DSH 0.2.2-rc.3 / 0.4.0-rc.1 上通过安装、设置与重启冒烟。

## [0.153.13] - 2026-12-28

### 修复

- **AI 用户画像 0.10.0：大记忆库的语义整理不再跳过尾部，并可在设置页手动整理**。单轮归纳的调用预算此前固定为 8 次，200 条语义记忆分成 10 块时最后 2 块会被直接跳过，随后进入 30 分钟退避，导致记忆库长期停在 200 条上限附近；现在预算按分块数放大（每块最多 3 次尝试），且手动整理会连续多轮把语义记忆压到 40 条以内（自动整理仍为超过 60 条触发一轮）。设置页显示事实/经历各自上限，并在语义记忆超过 40 条时提供「立即整理语义记忆」按钮；整理过程复用学习状态轮询并显示进度。新增 200 条库的多轮手动整理回归测试（200→140→98→68→48→34）。

## [0.153.12] - 2026-12-28

### 变更

- **AI 用户画像升级 0.9.0：适配 DSH 0.4，长会话按上下文压力收缩注入，大记忆库更轻**。画像/记忆/经历的注入预算改为随模型窗口缩放并夹在 1200–3600 / 500–1200 / 300–800 字符；每步读取 DSH `tokenMeter.contextPressure()`，占用达到模型窗口 65% 时只保留一段精简画像、停止注入记忆与经历，达到 80% 时全部停止注入。每轮记忆提取只附带与本轮材料相关的少量记忆（最多 16 条事实 + 8 条经历），仍对全库去重——实测 280 条记忆的提取请求从 51,333 字符降到 4,204 字符（-91.8%）。语义检索要求与当前消息共享词或命中标签，避免大库下 512 维哈希碰撞把无关记忆带进上下文；设置页长期记忆列表每页 40 条，可继续展开。插件兼容 DSH 0.2.2-rc.3 至 0.4.x，在 0.4.0-rc.1 上通过安装/设置/重启冒烟。

### 修复

- **DSH 0.4 长会话 `400001` 上下文报错不再误归因于画像插件**：排查确认 Flowra 会话报 `input 735,988 + max_tokens 312,620 > 1,048,576`（仅超 32 token），原因是 DSH 0.4 用字符启发式估算输入、固定的 32,768 余量被约 4.5% 的估算偏差吃光，而非画像注入撑爆（该会话画像/记忆/经历合计仅 1,347 字符）。已在 `docs/踩坑记录.md` 记录判据与临时规避（降低该模型 `maxTokens` 到 200k/256k），并同步 `docs/已知坑索引.md`。

## [0.153.11] - 2026-12-11

### 修复

- **「连接列表刷新失败：host bridge unavailable (405)」不再只能靠猜**。宿主桥没加载时 `/starhub/api/*` 此前落到 DSH 的 SPA 静态兜底，POST 只得到一个没有 body 的 405；现在 `starhub-host-static` 同时认领 `/starhub/api` 前缀作为诊断兜底：桥在岗时具名路由仍然优先，只有桥没加载才回 503 并说明缺哪个插件、该重启还是重装，客户端调错路径回 404 中文说明。工作台 invoke 在非 2xx 时优先透出这份服务端文案，不再只显示裸状态码。
- **插件安装不完整会在启动日志里留痕**。`starhub-host-static` 启动时校验同包的 `starhub-bridge` / `starhub-approval-bridge` 入口是否存在，缺失时打一行警告并点名缺哪个插件——此前这种「半套装」形态下插件页只显示「已启用」，真实原因是 import 失败、bridge 的 apply 从未执行。

### 变更

- bundle 组装校验新增插件完整性检查：每个插件的宿主入口 `lib/types/index.js` 与 `locale/*.json` 必须真的在产物里，漏掉（例如新插件忘了先 `build:lib`）就在组装期 fail loud，不再等用户在插件页装上才炸。

### 测试

- 新增 `missingCompanionPlugins` / `bridgeApiFallbackHandler` / `apply` 路由注册用例，`tauriInvoke` 非 2xx 透出服务端 error 的用例，以及 bundle 发布校验对缺失插件入口的用例。

## [0.153.10] - 2026-12-11

### 修复

- **AI 用户画像 0.8.1：语义归纳不再报「失败：compact max-tokens」**。归纳答案此前复用「每轮提取 ≤6 条」的解析契约（上限 8 条），一次返回 20–40 条的有效答案被判成无法解析；整库 60+ 条又塞进一次 4096 token 的调用，思考型模型把 JSON 截断后同样归零。现在归纳分批（每批 ≤20 条，目标约为总量的 2/3），单批答案被截断时二分重试、仍失败则原样保留该批，固定与手工条目不再进入模型调用，写回前校验 `editGeneration`，失败后退避 30 分钟；设置页成功时显示「已新增 N 条记忆 · compacted X→Y」，不再显示成「已新增 0 条」。


## [0.153.9] - 2026-12-11

### 新增

- **AI 用户画像升级 0.8.0：混合向量检索、经历归纳与固定、自适应预算**。检索从词法重叠升级为混合向量检索：512 维 TF-IDF 稀疏向量余弦 + BM25 + 标签命中融合打分（mem0 v3 的形状），低于阈值不注入，无关问题不再硬塞一条「最相关」记忆；经历超过 30 条时按向量聚类折叠近重复（保留最新文本、合并标签与结果），设置页可「固定」任意记忆、跳过 TTL 与淘汰；注入预算随模型上下文缩放（三块按 0.6% / 0.3% / 0.2% 计算，夹在 1600–6000 / 700–2400 / 450–1600 字符）；特质晋升放宽——模型判定的明确表达直接生效，同一观察出现两次（同一会话或跨会话）即转正，v2 迁移来的经历记为 `unknown` 而不是「待验证」。

## [0.153.8] - 2026-12-11

### 新增

- **AI 用户画像升级 0.7.0：三级记忆**。画像是 procedural 层（每轮注入）；`memories` 拆成 semantic（事实，4 条 / 700 字符）与 episodic（经历，2 条 / 450 字符），两层各自检索、各自封顶：经历要与当前消息至少共享两个词才注入，按结果与时间衰减排序，120 天后不再注入，并标注「可能过时」。同一句话先记为经历、后被确认为事实时升级为事实，事实永不降级。画像文档升 `version: 3`，读 v1/v2 自动迁移（v2 的 `kind: task` 升级为经历，`occurredAt` 取原更新时间）；设置页新增「事实 / 经历」筛选与经历的发生时间、结果。

### 修复

- **「从历史对话初始化」不再因为会话多而整体失败**。单个历史会话正文按 4000 字符封顶（保留开头与最近内容）、语料上限 120000 字符，超长摘要自动切块；单批 60 秒超时，某批失败只跳过该批并提示「有 N 批被跳过」，只有全部批次失败才整体报错。
- **画像不再「基本不记录」**。采集线索扩展到「用中文 / 统一 / 别用 / 别解释 / 结论先行 / 称呼我」等常见说法；候选不再占用 60 条总量（单独 20 条上限，超出淘汰最旧候选），明确偏好、手动条目、历史初始化都能正常写入。

## [0.153.7] - 2026-12-10

### 改进

- **画像/记忆/服务器摘要的上下文预算收紧**。SSH 摘要此前是整份 JSON 注入（远端文档最高 8 KiB），长期使用会把上下文撑起来；现在只注入 facts 四段 + 最近 8 条 inventory + 4 条 inferred，总量 ≤ 1500 字符，并提示完整内容在远端文件里。记忆注入 6 条/1200 字符 → 5 条/800 字符，画像注入 2400 → 1600 字符。记忆超过 60 条时后台用一次模型调用压缩到 40 条以内（合并同义项、保留具体路径与服务名、丢弃一次性内容），存储上限仍为 200 条。远端 `server-profile.json` 保留完整内容，不受注入预算影响。

## [0.153.6] - 2026-12-10

### 修复

- **画像后台提取全部静默失败**：画像学习、记忆提取、服务器摘要各走一次独立的辅助模型调用，而这条调用没带会话标识。`opencode-go` 这类按会话路由的 provider 在缺少 `x-opencode-session` 时回 `400 MissingSessionID`，经适配器归一化后表现为「模型返回空内容」，于是三条后台链路一起静默失效（设置页只显示「最近一次记忆学习：失败：empty (error)」）。画像插件升到 0.6.1：辅助调用携带真实会话 id（批量历史总结用固定标签），失败时把 provider 原文带回设置页，并新增 `POST /starhub-user-profile/learning` 自检探针用于原地验证辅助模型调用。

## [0.153.5] - 2026-12-10

### 新增

- **AI 用户画像升级到 0.6.0:新增长期记忆层**。画像描述「你是谁」,记忆记录「已经确立的事」(项目、服务器角色、环境约定、决定),只在和当前问题相关时注入。每轮成功结束后台提取(归一化去重,等价 mem0 的 upsert 语义),检索是本地词法匹配(中文二元组 + idf 加权),不需要向量库或任何外部服务,数据仍在当前 Profile。profile 文档升 `version: 2`,读旧文档自动迁移;设置页新增「长期记忆」区块(搜索/添加/删除)与「最近一次记忆学习」状态。

### 修复

- **服务器 `~/.starhub/server-profile.json` 从不生成**。旧逻辑只取 AI 的文字结论,且要求本回合用户消息命中服务器关键词;日常在终端干活、对话里聊别的事就永远不触发(实测目录存在、文件两周未生成)。现在绑定资产后,只要本回合有材料——AI 自己执行的 SSH/SFTP 命令、命令输出摘录、文字结论、用户原话——就会归纳;并允许根据观察**推断**目录/服务用途,写入 `inferred`,与用户确认的 `inventory` 分开保存,后续材料证实后才提升。
- **画像后台失败不再静默**。远端摘要预读失败、记忆提取失败都会留痕;新增 `/starhub-user-profile/learning` 让设置页显示最近一次学习结果(新增条数 / 失败原因)。

## [0.153.4] - 2026-12-08

### 修复

- **AI 执行 ES/DB/Redis/Docker 命令「停止不了」**:「停止生成」的取消链此前只接到了 SSH 域——取消令牌登记表挂在 `SshRuntime` 上,DB/Redis/ES/Docker 的 15 个方法走 `DbRuntime` → `GoSidecar`,既拿不到令牌也没有任何 select 它的等待点,`abort_exec` 对它们永远返回「未知或已结束的 exec_id」,工作线程只能等满 Go 客户端的 120s RPC 超时(表现:点了停止,回合还要等一大截,然后自己结束)。修复:取消登记表提到全域共享的 `ExecRegistry`(SSH / DB / Android 注入同一实例),`GoSidecar::call_cancellable` 让「令牌 / 超时 / 应答」三路竞速,`connect_sidecar` 与 4 个执行器一路把令牌传下去;命中取消时清理(disconnect)转后台,不影响「立刻回」,同时借它关掉下游连接中断在跑的查询。
- **Android 工具同样停不下来**:`Adb` 新增 `raw_cancellable` / `shell_cancellable`(默认实现忽略令牌,测试替身与直播预览泵照旧),`LocalAdb` 在取消时**杀掉 adb 子进程**(`kill_on_drop`);20 个工具路径全部改走可取消版本——`android_pull/push/exec` 最长可跑 5-10 分钟,之前只能等超时。
- 统一「用户停止」的错误文本(`EXEC_ABORTED_MESSAGE`,SSH / DB / Android / 派发前排队检查共用一份),桥与面板照旧按 `[EXEC_ABORTED]` 前缀判定。

### 测试

- Rust:`go_sidecar::cancellable_call_stops_waiting_when_the_token_fires`、`exec_registry` 登记/回收四例、`exec_contract::stopping_a_running_adb_command_returns_the_abort_message`;协议级 `in_flight_es_search_stops_immediately_on_exec_abort`(真二进制 + 假 Go sidecar)。
- `npm run verify:ai-cancel` 增加第 4 条断言:在途 ES 查询点停止立刻返回 `[EXEC_ABORTED]`,且停止后 ES 链路仍然可用。
- `npm run verify:bridge-compat` 的 6 条假红补齐(踩坑 #87):方法面总数收敛成一个 `EXPECTED_METHOD_COUNT` 常量(原 B 组写 207、C 组/密钥/直播三处写 205,早就不一致),`live_open` / `ssh_open_web_window` 的降级断言改钉语义(拒绝类型 + 指向 dsh 原生)而不是「M3 定稿」这类改稿中间态的措辞。当前 **92 passed / 0 failed**。

### 已知边界

- 工作台的 UI 面调用(`ui.db_es_*` 等)仍只停到 HTTP 层:超时/断开时会发 `starhub/exec.abort`,但 UI 方法没有登记执行身份,sidecar 侧不会中断(面板已由 `Promise.race` 恢复,残留请求自行结束)。彻底对齐 AI 面需要给 `ui.*` 也带执行身份,已记入踩坑 #86 的后续硬约束。

## [0.153.3] - 2026-12-08

### 修复

- Ubuntu 22.04 / Debian 12 等低 glibc 发行版装完起不来:Linux 的 Rust sidecar 此前在 ubuntu-24.04(glibc 2.39)runner 上以默认 gnu 目标构建,二进制 verneed 引用 `GLIBC_2.38` / `GLIBC_2.39`,22.04(glibc 2.35)启动即 `version 'GLIBC_2.39' not found`,bridge 的 fail-loud 设计让插件加载整体失败。Linux 构建改为注入 musl 静态目标(`x86_64-unknown-linux-musl`,ARM64 CI 同理走 `aarch64-unknown-linux-musl`),与 Go sidecar 的 `CGO_ENABLED=0` 对齐:两个 sidecar 都零 libc 依赖,发布物不再绑任何发行版的 glibc。
- 顺手拔掉从未用到的 `aws-lc-sys`:`tokio-rustls` 的默认特性把 `aws_lc_rs`(经 rustls 默认特性,cmake 构建 C 加密库)拉进依赖图,而二进制里实际只用 ring——reqwest 走 ring 兜底、web_gateway 显式指定 ring provider。改为 `default-features = false`(复刻 default 的 logging/tls12 再加 ring)后,`aws-lc-sys` / `aws-lc-rs` / `cmake` / `pkg-config` / `jobserver` 整链移出 `Cargo.lock`(纯删 64 行、零版本变动),也消除了 rustls「双 provider 时 `ClientConfig::builder()` panic、连接 task 静默断流」的隐患(踩坑 #14 的复发条件)。

### 变更

- `scripts/cargo-sidecar.mjs`:Linux 的 `build` 一律注入 musl 目标并幂等预装 rustup target,未知架构拒绝静默回退 gnu;`scripts/build-plugin-bundle.mjs` 缺省只认 musl 目录的 Rust 产物,打包机上的旧 gnu release 没有静默装回的路径。
- CI:Linux 任务先装 `musl-tools`(ring 的 C 汇编走 musl-gcc);`dsh-compatibility.yml` 每日冒烟加 `ubuntu-22.04` 矩阵,低 glibc 发行版从此每天实测,Rust sidecar 若退回动态链接会在 22.04 上第一时间红。

## [0.153.2] - 2026-12-07

### 修复

- Linux/macOS 上装不上:根 `pnpm-lock.yaml` 里 AI 用户画像(`@starhub/dsh-user-profile` 0.5.1)的 release tarball 依赖原先只有 `tarball`、没有 `integrity`——pnpm 10.15.0 就写这种条目,而 pnpm 11+ 的供应链校验会整棵树拒绝(`ERR_PNPM_MISSING_TARBALL_INTEGRITY`,连非 frozen 的 `pnpm install` 也拒)。补上取自 GitHub release 资产的真实 sha512(与 pnpm 12 独立算出的值一致),`pnpm install --frozen-lockfile` 在 10.15.0 与 12.26 上都过。

### 变更

- 新增 `npm run verify:lockfile`(`scripts/check-lockfile-integrity.mjs`):扫 `pnpm-lock.yaml`,任何 tarball 依赖缺 `integrity` 立即失败并打印「下载 → sha512 → base64」的补法;CI 与发版链各加一道门,避免这类「pnpm 10 下完全静默、换新 pnpm 才炸」的缺陷混进发布物。

### 文档

- README:开发前置钉死 pnpm 10.15.0;安装章节补 `ERR_PNPM_MISSING_TARBALL_INTEGRITY` 的两条用户侧修法(profile 目录里 `pnpm clean --lockfile && pnpm install`,或挪走 `pnpm-lock.yaml` 重试),并说明 DSH 插件页反复重试无效的原因(失败会还原 `pnpm-lock.yaml`)。

## [0.153.1] - 2026-12-04

### 修复

- SSH 服务器摘要（`~/.starhub/server-profile.json`）不再「@ 了、引用了却完全没记录」：画像插件升级到 0.5.1，模型因 `max-tokens` 被截断时保留已返回的 JSON，摘要预算 1800→4000 token；`parseChanges` 折叠换行、忽略未知字段、长度上限与 8 KiB 文档对齐；读 / 模型 / 写各自超时（8s / 90s / 8s）；写回时按资产重新挑选在线连接；后台任一步失败在宿主控制台留 `[starhub-user-profile] SSH summary:` 告警，不再静默丢弃。
- `@` 引用 SSH 资产但本会话没有已连接终端时，回合目标按资产回落（`assetId`，不带终端 id）：sidecar 与画像摘要都能定位该资产的在线连接；数据库资产仍要求显式引用。

## [0.153.0] - 2026-12-02

### 新增

- 数据访问闸门（新插件 `starhub-data-access-guard`）：AI 未经用户在会话中显式 @ 引用的终端/数据库资产，不得调用 `ssh_*` / `sftp_*` / `db_*` / `redis_*` / `es_*` 数据工具。默认硬拒绝（`deny`），可在「设置 → 插件 → StarHub 数据访问闸门」改为 `ask`（弹审批卡）或关闭；判定事实来自 sidecar 的会话→资产绑定（新增只读方法 `starhub/session.binding`），与工具执行点解析目标资产同源，子代理沿父链继承。工具描述统一补了一句「未显式 @ 引用会被拒绝」的前置条件。
