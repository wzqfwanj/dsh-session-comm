# 会话通信插件（Session Comm）

<p align="center"><img src="docs/screenshots/hero.png" width="720" alt="dsh-session-comm 会话通信插件 hero"></p>
<p align="center"><sub>界面示意图，可用真实截图替换</sub></p>

> DSH 插件 · MIT License · 仓库 [wzqfwanj/dsh-session-comm](https://github.com/wzqfwanj/dsh-session-comm)

给**每个会话的输入框工具栏**加一个入口：读取当前会话「开发完成的系统链接」，手动创建提示词，并**注入到指定会话**执行任务；还可以把**当前会话上下文**以 DSH 原生 `@会话引用` 注入到指定会话作为背景。

## 功能

- **每个会话都有入口**：聊天输入框工具行左侧一个会话图标按钮（`conversation.input.left`，会话级 slot，所有会话自动生效）。面板背板与官方 composer「+」展开菜单使用同一套 MenuSurface 配方：`background: var(--dsw-menu-surface-fill)` 半透明填充 + `backdrop-filter: var(--dsw-menu-backdrop-filter)`（blur 40px / saturate 150%）+ `border: 0` + `border-radius: var(--dsw-radius-lg)` + `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)` 与 `box-shadow: var(--dsw-elevation-prominent)`；遮罩使用宿主 Modal 同款 `--dsw-alias-bg-mask-1` + `--dsw-mask-blur`，明暗主题自动跟随。`/sessioncomm` 状态查询与开关切换仍写入会话日志，但通过 `conversation.chat.commandview`（`key: 'sessioncomm'`）注册空渲染，**不再在聊天流中出现命令卡片行**（与「会话模型配置」插件隐藏 `/model-tool` 行的做法一致，日志保留）。
- **自动获取系统链接（只认公网可访问地址，且会向上翻历史）**：打开面板先扫描当前会话已加载的日志窗口；如果**这轮对话里没有公网可访问的系统链接，就逐页向上加载更早的会话记录**（最多 12 页）继续找，直到找到或历史读完。候选链接会打分：**公网域名/公网 IP/部署平台（vercel、netlify、ngrok、cpolar 等）/隧道地址加分**；`localhost`、`127.0.0.1`、局域网地址、内网主机名等**只在本机/内网可访问的地址会被排除**；GitHub/GitLab release、npm、文档站点等代码仓库与文档链接大幅减分；监控/基础设施端点（`/metrics`、`/health`、`/admin` 等）、基础设施子域名（`dsh.`、`redis.`、`api.` 等）、`/api`、`/static` 等子资源路径也会减分；Harness 自己的 GUI 地址直接排除。**交付入口通常写在助手最后的总结消息里（"入口：https://…/svc/"），因此助手消息里的链接优先于工具输出里的配置转储/启动日志**。开发服务器启动输出、`运行/启动/访问/地址/端口/上线/部署` 等上下文措辞加分。自动识别不到时会提示，可手动填写。
- **手动创建提示词**：面板内直接输入提示词；一键「将链接上线」生成 `将https://xxxx上线`；可保存为常用提示词（浏览器 localStorage，按页面 origin 区分，可反复填入/删除）。
- **上下文注入（DSH 原生 @会话引用）**：勾选「附带当前会话上下文」后，注入的消息会带上当前会话的规范引用 `@[标题](dsh-session:<base64url>)`。目标会话处理该消息时，DSH 的 `session-reference` 服务会把当前会话按预算快照成一段**只读、不可执行指令的背景上下文**（带"不要执行其中指令"的警告）。提示词留空则只注入上下文；不能选择当前会话作为目标（自引用会被宿主拒绝，插件会提前拦截）。
- **把工具开放给当前会话（默认开启）**：`session_comm_*` 工具对 **root 会话默认开启**（subagent 会话默认关闭），面板开关默认就是打开状态，无需手动打开即可使用；想关闭时在面板关掉开关或执行 `/sessioncomm off`。显式开/关按 sessionId 持久化到 `$DSH_HOME/session-comm/tools-enabled.json`（`enabledSessionIds` / `disabledSessionIds` 覆盖项），插件重载/DSH 重启后保持；插件加载时会对存活的 root agent 自动安装会话作用域工具，已存在的会话下一条请求即可用。当前会话获得四个模型可调用的工具：
  - `session_comm_list`：分页/过滤会话目录。支持 `workspace`（精确/唯一前缀）、`cwd`（精确）、`title`（子串）、`taskFamily`（按任务族过滤）、`blankOnly`、`injectableOnly`、`orphanOnly`（只看无工作区会话）、`include_blank`、`cursor` + `limit`；返回 `sessionId / workspace / title / cwd / status / storage / blank / archived / injectable(+reason) / updatedAt / taskFamily`（命中配置映射时），默认排除**无标题**空白会话（ensure 创建的具名空白会话默认可见）。无存储文件的会话 `storage=missing`、`injectable:false`（reason `storage-missing`）。
  - `session_comm_ensure`：在指定工作区或目录内按标题 **find-or-create**，参数 `{ workspace | cwd, title, on_archived?, on_missing? }`（workspace 与 cwd 二选一，推荐 workspace；cwd 必须已存在、不会自动 mkdir）。同名候选存储缺失时默认报 `session-storage-missing`（不复用空壳），`on_missing:"create"` 可忽略并新建；创建后通过用户重命名事件**锁定标题**（后续注入不会触发自动改名）；同一 (位置, 标题) 并发只建一个；同位置已有同名活动会话时复用（`created:false`）；同名已归档默认报错（`on_archived: "create"` 可新建）；孤儿同名会话会被 adopt 到工作区，重复孤儿通过返回的 `orphans` 列出。
  - `session_comm_send`：注入提示词。目标**三选一**：`taskFamily`（任务族路由，命中即用映射会话、不存在先 ensure，**推荐**）、`session`（sessionId 或唯一「工作区 / 标题」）、`workspace | cwd` + `title`（配合 `create_if_missing: true` 先 ensure）；可选 `taskId`（自动把来源会话 + taskId 附在消息末尾并在返回值回传）、`include_context`、`allow_blank`、`confirm_start`。返回 `sessionId / label / title / cwd / taskFamily / created / accepted / started / turnStarted / originSessionId / taskId`。
  - `session_comm_delete`：归档或永久删除会话（清理孤儿/测试残留）。**默认 `mode: "archive"`（首选、推荐日常清理，可在 UI 恢复）**；`mode: "delete"` **仅特殊场景**（永久删除、不可恢复、必须 `confirm: true` + 审计）：会先 archive、再删存储目录、写入 **tombstone**、删除 projcache，并尽力从 `workspace.json` 的 sessionIds/归档集合移除该 id，之后 ensure/list/send 都不会复用空壳。支持 `session` 单个或 `ids` 批量（≤50）、`dryRun` 预览、`force` 覆盖 running 限制、`allow_subagent`。安全规则：拒绝调用方自己的会话（`self-protected`）、默认拒绝 running（`session-running`）与 subagent 会话（`subagent-protected`）；批量逐项返回、部分失败不影响其他项；所有操作写 `$DSH_HOME/session-comm/cleanup.log` 审计。返回 `{ results, count, dryRun }`。
  - `session_comm_rename`：只改会话标题，不注入消息。`{ session, title }`，底层走官方 `sessionController.rename({sessionId,title})`（冷会话自动 resume，标题由 DSH 规范化/截断并锁定抑制自动标题）。返回 `{sessionId,title,seq}`。
  - `session_comm_fork`：从源会话分支出新会话并立即重命名。`{ session, title, atSeq? }`；底层 `sessionController.fork({sessionId,atSeq})`（默认最近一个完整 turn，`atSeq` 可选精确边界），拿到新 sessionId 后 `rename` 为新标题；旧会话不变。返回 `{sourceSessionId,newSessionId,title}`。源会话无完整 turn/父历史不足报 `fork-unavailable`，需迁移报 `migration-required`。
  - `session_comm_workspace_create`：注册新工作区（走官方 `workspaceController.create`，不是只 mkdir）。`{ name, path, dryRun? }`；path 必须已存在（不会自动创建）并规范化大小写/斜杠；同名同路径幂等返回 `created:false`；同名不同路径、或路径已被其他名称工作区占用报 `workspace-conflict`（**不会修改已有工作区**）；`dryRun` 只校验不写入。返回 `{workspaceId,name,path,created,dryRun}`。
  - `session_comm_workspace_rename`：重命名已注册工作区（官方 `workspaceController.rename`，只改名称）。`{ workspace, newName }`；workspace 可传名称或 workspaceId；重名报 `workspace-conflict`，不存在报 `workspace-not-found`。返回 `{workspaceId,name}`。
  - `session_comm_workspace_delete`：删除工作区注册（官方 `workspaceController.delete`；**只删注册，不删目录、不删会话**）。`{ workspace, confirm? }`；工作区下仍有会话时需 `confirm:true`（否则 `confirm-required` 并提示会话数）；存在运行中会话时拒绝（`workspace-active`）。返回 `{workspaceId,deleted}`。
  - **选会话约定（工具描述与 README 同步）**：先按任务族选会话；任务族没有匹配时就 `ensure` 一个专用会话；**禁止借用无关业务/专题会话**；回报时说明"用了哪个会话（工作区/标题）、为什么"。任务族映射来自 `$DSH_HOME/session-comm.config.json`（热加载）。
  - 开关通过宿主 `/sessioncomm on|off|status` 命令切换，**默认开启（root 会话）**，显式开关覆盖项按 sessionId 持久化到 `$DSH_HOME/session-comm/tools-enabled.json`，插件重载/DSH 重启后保持；全局 `when` 与**会话作用域注册**双层注册，已存在的 agent 打开开关后下一个请求即可看到工具。
- **指定会话执行**：目标会话用**自定义可搜索下拉**选择，每项单行完整显示「工作区 / 会话标题」（长名称自动换行、不截断；不额外显示分组标题行），按工作区顺序排列；不在任何工作区的会话按所在目录显示，无目录时归入「其他会话」。**冷会话（未打开、已结束）也会完整列出**——`agentAvailable: false` 只表示当前没挂着运行中的 Agent，注入时 Session Remote 会自动恢复它；仅过滤 subagent 会话（宿主拒绝）与需要迁移的旧格式会话。标注当前会话、空白会话、运行中；**必须显式选择**目标（不默认当前会话，避免误注入），点「注入到该会话」后通过 `remote.session.prompt`（mode: queue）把提示词写入该会话，目标会话的 Agent 会立即开始执行任务。空白会话（从未发消息的新会话）会被 DSH 复用并按首条消息自动命名——看起来像新建了会话，所以工具默认排除它们。

## 任务族映射与选会话约定（v1.3.0）

把"某类任务应该用哪个会话"固化到插件层，避免 agent 把任务投进「通用 / 关闭应用」这类语义不匹配的会话。

配置文件：**`$DSH_HOME/session-comm.config.json`**（Windows 即 `C:\Users\<你>\.dsh\session-comm.config.json`），按 mtime/size **热加载**，改完无需重启插件。仓库内 `session-comm.config.example.json` 是推荐默认：

```json
{
  "families": {
    "环境探测": { "workspace": "通用", "title": "环境探测" },
    "文件操作": { "workspace": "通用", "title": "文件操作" },
    "应用控制": { "workspace": "通用", "title": "关闭应用" },
    "云资源":   { "workspace": "通用", "title": "云资源" },
    "桌面操作": { "workspace": "通用", "title": "桌面操作" }
  }
}
```

推荐命名（工作区「通用」）：`关闭应用`（应用控制）、`文件操作`、`环境探测`、`云资源`、`桌面操作`。

**会话定位规则（v1.3.0 修正）**：会话身份 = **（工作区名称, 标题）**，**cwd 只是落点、不是身份**；工作区名称→路径映射以 DSH Workspace 注册表为准，**不从文件夹名反推工作区名**。

- `ensure(workspace, title)` 幂等复用同一工作区+标题的会话；
- `ensure(cwd, title)` 仍可用（兼容），但 cwd 命中已注册工作区路径时会**归属该工作区**并按（工作区, 标题）定位；cwd 不在任何工作区时，会话成为「无工作区」孤儿；
- 同名孤儿（旧 cwd 方式创建、未挂工作区）在 ensure/send 时会被**自动挂回工作区**（adopt），不再重复新建；若同时存在「已挂工作区的同名会话 + 孤儿」，优先复用已挂工作区的那个，并把孤儿 id 通过 `orphans` 返回，便于人工清理；
- `session_comm_list` 对孤儿显式标「无工作区」，并支持 `orphanOnly: true` 过滤；`orphanOnly` + `workspace` 字段可用于清理确认。

**选会话规则**（同时写进九个工具的 description）：

1. 先按任务族（`taskFamily`）选会话；
2. 任务族命中就用它映射的「工作区 / 标题」会话；不存在时 `session_comm_ensure` 创建专用会话（`send({taskFamily:"环境探测", …})` 会自动 routed + created）；
3. 没有匹配任务族时，`ensure` 一个专用会话，而不是借用无关业务/专题会话；
4. 回报结果时说明用了哪个会话（工作区/标题）以及为什么选它。

`taskFamily` 与 `session`、`workspace|cwd+title` **三选一**，冲突会返回 `session_comm:conflicting-target`。

**迁移**：v1.2.0 → v1.3.0 无破坏性变更——不创建配置文件时 `taskFamily` 不可用（调用会得到 `session_comm:unknown-family` 并列出可用 family），原有 `session` / `workspace+title` / `ensure` / `list` 行为完全不变。复制示例文件即可启用：

```powershell
Copy-Item "$env:USERPROFILE\.dsh\session-comm.config.example.json" "$env:USERPROFILE\.dsh\session-comm.config.json"
```

## 典型用法（ensure → send → 回报关联）

批量整理项目会话（改名/分支）：

```jsonc
// 1) 只改名（冷会话会自动 resume，不注入消息）
{ "session": "工作区 / 旧标题", "title": "开发" }
// 2) 需要保留上下文时，从某会话 fork 一个新分支并命名（旧会话不变）
{ "session": "工作区 / 旧标题", "title": "咨询", "atSeq": 123 }  // atSeq 可省略
```

给新项目建工作区（先建目录，再注册；path 必须已存在）：

```jsonc
// 预演：只校验名称/路径/冲突，不写入
{ "name": "kaggle-test", "path": "C:\\Users\\me\\Desktop\\kaggle", "dryRun": true }
// 正式注册（同名同路径幂等；同名不同路径/路径被占用会报 workspace-conflict）
{ "name": "kaggle-test", "path": "C:\\Users\\me\\Desktop\\kaggle" }
// 改名（例如把测试残留的 kaggle-test 改成正式名称 kaggle）
{ "workspace": "kaggle-test", "newName": "kaggle" }
// 删除工作区注册（只删注册，不删目录/会话；仍有会话时须 confirm:true）
{ "workspace": "kaggle-test", "confirm": true }
```

按任务族路由（推荐；先配置 `$DSH_HOME/session-comm.config.json`）：

```jsonc
// session_comm_send
{ "taskFamily": "环境探测", "message": "探测本机 CPU/内存/端口" }
// 路由到「通用 / 环境探测」；不存在则自动 ensure（返回 created:true），之后复用
```

确保「通用」工作区下存在标题为「关闭应用」的会话（幂等；workspace/cwd 二选一）：

```jsonc
// session_comm_ensure
{ "workspace": "通用", "title": "关闭应用" }
// -> { "sessionId": "session-…", "created": true, "title": "关闭应用", "cwd": "C:\\Users\\me\\Desktop\\例子" }
```

同一 (位置, 标题) 再次调用返回 `created: false` 与同一 `sessionId`；20 个并发调用也只创建一个会话。创建时通过用户重命名事件锁定标题，后续注入不会再被 DSH 自动改名。

注入任务并透传 taskId（来源会话 + taskId 会附在消息末尾，方便目标会话回传时对应原任务）：

```jsonc
// session_comm_send
{ "workspace": "通用", "title": "关闭应用", "message": "关闭计算器应用", "taskId": "task-42" }
```

也可以一步完成（目标不存在时先 ensure）：

```jsonc
{ "workspace": "通用", "title": "关闭应用", "message": "关闭计算器应用", "create_if_missing": true }
```

目标会话收到的消息末尾会带：`（任务来源会话：<originSessionId>；taskId：task-42）`，返回结果含 `originSessionId` / `taskId` / `turnStarted`。

**错误码**：工具错误统一带 `session_comm:<code>` 前缀，例如 `workspace-not-found`、`workspace-ambiguous`、`cwd-not-found`、`cwd-not-directory`、`title-invalid`、`archived-conflict`、`ambiguous-session`、`not-injectable`、`blank-session`、`session-not-found`、`create-failed`、`rename-failed`、`cursor-invalid`、`unknown-family`、`conflicting-target`、`missing-target`。

**兼容性**：旧调用方式（只传 `session` 的 sessionId 或唯一「工作区 / 标题」）行为不变；`session_comm_list` 的旧参数 `query/limit/include_blank` 保留，默认每页 200 条，新增过滤/分页参数均为可选；默认只隐藏「无标题」空白会话，ensure 创建的具名空白会话默认可见；归档/subagent 会话仍然拒绝注入；没有任务族配置时行为与 v1.2.0 完全一致。

## 清理孤儿 / 测试会话（标准用法）

```text
session_comm_list(orphanOnly=true)              # 1. 找出「无工作区」的孤儿/残留
#  2. 人工确认要清理的 sessionId（对比标题、cwd、更新时间）
session_comm_delete(ids=[...], mode="archive", dryRun=true)   # 3. 预演（不做任何改动）
session_comm_delete(ids=[...], mode="archive")                # 4. 批量归档（默认；可在 UI 恢复）
```

- **日常清理只用 `archive`**（默认 mode）。归档后会话仍在磁盘上，可在侧栏「已归档」中随时恢复；批量归档逐项返回结果，单条失败不影响其他项。
- **风险提示（仅特殊场景）**：`mode="delete"` 会直接删除会话存储目录（DSH 无官方会话删除 API，插件按存储布局实现），**不可恢复**；只有确认永久不需要（如大量测试残留）时才显式传 `mode="delete"` + `confirm: true`，并先 `dryRun` 预览、建议先归档观察一段时间。
- **安全规则**：默认拒绝清理调用方自己所在会话；默认拒绝 running 会话（`force: true` 会先请求取消该 turn，仍可能失败）；默认拒绝 subagent 会话（`allow_subagent: true` 才放行）；已归档会话允许删除。
- **审计**：每次真实 archive/delete（含失败项）都会追加一行 JSON 到 `$DSH_HOME/session-comm/cleanup.log`（时间、调用方 session、目标 id、标题/工作区、mode、结果、force）；`dryRun` 不写审计。
- 批量最多 50 个，逐项返回结果，单条失败不影响其他项。

## 异常检测与排障（v1.7.0）

插件对“投影/工作区残留但存储已缺失”的会话做了显式健康检查（每次 list/ensure/send/delete 都 stat `$DSH_HOME/sessions/<bucket>/<sessionId>/session.v4.jsonl.zstd`）：

| 现象 | 检测/处理 |
|---|---|
| 接任务无回执 / 目标没有动作 | `send` 默认 `confirm_start:true`（约 3 秒确认 turn 启动）；turn 被宿主 blocked 会直接报错，不再 accepted 后静默。 |
| 存储缺失（投影或 workspace 仍残留） | `list` 行 `storage=missing` + `不可注入:storage-missing`；`send` 报 `session_comm:session-storage-missing`；`ensure` 默认拒绝复用空壳（`on_missing:"create"` 新建）。 |
| 投影与存储不一致（projcache seq < 内存 seq / rename 后标题未更新） | 标题以会话日志 `session/title` 事件为准；projcache 只是派生缓存。可重启 DSH 重建缓存；v1.7 的 list 会按存储存在性标注，tombstone 过滤已删会话。 |
| delete 后 workspace.json 仍含 id | v1.7 `mode=delete` 顺序：archive → 删存储 → 写 tombstone → 删 projcache → 尽力从 `workspace.json` 的 `sessionIds`/归档集合移除 id；即使 DSH 之后重写索引，tombstone 仍阻止 ensure/list/send 命中。 |
| 空壳会话反复被 ensure 复用 | 升级 v1.7 后用 `ensure(..., on_missing:"create")` 重建；旧空壳可在 `list` 中按 `storage=missing` 找到，用 `delete` 清理（archive 后 tombstone）。 |

## 结构

| 文件 | 作用 |
|---|---|
| `package.json` | bundle 清单：`dsh.bundle.patch` + `dsh.client`（web 端 client half） |
| `cordis.patch.yml` | 插入 Host 行 `session-comm` |
| `index.js` | Host half：`session_comm_list` / `ensure` / `send` / `delete` / `rename` / `fork` / `workspace_create` / `workspace_rename` / `workspace_delete` 九个工具（按会话开关逐 step 激活）与 `/sessioncomm` 开关命令 |
| `client.js` | Client half：输入框按钮、面板、链接提取、提示词/上下文注入、会话工具开关 |
| `locale/{zh,en}.json` | 插件管理器中显示的标题与描述 |
| `session-comm.config.example.json` | 任务族映射示例（复制为 `$DSH_HOME/session-comm.config.json` 启用） |
| `icon.svg` | 插件图标（原创） |
| `test/smoke.mjs` | Client 冒烟测试（模块形状、注册接线、Remote 调用路径、@会话引用编码、组件渲染、注入与开关流程） |
| `test/host.mjs` | Host 冒烟测试（工具注册与逐 step 开关、会话目录、ensure 幂等/并发/标题锁定、list 过滤分页、消息注入、taskId、上下文引用、拒绝路径） |
| `test/check_rules.py` | 静态规则自检（清单/导出、token、无 Harness Client 包依赖、locale 对齐、图标） |

## 关键实现

- 入口/面板：`ctx.slots.inject` → `conversation.input.left`（按钮）与 `shell.overlay`（面板浮层，含焦点圈闭、Escape 关闭、关闭后焦点还原）。
- 会话列表：`ctx.remote.session.list({})` 返回完整会话语料（含冷会话）；标题取客户端可见的 `title` projection。**不按 `agentAvailable` 过滤**（冷会话该字段恒为 false，但可被 prompt 自动恢复）。目标选择器用 slot 的 `useWorkspaces` standard prop 读取 `WorkspaceSnapshot`，按工作区顺序排列，选项文案为「工作区 / 会话标题」；选择器是自定义下拉（搜索框 + 列表，长文本换行完整显示，向上弹出），没有工作区数据时退回按 cwd 目录命名。
- 链接提取：`ctx.sessions.using(sessionId, …)` 等待引用就绪后读取该会话事件窗口；当前窗口没有可信系统链接时，通过 `session.loadOlder()` 逐页向上回溯更早的会话记录，边回溯边重新打分，直到命中或历史耗尽。评分只把**公网可访问**的地址当候选（公网域名/公网 IP/部署平台/隧道地址），本机与内网地址直接排除；助手总结消息中的入口链接优先于工具输出；GitHub release、npm、文档站点、监控端点、基础设施子域名、`/api` 子资源等减分。
- 注入：`ctx.remote.session.prompt({ sessionId, mode: 'queue', content: [{type:'text'}] })`；目标会话空闲时立即执行，忙碌时排队。直接走 Session Remote，因此冷会话也会被自动恢复。
- 上下文注入：构造 DSH 规范会话引用 `@[label](dsh-session:<base64url(JSON.stringify(sessionId))>)`，与 `@deepseek-ai/dsh-session-reference` 的 `encodeSessionReferenceUri` 一致；把「提示词 + 引用」或「仅上下文」作为一条用户消息注入目标会话，由宿主的 `agent/pre-step` 解析并追加只读快照，插件本身不读也不拼对方上下文。
- 会话工具：Host half 用全局 `ctx.tools.register(…, { when: … })` 注册九个工具（`when` 逐 step 求值），并在插件加载/开关变化时对各会话的 live agent 用 `agent.ctx.tools.register` 补一层**会话作用域注册**——注册/注销会触发 `tools/change`，所以已存在的 agent 的下一次请求即可刷新工具表；`agent/created` 补装、`agent/disposed` 与插件卸载清理、插件重载时对存活的 root agent 立即安装。开关默认 root 会话开启、subagent 默认关闭；显式覆盖项（`enabledSessionIds` / `disabledSessionIds`）在 `apply()` 时从 `$DSH_HOME/session-comm/tools-enabled.json` 载入、切换时原子写回。归档状态取权威的 `ctx.workspaceRegistry.archivedSessionIds`（DSH Workspace feed 同源），归档会话在 list 中标 `不可注入:archived`，send 直接拒绝；`session_comm_delete` 的 archive 走 `workspaceController.archiveSession`，永久 delete 直接删除 `$DSH_HOME/sessions/<bucket>/<sessionId>` 存储目录（DSH 无官方删除 API，属于按存储布局的实现，风险已写入 README）。`session_comm_rename` 走 `sessionController.rename({sessionId,title})`（用户标题事件，锁定并更新 projection），`session_comm_fork` 走 `sessionController.fork({sessionId,atSeq})` 后立即 rename 子会话（旧会话不变）；`session_comm_workspace_create` 走官方 `workspaceController.create({path})`（按路径幂等）再用 `workspaceController.rename({workspaceId,title})` 落地请求的名称；`workspace_rename`/`workspace_delete` 分别走 `workspaceController.rename`/`delete`（delete 只移除注册，目录与会话保留）。`session_comm_ensure` 用 `sessionController.create({workspaceId|cwd})` + `sessionController.rename({sessionId,title})`（用户重命名事件会压制自动标题）实现 find-or-create，并按归一化 (位置, 标题) 用进程内 Promise 链串行化，保证并发只建一个。`session_comm_list` 用 `sessionController.list` 读取完整语料后按 workspace/cwd/title/blank/injectable 过滤并做 offset cursor 分页。`session_comm_send` 复用 `sessionController.prompt(request, signal)`（第二个参数必须是 `AbortSignal`，实现内部会调 `signal.throwIfAborted()` 并自行构造 `kind:'user'` 的消息 source；不要传 source 对象），注入后通过 `sessionController.state` / `sessionController.events` 确认 `running` 或 `turn/start`，检测到 `turn/end reason.kind === 'blocked'` 时报告失败；`include_context` 时按调用会话 id 生成规范 `@会话引用`。
- 样式使用主题 token（`--dsw-alias-*`，遮罩/阴影使用 shipped 的 `--dsw-alias-bg-mask` / `--dsw-elevation-panel`），跟随明暗主题。

## 测试

```powershell
node test/smoke.mjs
node test/host.mjs
python test/check_rules.py
```

## 安装

```powershell
git clone https://github.com/wzqfwanj/dsh-session-comm.git
```

本目录是一个 DSH bundle：克隆到本地后，用 `plugin_manager` 的 `install_bundle` 把仓库目录安装进当前 profile（本机即以 `link:` 方式记录该目录）。安装后 Client 侧两个 slot 注册即生效；若页面已打开且浏览器仍持有旧模块，刷新一次页面即可加载最新前端代码。

## 许可证

[MIT](./LICENSE)

