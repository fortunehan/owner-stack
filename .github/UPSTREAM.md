# 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，它是 `cursor/plugins/pstack` 的独立镜像。

## 边界

pstack 里有两层东西：一个 agent 怎么把一件事做好的手艺，和谁来做、按什么步骤走、用哪个模型的指挥。
本仓库留下手艺，把指挥换成 `paseo-owner` 加 Paseo 的 Agent profile。

- 自有内容只在两个路径里：`skills/paseo-owner/`、`.github/`。
- 上游内容要么原样留着，要么列进下面的“不取的上游内容”整个删掉，不做局部修改。
- 仓库里有什么，安装的人就装到什么：不想要的上游技能在这里删，不靠安装工具逐个关。

`python3 .github/scripts/stack.py check` 守住这三条，每个 PR 都跑。
留下的上游技能里有几句话指向已不取的技能，检查会把它们列出来；这些句子不改，读到时跳过。

## 不取的上游内容

判断标准：它替 agent 决定了谁来做、按什么步骤推进或用哪个模型，就和 `paseo-owner` 占同一个位置。
这些内容仍在 `pstack` 分支上，下面的对照表和每周的报告照常能读到它们。

| 上游路径 | 为什么不取 |
| --- | --- |
| `skills/poteto-mode/` | 指挥本身：按任务类型选步骤表、起子代理、定模型 |
| `skills/setup-pstack/` | 按角色配模型；这里由 Paseo 的 Agent profile 定 |
| `skills/arena/` | 多模型并行出方案再合并，依赖上面的模型配置 |
| `skills/swarm/` | 把工作切片派给一组 agent，与派单重叠 |
| `skills/interrogate/` | 多模型评审，与评审单重叠 |
| `skills/figure-it-out/` | 设计一次大改动的整轮推进，与成形重叠 |
| `skills/automate-me/` | 生成另一个个人指挥 |
| `skills/poteto-help/` | 以 `poteto-mode` 为中心的导览 |
| `agents/poteto-agent.md` | `poteto-mode` 的子代理定义 |
| `automations/` | Cursor Automations 驱动的另一套推进流程 |
| `docs/guide/` | `poteto-mode` 的教程 |
| `README.md` | 上游的首页，讲的是上面这些；本仓库的首页是 `.github/README.md` |

新增一行时，同一个提交里把那个路径删掉。

## 分支

- `main`：留下的上游内容加自有内容，安装从这里取。
- `pstack`：始终等于上游的 `main`，只快进，不在上面提交。
- `upstream-sync`：由 `upstream` 工作流维护，是 `main` 合入上游最新提交后的结果，用来开 PR。

## 上游更新怎么进来

1. `upstream` 工作流每周一把上游的 `main` 推到 `pstack` 分支；有新内容时在 `upstream-sync` 分支上运行 `stack.py merge`，开一个合入 `main` 的 PR。
   也可以在 Actions 页面手动触发。
2. `stack.py merge` 合入上游提交时，“不取的上游内容”里的路径一律保持删除，包括上游在这些目录里新增的文件。
   表外的冲突它不处理：工作流报错，由人在本地解决。
3. PR 正文是 `stack.py report` 的输出和合入后的检查结果：取用过的来源哪些变了、技能与步骤表的增减、触发方式的变化、可执行文件的变化。
4. 逐条回看。
   上游新增的技能默认进来；属于指挥的，在 `upstream-sync` 分支上把它加进“不取的上游内容”并删掉。
   落点要跟着改的，也推到这个分支上。
5. 用“Create a merge commit”合入。
   压缩合并或变基会丢掉与上游的共同祖先，下一次更新会把全部上游内容重新当成改动。
   仓库设置里已只保留合并提交这一种方式。

手动做同样的事：

```bash
git fetch origin && git fetch https://github.com/backnotprop/pstack.git main
git push origin FETCH_HEAD:refs/heads/pstack
git switch -c upstream-sync origin/main
python3 .github/scripts/stack.py report "$(git merge-base origin/main origin/pstack)" origin/pstack
python3 .github/scripts/stack.py merge origin/pstack
git push -u origin upstream-sync && gh pr create --base main --head upstream-sync
```

上游镜像停止同步时，按根目录 `MIRROR.md` 的步骤把 Cursor 的原文同步到 `pstack` 分支，其余流程不变。

## 取用对照表

自有内容里用自己的话写进去的做法，各取自上游哪个文件。
上游改了这些文件时，回看对应的落点。
两张表都由 `stack.py` 读取：标题与第一列的反引号路径保持现在的写法。

| 上游文件 | 我们的落点 | 取了什么 |
| --- | --- | --- |
| `skills/principle-subtract-before-you-add/SKILL.md` | `paseo-owner/SKILL.md` 成形第 3 步 | 删除排在改造之前 |
| `skills/poteto-mode/playbooks/refactoring.md` | `paseo-owner/conventions.md`“行为不变的改动”；`paseo-owner/brief.md` 类型表“行为不变”行；`SKILL.md` 成形第 1、4 步与一张票第 4 步；`charter.md` 验收场景与行为变化；`principles.md`“行为不变”行 | 动结构前先录行为基线、改完用同一份记录比对；这类票点哪几条原则 |
| `skills/principle-explain-the-number/SKILL.md` | `paseo-owner/conventions.md`“报告量出来的数字” | 数字带次数、波动和量法 |
| `skills/poteto-mode/playbooks/bug-fix.md` | `paseo-owner/brief.md` 类型表“修 bug”行 | 派单给出复现原始失败的入口与步骤 |
| `skills/poteto-mode/playbooks/hillclimb.md` | `paseo-owner/brief.md` 类型表“用时或指标”行 | 固定量法、基线值与目标值 |
| `skills/figure-it-out/SKILL.md` | `paseo-owner/SKILL.md` 成形第 1、3 步；`charter.md` 验收场景 | 完成标准写成可判定的前后数字；先有基线；风险最大的未知项排最前 |
| `skills/interrogate/SKILL.md` | `paseo-owner/brief.md` 评审单回复 | 只认跑出来的发现，附命令与输出 |
| `skills/poteto-mode/SKILL.md` | `paseo-owner/principles.md` | 每条原则的适用时机；回复里说明哪条原则改变了哪个决定 |
| `skills/poteto-mode/playbooks/feature.md` | `paseo-owner/principles.md`“写进派单”的“新能力”行与成形的切票行 | 各类票点哪几条原则 |
| `skills/poteto-mode/SKILL.md` | `paseo-owner/SKILL.md`“开场检查”第 1 步与“单任务” | 一个会话负责到底、按需派子代理；第一条消息先复述目标和最小改动；大量阅读交给子代理，主线只留结论；派出的 agent 默认新起，带原派单、后来的指示和上一个的报告，状态搬不走时才续用 |

从上游新取用一条做法时，在表里加一行。
