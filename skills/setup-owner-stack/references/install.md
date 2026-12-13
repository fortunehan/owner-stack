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

`init rex` 展示 [rex-pack fork](https://github.com/lideming0815/rex-pack)、完整提交、预期源码树和目标路径，需先有已连接的 Rex、Node 26 以上、npm、Git 和 jq。
可以只为这一条命令在 `PATH` 前加 Node 26 的 bin 目录，不改系统默认 Node。
确认后 `init rex --apply` 优先从已初始化的 `plugins/rex-pack` 子模块克隆固定提交，否则从 fork 克隆。
在临时副本核对源码树，不带入子模块工作区改动。
构建后调用 `install-cli` 固定 Node，安装到 `~/.local/bin/rex-pack` 并把配套技能链接到 `~/.agents/skills/rex-pack`。
不改 shell 配置、全局默认 Playbook 或现有安装；已有安装用 `rex-pack workers --check` 和 `rex-pack playbooks` 核验，检查命令实际指向和角色登录。
回滚只移除确认属于本次的启动器、技能链接和预览列出的版本目录，保留任务、报告和用户配置。

个人角色不进仓库，切换平台不改写任一端的配置。
从 Paseo Profile 迁移时，用 `rex-pack config set <别名>.use <内置 worker>` 定义人选，按需设置 `.model` 和 `.effort`，保存在 `~/.config/rex-pack/config.json`。
不要照搬 `modeId`：rex-pack 默认 `auto` 不等于全权限，`ask` 也并非所有 worker 都支持。
只有用户明确授权的可信任务才用 `full-access`，它允许执行者读写工作区外的个人文件、其他任务状态和访问网络。
单次在本地 `launch` 或 `run` 传 `--approvals full-access`；长期使用时对实际派单的别名运行 `rex-pack config set <别名>.approvals full-access`，用 `rex-pack config unset <别名>.approvals` 恢复继承。
支持 Codex、Claude、agy 和原本就不询问的 Pi；其他 worker 明确报错。
MCP 可沿用本地设置，不能直接开启该选项；目录、Hook 信任、登录和组织策略仍独立生效。
需要固定分工时，按配套技能在 `rex-pack playbooks` 返回的 `dir` 中新建 `owner-stack.md`，先核对同名项与项目覆盖。
用 `roles` 绑定人选，把 Profile 的选人备注写在正文给所有者读；要交给执行者的要求另写进派单。
以下为示例，替换成已确认的 worker，模型沿用用户设置：

```markdown
---
description: Owner Stack 分工
roles:
  implement: { worker: claude }
  review: { worker: codex }
---
实现与独立评审使用不同会话。
```

重新运行 `rex-pack playbooks` 核对 `here`、`wins`、`errors` 和实际路径，派单时明确点名 `owner-stack`，不覆盖 `default`。
移除前核实作用域和文件归属，使用配套技能的 `playbook remove`。
