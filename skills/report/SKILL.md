---
name: report
description: 把调研、分析类的 Markdown 报告渲染成单文件 HTML，带目录、中文锚点、嵌套列表、内嵌本地图片和明暗主题。要交一份给人在浏览器里读的报告时使用，例如 owner-mode 纯调研批次的交付物。
disable-model-invocation: true
---

# report

报告照常写成 Markdown，再用 `render.mjs` 套模板生成一个 HTML 文件。
Markdown 是源，HTML 是产物：要改内容就改 `.md` 再渲染，不手改 HTML。

## 渲染

```bash
node <本技能目录>/render.mjs <report.md> <report.html>
```

- `<本技能目录>` 是这份 `SKILL.md` 所在的目录。需要 Node 18 以上，只用内置模块，不装依赖。
- 两个参数都必填。输出目录不存在时自动创建，已有同名文件直接覆盖；输出路径与输入相同时报错退出。
- 渲染失败（缺标题、`status` 不合法、图片找不到或类型不支持）时以非 0 退出，不写输出文件。
- 渲染不起服务、不开浏览器、不写其他文件。把输出路径告诉读者，由他们自己打开。

## 标题与元数据

frontmatter 可以省略。
没有 frontmatter 的 `title` 时，正文第一行的 `# 标题` 就是标题，不会在正文里重复出现；两者都没有时报错。

```yaml
---
title: SC Mobile 网络错误处理调研
summary: 一两句话的导语，显示在标题下面。
generated_by: Claude Opus 5.5
date: 2026-12-14
status: draft          # draft、in-review、reviewed、final 之一，省略时按 draft 并在 stderr 提示
tags: [网络, 错误处理]
sources: 33
version: 1
eyebrow: 调研报告
lang: zh-CN            # 省略时：正文含汉字为 zh-CN，否则 en
---
```

除 `title` 外都可选；没写的字段不显示，`date` 也一样。
阅读时间按词数和汉字数估算。

## 支持的 Markdown

- 标题：`##` 是章节，`###` 是小节，二者进目录；`####` 是小标题，不进目录。
  锚点照 GitHub 的规则生成：去掉标点，保留中文等任意文字和数字，空格换成 `-`，如 `## 3.1 总表` 是 `#31-总表`。
  同一页里重复的标题依次加 `-2`、`-3`；只有标点的标题用 `section`。
- 章节导语：`##` 后第一段若整段是斜体，显示成导语。
  全文第一个紧跟在 `##` 下的普通段落若以文字或数字开头，显示首字下沉；以代码或链接开头时不下沉。
- 行内：`**粗体**`、`*斜体*`、`` `代码` ``、`[链接](https://…)`、`==高亮==`、脚注引用 `[^1]`。
- 列表：有序、无序都可以互相嵌套，层数不限。
  子列表和续行段落比上一级的列表符号多缩进两个空格以上即可，习惯上与列表项的文字对齐。
  有序列表项之间的空行不打断编号；第一项不是 1 时从该数字开始。
- 表格：管道语法，分隔行用 `:` 控制对齐。比正文栏宽的表格在 1280px 以上向右展开，仍放不下时在表格框内横向滚动，整页不会横向滚动。
- 代码块：` ```lang 路径 `，路径显示在右上角。
- 引用与提示框：`> [NOTE]`、`[INSIGHT]`、`[CAUTION]`、`[ASIDE]` 是轻量样式；`[INFO]`、`[WARNING]`、`[TIP]`、`[DANGER]` 是带图标的框。
- 脚注：`[^名字]: 内容`，集中显示在文末，悬停可预览。
- 定义列表：一行术语，下一行 `: 释义`。
- 分隔线：单独一行 `---`。

## 图片

单独成行的图片，如 `![风险分布](examples/risk-distribution.svg)`，渲染成带框、可点开放大的图，方括号里的说明显示在图下。

- 路径相对 Markdown 文件所在目录。扩展名是 `.svg`、`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp` 的本地文件以 data URI 内嵌进 HTML，HTML 仍是单个文件。
- 本地文件不存在、扩展名不在上面的列表里、或用了 `http(s)` 以外的 URL 协议时，渲染报错退出。
- `http(s)://` 的远程图片原样保留，打开报告时会联网加载；想让报告离线可读就先下载到本地。
- 上游的 `![说明](#锚点)` 占位写法已删除，会报错。图表请导出成本地 `.svg` 再引用。
- 图片按原样内嵌，体积会让 HTML 变大，位图先压缩。

例子见 [examples/figure.md](examples/figure.md)，它引用同目录的 `risk-distribution.svg`。

## 读报告的人能做什么

- 左侧目录可点，滚动时高亮当前章节；窄屏时目录折叠在顶部。
- 右上角三个按钮：切换明暗主题、进入编辑模式、另存为 Markdown。
- 另存为 Markdown 默认导出嵌入的原始 `.md`，文件名同源文件；在编辑模式改过内容后，导出由页面内容转换出的 Markdown，嵌套列表和图片路径会保留，其余元数据可能有出入。
- 快捷键：`T` 切换主题，`/` 聚焦目录，`g` 加数字跳到第 n 节，`Option+E` 编辑，`Option+S` 保存。

页面不引用 Google Fonts 等任何外部资源，正文、界面和代码字体都用系统字体，中文依次回退到 PingFang SC、Hiragino Sans GB、Microsoft YaHei、Noto Sans CJK SC。

## 只剩 HTML 时

```bash
node <本技能目录>/extract.mjs <report.html> [report.md] [--force]
```

从 HTML 里嵌入的 `<script id="source-md">` 取回原始 Markdown；目标文件已存在时需要 `--force`。

## 不支持

- 正文里的 HTML 会被转义，不能写自定义 CSS 或脚本。
- 一份报告一个 HTML 文件，没有报告索引、审阅评论或本地服务。

## 文件

- `render.mjs`：渲染器。
- `template.html`：页面模板，渲染器替换其中的占位块。
- `extract.mjs`：从 HTML 取回 Markdown。
- `*.test.mjs`：测试，运行 `node --test <本技能目录>/*.test.mjs`。
- `examples/`：图片内嵌的样例。
- `LICENSE`、[SOURCE.md](SOURCE.md)：上游许可证，以及来源和本 fork 的改动清单。
