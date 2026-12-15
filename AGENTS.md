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
跟 `upstream`（`lideming0815/owner-stack`）同步时用真合并，`skills/` 以它为准。
fork 在 `owner-mode` 里只多了 `references/cross-repo.md`（其中纯调研批次交付 `report.md` 和 `report.html` 的那句）、`SKILL.md` 里引用它的一行、`references/craft.md` “你自己的时机”表里“写调研报告 → `report`”一行，和 `scripts/batch.py` 的顶层参数 `--repo`（及 `test_owner.py` 里的 `test_repo_option`）；合并后保留它们，并回看这份参考是否还对得上 owner-mode 的新文本。
`batch.py` 冲突时以上游版本为底，重新加上 `--repo`：解析参数后、读工作树之前进入该目录，`record` 的相对 `--source` 先转成绝对路径。
拿不准属于哪类时，开 PR。

两种方式都在工作树里改，克隆留在 `main`，提交前跑 `python3 .github/scripts/stack.py check`。
从 `origin/main` 开工作树分支时加 `--no-track`：本机 `push.default` 是 `upstream`，分支跟踪着 `origin/main` 时，`git push origin <分支>` 会直接推到 `main`。
直接进 `main` 时，在工作树的分支上提交，再把 `main` 快进到这个提交并推送，然后用 `git branch -d` 删掉该分支和它的工作树。
