import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('./check.mjs', import.meta.url));
const doc = (lang, body) => `---\ntitle: Report\nlang: ${lang}\nstatus: draft\n---\n${body}`;
const table = '| A | B |\n|---|---|\n| a | b |\n';
const code = '```js\n// 中文\n```\n';
const excerpt = '```excerpt\na.js:1-1\n```\n';
const matrix = '```matrix\ndata.json\n```\n';
const assets = {
  'src/a.js': '// 中文', 'a.svg': '<svg/>',
  'data.json': JSON.stringify({ rows: [{ id: 'r', label: 'R' }], columns: [{ id: 'c', title: 'C' }],
    kinds: [{ id: 'k', label: 'K' }], cells: {} }),
};

function run(files, ...args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-check-test-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const result = spawnSync(process.execPath, [check, ...args], { cwd: dir, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stderr, /MODULE_NOT_FOUND/);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...new Set(Object.keys(files).map(f => f.split('/')[0]))].sort());
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function passes(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^OK: .+\n$/);
}

function fails(result, ...messages) {
  assert.equal(result.status, 1, result.stdout);
  for (const message of messages) assert.match(result.stderr, message);
}

test('checks rendered ids, includes and nested blocks without reading code or URLs as prose', () => {
  const blocks = `:::details Data\n${table}\n${code}${excerpt}${matrix}![chart](a.svg)\n:::\n`;
  passes(run({ ...assets,
    'r.md': doc('en-US', '## 1. Intro\n:::include part.md\n### Repeat\n### Repeat\n## toc\n'),
    'part.md': '### 1.1 A\n#### Finding List\n#### 1.1.1 B\n' + blocks +
      '[`说明`](https://example.org/路径) https://example.org/路径 `中文` `[#](#missing)`\n' +
      '[1](#repeat-2) [2](#toc-2) [3](#article) [4](?lang=zh#%E7%BB%93%E8%AE%BA) [^a]\n\n[^a]: Footnote\n',
    'zh.md': doc('zh-CN', '## 一、介绍\n### 1.1 甲\n#### 1.1.1 乙\n' + blocks + '## 结论\n'),
  }, '--no-cjk', 'en', '--src-root', 'src', 'r.md', 'zh.md'));
});

for (const [name, body, issue] of [
  ['excerpt range', '```excerpt\na.js:1-2\n```', /a.js:1-2.*exceeds/],
  ['missing include', ':::include lost.md', /include.*lost.md/],
  ['missing image', '![x](lost.svg)', /image.*lost.svg/],
  ['bad matrix', '```matrix\nbad.json\n```', /matrix.*bad.json.*JSON/],
]) {
  test(`reports renderer failure: ${name}`, () => {
    fails(run({ ...assets, 'bad.json': '{', 'r.md': doc('en', '## Start\n' + body) },
      '--src-root=src', 'r.md'), /r.md/, issue);
  });
}

test('locates each failed version when the renderer only names the resource', () => {
  fails(run({ 'a.md': '# A\n## Photo\n![x](lost.svg)', 'b.md': '# 乙\n## 图\n```matrix\ngone.json\n```' },
    'a.md', 'b.md'), /a.md:3:.*lost.svg/, /b.md:4:.*gone.json/);
});

test('propagates render failures that only occur in a combined render', () => {
  fails(run({ 'a.md': '# A', 'b.md': '# B' }, 'a.md', 'b.md'), /same language/);
});

