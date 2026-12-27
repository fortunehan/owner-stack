# Paseo

先按 `paseo` 技能核实目标 Host、主仓库 Project 和已存在的 Workspace。
记录 serverId、projectId、workspaceId、agentId；命令始终使用同一 daemon，本机非默认目录显式设置 `PASEO_HOME`。
每次派单前重新 `list_profiles`，按[模型选择规则](model-selection.md)和 notes 选人、校验并记录派单。将选定的 Profile 展开为 `create_agent` 参数并带 `labels: { ticket: <票号> }`。
没有 MCP 时用 `paseo run --workspace <id> --label ticket=<票号> --provider <提供方> --model <模型> --no-wait --json <任务>`；CLI 可连接不代表能读 Profile，缺选人依据时请负责人定。

获准建树时用 `create_workspace` 的 `isolation: worktree`、`mode: branch-off`，`baseBranch` 指向已核实的基线。
外部工作树优先走 `paseo workspace create --isolation local --path <目录>`，确认插件正在该 Host 运行，否则显式传 `--project <主项目ID>`。
0.21.1 的本机 MCP `create_workspace` 目录路径绕过插件，必须显式指定主项目或改用 CLI。
执行者用 `create_agent` 的 `workspaceId` 建在本票工作树的 Workspace 里，作为你的子代理挂着，完成、报错和提问都会通知你；同票的评审和验收会话也开在这个 Workspace，不另建 Workspace。
返工和 PR 评审意见用 `send_agent_prompt` 发回原执行者；原会话已归档或不可用时，才在同一 Workspace 另起执行者。

所有者自己就在 Paseo 里运行时，派完结束回合等通知，不轮询：完成、报错、提问和要权限都会通知，后台还没做完时通知里会写明，做完再通知一次。
例外是 Codex 执行者自带的子代理，Paseo 看不见它还在跑。
不在 Paseo 里时，后台运行 `python3 <技能目录>/scripts/wait_agents.py <完整ID>…`，`--once` 只取一次快照；不用 `paseo wait`，它会在后台还没做完时提前返回。
它读 `paseo ls --json` 的 `status`、`waitingOn` 和可选的 `backgroundWork.count`，以及 `paseo permit ls --json` 的 `agentId`、`id`、`name`；Paseo 升级后先核对这些字段。
出现 `ASK` 或 `PERMIT` 时读 `paseo logs <id> --json` 和 `paseo permit ls --json`，区分问题和权限，按授权答复后核对是否生效。
提问可在运行中出现，答复后条目也可能滞留；按请求 ID 对账，不能看到过就忽略，也不要重复答复。
不论从通知还是 `ASK` 得知，执行者的问题（`AskUserQuestion`、`request_user_input`）只在答案落在任务书和本批授权内时，用 `respond_to_permission` 的 `allow` 带上答案答复。
超出授权的，以及由负责人直接发进执行者会话的消息引出的（`paseo logs` 里最近的 `user_message` 不是你发的），不答复也不 `deny`：`deny` 会关掉负责人面前的问题卡，附言只回到执行者；请求留着，在你的会话里告诉负责人哪个执行者在等什么问题，每个请求只提醒一次。
`ERR`、非零退出或未知状态先核实；连续四次空闲只报 `IDLE`，不认作完成。
用本轮日志中的最终答复作唯一收据；保存后才向原人 `paseo send`，独立评审和验收另开会话。
只归档获准的 Workspace，托管工作树可能被删除，外部树可能保留；不顺手归档主控或删除分支。
