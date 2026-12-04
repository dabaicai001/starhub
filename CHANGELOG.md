# 更新日志 (Changelog)

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

## [未发布]

---

## [0.153.1] - 2026-12-04

### 修复

- SSH 服务器摘要（`~/.starhub/server-profile.json`）不再「@ 了、引用了却完全没记录」：画像插件升级到 0.5.1，模型因 `max-tokens` 被截断时保留已返回的 JSON，摘要预算 1800→4000 token；`parseChanges` 折叠换行、忽略未知字段、长度上限与 8 KiB 文档对齐；读 / 模型 / 写各自超时（8s / 90s / 8s）；写回时按资产重新挑选在线连接；后台任一步失败在宿主控制台留 `[starhub-user-profile] SSH summary:` 告警，不再静默丢弃。
- `@` 引用 SSH 资产但本会话没有已连接终端时，回合目标按资产回落（`assetId`，不带终端 id）：sidecar 与画像摘要都能定位该资产的在线连接；数据库资产仍要求显式引用。

## [0.153.0] - 2026-12-02

### 新增

- 数据访问闸门（新插件 `starhub-data-access-guard`）：AI 未经用户在会话中显式 @ 引用的终端/数据库资产，不得调用 `ssh_*` / `sftp_*` / `db_*` / `redis_*` / `es_*` 数据工具。默认硬拒绝（`deny`），可在「设置 → 插件 → StarHub 数据访问闸门」改为 `ask`（弹审批卡）或关闭；判定事实来自 sidecar 的会话→资产绑定（新增只读方法 `starhub/session.binding`），与工具执行点解析目标资产同源，子代理沿父链继承。工具描述统一补了一句「未显式 @ 引用会被拒绝」的前置条件。