test('isolates language ids, ignores fake ids, checks footnotes and lists every bad link', () => {
  fails(run({
    'r.md': doc('en', '## Start\n[one](#other) [two](#fake) [^bad]\n```\n<div id="fake">\n```\n'),
    'zh.md': doc('zh', '## Other\n'),
  }, 'r.md', 'zh.md'), /r.md.*Start.*#other/, /#fake/, /#fnbad/);
});

test('a malformed fragment does not hide later failures or trigger checks on unregistered fragments', () => {
  const result = run({ 'r.md': '# A\n[1](other.html#%zz) [2](#%xx) [3](#absent)', 'other.md': '# B' }, 'r.md');
  fails(result, /r.md.*#%xx/, /#absent/);
  assert.doesNotMatch(result.stderr, /%zz/);
});

const targets = {
  'ref/other.md': doc('en', '## Default'), 'ref/other.zh.md': doc('zh-CN', '## 目标'),
};
const targetArgs = ['--link-target', 'ref/other.md,ref/other.zh.md', 'main.md'];

test('checks explicit target languages and the default pane using paths relative to the report', () => {
  passes(run({ ...targets, 'main.md': '# Main\n[one](ref/other.html#default) [two](ref/other.html?lang=zh) ' +
    '[three](./ref/other.html?a=1&lang=ZH#目标) [four](ref/other.html)' }, ...targetArgs));
});

test('rejects an anchor present only in the wrong target language and an unknown language', () => {
  fails(run({ ...targets, 'main.md': '# Main\n[x](ref/other.html?lang=zh#default) ' +
    '[y](ref/other.html#目标) [z](ref/other.html?lang=fr)' }, ...targetArgs),
  /main.md.*other.html\?lang=zh#default.*other.zh.md/, /other.html#目标/, /lang=fr/);
});

test('only checks file existence for unregistered links, including encoded paths and .md fallback', () => {
  const files = { 'ref/other.md': '# Other', 'a b.html': '', 'a&b.txt': '' };
  passes(run({ ...files, 'ref/r.md': '# Report\n[1](other.html?lang=en#unchecked) [2](../a%20b.html) [3](../a&b.txt)' }, 'ref/r.md'));
  fails(run({ ...files, 'ref/r.md': '# Report\n[x](gone.html?lang=en#x) [y](missing.txt)' }, 'ref/r.md'),
    /r.md.*gone.html/, /missing.txt/);
});

test('reports the unmatched section even when only the third language differs', () => {
  fails(run({ 'r.md': '# A\n## First', 'zh.md': '# 报告\n## 第一', 'fr.md': doc('fr', '## Un\n## Deux') },
    'r.md', 'zh.md', 'fr.md'), /fr.md.*Deux.*section.*2.*1/i);
});

for (const level of ['###', '####']) {
  test(`locates the first mismatched ${level} number, skipping unnumbered headings`, () => {
    const prefix = `## One\n${level} 2.1 A\n${level} Notes\n`;
    fails(run({ 'r.md': doc('en', prefix + `${level} 2.1.3 B\n${level} 2.2 C`),
      'zh.md': doc('zh', prefix + `${level} 2.1.4 乙\n${level} 2.3 丙`) }, 'r.md', 'zh.md'),
    /zh.md.*2\.1\.4.*2\.1\.3/);
  });
}

for (const [kind, block] of Object.entries({ table: `:::details A\n${table}:::\n`, code, excerpt,
  image: 'Inline ![chart](a.svg)\n', matrix })) {
  test(`compares ${kind} counts by section, not just totals`, () => {
    fails(run({ ...assets, 'r.md': doc('en', `## One\n${block}## Two`),
      'zh.md': doc('zh', `## 第一\n## 第二\n${block}`) }, '--src-root=src', 'r.md', 'zh.md'),
    new RegExp(`zh.md.*第一.*${kind}.*0.*1`, 'i'));
  });
}

test('distinguishes an excerpt from a handwritten block with a source caption', () => {
  fails(run({ ...assets, 'r.md': doc('en', excerpt), 'zh.md': doc('zh', '> [SOURCE] 出处：a.js:1-1\n' + code) },
    '--src-root=src', 'r.md', 'zh.md'), /excerpt/i, /code/i);
});

test('counts automatic matrix tables alongside handwritten ones', () => {
  const data = JSON.parse(assets['data.json']);
  fails(run({ ...assets, 'interactive.json': JSON.stringify({ ...data, static: false }),
    'r.md': doc('en', matrix + table), 'zh.md': doc('zh', matrix.replace('data', 'interactive') + table) },
    'r.md', 'zh.md'), /table count 1.*2/);
});

test('checks localized matrix prose even when the static copy is disabled', () => {
  const data = JSON.parse(assets['data.json']);
  data.static = false;
  data.cells = { c: { r: [{ kind: 'k', text: { en: 'See `例子`', zh: '说明' }, evidence: ['证据.js'] }] } };
  const files = { 'r.md': doc('en', matrix), 'data.json': JSON.stringify(data) };
  passes(run(files, '--no-cjk', 'en', 'r.md'));
  data.ui = { search: '查找' };
  files['data.json'] = JSON.stringify(data);
  fails(run(files, '--no-cjk', 'en', 'r.md'), /CJK.*查找/);
});

test('checks visible text in the selected pane, including titles, link labels, alt text and included prose', () => {
  const files = { 'r.md': doc('en', '## Start\n:::include part.md').replace('Report', '标题'),
    'part.md': '[中文](https://example.org/网址) and ![かな](https://example.org/image)\n\n한글\n' };
  passes(run(files, 'r.md'));
  const result = run(files, '--no-cjk=en', 'r.md');
  fails(result, /r.md.*CJK.*标题/, /Start.*CJK.*中文/, /かな/, /한글/);
  assert.doesNotMatch(result.stderr, /网址/);
  fails(run(files, '--no-cjk', 'fr', 'r.md'), /fr/);
});

for (const [kind, body, line] of [
  ['image', '![plot](lost.svg)', 2],
  ['matrix', '```matrix\nlost.json\n```', 3],
  ['excerpt', '```excerpt\na.js:1-3\n```', 3],
  ['include', ':::include lost.md', 2],
]) {
  test(`locates a failed ${kind} in a nested include`, () => {
    const result = run({ ...assets,
      'r.md': doc('en', '```md\n:::include example.md\n```\n:::include parts/one.md'),
      'example.md': body, 'parts/one.md': ':::include two.md', 'parts/two.md': `## Part\n${body}`,
    }, '--src-root', 'src', 'r.md');
    fails(result, new RegExp(`parts/two.md:${line}:.*${kind}`));
    assert.doesNotMatch(result.stderr, /title: Report|example.md/);
  });
}

test('preserves the renderer error without guessing a title when no reference matches', () => {
  const result = run({ 'r.md': doc('en', ':::include part.md'), 'part.md': '```js\nunclosed' }, 'r.md');
  fails(result, /^error: .*part.md: unclosed code fence/);
});

test('the target uses its own source root instead of the main CLI root', () => {
  passes(run({ ...assets, 'r.md': doc('en', excerpt + '[x](ref/other.html#target)'),
    'ref/other.md': doc('en', '## Target\n' + excerpt.replace('a.js', 'b.js')).replace('---\n', '---\nsrc_root: s\n'),
    'ref/s/b.js': 'only here',
  }, '--src-root=src', '--link-target', 'ref/other.md', 'r.md'));
});

test('dates, suffixes and punctuated headings are not item numbers', () => {
  passes(run({ 'en.md': doc('en', '### 2026.12.16 Incident\n### 1.2 Details\n#### 3) More\n#### 4. More\n#### 1.2x More'),
    'zh.md': doc('zh', '### 2026年12月16日 事件\n### 1.2 细节') }, 'en.md', 'zh.md'));
});

test('compares single numbers followed by whitespace and identifies both actual headings', () => {
  fails(run({ 'en.md': doc('en', '### 1 Intro'), 'zh.md': doc('zh', '### 2 介绍') }, 'en.md', 'zh.md'),
    /zh.md.*2 介绍.*en.md.*1 Intro/);
});

test('a missing number is not attributed to the next matching heading', () => {
  const result = run({ 'en.md': doc('en', '### 1.1 Intro\n### 1.2 Detail'),
    'zh.md': doc('zh', '### 介绍\n### 1.2 细节') }, 'en.md', 'zh.md');
  fails(result, /zh.md.*missing.*en.md.*1\.1 Intro/);
  assert.doesNotMatch(result.stderr, /1\.2/);
});

test('all panes resolve relative links from the first Markdown directory', () => {
  const files = { ...targets, 'main.md': '# Main', 'zh/main.md': '# 甲\n[x](ref/other.html?lang=zh#目标) [file](log.txt)', 'log.txt': 'ok' };
  passes(run(files, ...targetArgs, 'zh/main.md'));
  files['zh/main.md'] = '# 甲\n[x](ref/other.html?lang=zh#default)';
  fails(run(files, ...targetArgs, 'zh/main.md'), /missing anchor.*other.zh.md/);
});

test('unknown language identifies detected tags and suggests frontmatter', () => {
  fails(run({ 'en.md': '# Main\n中文', 'fr.md': doc('fr', 'Texte') }, '--no-cjk', 'en', 'en.md', 'fr.md'),
    /en.md.*zh-CN/, /fr.md.*fr/, /frontmatter.*lang:/);
});

test('rejects repeated source roots before invoking the renderer', () => {
  fails(run({ 'r.md': '# Report' }, '--src-root', 'a', '--src-root=b', 'r.md'), /--src-root.*once/);
});

test('--help describes the checker without an input', () => {
  const result = run({}, '--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: node check.mjs.*--no-cjk.*--link-target/);
});

test('unequal section counts suppress comparisons of misaligned sections', () => {
  const result = run({ 'en.md': doc('en', '## A\n### 1.1 Intro\n' + table + '## B'),
    'zh.md': doc('zh', '## 乙\n### 2.1 细节') }, 'en.md', 'zh.md');
  fails(result, /section count/);
  assert.equal(result.stderr.trim().split('\n').length, 1);
});

function sandbox(t, renderer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checker-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  const script = path.join(dir, 'check.mjs');
  fs.copyFileSync(check, script);
  fs.writeFileSync(path.join(dir, 'render.mjs'), renderer);
  const body = '## Section\n' + code + matrix + excerpt;
  for (const [name, text] of Object.entries({ ...assets, 'en.md': doc('en', body), 'zh.md': doc('zh', body) })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return (...args) => {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } });
    assert.ifError(result.error);
    assert.deepEqual(fs.readdirSync(tmp), [], 'temporary output was not removed');
    return result;
  };
}

const realRender = `import ${JSON.stringify(new URL('./render.mjs', import.meta.url).href)};`;

test('cleans temporary output on success and renderer failure', t => {
  const invoke = sandbox(t, realRender);
  passes(invoke('--src-root', 'src', 'en.md'));
  fails(invoke('en.md'), /--src-root/);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`cleans temporary output on ${signal} during rendering`, { skip: process.platform === 'win32' }, t => {
    const invoke = sandbox(t, `import fs from 'node:fs';
      fs.writeFileSync(process.argv.at(-1), 'partial output');
      process.kill(process.ppid, '${signal}');
      setTimeout(() => {}, 500);`);
    const result = invoke('en.md');
    assert.equal(result.status, 128 + os.constants.signals[signal]);
  });
}

for (const name of ['article', 'toc-rail', 'lang-pane', 'codeblock', 'source', 'source-md', 'matrix', 'matrix__data']) {
  test(`detects a renamed renderer marker: ${name}`, t => {
    const attr = name === 'source-md' ? 'id' : 'class';
    const invoke = sandbox(t, `${realRender}\nimport fs from 'node:fs';
      const file = process.argv.at(-1);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('${attr}="${name}"', '${attr}="renamed"'));`);
    fails(invoke('--src-root', 'src', 'en.md', 'zh.md'), new RegExp(`renderer output changed: .*${name}`));
  });
}
