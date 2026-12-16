# 会话通信插件（Session Comm）

把会话工具暴露给当前会话，让 agent 按「工作区 + 标题」编排会话：列出、确保、注入、清理、改名、分支与工作区注册。插件**不提供输入框 UI，也不会主动向会话注入提示词或系统消息**——所有动作都由模型显式调用工具触发。

## 安装

本仓库是 DSH Bundle（Host 半只有 `index.js`，无 Client 半）：

```powershell
# 在 DSH 中安装（link 或 install_bundle）后重载插件 / 重启 DSH
plugin_manager install_bundle <本目录或仓库>
```

- Host 行以 `@local/session-comm` 注入（见 `cordis.patch.yml`）。
- 工具默认对 **root 会话开启**、对 subagent 会话关闭；可用 `/sessioncomm off` 关闭、`/sessioncomm on` 重新开启，`/sessioncomm status` 查看状态（按 sessionId 持久化到 `$DSH_HOME/session-comm/tools-enabled.json`）。
- v1.7.3 起不再有 Client 半（输入框按钮/面板/提示词注入等已移除），安装后无需刷新页面，也没有额外 UI hook。

## 工具（12 个）

| 工具 | 一句话说明 |
|---|---|
| `session_comm_list` | 分页/过滤本机会话（工作区、标题、cwd、任务族、空白/归档/可注入、storage 缺失），返回 sessionId 供其它工具使用。 |
| `session_comm_ensure` | 在指定工作区/目录按标题 find-or-create 并锁定标题；同名并发只建一个，存储缺失的候选默认拒绝（`on_missing:"create"` 可新建）。 |
| `session_comm_send` | 把一条消息注入指定会话（session / 工作区+标题 / taskFamily 三选一），queue 注入并确认 turn 启动，`taskId` 透传来源；`interrupt:true` 发送前先打断旧 turn 并清空排队项（覆盖指令）。 |
| `session_comm_interrupt` | 立即打断目标会话正在运行的 turn（官方 `sessionController.cancel`，等价 UI 停止；保留上下文与排队消息，不删除/归档）；空闲返回 `interrupted:false`。 |
| `session_comm_delete` | 归档或永久删除会话；默认 archive 可恢复，delete 需 `confirm:true`，先归档并写 tombstone/审计。 |
| `session_comm_rename` | 只改会话标题，走官方 `sessionController.rename`，冷会话自动 resume。 |
| `session_comm_fork` | 从源会话 fork 出新会话并立即重命名，旧会话不变。 |
| `session_comm_workspace_create` | 注册新工作区（官方 workspaceRegistry，非 mkdir）；path 必须已存在，同名同路径幂等。 |
| `session_comm_workspace_rename` | 重命名已注册工作区，只改名称。 |
| `session_comm_workspace_delete` | 删除工作区注册（只删注册，不删目录/会话）；有会话需 confirm，运行中拒绝。 |
| `session_comm_reorder_session` | 调整工作区内会话顺序（top/bottom/before/after，走官方 `insertSessionBefore`）；`list(workspace=…)` 按该手动顺序返回。 |
| `session_comm_detach_session` | 仅把会话从工作区成员中移除（不删会话/目录），走 Host Workspace 实体的 `detachSession`；用于清理残影。 |

## 配置项

| 项 | 说明 |
|---|---|
| `$DSH_HOME/session-comm.config.json` | 任务族映射（`families`）：只把**项目类任务族**路由到对应工作区的常驻「开发 / 咨询」会话，按 mtime 热加载；示例见 `session-comm.config.example.json`。当前仅保留 `云资源 → 阿里云资源管理 / 开发`。通用性/执行类任务不设 family：按「通用最多 1 个临时会话、做完即删」用 `ensure` / `send` 显式定位临时会话并在完成后 `delete`。 |
| `$DSH_HOME/session-comm/tools-enabled.json` | 显式开/关覆盖（`enabledSessionIds` / `disabledSessionIds`）；无覆盖时 root 默认开启、subagent 默认关闭。 |
| `$DSH_HOME/session-comm/tombstones.json` | 永久删除会话的 tombstone，禁止 ensure/list/send 再次命中空壳。 |
| `$DSH_HOME/session-comm/cleanup.log` | archive/delete 审计日志（调用方、目标、mode、结果）。 |
| `DSH_HOME` | DSH 数据根目录（默认 `~/.dsh`）；会话存储、工作区索引与 projcache 均在其下。 |

## 边界与安全

- 会话身份 =（工作区名, 标题），cwd 只是落点；不跨工作区越权注入。
- `ensure/send/list` 会检查 `$DSH_HOME/sessions/*/<id>/session.v4.jsonl.zstd`：存储缺失的会话标记 `storage=missing`/`injectable:false`，不会复用空壳。
- 任务族只用于项目工作区（「开发 / 咨询」）的常驻会话；通用工作区不设常驻执行会话（同时最多 1 个临时会话、做完即删）。旧的执行类 family（环境探测、文件操作、应用控制、桌面操作）已移除，避免 `taskFamily` 自动重建执行会话。
- 归档、subagent、迁移中会话默认拒绝注入；`delete` 默认只归档，永久删除必须显式 `confirm:true` 且写审计/tombstone。
- 插件不注册任何 slot、不写 systemPrompt、不自动发送提示词或上线通知；只有模型显式调用上述工具才会产生动作。

## License

[MIT](./LICENSE)
