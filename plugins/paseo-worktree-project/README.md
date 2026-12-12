# 外部工作树归组

适用于 Paseo 0.21.1 及兼容版本的 daemon，无运行时 npm 依赖。
服务端钩子 `workspace.create.before` 只补未指定 Project 的外部工作树目录，保留路径、标题和元数据。
它按 Git 主检出的真实路径在当前 daemon 的项目列表里找唯一匹配，不按显示名或 remote 猜测。
缺失或重复时创建失败，先登记主检出或显式传 `--project`；不改历史 Project，不限制 Workspace 数量。

## 安装和验证

插件以 daemon 权限执行，先审查代码并确认目标 Host 已允许插件。
在 daemon 所在主机的可信克隆根目录执行，`home` 指向目标 daemon 的绝对目录：

```sh
paseo daemon status --home "$home" --json
paseo plugin install "$PWD/plugins/paseo-worktree-project" --home "$home" --json
paseo plugin ls owner-worktree-project --home "$home" --json
```

保留安装目录，确认 `status` 为 `running`。
在隔离 daemon 登记主检出，准备两棵未建过 Workspace 的关联工作树，在外部终端执行：

```sh
paseo project ls --home "$home" --json
paseo workspace create --isolation local --path "$first" --title first --home "$home" --json
paseo run --cwd "$second" --provider "$provider" --model "$model" --home "$home" --json 'Reply OK only, no tools.'
paseo workspace ls --home "$home" --json
paseo project ls --home "$home" --json
```

第二条创建路径会调用已授权的模型。
核对 Workspace ID 不同、工作目录和标题正确、两个 Workspace 的 Project ID 均为原 ID，项目数不变。
CLI 如只展示项目名，按 ID 在 daemon 的工作区记录中只读核对，不能只比较显示名。
确认没有在途任务且允许清理后，分别 `paseo workspace archive <id> --home "$home"`，重查项目数。
Paseo 0.21.1 本机 MCP `create_workspace` 的目录路径绕过该钩子，需显式指定主项目或使用 CLI。

## 停用

```sh
paseo plugin disable owner-worktree-project --home "$home"
paseo plugin ls owner-worktree-project --home "$home" --json
```

`disabled` 后新建恢复原行为，已有 Workspace 归属不变。
需要彻底移除配置时运行 `paseo plugin remove owner-worktree-project --home "$home"`。
