# owner-stack

本仓库是个人 fork，只有所有者一人改。
怎么维护、怎么跟上游见 [.github/README.md](.github/README.md) 的“本地开发”和 [.github/UPSTREAM.md](.github/UPSTREAM.md)；这里写 agent 自己要做的判断。

## 直接进 main 还是开 PR

默认直接提交到 `main` 并推送，不开 PR。
有下面任一情况时开 PR，CI 通过后再合入：

- 改了脚本或 CI 检查的东西：`.github/` 下的脚本与工作流、`mirror-assets/` 下的脚本、技能里的脚本（如 `skills/owner-mode/scripts/wait_agents.py`）。
- 一次改动跨多个技能，或希望以后能整组回滚。
- 打算把改动回馈到 `upstream`（`lideming0815/owner-stack`）或 pstack。

上游同步照 `upstream` 工作流开的 `upstream-sync` PR 走，不在此列。
跟 `upstream`（`lideming0815/owner-stack`）同步时用真合并，`skills/` 以它为准，fork 独有的内容都要保留。
完整清单是 fork 相对共同祖先的改动：合并前用 `git diff upstream/main...origin/main`（三个点）核对，合并后用 `git diff upstream/main HEAD` 回看实际保留的差异。
两个点直接比较两端，会把 upstream 尚未合入的更新也算成 fork 差异，照它解决冲突会恢复旧内容或丢掉上游新增。
其中要特别留意的是：

- `skills/owner-mode/`：`references/craft.md`、`references/methods.md`、`references/cross-repo.md` 三个整文件（upstream 没有）；`SKILL.md` 里引用跨仓库批次的一行、“分工”里引用手艺技能索引的半句、“核对交付”里“PR 上的评审评论”一段；所有者不在工作树里写入、代码改动和 Git 写操作一律由执行者在本票工作树自己的会话里完成、返工默认续用原执行者会话这一组规则（`SKILL.md` 的“工作区”“分工”“每次交回”“高风险票”“返工”“全量”，`assets/brief.md` 实现单的初始化、提交与续做三句，`references/paseo.md` 同一 Workspace 起执行者、评审与验收并用 `send_agent_prompt` 返工的两行，`references/rex-pack.md` 的默认运行目录与提交一句）；`SKILL.md`“派单”里提问只在授权内代答、其余留给负责人的两句，以及 `references/paseo.md` 里问题只用 `allow` 答复、不 `deny`、留给负责人并提醒一次的两行（upstream 只写“及时处理提问”“按授权答复”）；`assets/brief.md` 交付证据表的“打样”“视觉等价”“提示词、技能或模型配置”三行；独立评审收敛这一组规则（`SKILL.md`“组织执行”的派单与收据命名 `<票号>-<用途>-r<轮次>`、同轮后缀（不含 `-r<数字>`）、Rex 原生回合不是轮次和开工时为每票 `budget` 登记预算三句，“核对交付”里阻断 / 建议 / 基线已有三类（承诺缺口优先于基线已有；按任务书支持范围定级、阻断须附现实中出现过的依据、范围外或没有现实来源归建议、旧任务书缺支持范围时由所有者提取并注明出处且不重置预算；建议与范围外加固收成后续票由负责人定）、复审只看增量与 L4 全量终审，“返工”里按类别合单、同一共因第二次出阻断时先查预算和停止条件、未触发才优先保守降级且须保持承诺、默认 L1/L2 2 轮与 L3/L4 3 轮且不论阻断来源都计入的返工预算、到上限或同一共因在相邻两轮评审不收敛就停、范围变更用 `budget --since r<K>` 重算（rK 是新范围首次交付、不计返工，附 r4 后改目标传 r5 的例子，数字以脚本那一行为准），“看板”“复盘”里的每轮阻断数与 rounds-to-pass；`assets/brief.md` 返工单与评审单的对应句子、照抄脚本该票那一行的写法、复审一段和到上限时的一句，以及返工单的降级优先、评审单的“支持范围”一行、先问能否交付、按可能性和影响排序、无阻断即建议通过；`assets/charter.md` 预算一行的返工轮数和“支持范围”一段；`references/receipts.md` 的收据命名示例与 Rex 原生回合一句；`GLOSSARY.md` 的“轮次”条目）；`scripts/batch.py` 的顶层参数 `--repo`（及 `test_owner.py` 里的 `test_repo_option`），以及按票数轮次的 `tickets`、`budgets`、`status`、`pending`、`budget` 子命令与批次里的 `budget.tsv`（及 `test_owner.py` 的 `rounds` 辅助和 `test_rounds_are_counted_per_ticket`、`test_hyphenated_ticket_numbers_stay_whole`、`test_purposes_may_be_words_in_any_script`、`test_budgets_are_kept_per_ticket`、`test_rounds_skip_names_that_do_not_follow_the_convention`）；`scripts/archive_check.py` 在仓库没有 remote（交付工作树和主检出都没有）时，接受主检出所在的本地主干分支作为合回目标（`check_local_trunk`，及 `test_archive_without_remote`）。
- `skills/report/` 整个技能；`skills/setup-owner-stack/` 的 `personal` 参数（`SKILL.md` 一节、`sync.py`、`test_sync.py`）。
- `plugins/owner-dependencies/`。
- `.github/scripts/stack.py`：`EXPLICIT_SKILLS`、对 `craft.md` 的检查，以及 `update()` 只拉取和补链、**不调用 `sync.py`**。upstream 的 `update()` 会同步共用约定，误取它会把共用约定写回只该有个人约定的全局规则文件；`test_sync.py` 的 `test_stack_update_leaves_rule_files_alone` 守这一条。
- `.github/UPSTREAM.md`：“自有内容只在”一行里的 fork 路径，对照表里 fork 加的行和扩写的行（如 `hillclimb.md`）。
- `.github/README.md` 与 `.github/assets/overview-{dark,light}.svg`：安装和克隆地址指向 `fortunehan/owner-stack`，以及 report、依赖插件、`personal` 参数的说明。
- `.github/workflows/check.yml`（report 与依赖插件的测试和类型检查、Python 3.9 容器任务）和 `upstream.yml`（同步时跑依赖插件测试）。

合并后回看这些内容是否还对得上 owner-mode 的新文本。
`batch.py` 冲突时以上游版本为底，重新加上 `--repo`：解析参数后、读工作树之前进入该目录，`record` 的相对 `--source` 先转成绝对路径；再加回按票数轮次和 `budget` 子命令：收据名合约定时 `record` 以与 `show` 同一句的票级提示代替按任务的“第 N 份报告”，不合约定或票号互为前缀时照旧。
合并 upstream 或 pstack 的 PR 一律用 merge commit 合入，保留与上游的共同祖先。
拿不准属于哪类时，开 PR。

两种方式都在工作树里改，克隆留在 `main`，提交前跑 `python3 .github/scripts/stack.py check`。
从 `origin/main` 开工作树分支时加 `--no-track`：本机 `push.default` 是 `upstream`，分支跟踪着 `origin/main` 时，`git push origin <分支>` 会直接推到 `main`。
直接进 `main` 时，在工作树的分支上提交，再把 `main` 快进到这个提交并推送，然后用 `git branch -d` 删掉该分支和它的工作树。
