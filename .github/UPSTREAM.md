# 与上游的关系

本仓库 fork 自 [backnotprop/pstack](https://github.com/backnotprop/pstack)，它是 `cursor/plugins/pstack` 的独立镜像。

## 边界

自有内容只在四个路径里：`skills/paseo-owner/`、`skills/review-mr/`、`skills/setup-owner-stack/`、`.github/`。
其余文件都是上游的，保持原样。
`python3 .github/scripts/stack.py check` 守住这条边界，每个 PR 都跑。

想停用某个上游技能，在安装工具里关掉它，不在仓库里删。
确实要改某个上游文件时，一处改动一个提交，在本文件加一节“对上游文件的改动”逐条登记，并在 `stack.py` 的边界检查里为这个文件放行。
目前没有这样的改动。

## 分支

- `main`：上游内容加自有内容，安装工具从这里取。
- `pstack`：始终等于上游的 `main`，只快进，不在上面提交。

## 上游更新怎么进来

1. `upstream` 工作流每周一把上游的 `main` 推到 `pstack` 分支，有新内容就开一个合入 `main` 的 PR。
   也可以在 Actions 页面手动触发。
2. PR 正文是 `stack.py report` 的输出和试合并后的检查结果：取用过的来源哪些变了、技能与步骤表的增减、触发方式的变化、可执行文件的变化。
3. 逐条回看。
   落点要跟着改的，把改动推到一个从 `main` 拉出的分支另开 PR，或合入上游 PR 之后紧接着改。
4. 用“Create a merge commit”合入。
   压缩合并或变基会丢掉与上游的共同祖先，下一次更新会把全部上游内容重新当成改动。
   仓库设置里已只保留合并提交这一种方式。

手动做同样的事：

```bash
git fetch upstream main
git push origin upstream/main:refs/heads/pstack
python3 .github/scripts/stack.py report "$(git merge-base origin/main upstream/main)" upstream/main
gh pr create --repo <本仓库> --base main --head pstack
```

上游镜像停止同步时，按根目录 `MIRROR.md` 的步骤把 Cursor 的原文同步到 `pstack` 分支，其余流程不变。

## 取用对照表

自有内容里用自己的话写进去的做法，各取自上游哪个文件。
上游改了这些文件时，回看对应的落点。
表里的路径由 `stack.py` 读取，第一列保持 `skills/…` 的写法。

| 上游文件 | 我们的落点 | 取了什么 |
| --- | --- | --- |
| `skills/principle-subtract-before-you-add/SKILL.md` | `core.md` 执行“先删后建”；`paseo-owner/SKILL.md` 成形第 3 步 | 先移除再改造的顺序 |
| `skills/poteto-mode/playbooks/refactoring.md` | `core.md` 验证“行为不变的改动”；`paseo-owner/brief.md` 类型表“行为不变”行；`SKILL.md` 成形第 1、4 步与一张票第 4 步；`charter.md` 验收场景与行为变化 | 动结构前先录行为基线、改完用同一份记录比对；先删再改后收尾的提交顺序；读者负担没降就回退 |
| `skills/principle-test-behavior-not-implementation/SKILL.md` | `core.md` 验证“测试断言使用者能观察到的行为”；`paseo-owner/brief.md` 评审单要判断第 2 条 | 两个假想改动：改坏行为应变红，只改内部应保持通过 |
| `skills/principle-explain-the-number/SKILL.md` | `core.md` 验证“报告量出来的数字” | 数字带次数、波动和量法 |
| `skills/principle-minimize-reader-load/SKILL.md` | `paseo-owner/brief.md` 类型表“行为不变”行 | 以少掉的层、分支或要记的状态作为重构是否保留的判据 |
| `skills/poteto-mode/playbooks/bug-fix.md` | `paseo-owner/brief.md` 类型表“修 bug”行 | 同一入口复现在先；失败用例先于修复进入历史 |
| `skills/poteto-mode/playbooks/hillclimb.md` | `paseo-owner/brief.md` 类型表“用时或指标”行 | 固定量法与基线；一次只改一处；没越过波动就回退 |
| `skills/figure-it-out/SKILL.md` | `paseo-owner/SKILL.md` 成形第 1、3 步；`charter.md` 验收场景 | 完成标准写成可判定的前后数字；先有基线；风险最大的未知项排最前 |
| `skills/interrogate/SKILL.md` | `paseo-owner/brief.md` 评审单回复 | 只认跑出来的发现，附命令与输出 |
| `skills/arena/SKILL.md` | `paseo-owner/SKILL.md` 选 agent | 评审者与实现者用不同厂商的模型 |
| `skills/how/SKILL.md` | `paseo-owner/SKILL.md` 成形第 2 步（按名字引用） | 技能改名或删除时改这一句 |
| `skills/why/SKILL.md` | `paseo-owner/SKILL.md` 成形第 2 步（按名字引用） | 技能改名或删除时改这一句 |
| `skills/blast-radius/SKILL.md` | `paseo-owner/SKILL.md` 成形第 2 步（按名字引用） | 技能改名或删除时改这一句；结论落在一条跑出来的事实上 |
| `skills/poteto-mode/SKILL.md` | 无（原则与步骤表的总目录） | 有改动时看新增的原则、步骤表或与我们相反的规定 |

从上游新取用一条做法时，在表里加一行。
