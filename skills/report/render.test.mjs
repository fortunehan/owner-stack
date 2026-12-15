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
    .replace(/<script id="source-md"[\s\S]*?<\/script>/, '')
    .replace(/ data-report-block-id="[^"]*"/g, '')
    .replace(/>\s+</g, '><');
}

function ids(html) {
  return [...html.replace(/<script[\s\S]*?<\/script>/g, '').matchAll(/\sid="([^"]*)"/g)].map(m => m[1]);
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

test('topbar keeps only the theme, edit and save buttons', () => {
  const bar = TEMPLATE.match(/<div class="topbar">([\s\S]*?)\n<\/div>/);
  assert.ok(bar, 'topbar missing');
  const controls = [...bar[1].matchAll(/<(?:button|a)\b[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(controls, ['theme-toggle', 'edit-toggle', 'save-md']);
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

test('wide tables scroll inside their own box at every width', () => {
  const rule = TEMPLATE.match(/\n\.table-wrap \{([^}]*)\}/);
  assert.ok(rule, '.table-wrap base rule missing');
  assert.match(rule[1], /overflow-x:\s*auto/);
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

test('$-sequences in the report are copied literally, not as replacement patterns', () => {
  const r = run("## A\n\nPrice $& and $' here.\n");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(article(r.html).includes('Price $&amp; and $&#39; here.'), 'article text altered');
  assert.ok(r.html.includes("Price $& and $' here."), 'embedded source altered');
});

test('a literal </script> in the source survives embedding and extract.mjs', () => {
  const body = '## A\n\n```html\n<script>x()</script>\n```\n';
  const r = run(body);
  assert.equal(r.status, 0, r.stderr);
  const scripts = [...r.html.matchAll(/<script id="source-md"[^>]*>([\s\S]*?)<\/script>/g)];
  assert.match(scripts[0][1], /```\s*$/, 'embedded source was cut at the literal </script>');
  const md = path.join(r.dir, 'back.md');
  const x = spawnSync('node', [path.join(path.dirname(RENDER), 'extract.mjs'), r.output, md], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  assert.equal(fs.readFileSync(md, 'utf8'), (FRONTMATTER + body).trim() + '\n');
});

test('a paragraph that opens with inline code gets no drop cap', () => {
  const r = run('## 二\n\n`33510-13-android-je` 的提交。\n');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(article(r.html), /class="dropcap"/);
});
