import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const skillDir = path.dirname(fileURLToPath(import.meta.url));
const RENDER = process.env.REPORT_RENDER ? path.resolve(process.env.REPORT_RENDER) : path.join(skillDir, 'render.mjs');
const TEMPLATE = fs.readFileSync(path.join(path.dirname(RENDER), 'template.html'), 'utf8');

const FRONTMATTER = '---\ntitle: Fixture\nsummary: Test.\ngenerated_by: node:test\ndate: 2026-12-16\nstatus: draft\n---\n\n';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';

function run(body, { files = {}, args, frontmatter = FRONTMATTER, mdName = 'report.md', cwd } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-render-'));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const input = path.join(dir, mdName);
  fs.mkdirSync(path.dirname(input), { recursive: true });
  fs.writeFileSync(input, frontmatter + body, 'utf8');
  const output = path.join(dir, 'out.html');
  const res = spawnSync('node', [RENDER, ...(args ? args(input, output, dir) : [input, output])], {
    encoding: 'utf8',
    cwd: cwd || os.tmpdir(),
  });
  const html = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
  return { ...res, dir, input, output, html };
}

function article(html) {
  const m = html.match(/<article class="article">([\s\S]*?)<\/article>/);
  assert.ok(m, 'article element missing');
  return m[1]
    .replace(/<textarea id="source-md"[\s\S]*?<\/textarea>/, '')
    .replace(/ data-report-block-id="[^"]*"/g, '')
    .replace(/>\s+</g, '><');
}

function ids(html) {
  return [...html.replace(/<script[\s\S]*?<\/script>|<textarea[\s\S]*?<\/textarea>/g, '').matchAll(/\sid="([^"]*)"/g)].map(m => m[1]);
}

function tocHrefs(html) {
  const toc = html.match(/<div class="toc" id="toc">([\s\S]*?)<\/div>/);
  assert.ok(toc, 'toc missing');
  return [...toc[1].matchAll(/<a class="toc__link" href="#([^"]*)"/g)].map(m => m[1]);
}

// ---------- review server, comments and report index are gone ----------

