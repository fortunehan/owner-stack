# 跨仓库依赖

适用于 Paseo 0.21.1 及兼容版本的 daemon。
给 `owner-mode` 的协调者（Captain）按 [cross-repo.md](../../skills/owner-mode/references/cross-repo.md) 推进跨仓库批次时用：记住每张票在哪个仓库、等哪些票、等到什么程度，依赖未放行时拒绝为它派 agent，上游合入或发版后给协调者发一条消息，侧栏的 workspace 行显示“等待 …”徽标。
插件不自动开工，也不改 agent 的系统提示。

## 它做什么

| 能力 | 做法 |
| --- | --- |
| 登记 | 给 agent 挂 6 个工具（见下）。登记时检查票是否存在、是否成环，拒绝时说明原因。 |
| 拦截 | `agent.open.before` 钩子：新建 agent 时（`reason` 为 `create`），票号取 agent 标签 `ticket`，没有就取它所在 workspace 的 `metadata.ticket`，都没有就放行。该票有未放行的依赖时拒绝，错误里写明在等哪些票与条件。 |
| 通知 | daemon 里每 60 秒查一次上游 PR 与版本；放行时给协调者发一条消息（优先走 SDK，重载后到第一个钩子之前没有 SDK，用 `paseo send` 兜底），同一变化只发一次，并调用 `server.notifications.send`。 |
| 可见 | 带 `metadata.ticket` 的 workspace，票在等待时，侧栏行显示“Waiting: KIT-1 (release)”。 |
| 持久 | 图存在 `$PASEO_HOME/plugin-data/owner-dependencies/graph.json`，原子写；重载插件、重启 daemon 后票、依赖和已通知状态都在。 |

## 拦截的边界

- 只拦派 agent：MCP `create_agent` 和 `paseo run` 都经过钩子，被拒时调用方看到 `Plugin owner-dependencies agent.open.before failed: APP-1 is not released: waiting for KIT-1 (needs release, now none), ...`。
- 建 workspace 不拦。Paseo 0.21.1 的本机 MCP `create_workspace` 不经插件的 `workspace.create.before`，CLI `paseo workspace create` 又没有传 `metadata` 的选项，所以插件不注册该钩子，也不按标题判断。
- resume、refresh、import 一律放行，已有 agent 不受影响。
- 不带票号的 agent 和 workspace 不受影响；票号没登记也放行。
- 读 workspace 的 `metadata` 失败时放行并记日志，避免一次故障挡住所有新 agent。
- 同一票号在多个批次里登记时，任一批次在等就拒绝；用标签 `batch=<批次名>` 可限定到一个批次。

## 工具

工具随 agent 打开时挂上，只有该 agent 自己看到（需要 daemon 开着 Paseo 工具，即 `daemon.tools.enabled`，旧配置里是 `daemon.mcp.injectIntoAgents`，插件工具跟随这个开关）。

| 工具 | 用途 |
| --- | --- |
| `deps_register` | 登记或更新一张票：批次、票号、仓库、PR 地址、发版来源。调用的 agent 成为该批次的协调者。 |
| `deps_add` | 声明 `ticket` 等 `on`，条件为 `interface`、`merge` 或 `release`。缺票或成环时拒绝。 |
| `deps_remove` | 删依赖；不给 `on` 时删票，仍有人等它时拒绝。 |
| `deps_mark` | 手动把票置为 `none`、`interface`、`merge` 或 `release`。接口条件靠它放行；手动标记不发消息，结果里列出已无阻塞的票。 |
| `deps_status` | 列出每票的级别、在等谁、被谁等、最近一次检查结果与错误。 |
| `deps_check` | 立刻检查一轮，不等下个周期。 |

级别有序：`none` < `interface` < `merge` < `release`，上游达到或超过条件的级别就算放行。
自动检查只升不降。

要让拦截生效，派 agent 时带标签 `ticket=<票号>`（可再带 `batch=<批次名>`），或在建 workspace 时带 `metadata.ticket`。

## 来源

| 来源 | 登记参数 | 检查方式 |
| --- | --- | --- |
| GitHub PR | `pr`：`https://github.com/<owner>/<repo>/pull/<n>` | daemon 环境里的 `gh pr view`，合入即 `merge`。 |
| Azure DevOps PR | `pr`：`https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>` | 用 daemon 环境的 `AZURE_DEVOPS_PAT` 经 `http://127.0.0.1:7890` 代理读 REST，PAT 经临时头文件传给 curl，不进 argv 和日志；`completed` 即 `merge`。代理可用环境变量 `OWNER_DEPS_ADO_PROXY` 改。 |
| git 标签 | `release: { type: "git-tag", remote, tag }` | `git ls-remote --tags`，标签存在即 `release`。 |
| npm 版本 | `release: { type: "npm", package, version, registry? }` | `npm view <包>@<版本> version`，版本需写死，不接受范围。 |
| 其他 | 无 | 用 `deps_mark` 手动放行。 |

有 PR 的票，PR 合入之前不查发版来源。
PR 被关闭未合入只显示在 `deps_status`，不发消息。
检查失败不改级别，只在 `deps_status` 里留错误。

## 安装和验证

插件以 daemon 权限执行，先审查代码并确认目标 Host 已允许插件。
`home` 指向目标 daemon 的绝对目录；先在隔离 daemon 里试，再决定是否装到主 daemon：

```sh
cd plugins/owner-dependencies && npm ci && npm run typecheck && npm test
paseo plugin install "$PWD" --home "$home" --id owner-dependencies
paseo plugin ls owner-dependencies --home "$home"
paseo plugin logs owner-dependencies --home "$home"
```

`status` 为 `running`，日志里有 `ready; graph at ...`。
App 第一次连到这个 Host 时会问是否允许插件，侧栏徽标在允许之后出现。

## 配置

| 环境变量（daemon 进程） | 默认 | 说明 |
| --- | --- | --- |
| `OWNER_DEPS_POLL_SECONDS` | `60` | 轮询间隔，最小 1。 |
| `OWNER_DEPS_ADO_PROXY` | `http://127.0.0.1:7890` | 读 Azure DevOps 用的代理。 |

没有用 `registerSettings`，不依赖它的持久行为。

## 已知限制

- 投递成功后才记“已通知”：投递成功但写文件失败时可能重复一条，不会丢。
- 协调者 agent 被归档或删除后，消息会每个周期重试并在日志里报错，直到用 `deps_register` 的 `coordinator` 参数换人。
- 轮询只在 daemon 运行时进行；daemon 停着期间的合入和发版，会在下次启动后第一轮发现并通知。

## 停用

```sh
paseo plugin disable owner-dependencies --home "$home"
```

停用后拦截和轮询都停止，`graph.json` 是插件自己的文件，Paseo 不管理，需要时手动删。
