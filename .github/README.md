# owner-stack

一套给编码 agent 用的技能和工程约定：[pstack](https://github.com/backnotprop/pstack) 的全部技能原样保留，加上两个自有技能。
适用于 Claude Code、Codex、Pi、Gemini CLI、Antigravity 等支持 [Agent Skills](https://agentskills.io) 的工具。

## 里面有什么

| 技能 | 作用 | 触发 |
| --- | --- | --- |
| [`paseo-owner`](../skills/paseo-owner/SKILL.md) | 仓库所有者：在 [Paseo](https://paseo.sh) 里把一批任务从成形推进到合入，含任务书、切票、按 Agent profile 派实现与评审、返工、批末验收与复盘 | 说“作为仓库所有者推进” |
| [`setup-owner-stack`](../skills/setup-owner-stack/SKILL.md) | 把[共用工程约定](../skills/setup-owner-stack/core.md)装进各家 agent 的全局规则文件 | 输入 `/setup-owner-stack` |
| pstack 的技能 | `how`、`why`、`blast-radius`、`poteto-mode`、24 条 `principle-*` 等，说明见[上游 README](../README.md) | 输入 `/<技能名>` |

自有技能用中文写成。
`paseo-owner` 需要装好 Paseo 并配好 Agent profile，至少一个用于实现、一个另一家厂商的用于评审；其余技能不依赖 Paseo。

## 安装

技能都在 `skills/` 下，用 [skills 命令行](https://skills.sh)安装：

```bash
npx skills add lideming0815/owner-stack   # 在列表里选技能和 agent
npx skills update                         # 以后更新
```

其他能从 GitHub 仓库安装 Agent Skills 的工具同样可用。

### 装共用约定

共用约定是一份在任何仓库都成立的工作方式和证据标准，例如修 bug 先复现、行为不变的改动先录基线。
它是可选的，带有明确的主张，装之前先读一遍[正文](../skills/setup-owner-stack/core.md)。

装好 `setup-owner-stack` 技能后，在任意一家 agent 里输入：

```
/setup-owner-stack
```

它先备份，再把约定写进各家全局规则文件开头的一个标记段里，文件里原有的内容不动。
以后 `setup-owner-stack` 技能有更新时，更新后再输入一次。

## 本地开发

改技能的人用克隆加软链，改完立刻在真实会话里生效：

```bash
git clone https://github.com/lideming0815/owner-stack
cd owner-stack
python3 .github/scripts/stack.py link          # 自有技能软链进 ~/.claude/skills
python3 .github/scripts/stack.py link codex pi # 需要时链到其他 agent
python3 skills/setup-owner-stack/sync.py       # 把共用约定同步到各家规则文件
```

- 上游的技能照常用安装工具从本仓库安装。
- 自有技能在开发机上不经安装工具安装：`link` 发现目标已由安装工具管理时会拒绝，并提示先卸载。
- `python3 .github/scripts/stack.py status` 看软链现状，`unlink` 撤销。
- 提交前运行 `python3 .github/scripts/stack.py check` 和 `python3 .github/scripts/test_sync.py`。

## 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，后者是 `cursor/plugins/pstack` 的独立镜像，作者 Lauren Tan（poteto），MIT 许可。
上游的文件在这里一个字不改；上游的更新每周自动开成一个 PR，看过合入后才进 `main`。
边界、分支和升级步骤见 [UPSTREAM.md](UPSTREAM.md)。

自有内容同样以 MIT 许可发布。
