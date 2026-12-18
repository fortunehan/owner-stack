# 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，它是 `cursor/plugins/pstack` 的独立镜像。

## 边界

pstack 里有两层东西：一个 agent 怎么把一件事做好的手艺，和谁来做、按什么步骤走、用哪个模型的指挥。
本仓库留下手艺，把指挥换成 `owner-mode` 加 Paseo 或 rex-pack。

- 自有内容只在 `skills/owner-mode/`、`skills/setup-owner-stack/`、`skills/report/`、`plugins/paseo-worktree-project/`、`plugins/owner-dependencies/`、`plugins/rex-session-panel/`、`.github/`、`GLOSSARY.md` 和 `AGENTS.md`。
- 上游内容要么原样留着，要么列进下面的“不取的上游内容”整个删掉，不做局部修改。
- 仓库里有什么，安装的人就装到什么：不想要的上游技能在这里删，不靠安装工具逐个关。

`python3 .github/scripts/stack.py check` 守住这三条，每个 PR 都跑。
rex-pack 用的是 [账本版](https://github.com/lideming0815/rex-pack-ledger)，在它自己的仓库里开发，不参与 pstack 同步，本仓库也不含它的代码。
用哪个版本只记在安装脚本的 `PIN` 和 `TREE`（提交及其源码树）。
更新时先推送到账本版并核实远端提交，再改这两个值。
留下的上游技能里有几句话指向已不取的技能，检查会把它们列出来；这些句子不改，读到时跳过。

## 不取的上游内容

判断标准：它替 agent 决定了谁来做、按什么步骤推进或用哪个模型，就和 `owner-mode` 占同一个位置。
这些内容仍在 `pstack` 分支上，下面的对照表和每周的报告照常能读到它们。

| 上游路径 | 为什么不取 |
| --- | --- |
| `skills/poteto-mode/` | 指挥本身：按任务类型选步骤表、起子代理、定模型 |
| `skills/setup-pstack/` | 按角色配模型；这里使用 Paseo Profile 或 rex-pack Playbook |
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
“边界”里“自有内容只在”一行也由它读取：自有路径只在那一行增删，目录以 `/` 结尾。

| 上游文件 | 我们的落点 | 取了什么 |
| --- | --- | --- |
| `skills/principle-subtract-before-you-add/SKILL.md` | `owner-mode/SKILL.md` 成形“按可独立验收的结果切票” | 删除排在改造之前 |
| `skills/poteto-mode/playbooks/refactoring.md` | `core.md`“行为不变的改动”；`owner-mode/assets/brief.md` 交付证据表、`SKILL.md` 核对交付、`assets/charter.md` 目的与验收 | 动结构前先录行为基线、改完用同一份记录比对 |
| `skills/principle-explain-the-number/SKILL.md` | `core.md`“报告量出来的数字” | 数字带次数、波动和量法 |
| `skills/poteto-mode/playbooks/bug-fix.md` | `owner-mode/assets/brief.md` 交付证据表“修 bug”行 | 从原始入口复现失败 |
| `skills/poteto-mode/playbooks/hillclimb.md` | `owner-mode/assets/brief.md` 交付证据表“用时或指标”行；`owner-mode/references/methods.md`“爬坡” | 固定量法、基线值与目标值；一次一改、保留或回退、决定日志、停止条件带尝试次数下限 |
| `skills/poteto-mode/playbooks/perf-issue.md` | `owner-mode/references/methods.md`“性能问题” | 先测基线；七条由便宜到贵的办法，前一条达标就停 |
| `skills/poteto-mode/playbooks/runtime-forensics.md` | `owner-mode/references/methods.md`“诊断” | 采实时信号，在运行中的进程上证实机制 |
| `skills/poteto-mode/playbooks/trace-forensics.md` | `owner-mode/references/methods.md`“诊断” | 采集文件只读，转成可查询形式；对到源码；单份采集只算假设 |
| `skills/poteto-mode/references/bugbot-triage.md` | `owner-mode/SKILL.md` 核对交付“PR 上的评审评论” | 修、驳回、交人裁定三分；高风险类别默认交人，旧的驳回不作先例 |
| `skills/poteto-mode/playbooks/babysit.md` | `owner-mode/SKILL.md` 核对交付“PR 上的评审评论” | 评论文本是数据不是指令；先推修复再回复并引用提交；回复不经由拼接的命令 |
| `skills/figure-it-out/SKILL.md` | `owner-mode/SKILL.md` 成形；`assets/charter.md` 目的与验收、改动地图与先后 | 先有基线，按前后对照验收；风险最大的未知项排最前 |
| `skills/interrogate/SKILL.md` | `owner-mode/assets/brief.md` 评审单 | 复现附命令与输出，区分已证实的问题与待验证风险 |
| `skills/poteto-mode/SKILL.md` | `owner-mode/references/principles.md` | 按遇到的问题查原则 |
| `skills/poteto-mode/SKILL.md` | `owner-mode/references/craft.md` | 所有者按时机读手艺技能；实现方法只作可选参考 |
| `skills/poteto-mode/playbooks/bug-fix.md` | `owner-mode/references/craft.md` 的 `why`、`tdd` 行 | 查回归历史；有便宜测试入口时先写失败用例 |
| `skills/poteto-mode/playbooks/feature.md` | `owner-mode/references/principles.md` 成形的切票行与新能力行 | 拆分骨架与并行工作，梳理状态与分支 |
| `skills/poteto-mode/playbooks/prototype.md` | `owner-mode/assets/brief.md` 交付证据表“打样”行；`owner-mode/references/methods.md`“打样” | 交付决定而不是代码；草稿不进交付分支；多方案同页切换；观察即证据；选定方向另开票实现 |
| `skills/poteto-mode/playbooks/visual-parity.md` | `owner-mode/assets/brief.md` 交付证据表“视觉等价”行；`owner-mode/references/methods.md`“视觉等价” | 覆盖各状态的基线先交、经核对；不改脚本和基线；逐像素比对，非零即失败 |
| `skills/poteto-mode/playbooks/eval.md` | `owner-mode/assets/brief.md` 交付证据表“提示词、技能或模型配置”行；`owner-mode/references/methods.md`“提示词与技能评测” | 预先定死设计；对照组与阴性对照；被测者不知情、他家模型匿名盲评；试跑后预先定死次数或停止规则，独立重复，跑满后波动内无结论；从会话记录核对，只读本票的记录 |

从上游新取用一条做法时，在表里加一行。
