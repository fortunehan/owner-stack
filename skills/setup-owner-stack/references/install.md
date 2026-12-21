# 接入协作平台

在目标仓库调用 `python3 <技能目录>/scripts/setup.py`，下文只写参数。
用户在原客户端安装或切换官方技能、Hook、MCP 和登录凭据，允许两边共存。
`init` 不同步规则、不设默认、不自动开启客户端功能；`status` 不启动任务。

## Paseo

`init paseo --home <绝对目录>` 先核对 daemon 地址、serverId、版本和插件状态。
在目标 Host 手动确认 Profile 和主仓库 Project；没有目录归组需求可不装插件。
插件在 daemon 上无沙箱执行，需先审查源码并确认主机、版本、目标目录和安装权限。
本地可信克隆用 `init paseo --home <目录> --plugin <克隆绝对路径>/plugins/paseo-worktree-project --apply`，保持目录存在。
只装了技能时可改用原生 Git 安装，`sha` 必须是已发布、审查过且包含插件的完整提交：

```sh
paseo plugin install git:lideming0815/owner-stack --ref "$sha" --path plugins/paseo-worktree-project --home "$home" --json
paseo plugin ls owner-worktree-project --home "$home" --json
```

只有 `running` 才表示已加载；若 Host 未启用插件，由用户在 Host 端决定是否开启。
用两棵外部工作树新建 Workspace，确认目录独立且归入原 Project。
0.21.1 的本机 MCP `create_workspace` 目录入口不经过钩子，改走 CLI 或显式传主项目 ID。
停用用 `paseo plugin disable owner-worktree-project --home "$home"`，确认后可用 `plugin remove` 移除配置，不清理历史项目。

## Rex

`init rex` 展示 [rex-pack 账本版](https://github.com/lideming0815/rex-pack-ledger)、完整提交、预期源码树和目标路径，需先有已连接的 Rex、Node 26 以上、npm、Git 和 jq。
可以只为这一条命令在 `PATH` 前加 Node 26 的 bin 目录，不改系统默认 Node。
确认后 `init rex --apply` 从账本版克隆固定提交，在临时副本核对源码树后才构建。
构建后调用 `install-cli` 固定 Node，安装到 `~/.local/bin/rex-pack` 并把配套技能链接到 `~/.agents/skills/rex-pack`。
不改 shell 配置、全局默认 Playbook 或现有安装；已有安装先检查命令实际指向和 `rex-pack --help` 是否支持 `workers --configured`。
旧版本不认识角色字段时先升级，不要写入不兼容的配置。
升级沿用同一条命令：启动器和技能链接都指向本脚本装的旧版本目录时，`init rex` 预览会写明“升级”，`--apply` 构建新目录后原地更新启动器并改指技能链接，旧目录保留。
其他来源的 rex-pack 不接管，仍按上一条手动处理；回退到旧版时把启动器和技能链接指回保留的旧目录。
回滚只移除确认属于本次的启动器、技能链接和预览列出的版本目录，保留任务、报告和用户配置。

想让子会话按工作树分到后台 tab、主窗格不变窄，升级后运行 `rex-pack config set layout.checkoutTabs true`。
这一项默认关闭；退回不认识它的旧版前先运行 `rex-pack config unset layout.checkoutTabs`，否则旧版会拒绝整份配置，所有命令都报错。

在 Rex 终端运行 `rex-pack view --once` 可以核对当前会话的子会话和工作区。
需要快捷键时，按[会话面板说明](https://github.com/lideming0815/owner-stack/blob/main/plugins/rex-session-panel/README.md)在 Rex 配置中加载插件，按 `⇧⌘J` 打开，按 `q` 关闭。
`init rex` 不改 Rex 的按键配置。
卸载快捷键时移除对应的 `dofile` 行，运行 `rex config check && rex config reload`。
回退旧版前先结束使用新版的任务并保留日志，旧版可能无法读取新版写入的提示和答复字段。

个人角色不进仓库，切换平台不改写任一端的配置。
从 Paseo Profile 迁移时，用 `rex-pack config set <id>.use <内置 worker>` 定义人选，保存在 `~/.config/rex-pack/config.json`。
用小写英文别名作派单 ID，把展示名、选人备注、模型和推理强度分别写入同一条目的 `.name`、`.notes`、`.model` 和 `.effort`。
迁移旧 Playbook 时先核对别名和用户改动，只搬选人备注，保留独立的编排规则。
不要照搬 `modeId`：rex-pack 默认 `auto` 不等于全权限，`ask` 也并非所有 worker 都支持。
只有用户明确授权的可信任务才用 `full-access`，它允许执行者读写工作区外的个人文件、其他任务状态和访问网络。
单次在本地 `launch` 或 `run` 传 `--approvals full-access`；长期使用时对实际派单的别名运行 `rex-pack config set <别名>.approvals full-access`，用 `rex-pack config unset <别名>.approvals` 恢复继承。
支持 Codex、Claude、agy 和原本就不询问的 Pi；其他 worker 明确报错。
MCP 可沿用本地设置，不能直接开启该选项；目录、Hook 信任、登录和组织策略仍独立生效。
用 `rex-pack workers --configured --check` 核对各角色和登录，空列表表示尚未配置人选。
日常派单不依赖 Playbook；只在用户指定特殊协作编排时按配套技能处理。
