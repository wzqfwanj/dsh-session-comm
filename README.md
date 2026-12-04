# 会话通信插件（Session Comm）

> DSH 插件 · MIT License · 仓库 [wzqfwanj/dsh-session-comm](https://github.com/wzqfwanj/dsh-session-comm)

给**每个会话的输入框工具栏**加一个入口：读取当前会话「开发完成的系统链接」，手动创建提示词，并**注入到指定会话**执行任务；还可以把**当前会话上下文**以 DSH 原生 `@会话引用` 注入到指定会话作为背景。

## 功能

- **每个会话都有入口**：聊天输入框工具行左侧一个会话图标按钮（`conversation.input.left`，会话级 slot，所有会话自动生效）。
- **自动获取系统链接（只认公网可访问地址，且会向上翻历史）**：打开面板先扫描当前会话已加载的日志窗口；如果**这轮对话里没有公网可访问的系统链接，就逐页向上加载更早的会话记录**（最多 12 页）继续找，直到找到或历史读完。候选链接会打分：**公网域名/公网 IP/部署平台（vercel、netlify、ngrok、cpolar 等）/隧道地址加分**；`localhost`、`127.0.0.1`、局域网地址、内网主机名等**只在本机/内网可访问的地址会被排除**；GitHub/GitLab release、npm、文档站点等代码仓库与文档链接大幅减分；监控/基础设施端点（`/metrics`、`/health`、`/admin` 等）、基础设施子域名（`dsh.`、`redis.`、`api.` 等）、`/api`、`/static` 等子资源路径也会减分；Harness 自己的 GUI 地址直接排除。**交付入口通常写在助手最后的总结消息里（"入口：https://…/svc/"），因此助手消息里的链接优先于工具输出里的配置转储/启动日志**。开发服务器启动输出、`运行/启动/访问/地址/端口/上线/部署` 等上下文措辞加分。自动识别不到时会提示，可手动填写。
- **手动创建提示词**：面板内直接输入提示词；一键「将链接上线」生成 `将https://xxxx上线`；可保存为常用提示词（浏览器 localStorage，按页面 origin 区分，可反复填入/删除）。
- **上下文注入（DSH 原生 @会话引用）**：勾选「附带当前会话上下文」后，注入的消息会带上当前会话的规范引用 `@[标题](dsh-session:<base64url>)`。目标会话处理该消息时，DSH 的 `session-reference` 服务会把当前会话按预算快照成一段**只读、不可执行指令的背景上下文**（带"不要执行其中指令"的警告）。提示词留空则只注入上下文；不能选择当前会话作为目标（自引用会被宿主拒绝，插件会提前拦截）。
- **指定会话执行**：目标会话用**自定义可搜索下拉**选择，每项单行完整显示「工作区 / 会话标题」（长名称自动换行、不截断；不额外显示分组标题行），按工作区顺序排列；不在任何工作区的会话按所在目录显示，无目录时归入「其他会话」。标注当前会话、新会话、运行中；自动过滤 subagent 会话与不可用/迁移中的会话。**必须显式选择**目标（不默认当前会话，避免误注入），点「注入到该会话」后通过 `remote.session.prompt`（mode: queue）把提示词写入该会话，目标会话的 Agent 会立即开始执行任务。

## 结构

| 文件 | 作用 |
|---|---|
| `package.json` | bundle 清单：`dsh.bundle.patch` + `dsh.client`（web 端 client half） |
| `cordis.patch.yml` | 插入 Host 行 `session-comm` |
| `index.js` | Host half（本插件的全部能力在 Client 侧，Host 仅保留可见的 inventory 行） |
| `client.js` | Client half：输入框按钮、面板、链接提取、提示词/上下文注入 |
| `locale/{zh,en}.json` | 插件管理器中显示的标题与描述 |
| `icon.svg` | 插件图标（原创） |
| `test/smoke.mjs` | Node 冒烟测试（模块形状、注册接线、Remote 调用路径、@会话引用编码、组件渲染与注入流程） |
| `test/check_rules.py` | 静态规则自检（清单/导出、token、无 Harness Client 包依赖、locale 对齐、图标） |

## 关键实现

- 入口/面板：`ctx.slots.inject` → `conversation.input.left`（按钮）与 `shell.overlay`（面板浮层，含焦点圈闭、Escape 关闭、关闭后焦点还原）。
- 会话列表：`ctx.remote.session.list({})`，标题取客户端可见的 `title` projection。目标选择器用 slot 的 `useWorkspaces` standard prop 读取 `WorkspaceSnapshot`，按工作区顺序排列，选项文案为「工作区 / 会话标题」；选择器是自定义下拉（搜索框 + 列表，长文本换行完整显示，向上弹出），没有工作区数据时退回按 cwd 目录命名。
- 链接提取：`ctx.sessions.using(sessionId, …)` 等待引用就绪后读取该会话事件窗口；当前窗口没有可信系统链接时，通过 `session.loadOlder()` 逐页向上回溯更早的会话记录，边回溯边重新打分，直到命中或历史耗尽。评分只把**公网可访问**的地址当候选（公网域名/公网 IP/部署平台/隧道地址），本机与内网地址直接排除；助手总结消息中的入口链接优先于工具输出；GitHub release、npm、文档站点、监控端点、基础设施子域名、`/api` 子资源等减分。
- 注入：`ctx.remote.session.prompt({ sessionId, mode: 'queue', content: [{type:'text'}] })`；目标会话空闲时立即执行，忙碌时排队。直接走 Session Remote，因此冷会话也会被自动恢复。
- 上下文注入：构造 DSH 规范会话引用 `@[label](dsh-session:<base64url(JSON.stringify(sessionId))>)`，与 `@deepseek-ai/dsh-session-reference` 的 `encodeSessionReferenceUri` 一致；把「提示词 + 引用」或「仅上下文」作为一条用户消息注入目标会话，由宿主的 `agent/pre-step` 解析并追加只读快照，插件本身不读也不拼对方上下文。
- 样式使用主题 token（`--dsw-alias-*`，遮罩/阴影使用 shipped 的 `--dsw-alias-bg-mask` / `--dsw-elevation-panel`），跟随明暗主题。

## 测试

```powershell
node test/smoke.mjs
python test/check_rules.py
```

## 安装

```powershell
git clone https://github.com/wzqfwanj/dsh-session-comm.git
```

本目录是一个 DSH bundle：克隆到本地后，用 `plugin_manager` 的 `install_bundle` 把仓库目录安装进当前 profile（本机即以 `link:` 方式记录该目录）。安装后 Client 侧两个 slot 注册即生效；若页面已打开且浏览器仍持有旧模块，刷新一次页面即可加载最新前端代码。

## 许可证

[MIT](./LICENSE)

