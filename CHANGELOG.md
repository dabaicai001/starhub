# 更新日志 (Changelog)

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

## [未发布]

---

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
