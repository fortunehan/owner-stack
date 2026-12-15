---
name: setup-owner-stack
description: 仅显式调用。无参数同步共用工程约定，personal 只同步个人约定；status 查看环境，init 准备 Paseo 或 Rex，use 和 reset 设置或清除新批次的平台偏好。
disable-model-invocation: true
---

# 配置 owner-stack

需要 Python 3.9 以上。
只咨询时解释，不改配置；客户端技能、Hook、模型登录和主机信任由用户管理。

## 参数 personal：只同步个人约定

协作约定只放在执行者 profile 里、不进全局规则文件时用它。
按“无参数：同步共用约定”一节的步骤做，命令换成 `sync.py personal check` 和 `sync.py personal`；标记段里只写 `~/.agents/rules/personal.md`，原有的共用约定会被换掉。
文件不存在时脚本不改任何文件，告诉用户先写好它。

## 有参数：协作平台

`personal` 以外的参数，运行 `python3 <技能目录>/scripts/setup.py <参数>`，用[设置脚本](scripts/setup.py)执行对应操作，结束后返回，不运行 `sync.py`。

- `status` 只读显示新批偏好及来源、工具路径、连接和可选插件状态，不能证明当前会话有角色、权限或正确的派单目标。
- `init paseo` 或 `init rex` 只检查选中平台，按[安装说明](references/install.md)列出缺口、来源、作用范围和撤销方式。
  确认具体安装项及目标后才加 `--apply`，不改变偏好。
- `use paseo` 或 `use rex` 为所有工程设置新批次的默认平台，`reset` 清除默认值。
  只读写 Git 全局配置文件中的 `ownerStack.platform`，忽略仓库和引入文件中的同名设置，不删除它们。
  只为本批指定平台时不改全局偏好。

## 无参数：同步共用约定

[core.md](core.md) 是共用约定的正文，[sync.py](sync.py) 把它写进各家 agent 的全局规则文件。
它改的是用户的全局配置，只在用户明确要求时运行。

### 写到哪里

Claude Code、Codex、Pi、Gemini CLI 与 Antigravity 的全局规则文件，只处理本机已安装的那几家；具体路径以 `sync.py check` 的输出为准。
正文写在 `SHARED_RULES_START` 与 `SHARED_RULES_END` 两行标记之间，标记以外的内容它不动。

### 步骤

1. 运行 `python3 <本文件所在目录>/sync.py check`，把输出告诉用户：哪些文件一致，哪些要插入或替换。
2. 运行 `python3 <本文件所在目录>/sync.py`。
   文件里还没有标记段时，脚本先把原文件备份成同目录的 `<文件名>.before-owner-stack`，再把标记段插到文件开头。
3. 输出里有“已插入”的文件是首次安装：读这个文件标记段以外的内容，列出与 `core.md` 重复或相反的句子，由用户决定去留。
   没有用户的决定，不删也不改标记段以外的任何内容。
4. 脚本报“标记不成对”时它没有改任何文件：把那个文件里两种标记所在的行给用户看，由用户修好后重跑。
5. 告诉用户：新约定从各家 agent 的下一个新会话开始生效。

### 改约定

约定的唯一出处是本目录的 `core.md`。
标记段里的内容每次同步都会被覆盖，不在规则文件里直接改。
只属于某一家 agent 的习惯，写在那一家规则文件的标记段以外。
个人的习惯（格式、做法上的偏好）想让各家 agent 都遵守的，写在 `~/.agents/rules/personal.md`：脚本把它接在共用约定之后一起写入，它不进仓库。

想改共用约定：在 owner-stack 仓库的克隆里改 `skills/setup-owner-stack/core.md`，运行 `sync.py`，提交并推送。
经安装工具安装的用户更新本技能后，再运行一次本技能即可拿到新版。
