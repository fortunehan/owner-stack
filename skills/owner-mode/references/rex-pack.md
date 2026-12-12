# Rex 与 rex-pack

用 `rex-pack workers --check` 核实登录，用 `rex-pack playbooks` 核对当前仓库可用的角色、覆盖和错误。
遵守用户明示的 Playbook 和角色选择，不把 `owner-stack` 当全局默认；缺人或职责冲突先处理，不自选替代模型。
按配套技能读取生效的 Playbook 正文，按职责选人；角色有覆盖时才补上对应的 `-m`、`-e` 或 `--speed`。
共享后台不能从 `REX_BLOCK`、`rex whoami` 或焦点猜目标，核实 session 和父 block，无法核实就问。

```sh
rex-pack launch --session "$session" --block "$parent" -d "$ticket_dir" -w "$worker" -t "$brief"
rex-pack wait "$job" --timeout 10m
rex-pack status "$job"
rex-pack result "$job" --keep
```

默认在所有者已核实的工作区共享目录，执行者不碰 Git，所有者按授权提交。
只在允许自动建分支、建树和执行者提交时才加 `--worktree`，它从当前提交出发并附加提交要求，不带未提交内容。
只读评审和验收在实际候选目录另起 job，不加该参数。
除非用户明确指定，本批沿用 worker 的审批设置，不传 `--approvals`，不另设所有者逐条审批。
任务书仍限定本票可做的事；不得为了通行自动加 `--trust`、`--trust-hooks` 或放宽权限。

记下 job ID、`worker_session`、`worker_parent`、`block_id`、`workdir`、`job_dir` 和轮次；显式定位的 job 不能指望 `recover` 代领。
`blocked`、`error`、提问、超时和缺报告都需查原 job；按配套技能处理权限或提问，等待中断仍用原 ID。
仅用原生 `result.md` 作回报，核实本轮已结束且报告对应本轮，在 `send` 前保存快照，不能拿上一轮文件结单。
返工用 `rex-pack send "$job" "$brief"`；需恢复时先核对原状态再决定是否 `resume`。
按授权 `cleanup <job>` 只处理指定任务；`wt cleanup` 可能连分支一起删除，没有两项授权就不用。
