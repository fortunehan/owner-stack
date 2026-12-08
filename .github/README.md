# owner-stack

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/overview-dark.svg">
    <img src="assets/overview-light.svg" width="100%" alt="pstack 里有指挥和手艺两层。owner-stack 不取指挥，换成 paseo-owner 加 Paseo 的 Agent profile；手艺原样保留，每周经 PR 跟上游；另加一份共用约定。技能和约定一起装进 Claude Code、Codex、Pi、Gemini CLI、Antigravity 等 agent。">
  </picture>
</p>

[pstack](https://github.com/backnotprop/pstack) 里有两层东西：一个 agent 怎么把一件事做好的**手艺**，和谁来做、按什么步骤走、用哪个模型的**指挥**。
本仓库留下手艺，把指挥换成 `paseo-owner` 加 [Paseo](https://paseo.sh) 的 Agent profile，并继续跟着上游升级。
适用于 Claude Code、Codex、Pi、Gemini CLI、Antigravity 等支持 [Agent Skills](https://agentskills.io) 的工具。

## 里面有什么

| 技能 | 作用 | 触发 |
| --- | --- | --- |
| [`paseo-owner`](../skills/paseo-owner/SKILL.md) | 仓库所有者：在 [Paseo](https://paseo.sh) 里由一个会话负责一个需求，从澄清、实现、他厂评审推进到 PR；多项需求时走任务书、切票、派单、返工、批末验收与复盘的批次流程。负责人会话的 profile 模板在 [profile.md](../skills/paseo-owner/profile.md) | 会话里出现要改仓库文件的需求，或说“作为仓库所有者推进” |
| pstack 的手艺技能 | `how`、`why`、`blast-radius`、`no-prose`、24 条 `principle-*` 等，原样取自上游，各自的 `SKILL.md` 开头写了用途 | 输入 `/<技能名>`；原则另由 `paseo-owner` 在成形、派单、读回报时[点名](../skills/paseo-owner/principles.md) |

pstack 的指挥部分（`poteto-mode`、`setup-pstack`、`arena`、`swarm`、`interrogate` 等）不在这里，清单和理由见 [UPSTREAM.md](UPSTREAM.md#不取的上游内容)。

自有技能用中文写成。
`paseo-owner` 需要装好 Paseo 并配好 Agent profile，至少一个用于实现、一个另一家厂商的用于评审；其余技能不依赖 Paseo。

## 安装

技能都在 `skills/` 下，用 [skills 命令行](https://skills.sh)安装：

```bash
npx skills add fortunehan/owner-stack     # 在列表里选技能和 agent
npx skills update                         # 以后更新
```

其他能从 GitHub 仓库安装 Agent Skills 的工具同样可用。

### 协作约定

协作约定是执行者一侧的默认做法：授权范围内自己定、越界才停下，交付时给出可核对的证据。
它在 [`paseo-owner/conventions.md`](../skills/paseo-owner/conventions.md)，只给执行者看：`paseo-owner` 的实现单要求执行者动手前读它。
它不写进任何 agent 的全局规则文件，所以不影响你在 Paseo 之外的会话。
以前用 `setup-owner-stack` 装过约定的：标记段里除了共用约定，还有 `~/.agents/rules/personal.md` 的内容。
先把仍要的个人规则移到各家规则文件的标记段以外，再删掉 `SHARED_RULES_START` 到 `SHARED_RULES_END` 两行标记之间的整段（含两行标记）。

## 本地开发

改技能的人用克隆加软链：仓库里的全部技能链进本机装了的每一家 agent，克隆里是什么，各家读到的就是什么。

```bash
git clone https://github.com/fortunehan/owner-stack
cd owner-stack
python3 .github/scripts/stack.py link          # 全部技能软链进各家的技能目录
python3 .github/scripts/stack.py update        # 以后更新：拉取、补链新技能、清掉失效的软链
```

- 这台机器上不再用安装工具装本仓库的技能：`link` 发现某个技能已由安装工具管理时会拒绝，并提示先在那里卸载。
- 克隆当前检出的分支就是各家 agent 读到的版本，所以克隆留在 `main`，改动在单独的工作树里做：`git worktree add ../owner-stack-dev -b <分支>`。
- `python3 .github/scripts/stack.py status` 看软链现状，`unlink` 撤销，`link claude codex` 只链指定的几家。
- 提交前运行 `python3 .github/scripts/stack.py check`。

## 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，后者是 `cursor/plugins/pstack` 的独立镜像，作者 Lauren Tan（poteto），MIT 许可。
上游的内容在这里要么原样留着，要么整个不取，不做局部修改；上游的更新每周自动开成一个 PR，看过合入后才进 `main`。
边界、不取的清单、分支和升级步骤见 [UPSTREAM.md](UPSTREAM.md)。

自有内容同样以 MIT 许可发布。
