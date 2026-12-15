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
- 演示页 `example.html`，由 `examples/figure.md` 取代。
- 渲染后自动起服务、打开浏览器，写 `index.json`、`index.html` 的行为。

## 改动

- 模板不再引用 Google Fonts，正文、界面、代码三套字体都用系统字体，中文回退到 PingFang SC、Hiragino Sans GB、Microsoft YaHei、Noto Sans CJK SC。
- 标题锚点照 GitHub 的规则保留中文等任意文字和数字，保证非空且同一页内唯一，不与模板和脚注的 id 冲突。
- 列表按缩进递归解析：有序、无序互相嵌套，列表项下的续行段落留在项内，项之间的空行不打断编号，起始编号写进 `<ol start>`。段落只在真正的块开头处结束。
- 单独成行的本地图片以 data URI 内嵌；找不到、类型不支持、`#锚点` 占位和其他 URL 协议都报错退出，远程图片原样保留。
- 输出路径改为必填，不再由标题和日期推导；目录不存在时创建，与输入相同时报错。
- 没有 frontmatter 标题时取正文开头的 `# 标题`；`date` 未写时不显示；含汉字时 `<html lang="zh-CN">`，可用 `lang:` 覆盖。
- 首段以代码或链接开头时不做首字下沉；首字下沉的段落包住浮动的大字，不再挤进后面的列表。
- 模板替换改用函数，报告里的 `$&`、`$'` 原样保留；嵌入源码里的 `</script>` 写成 `<\/script>`，`extract.mjs` 和另存为 Markdown 时还原。
- 表格框在任何宽度下自己横向滚动，1280px 以上较宽的表格先向右展开；手机上正文里的长行内代码可以折行。整页不再横向滚动。
- 阅读时间计入汉字数；另存为 Markdown 的文件名沿用源文件名；编辑模式导出时保留嵌套列表和图片路径。
- 新增 `render.test.mjs` 覆盖以上各项，`examples/` 是图片内嵌样例。
