# Rex 与 rex-pack

开批时运行一次 `rex-pack workers --configured`，按用户指定的人选或 `name` 和 `notes` 选人，取 `id` 作为下方的 `worker`。
安装和登录不用预检：派不出去时 `launch` 会直接说原因；Pi 的登录问题要到它窗格里看，它原生也不询问权限。
缺人、职责冲突或版本不支持时先处理，不自选替代模型。
备注只给所有者选人，不是授权，也不自动传给执行者；把本票职责和限制写进派单。
日常派单不需要 Playbook。
仅当用户点名特殊编排时，按配套技能用 `rex-pack playbooks` 核对生效范围、错误和正文，按需传入覆盖的 `-m`、`-e` 或 `--speed`。
共享后台不能从 `REX_BLOCK`、`rex whoami` 或焦点猜目标，核实 session 和父 block，无法核实就问。

```sh
rex-pack launch --session "$session" --block "$parent" -d "$ticket_dir" -w "$worker" -f "$brief"
rex-pack wait "$job" --timeout 10m
rex-pack status "$job"
rex-pack result "$job" --keep
```

用 `rex-pack view --session "$session" --once` 按工作区查看子会话、报告和 CI 概况。
在 Rex 里启用会话面板快捷键后，按 `⇧⌘J` 也能查看。
仍用 `wait` 和 `status` 核实任务状态。

默认在所有者已开好并核实的本票工作树里运行，执行者按派单的授权提交、推送和开 PR，所有者不在其中写入。
只在允许自动建分支和建树时才加 `--worktree`，它从当前提交出发并附加提交要求，不带未提交内容。
只读评审和验收在实际候选目录另起 job，不加该参数。
除非用户明确指定，本批沿用 worker 的审批设置，不传 `--approvals`，不另设所有者逐条审批。
任务书仍限定本票可做的事；不得为了通行自动加 `--trust`、`--trust-hooks` 或放宽权限。

`$brief` 是批次目录里的派单文件，`batch.py show` 和面板据此认出任务，job ID 不用抄；细节用 `rex-pack status "$job"` 和 `rex-pack log --job "$job"` 查。
显式定位的 job 不能指望 `recover` 代领。
`blocked`、`error`、超时和缺报告都需查原 job，等待中断仍用原 ID。
执行者用自带的提问工具提问时，`wait` 返回 `blocked` 并列出问题；答案在任务书和本批授权内就用 `rex-pack answer "$job" "$request" --seq "$seq" "$text"` 答复，超出的转负责人。
权限审批和保密答案只能由人在窗格里确认；Pi 的提问也在窗格里答。
回报只用原生报告，在 `send` 前按[收据说明](receipts.md)收下，脚本会核对轮次、列出改动，再收起能重开的窗格。
返工用 `rex-pack send "$job" "$(cat "$rework")"`，窗格收起了也一样；需恢复时先核对原状态再决定是否 `resume`。
按授权 `cleanup <job>` 只处理指定任务；`wt cleanup` 可能连分支一起删除，没有两项授权就不用。
