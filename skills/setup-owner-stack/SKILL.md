---
name: setup-owner-stack
description: 把 owner-stack 的共用工程约定装进本机各家 agent 的全局规则文件，或在约定更新后重新同步。用户输入 /setup-owner-stack，或说“安装共用约定”“同步全局规则”时使用。
disable-model-invocation: true
---

# 安装共用约定

本技能目录里有两个文件：[core.md](core.md) 是共用约定的正文，[sync.py](sync.py) 把它写进各家 agent 的全局规则文件。
它改的是用户的全局配置，只在用户明确要求时运行。

## 写到哪里

| Agent | 文件 |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md` |
| Pi | `~/.pi/agent/AGENTS.md` |
| Gemini CLI 与 Antigravity | `~/.gemini/GEMINI.md` |

脚本只处理本机已安装的 agent。
正文写在 `SHARED_RULES_START` 与 `SHARED_RULES_END` 两行标记之间，标记以外的内容它不动。

## 步骤

1. 运行 `python3 <本文件所在目录>/sync.py check`，把输出告诉用户：哪些文件一致，哪些要插入或替换。
2. 运行 `python3 <本文件所在目录>/sync.py`。
   文件里还没有标记段时，脚本先把原文件备份成同目录的 `<文件名>.before-owner-stack`，再把标记段插到文件开头。
3. 输出里有“已插入”的文件是首次安装：读这个文件标记段以外的内容，列出与 `core.md` 重复或相反的句子，由用户决定去留。
   没有用户的决定，不删也不改标记段以外的任何内容。
4. 脚本报“标记不成对”时它没有改任何文件：把那个文件里两种标记所在的行给用户看，由用户修好后重跑。
5. 告诉用户：新约定从各家 agent 的下一个新会话开始生效。

## 改约定

约定的唯一出处是本目录的 `core.md`。
标记段里的内容每次同步都会被覆盖，不在规则文件里直接改。
只属于某一家 agent 的习惯，写在那一家规则文件的标记段以外。

想改共用约定：在 owner-stack 仓库的克隆里改 `skills/setup-owner-stack/core.md`，运行 `sync.py`，提交并推送。
经 cc-switch 或 `npx skills` 安装的用户更新本技能后，再运行一次本技能即可拿到新版。
