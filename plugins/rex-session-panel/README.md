# Rex 会话面板快捷键

在 Rex 里按 `⇧⌘J`，在当前窗口上方开一个浮层运行 `rex-pack view`，按 `q` 或 `Esc` 关闭。
面板默认列出当前 agent 会话派出或操作过的子会话，以及它用 `rex-pack wt` 建的工作树，按工作区分组，带分支、提交、未提交改动、PR 或 MR 以及 CI 状态。
下半部分有四页，分别显示任务和后续追加、报告、动态、批次材料。
回车跳到子会话窗格或在浏览器打开 PR；Pi 的窗格关掉了，就重开原对话再跳过去，接不上时说明原因。
面板不审批、不答复、不追加也不取消，这些仍走原来的流程。

## 安装

需要带 `view` 子命令的 rex-pack（`rex-pack view --help` 能打印帮助）。
在 `~/.config/rex/init.lua` 加入下面这一行，路径换成本仓库的实际位置。

```lua
dofile("/path/to/owner-stack/plugins/rex-session-panel/init.lua").setup()
```

运行 `rex config check && rex config reload` 检查并加载配置。
用 `rex keymap` 核对 `session_panel` 绑定。
在 Rex 终端里也可以直接运行 `rex-pack view --materials '.owner-mode/*'`，加 `--once` 只打印一次。

## 选项

`setup` 接受一个表，三项都可省略。

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| `key` | `"shift+cmd+j"` | 快捷键 |
| `materials` | `{ ".owner-mode/*" }` | 相对主仓根目录的批次目录。所选任务的派单文件在里面，或有文件提到它的 ID，就列出同目录的文件，命中的排在前面 |
| `bin` | 会话所在机器的 `~/.local/bin/rex-pack` | rex-pack 的命令，按参数拆成列表，用来指向另一份构建 |

也可以用 `bin` 指向本地构建。

```lua
dofile("/path/to/owner-stack/plugins/rex-session-panel/init.lua").setup({
  bin = { "/opt/homebrew/bin/node", "/path/to/rex-pack/dist/cli.js" },
})
```

## 按键

| 键 | 作用 |
| --- | --- |
| `↑` `↓` 或 `k` `j` | 选工作区或子会话 |
| `Enter` | 选中子会话时跳到它的窗格，Pi 的关掉了就先重开；选中工作区时在浏览器打开 PR |
| `Tab` 或 `1`-`4` | 切换任务、报告、动态、材料四页 |
| `[` `]` | 报告页翻看其他轮，有材料时切换文件，选中的文件直接显示在列表下方 |
| `PgUp` `PgDn` | 滚动下半部分 |
| `o` | 用应用打开当前页的文件（任务书、报告、选中的材料） |
| `y` | 复制任务 ID，选中工作区时复制它的路径 |
| `a` | 在当前会话和整个 Rex 窗口之间切换 |
| `r` | 立刻重新查询 PR 和 CI |
| `q` 或 `Esc` | 关闭 |

## 说明

标题写明正在看的是当前会话还是整个窗口。
认不出窗格里是哪个会话时，直接显示整个窗口并写明原因。
Codex 默认由共用的后台进程执行命令，在它的窗格里要先用 `--block` 派过一次单才能认出来；用 `codex --no-daemon` 启动则可以直接认出。
升级前的旧任务没有会话编号，按派单窗格判断。
谁在什么时候派单、追加、取消、清理，或者建删过工作树，用 `rex-pack log` 查。

面板和 Rex 应用在同一台 Mac 上时，文件和 PR 由 macOS 直接打开，不需要 Remote Control。
从另一台电脑连过来看时改走 `rex open`，需要在 Rex 的 Settings > General 打开 Remote Control。
网页、PDF、图片、Markdown、CSV 和 Office 文档用默认应用打开，其他文件一律用文本编辑器打开，脚本不会被运行。
PR 和 CI 通过 `gh`（origin 在 github.com）或 `glab`（其他地址）查询，每分钟刷新一次，本地状态每 2 秒刷新一次。
只挂在 Gitee 上的 PR 不查，显示为没有 PR。
没装或没登录这两个工具时，面板其余部分照常显示。
