# 来源与改动

本技能取自 [TheoRata/Report-Skill](https://github.com/TheoRata/Report-Skill) 的 `skills/report/`，提交 `ffb97c2ce0c2f44449c1bc4fb6ef6057a27d02ca`（2026-06-11），MIT 许可，原文见同目录的 `LICENSE`。
本仓库里引入它的第一个提交是原样拷贝，之后的提交逐项记录改动，`git log -- skills/report` 可以逐条对照。

## 保留

- `render.mjs`、`template.html`、`extract.mjs`，按下面的清单改过。
- 上游测试 `motion.test.mjs` 原样保留；`render-sweep.test.mjs` 只留两条 `status` 校验，调用时补上了必填的输出路径，断言不变。
- `LICENSE`。

## 删除

- 审阅服务器与评论：`review.mjs`、`comments.mjs`、`review-summary.mjs`、`clean-comments.mjs`，以及 `comments.test.mjs`、`comment-popup.test.mjs`。
- 报告索引与 Cmd-O 切换器：`build-index.mjs`、`index-template.html`、`build-index.test.mjs`、`template-overlay.test.mjs`，`render-sweep.test.mjs` 里的两条索引测试。
- 模板里对应的样式、顶栏按钮（Index、Comment、Review、Reports）、评论横幅与侧栏、切换器、`report-index` 块和脚本。
- 整个顶栏（主题切换、编辑、另存为 Markdown）、文末的另存为链接、编辑状态条、提示条，以及编辑模式、页面转 Markdown 和快捷键 `T`、`Option+E`、`Option+S` 的脚本；深色主题的样式和跟随系统深色的逻辑一并删除，页面固定浅色。嵌入的源码保留，由 `extract.mjs` 取回。
- 演示页 `example.html`，由 `examples/figure.md` 取代。
- 渲染后自动起服务、打开浏览器，写 `index.json`、`index.html` 的行为。

## 改动

- 模板不再引用 Google Fonts，正文和界面用系统默认字体（`system-ui`），代码用系统等宽字体，中文回退到 PingFang SC、Hiragino Sans GB、Microsoft YaHei、Noto Sans CJK SC。
- 标题锚点照 GitHub 的规则保留中文等任意文字和数字，保证非空且同一页内唯一，不与模板和脚注的 id 冲突。
- 列表按缩进递归解析：有序、无序互相嵌套，列表项下的续行段落留在项内，项之间的空行不打断编号，起始编号写进 `<ol start>`。段落只在真正的块开头处结束。
- 单独成行的本地图片以 data URI 内嵌；找不到、类型不支持、`#锚点` 占位和其他 URL 协议都报错退出，远程图片原样保留。
- 输出路径改为必填，不再由标题和日期推导；目录不存在时创建，与输入相同时报错。
- 没有 frontmatter 标题时取正文开头的 `# 标题`；`date` 未写时不显示；含汉字时 `<html lang="zh-CN">`，可用 `lang:` 覆盖。
- 去掉首字下沉，正文段落一律按普通段落显示。
- 标题区只留眉标和标题，不再显示导语（`summary`）和元数据列表（生成者、日期、阅读时间、标签、来源数、版本）；这些字段仍可写在 frontmatter 里。
- 数字改用等高数字（`lining-nums`），不再用旧式数字，标题里的编号与文字等高。
- 模板替换改用函数，报告里的 `$&`、`$'` 原样保留。
- 源码改为嵌在 `<textarea id="source-md" hidden>` 里，只转义 `&` 和 `<`，任何源文都不会提前结束嵌入块或吞掉页面脚本；`extract.mjs` 逐字节还原。
- 代码着色改为对原文逐段切分、每段只转义一次，含 `'` 或 `#` 注释的代码不再显示成实体或标签碎片。
- 段落、列表项、提示框、定义和脚注的软换行：两侧都是中文或一侧是全角标点时不加空格。
- 链接文字里的行内代码和粗体正常渲染。链接和图片地址先按浏览器的做法清理（去首尾空白与控制字符、删 tab 和换行）再取协议：链接只放行 `http(s)`、`mailto`、`#锚点` 和相对路径，其余改成 `#`；图片放行 `http(s)` 和 `data:`，其余协议报错。输出清理后的地址。`//主机` 开头的链接和图片改写成 `https://主机`；反斜杠写的网络路径（`\\主机`、`/\主机`、`\/主机`）链接改成 `#`、图片报错，免得本地打开时解析成 `file://主机`。
- 合并软换行时，单个 `*` 或 `_` 碰上同一个标记就保留空格，避免两个斜体粘成 `**`；两侧都是 `**` 或 `__` 的粗体照常紧挨着；空的提示框、脚注、定义不再让渲染崩溃。
- 表格单元格里行内代码中的 `|` 和转义的 `\|` 不再拆成新列。
- 图片的 `data-origin` 只写相对 Markdown 文件的路径。
- 表格框在任何宽度下自己横向滚动；手机上正文里的长行内代码可以折行。整页不再横向滚动。
- 1024px 以上改为两栏：目录贴左，正文区占满余下宽度，段落限 110ch；去掉右侧旁注栏和表格向右外扩，旁注一律内联显示。表格单元格里的行内代码可以折行，第一列保持一行，宽表格因此多数不必横向滚动。
- 阅读时间计入汉字数。
- `####` 小标题改为与正文同字号的加粗标题，不再是小号全大写的灰色标签。
- 新增折叠块 `:::details 标题` … `:::`，默认折叠；表格第一列相邻的相同单元格合并成一格（`rowspan`）。
- 新增说明区 `> [LEGEND]`：正文按块渲染（段落、列表），字号更小、颜色更浅、没有标签。
- 新增来源行 `> [SOURCE]`：单行小号斜体说明，没有标签。
- 新增 `<br>` 换行：只认字面的 `<br>`，其余原始 HTML 仍被转义。
- 新增交互表 ```` ```matrix ````：内嵌 JSON，筛选、两种视图和证据展开由模板脚本完成。
- 交互表默认从同一份数据生成分组的静态折叠表，供打印和无脚本阅读，`"static": false` 可关闭。显示文字先校验，再按完整语言标签、主语言、首个值依次取值（标签不区分大小写）；多份 Markdown 可引用同一个 JSON 文件，各面板分别内嵌本地化后的数据。
- 新增多语言版本：`render.mjs` 接受多份 Markdown，合成一个带右上角语言切换的 HTML，默认第一份，按 `?lang=` 切换；每种语言的源码分别嵌入，`extract.mjs` 用 `--lang=` 取回。
- 新增 ```` ```excerpt [语言] ````：从 `--src-root` 或 frontmatter 的 `src_root` 按行摘录，校验路径和行号，按报告语言标注出处，保留摘录指令供再次渲染。摘录中的围栏按代码显示，末尾与手写围栏一样不带额外换行。
- 新增多层 `:::include`，只允许根 Markdown 目录内无 frontmatter 的片段，拒绝循环、符号链接越界和片段内未闭合的围栏。片段与摘录源文件都忽略开头的 UTF-8 BOM。嵌入的是展开后的 Markdown，`extract.mjs` 无需章节文件即可取回完整正文。
- 新增 `render.test.mjs` 覆盖以上各项，`examples/` 是图片内嵌样例。
