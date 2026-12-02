# 更新日志 (Changelog)

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

## [未发布]

---

## [0.153.0] - 2026-12-02

### 新增

- 数据访问闸门（新插件 `starhub-data-access-guard`）：AI 未经用户在会话中显式 @ 引用的终端/数据库资产，不得调用 `ssh_*` / `sftp_*` / `db_*` / `redis_*` / `es_*` 数据工具。默认硬拒绝（`deny`），可在「设置 → 插件 → StarHub 数据访问闸门」改为 `ask`（弹审批卡）或关闭；判定事实来自 sidecar 的会话→资产绑定（新增只读方法 `starhub/session.binding`），与工具执行点解析目标资产同源，子代理沿父链继承。工具描述统一补了一句「未显式 @ 引用会被拒绝」的前置条件。
