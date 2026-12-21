# owner-stack

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/overview-dark.svg">
    <img src="assets/overview-light.svg" width="100%" alt="pstack 里有指挥和手艺两层。owner-stack 不取指挥，换成 owner-mode 加 Paseo 或 rex-pack；手艺原样保留，每周经 PR 跟上游；另加一份共用约定。技能和约定一起装进 Claude Code、Codex、Pi、Gemini CLI、Antigravity 等 agent。">
  </picture>
</p>

[pstack](https://github.com/backnotprop/pstack) 里有两层东西：一个 agent 怎么把一件事做好的**手艺**，和谁来做、按什么步骤走、用哪个模型的**指挥**。
本仓库留下手艺，把指挥换成 `owner-mode` 加 [Paseo](https://paseo.sh) 或 [rex-pack 账本版](https://github.com/lideming0815/rex-pack-ledger)，并继续跟着上游升级。
适用于 Claude Code、Codex、Pi、Gemini CLI、Antigravity 等支持 [Agent Skills](https://agentskills.io) 的工具。

## 里面有什么

| 技能 | 作用 | 触发 |
| --- | --- | --- |
| [`owner-mode`](../skills/owner-mode/SKILL.md) | 仓库所有者：确认一批任务的目标与授权，组织实现和独立评审，按实际结果验收与交接 | 说“作为仓库所有者推进” |
| [`setup-owner-stack`](../skills/setup-owner-stack/SKILL.md) | 设置协作平台或把[共用工程约定](../skills/setup-owner-stack/core.md)装进各家 agent 的全局规则文件 | 输入 `/setup-owner-stack` |
| [`report`](../skills/report/SKILL.md) | 把 Markdown 调研报告渲染成单文件 HTML：目录、中文锚点、嵌套列表、内嵌本地图片；取自 [Report-Skill](https://github.com/TheoRata/Report-Skill)，改动见 [SOURCE.md](../skills/report/SOURCE.md) | 输入 `/report`；`owner-mode` 写调研报告时按[手艺技能索引](../skills/owner-mode/references/craft.md)读它 |
| pstack 的手艺技能 | `how`、`why`、`blast-radius`、`no-prose`、24 条 `principle-*` 等，原样取自上游，各自的 `SKILL.md` 开头写了用途 | 输入 `/<技能名>`；`owner-mode` 遇到具体难题时按需查[原则索引](../skills/owner-mode/references/principles.md)，写文字、查回归、读数字等时机按需查[手艺技能索引](../skills/owner-mode/references/craft.md) |

pstack 的指挥部分（`poteto-mode`、`setup-pstack`、`arena`、`swarm`、`interrogate` 等）不在这里，清单和理由见 [UPSTREAM.md](UPSTREAM.md#不取的上游内容)。
负责人、所有者、派单、轮次、收据这些协作用词的含义见[术语表](../GLOSSARY.md)。

自有技能用中文写成。
`owner-mode` 的派单只需准备一边：Paseo 用 Agent Profile，Rex 用 rex-pack worker 和可选的 Playbook。
独立评审另开上下文，按风险和授权选择模型。

## 安装

技能都在 `skills/` 下，用 [skills 命令行](https://skills.sh)安装：

```bash
npx skills add fortunehan/owner-stack     # 在列表里选技能和 agent
npx skills update                         # 以后更新
```

其他能从 GitHub 仓库安装 Agent Skills 的工具同样可用。

### 首装与切换

选择 `owner-mode` 和 `setup-owner-stack`，两端官方技能可以共存，由用户在客户端管理。
原先用安装工具装了 `paseo-owner` 的，先核实新技能可用，再用原工具移除旧技能；开发软链更新后重跑 `stack.py link`。
旧 `.paseo-owner/` 批次留在原处，续批仍核对原 Paseo 任务。

```text
/setup-owner-stack status
/setup-owner-stack init rex
/setup-owner-stack use rex
/setup-owner-stack use paseo
/owner-mode 这批用 Rex，作为仓库所有者推进 #123
/setup-owner-stack reset
```

`init` 先预览，确认后才安装；`use` 和 `reset` 只设置或清除所有工程共用的默认平台，不同步规则、不启停插件、不迁移在途任务。
旧的仓库级 `ownerStack.platform` 不再生效，也不会被删除。
续批看原绑定，新批按本批明示、全局默认、唯一可信宿主的顺序选择，不明确时先问。
详见[安装与撤销](../skills/setup-owner-stack/references/install.md)。
在 Rex 里启用[会话面板快捷键](../plugins/rex-session-panel/README.md)后，按 `⇧⌘J` 就能查看各工作区的子会话、报告和 CI。
Paseo 另有可选的[工作树归组插件](../plugins/paseo-worktree-project/README.md)和[跨仓库依赖插件](../plugins/owner-dependencies/README.md)。

### 装共用约定

共用约定是执行者一侧的默认做法，共十条：授权范围内自己定、越界才停下，交付时给出可核对的证据。
派单仍须独立写明本票的授权边界和验收要求。
它是可选的，装之前先读一遍[正文](../skills/setup-owner-stack/core.md)。

装好 `setup-owner-stack` 技能后，在任意一家 agent 里输入：

```
/setup-owner-stack
```

它先备份，再把约定写进各家全局规则文件开头的一个标记段里，文件里原有的内容不动。
以后 `setup-owner-stack` 技能有更新时，更新后再输入一次。

个人的习惯想让各家 agent 都遵守的，写在 `~/.agents/rules/personal.md`，它会接在共用约定之后一起写入。
协作约定只放在执行者 profile 里时，输入 `/setup-owner-stack personal`，标记段里只写个人约定。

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
- 提交前运行 `python3 .github/scripts/stack.py check` 和 `python3 .github/scripts/test_sync.py`。
- 平台与插件回归运行 `python3 .github/scripts/test_owner.py` 和 `node --test .github/scripts/test_worktree.mjs`（Node 24 以上）。
- 协作约定写在本机 Paseo 执行者 profile 的 `systemPrompt` 里（`~/.paseo/config.json`），不同步进全局规则文件；全局规则文件只用 `/setup-owner-stack personal` 写个人约定。

## 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，后者是 `cursor/plugins/pstack` 的独立镜像，作者 Lauren Tan（poteto），MIT 许可。
上游的内容在这里要么原样留着，要么整个不取，不做局部修改；上游的更新每周自动开成一个 PR，看过合入后才进 `main`。
边界、不取的清单、分支和升级步骤见 [UPSTREAM.md](UPSTREAM.md)。

自有内容同样以 MIT 许可发布。
