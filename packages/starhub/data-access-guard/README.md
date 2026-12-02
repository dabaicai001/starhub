# @deepseek-ai/dsh-starhub-data-access-guard

StarHub 本地包(不在上游):**数据访问闸门**。AI 自己运行时,只有在用户于
当前会话中**显式 `@` 引用**(或从工作台「引用终端 / 引用 SQL 结果」到对话)
过终端/数据库资产,才允许调用终端与数据库数据工具;没有引用一律拒绝
(默认),可在设置里改为弹审批。

## 判定事实

「显式引用」不读 host 侧 settings,而是查询 sidecar 的**会话 → 资产绑定**
(`starhub/session.binding`,只读):

- `bind_asset_context` 由 client-nav 的 `@` 资产 pick、工作台「引用终端 /
  引用 SQL 结果」、「问 AI」面板写入;
- 子代理会话沿父链继承(`SessionBindings::resolve`),与工具执行点解析目标
  资产用的是同一份状态——不会出现「host 认为已引用、sidecar 解析不到」的
  两套事实漂移。

## 覆盖的工具

| 族 | 工具 |
|---|---|
| 终端 | `ssh_exec` / `ssh_exec_background` / `ssh_wait_task` / `sftp_list` / `sftp_stat` / `sftp_upload` / `sftp_download` |
| 数据库 | `db_query` / `redis_exec` / `es_list_indices` / `es_cluster_health` / `es_get_mapping` / `es_search` / `es_get_document` / `es_count` / `es_index_document` / `es_delete_document` / `es_delete_index` |

`ssh_session_status`(只回报连接状态)、Docker 与 Android 工具不在本门范围。

## 门的语义

1. 工具不属于数据族 → 原样放行,不介入;
2. 本会话绑定存在且资产类型与工具族匹配(`ssh` 对终端、`db` 对数据库)
   → 原样放行;既有审批策略不变(写操作仍由 `starhub-approval-bridge`
   按风险门升级 `ask`);
3. 无绑定 / 类型不匹配 → 按配置:
   - `deny`(默认):`kind: 'deny'`,模型收到「请用户先 @ 引用」的原因,
     不弹审批卡;
   - `ask`:`kind: 'ask'`,由 dsh 审批 UI 让用户当场批准本次调用。
4. 未授权时**硬覆盖**下游的 `ask`(未引用是首要原因);查询失败
   (`sdk-transport` 缺失 / sidecar 报错)按 fail closed 处理,视为无授权。

## 配置(设置 → 插件 → StarHub 数据访问闸门)

- `enabled`(默认 `true`):关闭后完全不挂监听器,退回上游原有行为。
- `mode`(默认 `deny`):未显式引用时的处理——`deny` 直接拒绝,
  `ask` 升级为人工审批。

profile 对应行(`profiles/starhub-desktop/cordis.patch.yml`):

```yaml
- id: starhub-data-access-guard
  name: '@deepseek-ai/dsh-starhub-data-access-guard'
  config:
    enabled: true
    mode: deny
```

## Model Experience

模型可见的只有拒绝原因(工具失败结果里的一行中文,指向「请用户先 @ 引用
目标资产」)。工具描述在 `starhub-tools` 侧统一加了一句同样的前置条件。
本包不注入上下文、不修改 prompt,单独使用时不产生额外 token。

## 已知限制

- 绑定是**会话级**记忆:用户在本会话 `@` 过某资产后,后续轮次(包括 AI
  自主续跑)视为已授权,直到会话结束或改绑。需要更细的「每轮重新 @」
  语义时再扩展。
- host 侧不维护第二份绑定;若组合里没有 `sdk-transport`
  (既无 `starhub-bridge` 也无 `sdk-jsonrpc-server`),所有数据工具按
  fail closed 拒绝。