test('render writes only the requested HTML file, no index.json or index.html', () => {
  const r = run('## Section\n\nBody.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(r.dir).sort(), ['out.html', 'report.md']);
});

test('render never starts a review server or opens a browser', () => {
  const src = fs.readFileSync(RENDER, 'utf8');
  assert.doesNotMatch(src, /node:child_process|node:net|review\.mjs/);
});

test('template carries no review, comment or report-switcher machinery', () => {
  for (const needle of ['review-tray', 'review-rail', 'review-comment-toggle', 'review-mode-banner', 'report-comment',
    'report-switcher', 'report-index', '/api/comments', '/api/source', 'index.html', 'data-review-mode']) {
    assert.ok(!TEMPLATE.includes(needle), `template still mentions ${needle}`);
  }
});

test('report has no topbar, theme switch, edit mode or Save as MD, and is always light', () => {
  const r = run('## Section\n\nBody.\n');
  assert.equal(r.status, 0, r.stderr);
  for (const needle of ['class="topbar', 'theme-toggle', 'edit-toggle', 'save-md', 'edit-status', 'data-edit-mode',
    'contentEditable', 'domToMarkdown', 'id="toast"', 'end-actions', 'data-theme', 'prefers-color-scheme',
    'report-theme', 'Save this report as Markdown']) {
    assert.ok(!r.html.includes(needle), `rendered report still contains ${needle}`);
  }
  assert.match(r.html, /<meta name="color-scheme" content="light">/);
});

// ---------- system fonts, no external resources ----------

test('rendered HTML references no external resources', () => {
  const r = run('## Section\n\nBody with `code`.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.html, /<link\b[^>]*href=["']?(?:https?:)?\/\//i);
  assert.doesNotMatch(r.html, /\bsrc=["']?(?:https?:)?\/\//i);
  assert.doesNotMatch(r.html, /url\(\s*["']?(?:https?:)?\/\//i);
  assert.doesNotMatch(r.html, /@import/i);
});

test('font stacks are system fonts with CJK fallbacks', () => {
  for (const name of ['--font-body', '--font-ui', '--font-mono']) {
    const m = TEMPLATE.match(new RegExp(`${name}:\\s*([^;]+);`));
    assert.ok(m, `${name} missing`);
    const stack = m[1];
    assert.doesNotMatch(stack, /Newsreader|'Inter'|JetBrains Mono/, `${name} still names a web font`);
    assert.match(stack, /PingFang SC/, `${name} lacks PingFang SC`);
    assert.match(stack, /Microsoft YaHei/, `${name} lacks Microsoft YaHei`);
    assert.match(stack, /Noto Sans CJK SC/, `${name} lacks Noto Sans CJK SC`);
  }
});

test('body and UI text use the system default font, code uses the system monospace', () => {
  const stack = (name) => TEMPLATE.match(new RegExp(`${name}:\\s*([^;]+);`))[1];
  for (const name of ['--font-body', '--font-ui']) {
    assert.match(stack(name), /^system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI'/, `${name} must start with the system UI font`);
    assert.doesNotMatch(stack(name), /Iowan|Palatino|Charter|Georgia/, `${name} still names a serif book font`);
    assert.match(stack(name), /sans-serif$/);
  }
  assert.match(stack('--font-mono'), /^ui-monospace/);
});

test('wide tables scroll inside their own box at every width', () => {
  const rule = TEMPLATE.match(/\n\.table-wrap \{([^}]*)\}/);
  assert.ok(rule, '.table-wrap base rule missing');
  assert.match(rule[1], /overflow-x:\s*auto/);
});

test('desktop layout pins the ToC to the left and gives the article the rest of the width', () => {
  const desktop = TEMPLATE.match(/@media \(min-width: 1024px\) \{\s*\.layout \{([^}]*)\}/);
  assert.ok(desktop, 'desktop .layout rule missing');
  assert.match(desktop[1], /grid-template-columns:\s*220px minmax\(0, 1fr\);/);
  assert.match(desktop[1], /justify-content:\s*start/);
  assert.doesNotMatch(TEMPLATE, /grid-template-columns:\s*220px minmax\(0, 68ch\) 240px/, 'right rail column still present');
  const article = TEMPLATE.match(/\n\.article \{([^}]*)\}/);
  assert.ok(article, '.article rule missing');
  assert.doesNotMatch(article[1], /max-width:\s*68ch/);
});

test('inline code in table cells wraps so tables fit the article width', () => {
  assert.match(TEMPLATE, /th code, td code \{[^}]*white-space:\s*normal/);
  assert.match(TEMPLATE, /td:first-child code \{[^}]*white-space:\s*nowrap/);
  assert.doesNotMatch(TEMPLATE, /calc\(50vw \+ 34ch/, 'old right-rail table breakout still present');
});

// ---------- CJK anchors ----------

test('CJK headings get ids that keep the characters, and the ToC links to them', () => {
  const r = run('## 一、结论\n\nA.\n\n### 3.1 总表\n\nB.\n\n## 二、起因样本\n\nC.\n');
  assert.equal(r.status, 0, r.stderr);
  const hrefs = tocHrefs(r.html);
  assert.deepEqual(hrefs, ['一结论', '31-总表', '二起因样本']);
  for (const id of hrefs) assert.ok(ids(r.html).includes(id), `no element with id ${id}`);
});

test('heading ids are non-empty and unique within the page', () => {
  const r = run('## 背景\n\nA.\n\n### 背景\n\nB.\n\n## 背景\n\nC.\n\n## ？？？\n\nD.\n\n## toc\n\nE.\n\n## Footnotes\n\nF.[^1]\n\n[^1]: note\n');
  assert.equal(r.status, 0, r.stderr);
  const hrefs = tocHrefs(r.html);
  assert.equal(hrefs.length, 6);
  assert.ok(hrefs.every(Boolean), `empty id in ${hrefs}`);
  const all = ids(r.html);
  assert.equal(new Set(all).size, all.length, `duplicate ids: ${all}`);
  for (const id of hrefs) assert.equal(all.filter(x => x === id).length, 1, `ToC target ${id} must exist exactly once`);
});

// ---------- nested lists ----------

test('ordered list with two levels of nested sub-lists', () => {
  const r = run('1. **A.** one\n   - B1\n     - deep\n   - B2\n2. two\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html),
    /<ol><li><strong>A\.<\/strong> one<ul><li>B1<ul><li>deep<\/li><\/ul><\/li><li>B2<\/li><\/ul><\/li><li>two<\/li><\/ol>/);
});

test('unordered list with a nested ordered list', () => {
  const r = run('- a\n  1. x\n  2. y\n- b\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html), /<ul><li>a<ol><li>x<\/li><li>y<\/li><\/ol><\/li><li>b<\/li><\/ul>/);
});

test('indented continuation paragraph stays inside its list item', () => {
  const r = run('1. first\n   - sub\n\n   Trailing paragraph.\n2. second\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html), /<ol><li>first<ul><li>sub<\/li><\/ul><p>Trailing paragraph\.<\/p><\/li><li>second<\/li><\/ol>/);
});

test('blank lines between ordered items keep one list and its numbering', () => {
  const r = run('3. a\n\n4. b\n\n5. c\n\nAfter.\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<ol start="3"><li>a<\/li><li>b<\/li><li>c<\/li><\/ol><p[^>]*>After\.<\/p>/);
  assert.equal(a.match(/<ol/g).length, 1);
});

// ---------- image embedding ----------

test('local SVG and raster images are embedded as data URIs inside a framed figure', () => {
  const r = run('![风险分布](figs/risk.svg)\n\n![Photo](figs/a.png)\n', {
    files: { 'figs/risk.svg': SVG, 'figs/a.png': PNG_1PX },
  });
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  const svg = a.match(/<figure class="framed"><div class="zoomable"[^>]*><img src="data:image\/svg\+xml;base64,([^"]+)" alt="风险分布"[^>]*><\/div><figcaption>风险分布<\/figcaption><\/figure>/);
  assert.ok(svg, 'svg figure not embedded');
  assert.equal(Buffer.from(svg[1], 'base64').toString('utf8'), SVG);
  const png = a.match(/<img src="data:image\/png;base64,([^"]+)" alt="Photo"/);
  assert.ok(png, 'png not embedded');
  assert.deepEqual(Buffer.from(png[1], 'base64'), PNG_1PX);
  assert.ok(!r.html.includes('src="figs/'), 'a local path leaked into the output');
});

test('every supported raster extension gets its MIME type', () => {
  const cases = { 'a.jpg': 'image/jpeg', 'b.jpeg': 'image/jpeg', 'c.gif': 'image/gif', 'd.webp': 'image/webp', 'e.PNG': 'image/png' };
  const body = Object.keys(cases).map(f => `![${f}](${f})\n`).join('\n');
  const files = Object.fromEntries(Object.keys(cases).map(f => [f, PNG_1PX]));
  const r = run(body, { files });
  assert.equal(r.status, 0, r.stderr);
  for (const [file, mime] of Object.entries(cases)) {
    assert.ok(r.html.includes(`src="data:${mime};base64,`) && r.html.includes(`alt="${file}"`), `${file} not embedded as ${mime}`);
  }
});

test('image paths resolve against the Markdown file, not the working directory', () => {
  const r = run('![x](x.svg)\n', { mdName: 'nested/dir/report.md', files: { 'nested/dir/x.svg': SVG }, cwd: os.homedir() });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.html, /src="data:image\/svg\+xml;base64,/);
});

test('remote image URLs are left as they are', () => {
  const r = run('![remote](https://example.com/a.png)\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html), /<img src="https:\/\/example\.com\/a\.png" alt="remote"/);
});

test('a missing local image fails the render and writes nothing', () => {
  const r = run('![gone](figs/missing.svg)\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /missing\.svg/);
  assert.ok(!fs.existsSync(r.output), 'output must not be written');
});

test('an unsupported local image type fails the render', () => {
  const r = run('![doc](a.pdf)\n', { files: { 'a.pdf': 'x' } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /a\.pdf/);
});

test('#anchor image placeholders are rejected with a pointer to local SVG files', () => {
  const r = run('![chart](#chart-risk)\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /#chart-risk/);
  assert.match(r.stderr, /svg/i);
});

// ---------- output path ----------

test('output path is required', () => {
  const r = run('## A\n\nB.\n', { args: input => [input] });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Usage/);
  assert.deepEqual(fs.readdirSync(r.dir), ['report.md']);
});

test('a missing output directory is created', () => {
  const r = run('## A\n\nB.\n', { args: (input, _out, dir) => [input, path.join(dir, 'new', 'deeper', 'r.html')] });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(r.dir, 'new', 'deeper', 'r.html')));
});

test('output path equal to the input is refused', () => {
  const r = run('## A\n\nB.\n', { args: input => [input, input] });
  assert.notEqual(r.status, 0);
  assert.match(fs.readFileSync(r.input, 'utf8'), /^---\ntitle: Fixture/);
});

// ---------- Chinese reports without frontmatter ----------

test('without frontmatter the leading H1 becomes the title', () => {
  const r = run('# 网络错误调研\n\n日期：2026-12-14\n\n## 一、结论\n\n正文。\n', { frontmatter: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.html, /<title>网络错误调研<\/title>/);
  assert.match(r.html, /<header class="article-header">[\s\S]*<h1>网络错误调研<\/h1>/);
  assert.equal((article(r.html).match(/<h1/g) || []).length, 1, 'H1 must not repeat in the body');
  assert.match(r.html, /<html lang="zh-CN"/);
});

// ---------- embedded source ----------

function embedBlock(html) {
  const m = html.match(/<textarea id="source-md"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(m, 'embedded source block missing');
  return m[1];
}

function embeddedSource(html) {
  return embedBlock(html).replace(/^\n/, '').replace(/&(lt|amp);/g, (_, e) => (e === 'lt' ? '<' : '&'));
}

test('$-sequences in the report are copied literally, not as replacement patterns', () => {
  const r = run("## A\n\nPrice $& and $' here.\n");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(article(r.html).includes('Price $&amp; and $&#39; here.'), 'article text altered');
  assert.ok(embeddedSource(r.html).includes("Price $& and $' here."), 'embedded source altered');
});

const ROUND_TRIP = {
  'comment opener before a script tag': '# 注释\n\n正文提到 HTML 注释写法 `<!--` 与标签 `<script>`。\n\n## 一节\n\n内容。\n',
  'literal escaped script end tag': '# t\n\n## A\n\n字面写法 `<\\/script>` 是 JS 里常见的转义。\n',
  'raw script end tag in code': '# t\n\n## A\n\n```html\n<script>x()</script>\n```\n',
  'textarea end tag and entities': '# t\n\n## A\n\n`</textarea>` 和 `&lt;` 与 `&amp;amp;`。\n',
  'leading blank line and no trailing newline': '\n# t\n\n## A\n\nend',
};

for (const [name, md] of Object.entries(ROUND_TRIP)) {
  test(`embedded source round-trips byte for byte: ${name}`, () => {
    const r = run(md, { frontmatter: '' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!embedBlock(r.html).includes('<'), 'a raw < inside the embed can open or close markup');
    assert.equal(embeddedSource(r.html), md);
    const back = path.join(r.dir, 'back.md');
    const x = spawnSync('node', [path.join(path.dirname(RENDER), 'extract.mjs'), r.output, back], { encoding: 'utf8' });
    assert.equal(x.status, 0, x.stderr);
    assert.equal(fs.readFileSync(back, 'utf8'), md);
  });
}

// ---------- language versions ----------

const ZH_MD = '---\ntitle: 中文标题\nstatus: draft\n---\n\n## 一、结论\n\n中文正文。[^1]\n\n[^1]: 中文脚注。\n';

function runBilingual(enBody = '## Findings\n\nEnglish body.[^1]\n\n[^1]: English note.\n') {
  return run(enBody, {
    files: { 'report.zh.md': ZH_MD },
    args: (input, output, dir) => [input, path.join(dir, 'report.zh.md'), output],
  });
}

test('several inputs render one page per language, the first shown by default', () => {
  const r = runBilingual();
  assert.equal(r.status, 0, r.stderr);
  const panes = [...r.html.matchAll(/<div class="lang-pane" data-lang="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(panes, ['en', 'zh-CN', 'en', 'zh-CN'], 'one ToC pane and one article pane per language');
  assert.match(r.html, /<title>Fixture<\/title>/);
  assert.match(r.html, /<html lang="en"/);
  const sw = r.html.match(/<nav class="lang-switch"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(sw, 'language switch missing');
  const links = [...sw[1].matchAll(/<a href="\?lang=([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(links, [['en', 'EN'], ['zh-CN', '中文']]);
  assert.match(r.html, /<h1>Fixture<\/h1>[\s\S]*English body[\s\S]*English note/);
  assert.match(r.html, /<h1>中文标题<\/h1>[\s\S]*中文正文[\s\S]*中文脚注/);
});

test('each language keeps its own embedded source, and extract.mjs picks one with --lang', () => {
  const r = runBilingual();
  assert.equal(r.status, 0, r.stderr);
  const extract = path.join(path.dirname(RENDER), 'extract.mjs');
  const en = path.join(r.dir, 'en.md');
  const zh = path.join(r.dir, 'zh.md');
  let x = spawnSync('node', [extract, r.output, en], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  assert.equal(fs.readFileSync(en, 'utf8'), fs.readFileSync(r.input, 'utf8'));
  x = spawnSync('node', [extract, r.output, zh, '--lang=zh-CN'], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  assert.equal(fs.readFileSync(zh, 'utf8'), ZH_MD);
});

test('a single input has no language switch or language panes', () => {
  const r = run('## Section\n\nBody.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.html.includes('class="lang-switch"'), 'single-language report shows a switch');
  assert.ok(!r.html.includes('class="lang-pane"'), 'single-language report has language panes');
});

test('two inputs in the same language are rejected', () => {
  const r = run('## A\n\nEnglish.\n', {
    files: { 'other.md': '---\ntitle: Other\nstatus: draft\n---\n\n## B\n\nAlso English.\n' },
    args: (input, output, dir) => [input, path.join(dir, 'other.md'), output],
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /same language/);
});

// ---------- code blocks ----------

function codeTexts(html) {
  return [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map(m => m[1]
    .replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[e])));
}

test('highlighted code shows exactly the source text', () => {
  const blocks = {
    js: "const s = 'hello'; // 注释\nlet n = 42;\n// full-line comment with \"quote\" and 'x'",
    py: '# comment with "quote"\nx = "abc"\nif x in y: return None',
    bash: "# 列表里的代码块\necho 'hi' \"$HOME\" 3",
    yaml: "# note: 'a'\nkey: \"v\" # trailing",
    sql: "-- c 'q'\nselect 'a' from t where n = 1",
    '': '<b>plain</b> & "q"',
  };
  const body = Object.entries(blocks).map(([lang, code]) => '```' + lang + '\n' + code + '\n```\n').join('\n');
  const r = run('## A\n\n' + body);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), Object.values(blocks));
  assert.doesNotMatch(article(r.html), /class=class|&amp;#39;|"tk-[a-z]+">"/);
});

// ---------- excerpts and includes ----------

const SRC_META = '---\ntitle: Fixture\nstatus: draft\nsrc_root: src\n---\n';
const excerpt = (ref, lang = '') => '```excerpt' + (lang && ' ' + lang) + '\n' + ref + '\n```\n';

function extractSource(r) {
  const back = path.join(r.dir, 'back.md');
  const x = spawnSync('node', [path.join(path.dirname(RENDER), 'extract.mjs'), r.output, back], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  return fs.readFileSync(back, 'utf8');
}

test('excerpt preserves source line endings, whitespace and literals, and extracts as written', () => {
  const body = excerpt('repo/A & B.swift:2-4').replaceAll('\n', '\r\n');
  const code = '\tlet s = "</code>&"  \r\n\r\n  // $&  ';
  const r = run(body, {
    mdName: 'docs/report.md', frontmatter: SRC_META,
    files: { 'docs/src/repo/A & B.swift': 'before\n' + code + '\nafter' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html), /<p class="source">Source: repo\/A &amp; B.swift:2-4<\/p><div class="codeblock">/);
  assert.match(r.html, /class="codeblock__path">A &amp; B.swift:2-4<\/span>/);
  assert.match(r.html, /class="tk-kw">let<\/span>/);
  assert.deepEqual(codeTexts(r.html), [code]);
  assert.equal(extractSource(r), SRC_META + body);
});

test('excerpt highlighting never splits a CRLF across HTML tags', () => {
  const code = '// comment\r\nreturn 1;';
  const r = run(excerpt('a.ts:1-2'), { frontmatter: SRC_META, files: { 'src/a.ts': code + '\r\n' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html.replace(/\r\n?/g, '\n')), ['// comment\nreturn 1;']);
  assert.deepEqual(codeTexts(r.html), [code]);
});

test('excerpt treats backtick fences in Dart documentation as literal code', () => {
  const code = '  /// ```json\n  /// {"error": "<missing>"}\n  /// ```';
  const block = excerpt('interceptor.dart:2-4');
  const r = run(block, { frontmatter: SRC_META, files: { 'src/interceptor.dart': 'before\n' + code + '\nafter' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), [code]);
  assert.equal(extractSource(r), SRC_META + block);
});

test('excerpt generates the same code block HTML as a handwritten fence, including a final blank line', () => {
  const code = '  let x = 1\n  // keep spaces  \n\n';
  const r = run(excerpt('a.swift:1-3') + '```swift a.swift:1-3\n' + code + '```\n', {
    frontmatter: SRC_META, files: { 'src/a.swift': code },
  });
  assert.equal(r.status, 0, r.stderr);
  const blocks = r.html.match(/<div class="codeblock">[\s\S]*?<\/pre><\/div>/g);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0], blocks[1]);
});

test('excerpt strips the UTF-8 BOM at the start of a source file only', () => {
  const r = run(excerpt('a.js:1-2'), { frontmatter: SRC_META, files: { 'src/a.js': '\uFEFFone\n\uFEFFtwo' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), ['one\n\uFEFFtwo']);
});

test('excerpt infers the language by extension, allows overrides and leaves unknown types plain', () => {
  const types = { swift: 'swift', kt: 'kt', java: 'java', m: 'objc', js: 'js', ts: 'ts', tsx: 'tsx',
    dart: 'dart', xml: 'xml', json: 'json', gradle: 'gradle', kts: 'kt' };
  const files = { 'src/foo.txt': 'const 42', 'src/foo.JS': 'const 42' };
  let body = '';
  for (const ext of Object.keys(types)) {
    files['src/foo.' + ext] = 'return 42';
    body += excerpt(`foo.${ext}:1-1`);
  }
  const r = run(body + excerpt('foo.JS:1-1', 'ts') + excerpt('foo.txt:1-1'), { files, frontmatter: SRC_META });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([...r.html.matchAll(/class="codeblock__lang">([^<]+)/g)].map(m => m[1]), [...Object.values(types), 'ts']);
  assert.match(r.html, /<pre><code>const 42<\/code><\/pre>/);
});

test('excerpt CLI root resolves from cwd and overrides each language root; captions follow the document', () => {
  const body = excerpt('a.kt:1-1');
  const r = run(body, {
    frontmatter: SRC_META,
    files: { 'src/a.kt': 'wrong', 'snapshot/a.kt': 'right', 'zh.md': '# 标题\n' + body,
      'fr.md': '---\ntitle: Test\nlang: fr\n---\n' + body },
    args: (input, output, dir) => ['--src-root', path.relative(os.tmpdir(), path.join(dir, 'snapshot')),
      input, path.join(dir, 'zh.md'), path.join(dir, 'fr.md'), output],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), ['right', 'right', 'right']);
  assert.deepEqual([...r.html.matchAll(/<p class="source">([^<]+)/g)].map(m => m[1]),
    ['Source: a.kt:1-1', '出处：a.kt:1-1', 'Source: a.kt:1-1']);
});

test('excerpt captions use traditional Chinese for Taiwan, Hong Kong and Hant tags', () => {
  const langs = ['zh', 'zh-Hans', 'zh-TW', 'zh-HK', 'zh-Hant', 'zh-Hant-MO'];
  const r = run(excerpt('a.js:1-1'), {
    frontmatter: SRC_META.replace('title:', 'lang: zh\ntitle:'),
    files: { 'src/a.js': 'x', ...Object.fromEntries(langs.slice(1).map(lang =>
      [`${lang}.md`, SRC_META.replace('title:', `lang: ${lang}\ntitle:`) + excerpt('a.js:1-1')])) },
    args: (input, output, dir) => [input, ...langs.slice(1).map(lang => path.join(dir, `${lang}.md`)), output],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([...r.html.matchAll(/<p class="source">([^<]+)/g)].map(m => m[1]),
    ['出处', '出处', '出處', '出處', '出處', '出處'].map(label => `${label}：a.js:1-1`));
});

test('excerpt accepts --src-root=DIR', () => {
  const r = run(excerpt('a.js:1-1'), {
    files: { 'src/a.js': 'ok' },
    args: (input, output, dir) => [input, output, `--src-root=${path.join(dir, 'src')}`],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), ['ok']);
});

test('excerpt accepts a symlink as the source root', () => {
  const r = run(excerpt('a.js:1-1'), {
    files: { 'snapshot/a.js': 'ok' },
    args: (input, output, dir) => {
      const link = path.join(fs.realpathSync(dir), 'src');
      fs.symlinkSync(path.join(dir, 'snapshot'), link, 'dir');
      return ['--src-root', link, input, output];
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codeTexts(r.html), ['ok']);
});

function failsWithoutOutput(r, file, ref, reason) {
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(file), r.stderr);
  assert.ok(r.stderr.includes(ref), r.stderr);
  assert.match(r.stderr, reason);
  assert.ok(!fs.existsSync(r.output));
}

for (const [ref, reason] of [
  ['missing.js:1-1', /not found|ENOENT/i], ['a.js:0-1', /start/i], ['a.js:2-1', /start/i],
  ['a.js:2-3', /2 lines/i], ['empty:1-1', /0 lines/i],
  ['a.js:2', /path:start-end/i], ['a.js:2-2\nextra', /one line/i], ['../outside:1-1', /outside/i],
]) {
  test(`excerpt rejects ${JSON.stringify(ref)} without writing HTML`, () => {
    const r = run(excerpt(ref), { frontmatter: SRC_META, files: { 'src/a.js': '  ```js\nend\n', 'src/empty': '', outside: 'x' } });
    failsWithoutOutput(r, 'report.md', ref, reason);
  });
}

test('excerpt needs an explicit source root', () => {
  const r = run(excerpt('a.js:1-1'), { files: { 'a.js': 'x' } });
  failsWithoutOutput(r, 'report.md', 'a.js:1-1', /--src-root/);
});

test('include expands nested paths before heading and excerpt parsing; extraction needs no fragments', () => {
  const block = excerpt('a.js:1-2');
  const literal = '```md\n:::include missing.md\n```\n';
  const r = run('## Start\r\n:::include parts/one.md\r\n:::include parts/one.md\r\n' + literal, {
    frontmatter: SRC_META,
    files: { 'parts/one.md': '### Intro\n:::include more/two.md', 'parts/more/two.md': block,
      'src/a.js': '  const x = 1;\n:::include literal.md' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tocHrefs(r.html), ['start', 'intro', 'intro-2']);
  assert.match(article(r.html), /<h3 id="intro-2">Intro/);
  assert.equal(extractSource(r), SRC_META + '## Start\r\n' + ('### Intro\n' + block).repeat(2) + literal);
  assert.deepEqual(codeTexts(r.html), ['  const x = 1;\n:::include literal.md', '  const x = 1;\n:::include literal.md', ':::include missing.md']);
});

test('include strips a UTF-8 BOM before parsing and embedding the first heading', () => {
  const r = run('Intro\n:::include part.md\n', { files: { 'part.md': '\uFEFF## Section\n' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tocHrefs(r.html), ['section']);
  assert.equal(embeddedSource(r.html), FRONTMATTER + 'Intro\n## Section\n');
});

test('include keeps a fragment without a final newline separate from the next parent line', () => {
  const r = run(':::include part.md\r\n## Next\n', { files: { 'part.md': 'last' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tocHrefs(r.html), ['next']);
  assert.equal(embeddedSource(r.html), FRONTMATTER + 'last\r\n## Next\n');
});

test('include rejects an unclosed fence in a nested fragment before it consumes the parent', () => {
  const r = run(':::include part.md\nafter\n:::include next.md\n', {
    files: { 'part.md': ':::include inner.md\n', 'inner.md': '```js\ncode\n', 'next.md': '## Next\n' },
  });
  failsWithoutOutput(r, 'inner.md', 'fence', /unclosed/i);
});

const badExcerpt = excerpt('bad.kt:1-3');
for (const [name, root, part] of [
  ['details', ':::details D\n:::include part.md\n:::\n', badExcerpt],
  ['LEGEND', '## Intro\n\n:::include part.md\n', '> [LEGEND]\n' + badExcerpt.replace(/^(.+)/gm, '> $1')],
  ['list', '## Intro\n\n:::include part.md\n', '- item\n' + badExcerpt.replace(/^(.+)/gm, '  $1')],
  ['leading title', '# Title\r\n\r\n:::include part.md\n', badExcerpt],
]) {
  test(`include attributes an excerpt error to the right file after the ${name} offset`, () => {
    const r = run(root, { frontmatter: name === 'leading title' ? '' : FRONTMATTER, files: { 'part.md': part } });
    failsWithoutOutput(r, 'part.md', 'bad.kt:1-3', /--src-root/);
  });
}

test('include errors identify the fragment containing a bad excerpt', () => {
  const r = run('# Title\n:::include part.md\n', {
    frontmatter: '', files: { 'part.md': ':::details Example\n' + excerpt('bad.kt:1-3') + ':::\n' },
  });
  failsWithoutOutput(r, 'part.md', 'bad.kt:1-3', /--src-root/);
});

for (const [ref, files, reason] of [
  ['missing.md', {}, /not found|ENOENT/i],
  ['part.txt', { 'doc/part.txt': '## Section' }, /\.md file/i],
  ['part.md', { 'doc/part.md': '---\r\ntitle: Part\r\n---\r\n## Heading' }, /frontmatter/i],
  ['report.md', {}, /cycle|circular/i],
  ['part.md', { 'doc/part.md': ':::include report.md' }, /cycle|circular/i],
  ['../doc-other/out.md', { 'doc-other/out.md': '## Not allowed' }, /outside/i],
]) {
  test(`include rejects ${ref} (${reason})`, () => {
    const r = run(`:::include ${ref}\n`, { mdName: 'doc/report.md', files });
    failsWithoutOutput(r, 'report.md', ref, reason);
  });
}

for (const kind of ['excerpt', 'include']) {
  test(`${kind} refuses to overwrite a referenced file with the output`, () => {
    const body = kind === 'excerpt' ? excerpt('a.md:1-1') : ':::include src/a.md\n';
    const r = run(body, {
      frontmatter: SRC_META, files: { 'src/a.md': 'original' },
      args: (input, output, dir) => [input, path.join(dir, 'src/a.md')],
    });
    failsWithoutOutput(r, 'report.md', 'a.md', /output/i);
    assert.equal(fs.readFileSync(path.join(r.dir, 'src/a.md'), 'utf8'), 'original');
  });

  test(`${kind} rejects a symlink pointing outside its root`, () => {
    const body = kind === 'excerpt' ? excerpt('link.md:1-1') : ':::include link.md\n';
    const r = run(body, {
      mdName: 'doc/report.md', frontmatter: SRC_META, files: { 'outside.md': 'secret', 'doc/src/a': '' },
      args: (input, output, dir) => {
        const link = kind === 'excerpt' ? 'doc/src/link.md' : 'doc/link.md';
        fs.symlinkSync(path.join(dir, 'outside.md'), path.join(dir, link));
        return [input, output];
      },
    });
    failsWithoutOutput(r, 'report.md', 'link.md', /outside/i);
  });
}

// ---------- legend callout ----------

test('[LEGEND] renders its body as blocks in a quiet legend with no label', () => {
  const r = run('## A\n\n> [LEGEND] What the columns mean:\n>\n> - **Risk**: how likely, how bad.\n> - **Basis**: the code fact.\n\n> [NOTE] Plain note.\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<div class="legend" role="note"><p>What the columns mean:<\/p><ul><li><strong>Risk<\/strong>: how likely, how bad\.<\/li><li><strong>Basis<\/strong>: the code fact\.<\/li><\/ul><\/div>/);
  assert.doesNotMatch(a, /<div class="legend"[^>]*>[^]*?callout__label[^]*?<\/div>/);
  assert.match(a, /<blockquote class="callout" data-callout="note"><span class="callout__label">Note<\/span><p>Plain note\.<\/p><\/blockquote>/);
  assert.match(TEMPLATE, /\.legend\s*\{[^}]*font-size:\s*0\.875rem/);
});

test('[SOURCE] renders a small italic caption paragraph, not a callout', () => {
  const r = run('## A\n\n> [SOURCE] repo / path/File.swift:1-2\n\n```swift File.swift:1-2\nlet a = 1\n```\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<p class="source">repo \/ path\/File\.swift:1-2<\/p><div class="codeblock">/);
  assert.doesNotMatch(a, /data-callout="source"/);
  const rule = TEMPLATE.match(/\n\.source \{([^}]*)\}/);
  assert.ok(rule, '.source rule missing');
  assert.match(rule[1], /font-style:\s*italic/);
  assert.match(rule[1], /font-size:\s*0\.8125rem/);
});

test('<br> is a line break in table cells; other raw HTML stays escaped', () => {
  const r = run('## A\n\n| Status | Cell |\n|---|---|\n| 401 | **CSL**: one<br>**Plain**: two<br/>three `a<br>b` <b>x</b> |\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<strong>CSL<\/strong>: one<br><strong>Plain<\/strong>: two<br>three /);
  assert.match(a, /<code>a&lt;br&gt;b<\/code>/);
  assert.match(a, /&lt;b&gt;x&lt;\/b&gt;/);
});

// ---------- matrix explorer ----------

const MATRIX_FIXTURE = JSON.stringify({
  "rows": [{"id": "s401", "label": "401"}, {"id": "s503", "label": "503"}],
  "columns": [
    {"id": "a", "title": "repo-a", "group": "iOS"},
    {"id": "b", "title": "repo-b", "group": "Android"}
  ],
  "kinds": [{"id": "CSL", "label": "CSL"}, {"id": "BSOI", "label": "BSOI"}],
  "cells": {
    "a": {
      "s401": [{"kind": "CSL", "text": "Logs out on `401` </script><b>x</b> $& done", "inferred": false, "evidence": ["Sources/A.swift:12"]}],
      "s503": [{"kind": "BSOI", "text": "— no branch", "inferred": true, "evidence": [], "searched": ["503"]}]
    },
    "b": {
      "s401": [],
      "s503": []
    }
  },
  "ui": {"rows": "Status", "search": "Search"}
});

test('a matrix block embeds its JSON for the explorer and keeps it inert', () => {
  const r = run('## A\n\n```matrix\ndata/m.json\n```\n', { files: { 'data/m.json': MATRIX_FIXTURE } });
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  const m = a.match(/<div class="matrix" data-matrix><script type="application\/json" class="matrix__data">([\s\S]*?)<\/script>/);
  assert.ok(m, 'matrix container or data script missing');
  assert.deepEqual(JSON.parse(m[1]), JSON.parse(MATRIX_FIXTURE));
  assert.doesNotMatch(m[1], /<\/script|<b>/);
  assert.match(m[1], /\$&/);
  assert.equal((a.match(/<script/g) || []).length, 1);
  assert.match(TEMPLATE, /function initMatrix/);
  assert.match(TEMPLATE, /\.matrix\s*\{/);
  assert.match(TEMPLATE, /@media print[\s\S]*\.matrix\s*\{\s*display:\s*none/);
});

const MATRIX_BLOCK = '```matrix\nm.json\n```\n';

test('matrix static tables group plain string columns and escape all text except code spans', () => {
  const data = JSON.parse(MATRIX_FIXTURE);
  data.columns.push({ id: 'c', title: '<C>', group: 'iOS', note: 'Use `x` & y' });
  Object.assign(data.ui, { staticTitle: 'Print <all>', libLabel: 'SDK', whyLabel: 'Reason' });
  data.cells.a.s401[0].why = 'not inferred';
  data.cells.a.s401.push({
    kind: 'BSOI', text: 'Retry', lib: { text: '`<default>`' }, inferred: true, why: 'Missing & `x`',
  });
  const r = run(MATRIX_BLOCK, { files: { 'm.json': JSON.stringify(data) } });
  assert.equal(r.status, 0, r.stderr);
  const copy = r.html.match(/<\/noscript><\/div><details class="details"><summary>Print &lt;all&gt;<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(copy, 'collapsed copy missing below explorer');
  const tables = [...copy[1].matchAll(/<table>(.*?)<\/table>/gs)].map(m => m[1]);
  assert.equal(tables.length, 2);
  assert.match(copy[1], /iOS.*<table>.*repo-a.*<\/table>.*Android.*<table>.*repo-b/s);
  assert.match(tables[0], /<th>Status<\/th><th>repo-a<\/th><th>&lt;C&gt;<\/th>/);
  assert.ok(tables[0].includes('<td>401</td><td><strong>CSL</strong>: Logs out on <code>401</code> &lt;/script&gt;&lt;b&gt;x&lt;/b&gt; $&amp; done<br><strong>BSOI</strong>: Retry <em>SDK: <code>&lt;default&gt;</code></em> <em>Reason: Missing &amp; <code>x</code></em></td><td>—</td>'));
  assert.doesNotMatch(copy[1], /not inferred|<script|<b>/);
  assert.match(copy[1], /&lt;C&gt;: Use <code>x<\/code> &amp; y/);
  assert.match(tables[1], /<td>401<\/td><td>—<\/td><\/tr><tr><td>503<\/td><td>—<\/td>/);
});

test('matrix static false suppresses only that copy, leaving both explorers intact', () => {
  const off = { ...JSON.parse(MATRIX_FIXTURE), static: false, ui: { staticTitle: 'Hidden title' } };
  const r = run(MATRIX_BLOCK + '\n```matrix\noff.json\n```\n', {
    files: { 'm.json': MATRIX_FIXTURE, 'off.json': JSON.stringify(off) },
  });
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.equal((a.match(/class="matrix"/g) || []).length, 2);
  assert.equal((a.match(/<details class="details">/g) || []).length, 1);
  assert.match(a, /<summary>Static tables<\/summary>/);
  assert.doesNotMatch(a, /<summary>Hidden title/);
});

test('matrix language objects resolve exact, primary and first values for each Markdown language', () => {
  const data = JSON.parse(MATRIX_FIXTURE);
  data.rows[0].label = { en: 'Unauthorized', zh: '未授权' };
  data.columns[0] = { id: 'a', title: { fr: 'Premier', de: 'Erste' }, short: { en: 'A', zh: '甲' },
    group: { en: 'Phones', zh: '手机' }, note: { en: 'Note', zh: '备注' } };
  data.kinds[0].label = { en: 'Client', zh: '客户端' };
  data.cells.a.s401[0] = { kind: 'CSL', text: { en: 'Sign out', zh: '退出', 'zh-CN': '登出' },
    lib: { text: { en: 'Retry', zh: '重试' } }, inferred: true, why: { en: 'Unknown', zh: '未知' } };
  data.ui = { staticTitle: { en: 'Print', zh: '打印' }, libLabel: { zh: '库' }, whyLabel: { zh: '原因' },
    noscript: { en: 'Offline', zh: '离线' }, rows: { zh: '状态' }, search: { en: 'Find', zh: '查找' } };
  const r = run(MATRIX_BLOCK, {
    files: { 'm.json': JSON.stringify(data), 'zh.md': ZH_MD + '\n' + MATRIX_BLOCK },
    args: (input, output, dir) => [input, path.join(dir, 'zh.md'), output],
  });
  assert.equal(r.status, 0, r.stderr);
  const copies = [...r.html.matchAll(/<noscript>(.*?)<\/noscript><\/div><details class="details">(.*?)<\/details>/gs)];
  assert.equal(copies.length, 2);
  assert.match(copies[0][1], /Offline/);
  assert.match(copies[0][2], /Print.*Phones.*Premier.*Unauthorized.*Client.*Sign out.*Retry.*Unknown.*Note/s);
  assert.match(copies[1][1], /离线/);
  assert.match(copies[1][2], /打印.*手机.*状态.*Premier.*未授权.*客户端.*登出.*库: 重试.*原因: 未知.*备注/s);
  assert.doesNotMatch(copies[1][2], /Sign out|退出|\[object Object\]/);
  const single = run('## 中文\n\n' + MATRIX_BLOCK, { files: { 'm.json': JSON.stringify(data) } });
  assert.equal(single.status, 0, single.stderr);
  assert.match(article(single.html), /<summary>打印<\/summary>.*登出/s);
});

test('a single matrix localizes explorer fields without translating ids or evidence', () => {
  const data = JSON.parse(MATRIX_FIXTURE);
  data.static = false;
  data.columns[0].short = { en: 'A', zh: '甲' };
  data.ui.search = { en: 'Find', zh: '查找' };
  data.cells.a.s401[0].text = { en: 'Sign out', zh: '退出', 'zh-CN': '登出' };
  data.cells.a.s401[0].lib = { text: { en: 'Retry', zh: '重试' } };
  const render = () => run('## 中文\n\n' + MATRIX_BLOCK, { files: { 'm.json': JSON.stringify(data) } });
  const r = render();
  assert.equal(r.status, 0, r.stderr);
  const local = JSON.parse(r.html.match(/class="matrix__data">(.*?)<\/script>/s)[1]);
  assert.equal(local.columns[0].short, '甲');
  assert.equal(local.ui.search, '查找');
  assert.deepEqual(local.cells.a.s401[0], { ...data.cells.a.s401[0], text: '登出', lib: { text: '重试' } });
  data.cells.a.s401[0].lib.text = { en: 'Retry', zh: 1 };
  assert.match(render().stderr, /matrix.*lib/i);
  data.cells.a.s401[0].text = {};
  assert.match(render().stderr, /matrix.*has no "text"/i);
});

test('matrix translations reject malformed values with the field path before writing HTML', () => {
  const cases = [
    ['rows[0].label', {}, d => d.rows[0]],
    ['columns[0].title', { en: 1 }, d => d.columns[0]],
    ['columns[0].short', [], d => d.columns[0]],
    ['columns[0].group', null, d => d.columns[0]],
    ['columns[0].note', false, d => d.columns[0]],
    ['kinds[0].label', {}, d => d.kinds[0]],
    ['kinds[0].label', { en: 1 }, d => d.kinds[0]],
    ['kinds[0].short', { en: 'A', zh: [] }, d => d.kinds[0]],
    ['cells.a.s401[0].text', [1], d => d.cells.a.s401[0]],
    ['cells.a.s401[0].lib.text', {}, d => (d.cells.a.s401[0].lib = {})],
    ['cells.a.s401[0].why', { en: { x: 1 } }, d => d.cells.a.s401[0]],
    ['ui.search', ['Search'], d => d.ui],
    ['ui.staticTitle', { en: null }, d => d.ui],
  ];
  for (const [field, value, parent] of cases) {
    const data = JSON.parse(MATRIX_FIXTURE);
    parent(data)[field.split('.').at(-1)] = value;
    const r = run(MATRIX_BLOCK, { files: { 'm.json': JSON.stringify(data) } });
    assert.notEqual(r.status, 0, field);
    assert.ok(r.stderr.includes(`matrix m.json: ${field}`), r.stderr);
    assert.ok(!fs.existsSync(r.output), field);
  }
});

test('matrix translations match full and primary language tags case-insensitively', () => {
  const data = JSON.parse(MATRIX_FIXTURE);
  data.rows[0].label = { fr: 'First', ZH: 'Primary', 'zh-CN': 'Exact' };
  data.columns[0].title = { fr: 'First', ZH: 'Primary' };
  data.ui.staticTitle = { en: 'Print', 'zh-cn': '精确' };
  for (const lang of ['zh-cn', 'zh-CN']) {
    const r = run(MATRIX_BLOCK, {
      frontmatter: `---\ntitle: Fixture\nlang: ${lang}\n---\n`,
      files: { 'm.json': JSON.stringify(data) },
    });
    assert.equal(r.status, 0, r.stderr);
    const local = JSON.parse(r.html.match(/class="matrix__data">(.*?)<\/script>/s)[1]);
    assert.equal(local.rows[0].label, 'Exact');
    assert.equal(local.columns[0].title, 'Primary');
    assert.match(article(r.html), /<summary>精确<\/summary>.*<th>Primary<\/th>.*<td>Exact<\/td>/s);
  }
});

test('matrix print styles let wide static tables wrap instead of clipping columns', () => {
  const r = run(MATRIX_BLOCK, { files: { 'm.json': MATRIX_FIXTURE } });
  assert.equal(r.status, 0, r.stderr);
  const print = r.html.match(/@media print\s*\{(.*?)\n\}/s)[1];
  assert.match(print, /\.table-wrap\s*\{[^}]*overflow:\s*visible/);
  assert.match(print, /:is\(th, td\)\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere/);
  assert.match(print, /td:first-child code\s*\{[^}]*white-space:\s*normal/);
});

test('each language pane embeds its own localized matrix from the same file', () => {
  const data = JSON.parse(MATRIX_FIXTURE);
  data.rows[0].label = { en: 'Unauthorized', zh: '未授权' };
  data.cells.a.s503[0].text = { en: 'Offline', zh: '离线', 'zh-cn': '未联网' };
  data.ui.search = { en: 'Find', zh: '查找' };
  const r = run(MATRIX_BLOCK, {
    files: { 'm.json': JSON.stringify(data), 'zh.md': ZH_MD + '\n' + MATRIX_BLOCK },
    args: (input, output, dir) => [input, path.join(dir, 'zh.md'), output],
  });
  assert.equal(r.status, 0, r.stderr);
  const panes = article(r.html).split('<div class="lang-pane" data-lang="').slice(1);
  assert.equal(panes.length, 2);
  for (const [index, [lang, label, text, search]] of [
    ['en', 'Unauthorized', 'Offline', 'Find'], ['zh-CN', '未授权', '未联网', '查找'],
  ].entries()) {
    assert.ok(panes[index].startsWith(`${lang}"`));
    const scripts = [...panes[index].matchAll(/<div class="matrix" data-matrix><script type="application\/json" class="matrix__data">(.*?)<\/script>/gs)];
    assert.equal(scripts.length, 1, lang);
    assert.doesNotMatch(scripts[0][1], /</);
    const expected = JSON.parse(MATRIX_FIXTURE);
    expected.rows[0].label = label;
    expected.cells.a.s503[0].text = text;
    expected.ui.search = search;
    assert.deepEqual(JSON.parse(scripts[0][1]), expected);
  }
});

test('a matrix block with a missing file, bad JSON or an unknown kind fails with a message', () => {
  const missing = run('## A\n\n```matrix\nnope.json\n```\n');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /matrix.*not found/i);
  const bad = run('## A\n\n```matrix\nm.json\n```\n', { files: { 'm.json': '{oops' } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /matrix.*JSON/i);
  const obj = JSON.parse(MATRIX_FIXTURE);
  obj.cells.a.s401[0].kind = 'NOPE';
  const badState = JSON.parse(MATRIX_FIXTURE);
  badState.cells.a.s401[0].state = 'weird';
  const st = run('## A\n\n```matrix\nm.json\n```\n', { files: { 'm.json': JSON.stringify(badState) } });
  assert.notEqual(st.status, 0);
  assert.match(st.stderr, /matrix.*state/i);
  const kind = run('## A\n\n```matrix\nm.json\n```\n', { files: { 'm.json': JSON.stringify(obj) } });
  assert.notEqual(kind.status, 0);
  assert.match(kind.stderr, /matrix.*kind/i);
});

test('a matrix entry may carry a library note and a reason, and the explorer shows them', () => {
  assert.ok(TEMPLATE.includes('matrix__lib'), 'library note styling missing');
  assert.ok(TEMPLATE.includes("tx('libLabel'") && TEMPLATE.includes("tx('whyLabel'"), 'library and reason labels missing');
  const obj = JSON.parse(MATRIX_FIXTURE);
  obj.cells.a.s401[0].lib = { text: 'Lib 1.0 does X.', evidence: ['lib:Lib@1.0/a.js:1'] };
  const ok = run('## A\n\n```matrix\nm.json\n```\n', { files: { 'm.json': JSON.stringify(obj) } });
  assert.equal(ok.status, 0, ok.stderr);
  obj.cells.a.s401[0].lib = { evidence: [] };
  const bad = run('## A\n\n```matrix\nm.json\n```\n', { files: { 'm.json': JSON.stringify(obj) } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /matrix.*lib/i);
});

test('the matrix shows the inferred filter and legend line only when some entry is inferred', () => {
  assert.match(TEMPLATE, /const anyInferred = /, 'anyInferred flag missing');
  assert.match(TEMPLATE, /anyInferred \? \[toggle\(tx\('inferred', 'Inferred'\), 'inferred'\)\] : \[\]/, 'inferred filter is not gated');
  assert.match(TEMPLATE, /anyInferred \? \[\['handled', 'inferredHint', ' matrix__tile--inferred'\]\] : \[\]/, 'inferred legend line is not gated');
});

test('the matrix legend can explain each state with a hint from the ui strings', () => {
  for (const key of ['stateHandledHint', 'statePartialHint', 'stateGapHint', 'inferredHint']) {
    assert.ok(TEMPLATE.includes(key), key + ' missing');
  }
  assert.match(TEMPLATE, /\.matrix__meanings\s*\{/);
});

test('#### headings read as bold sub-headings, not small uppercase labels', () => {
  const rule = TEMPLATE.match(/\nh4 \{([^}]*)\}/);
  assert.ok(rule, 'h4 rule missing');
  assert.doesNotMatch(rule[1], /text-transform:\s*uppercase/);
  assert.match(rule[1], /font-size:\s*1\.125rem/);
  assert.match(rule[1], /font-weight:\s*600/);
  assert.match(rule[1], /color:\s*var\(--text\)/);
});

// ---------- collapsible blocks and merged table cells ----------

test(':::details renders a collapsed block whose body is full Markdown', () => {
  const r = run('## A\n\nIntro line.\n:::details Reference table\n\n| Kind | Name |\n|---|---|\n| X | `a` |\n\n- note\n:::\n\nAfter.\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<p>Intro line\.<\/p><details class="details"><summary>Reference table<\/summary><div class="table-wrap"><table>[^]*<\/table><\/div><ul><li>note<\/li><\/ul><\/details><p>After\.<\/p>/);
  assert.doesNotMatch(a, /<details[^>]*\sopen/);
});

test('equal neighbouring cells in a table\'s first column merge into one cell', () => {
  const r = run('## A\n\n| Kind | Name |\n|---|---|\n| X | a |\n| X | b |\n| Y | c |\n| X | d |\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<tbody><tr><td rowspan="2">X<\/td><td>a<\/td><\/tr><tr class="cont"><td>b<\/td><\/tr><tr><td>Y<\/td><td>c<\/td><\/tr><tr><td>X<\/td><td>d<\/td><\/tr><\/tbody>/);
  assert.match(TEMPLATE, /tr\.cont > td:first-child code\s*\{[^}]*white-space:\s*normal/);
});

// ---------- CJK line joins ----------

test('soft line breaks add no space between CJK text or after full-width punctuation; elsewhere they do', () => {
  const r = run('## A\n\n这是第一行中文，\n这是第二行中文。\nThen English\nwords and 中文\n继续 and\n中文 end.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(article(r.html), /这是第一行中文，这是第二行中文。Then English words and 中文继续 and 中文 end\./);
});

test('CJK soft breaks are joined in list items, callouts, definitions and footnotes too', () => {
  const r = run('## A\n\n- 列表第一行，\n  列表第二行。\n\n> [NOTE] 提示第一行，\n> 提示第二行。\n\n术语\n: 释义第一行，\n  释义第二行。\n\n正文[^1]。\n\n[^1]: 脚注第一行，\n    脚注第二行。\n');
  assert.equal(r.status, 0, r.stderr);
  const html = r.html.replace(/<textarea[\s\S]*?<\/textarea>/, '');
  for (const s of ['列表第一行，列表第二行。', '提示第一行，提示第二行。', '释义第一行，释义第二行。', '脚注第一行，脚注第二行。']) {
    assert.ok(html.includes(s), `missing joined text: ${s}`);
  }
});

test('the skill\'s own one-sentence-per-line SKILL.md renders without stray CJK spaces', () => {
  const skillMd = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const r = run(skillMd, { frontmatter: '', files: { 'examples/risk-distribution.svg': SVG } });
  assert.equal(r.status, 0, r.stderr);
  const text = article(r.html).replace(/<code>[\s\S]*?<\/code>/g, 'X').replace(/<[^>]+>/g, '');
  const cjk = '\\p{Script=Han}\\u3000-\\u303f\\uff00-\\uffef';
  const stray = text.match(new RegExp(`[${cjk}] [${cjk}]|[\\u3000-\\u303f\\uff00-\\uffef] \\S`, 'gu')) || [];
  assert.deepEqual(stray, []);
});

// ---------- links ----------

test('link text keeps inline code and bold', () => {
  const r = run('## A\n\n见 [`render.mjs`](https://example.com/render.mjs) 和 [**粗体链接**](https://example.com)。\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.ok(!a.includes('\u0000'), 'NUL placeholder leaked');
  assert.match(a, /<a href="https:\/\/example\.com\/render\.mjs"><code>render\.mjs<\/code><\/a>/);
  assert.match(a, /<a href="https:\/\/example\.com"><strong>粗体链接<\/strong><\/a>/);
});

test('relative links keep their href; script URLs are neutralised', () => {
  const r = run('## A\n\n[证据](evidence/log.txt)、[上级](../a.md#x)、[节](#a) 与 [坏](javascript:alert(1))。\n');
  assert.equal(r.status, 0, r.stderr);
  const a = article(r.html);
  assert.match(a, /<a href="evidence\/log\.txt">证据<\/a>/);
  assert.match(a, /<a href="\.\.\/a\.md#x">上级<\/a>/);
  assert.match(a, /<a href="#a">节<\/a>/);
  assert.doesNotMatch(a, /href="javascript:/);
});

// The browser drops leading/trailing C0 controls and spaces and every tab,
// CR and LF before it reads the scheme; these must all come out harmless.
const HOSTILE_LINKS = {
  a1: 'javascript:alert(1)',
  a2: 'JaVaScRiPt:alert(2)',
  a3: ' javascript:alert(3)',
  a4: 'java\tscript:alert(4)',
  a5: 'javascript&#58;alert(5)',
  a6: '&#106;avascript:alert(6)',
  a7: 'data:text/html,x',
  a8: 'vbscript:x',
  a9: '\u0001javascript:alert(9)',
  b1: '\u0000 \u001fjavascript:x',
  b2: 'jav\tas\tcript:x',
  b3: 'javascript:x\u0001 ',
};

function hrefs(html) {
  return Object.fromEntries([...article(html).matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(m => [m[2], m[1]]));
}

// What a browser will treat as the scheme of an href attribute value.
function browserScheme(attr) {
  const value = attr.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
  const url = value.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '');
  const m = url.match(/^([a-z][a-z0-9+.-]*):/i);
  return m ? m[1].toLowerCase() : '';
}

test('hostile link schemes are neutralised however they are disguised', () => {
  const body = Object.entries(HOSTILE_LINKS).map(([k, u]) => `[${k}](${u})`).join('\n\n');
  const r = run('## A\n\n' + body + '\n');
  assert.equal(r.status, 0, r.stderr);
  const got = hrefs(r.html);
  for (const k of Object.keys(HOSTILE_LINKS)) {
    assert.ok(k in got, `${k} missing`);
    assert.ok(['', 'http', 'https', 'mailto'].includes(browserScheme(got[k])), `${k} -> ${JSON.stringify(got[k])}`);
  }
  for (const k of ['a1', 'a2', 'a3', 'a4', 'a7', 'a8', 'a9', 'b1', 'b2', 'b3']) assert.equal(got[k], '#', k);
});

test('allowed links keep a scheme the browser reads the same way', () => {
  const r = run('## A\n\n[h]( https://example.com/a )\n\n[m](MAILTO:x@example.com)\n\n[p](//example.com/x)\n\n[r](evidence/log.txt)\n');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(hrefs(r.html), { h: 'https://example.com/a', m: 'MAILTO:x@example.com', p: 'https://example.com/x', r: 'evidence/log.txt' });
});

// Opened from disk, //host and \\host resolve to file://host (SMB on Windows).
test('network-path links become https or #', () => {
  const r = run('## A\n\n[s]( //example.com/x)\n\n[u](\\\\evil.example\\share\\x)\n\n[v](/\\evil.example/x)\n\n[w](\\/evil.example/x)\n');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(hrefs(r.html), { s: 'https://example.com/x', u: '#', v: '#', w: '#' });
});

test('network-path images become https or fail the render', () => {
  const ok = run('![x](//example.com/a.png)\n');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.html, /<img src="https:\/\/example\.com\/a\.png" alt="x" data-origin="https:\/\/example\.com\/a\.png"/);
  for (const u of ['\\\\evil.example\\share\\x.png', '/\\evil.example/x.png', '\\/evil.example/x.png']) {
    const r = run(`![x](${u})\n`);
    assert.notEqual(r.status, 0, `${JSON.stringify(u)} must be refused`);
    assert.match(r.stderr, /unsupported URL scheme/);
    assert.ok(!fs.existsSync(r.output));
  }
});

test('remote image URLs go through the same scheme check', () => {
  const ok = run('![x]( https://example.com/a.png)\n');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.html, /<img src="https:\/\/example\.com\/a\.png"/);
  for (const u of [' javascript:alert(1)', 'java\tscript:x.png', '\u0001vbscript:x.svg']) {
    const r = run(`![x](${u})\n`);
    assert.notEqual(r.status, 0, `${JSON.stringify(u)} must be refused`);
    assert.match(r.stderr, /unsupported URL scheme/);
  }
});

// ---------- empty blocks ----------

for (const [name, body] of Object.entries({
  'an empty callout': '## A\n\n> [NOTE]\n',
  'an empty footnote': '## A\n\n正文[^1]。\n\n[^1]:\n',
  'an empty definition': '## A\n\n术语\n: \n',
})) {
  test(`${name} renders without crashing`, () => {
    const r = run(body);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(r.output));
  });
}

test('joining lines never glues two emphasis markers together', () => {
  const r = run('## A\n\n这是*强调*\n*另一处*强调。\n\n这是_强调_\n_另一处_强调。\n\n这是**粗体**\n**另一处**粗体。\n');
  assert.equal(r.status, 0, r.stderr);
  const a = r.html.replace(/<textarea[\s\S]*?<\/textarea>/, '');
  assert.ok(a.includes('这是<em>强调</em> <em>另一处</em>强调。'), 'asterisk italics');
  assert.ok(a.includes('这是<em>强调</em> <em>另一处</em>强调。</p><p>这是<strong>'), 'underscore italics');
  assert.doesNotMatch(article(r.html).replace(/<[^>]+>/g, ''), /[*_]/);
});

test('bold or __strong__ across a CJK line break stays tight', () => {
  const r = run('## A\n\n这是**粗**\n**体**结束。\n\n这是__粗__\n__体__结束。\n\n这是**粗体**\n**另一处**粗体。\n');
  assert.equal(r.status, 0, r.stderr);
  const a = r.html.replace(/<textarea[\s\S]*?<\/textarea>/, '');
  assert.ok(a.includes('这是<strong>粗</strong><strong>体</strong>结束。'), '** bold');
  assert.ok(a.includes('这是<strong>粗体</strong><strong>另一处</strong>粗体。'), 'longer bold');
  assert.doesNotMatch(a, /这是__粗__ __体__/, '__ joined with a space');
});

// ---------- table pipes ----------

test('pipes inside inline code or escaped as \\| stay in their cell', () => {
  const r = run('## A\n\n| 命令 | 说明 |\n| --- | --- |\n| `a \\| b` | 管道 |\n| `grep x|y` | 行内代码里的管道 |\n| a \\| b | 转义 |\n');
  assert.equal(r.status, 0, r.stderr);
  const rows = [...article(r.html).matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(c => c[1]));
  assert.deepEqual(rows, [
    ['命令', '说明'],
    ['<code>a | b</code>', '管道'],
    ['<code>grep x|y</code>', '行内代码里的管道'],
    ['a | b', '转义'],
  ]);
});

// ---------- image origin ----------

test('data-origin never carries an absolute path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-origin-'));
  fs.mkdirSync(path.join(dir, 'img'));
  fs.mkdirSync(path.join(dir, 'doc'));
  fs.writeFileSync(path.join(dir, 'img', 'x.svg'), SVG);
  const abs = path.join(dir, 'img', 'x.svg');
  fs.writeFileSync(path.join(dir, 'doc', 'report.md'), `${FRONTMATTER}![abs](${abs})\n\n![up](../img/x.svg)\n\n![here](../img/./x.svg)\n`);
  const res = spawnSync('node', [RENDER, path.join(dir, 'doc', 'report.md'), path.join(dir, 'out.html')], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const origins = [...article(fs.readFileSync(path.join(dir, 'out.html'), 'utf8')).matchAll(/data-origin="([^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(origins, ['../img/x.svg', '../img/x.svg', '../img/x.svg']);
});

test('the article header shows only the eyebrow and the title, not the summary or a metadata list', () => {
  const frontmatter = '---\ntitle: SC Mobile API error handling\nsummary: A one-line summary.\neyebrow: Research report\ngenerated_by: Claude\ndate: 2026-12-18\ntags: [a, b]\nsources: 3\nversion: 2\n---\n\n';
  const r = run('## One\n\nText.\n', { frontmatter });
  assert.equal(r.status, 0, r.stderr);
  const header = r.html.match(/<header class="article-header">([\s\S]*?)<\/header>/)[1];
  assert.match(header, /<p class="eyebrow">Research report<\/p>/);
  assert.match(header, /<h1>SC Mobile API error handling<\/h1>/);
  assert.doesNotMatch(header, /class="lede"|class="meta"|reading-time|A one-line summary/);
});

test('no paragraph gets a drop cap', () => {
  const r = run('## One\n\nThe first paragraph starts with a letter.\n\n## Two\n\nAnother one.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.html, /class="dropcap"/);
  assert.doesNotMatch(TEMPLATE, /\.dropcap/);
});

test('digits use lining numerals so a heading number matches the letter height', () => {
  assert.match(TEMPLATE, /body \{[^}]*font-variant-numeric:\s*lining-nums/);
  assert.doesNotMatch(TEMPLATE, /oldstyle-nums|"onum"/);
});

test('a paragraph that opens with inline code gets no drop cap', () => {
  const r = run('## 二\n\n`33510-13-android-je` 的提交。\n');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(article(r.html), /class="dropcap"/);
});
