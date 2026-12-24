#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const renderer = fileURLToPath(new URL('./render.mjs', import.meta.url));
const usage = `Usage: node check.mjs [--src-root DIR] [--no-cjk LANG] [--link-target other.md,other.zh.md] report.md [report.zh.md ...]
  --src-root DIR      Source root for excerpts in the main report only.
  --no-cjk LANG       Check prose in this language for CJK characters.
  --link-target FILES Check links to another report (comma-separated versions; repeatable).
  --help              Show this help.`;

function problem(message) {
  console.error(message);
  process.exitCode = 1;
}

function inside(base, file) {
  const rel = path.relative(base, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function errorLocation(input, error) {
  const kind = error.match(/: (image|matrix|excerpt|include)\b/)?.[1];
  const ref = error.match(/(?:referenced as|image|excerpt|include) "([^"]+)"/)?.[1]
    || error.match(/error: matrix (.+?): /)?.[1];
  if (!ref && !error.includes('frontmatter "status"')) return;
  const root = path.dirname(path.resolve(input));
  const seen = new Set();

  // Diagnostic lookup must stay within the same include boundary as the renderer.
  function visit(file) {
    if (!inside(root, file)) return;
    const real = fs.realpathSync(file);
    if (file !== input && !inside(fs.realpathSync(root), real)) return;
    if (seen.has(real) || !fs.statSync(real).isFile()) return;
    seen.add(real);
    const lines = fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    let fence;
    for (const [i, line] of lines.entries()) {
      if (fence) {
        if (/^```\s*$/.test(line)) fence = undefined;
        else if (fence === kind && line.trim() === ref) return `${file}:${i + 1}`;
        continue;
      }
      if (line.startsWith('```')) {
        fence = line.slice(3).trim().split(/\s+/)[0] || 'code';
        continue;
      }
      const include = line.trimEnd().match(/^:::include\s+(.+)$/)?.[1];
      if (kind === 'include' && include === ref || kind === 'image' && line.includes(`](${ref})`) ||
          !ref && /^status:/.test(line)) return `${file}:${i + 1}`;
      if (include && !path.isAbsolute(include) && /\.md$/i.test(include)) {
        const found = visit(path.join(path.dirname(file), include));
        if (found) return found;
      }
    }
  }
  try { return visit(input); } catch { /* Keep the renderer's diagnostic if the input is unavailable. */ }
}

let activeRender, interrupted;
function interrupt(signal) {
  interrupted = signal;
  activeRender?.kill(signal);
}

async function render(files, args, output) {
  activeRender = spawn(process.execPath, [renderer, ...args, ...files, output], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  activeRender.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  const [code, signal] = await once(activeRender, 'close');
  activeRender = undefined;
  if (interrupted) throw new Error(interrupted);
  if (code === 0) return fs.readFileSync(output, 'utf8');
  // A combined render stops on the first error and may not name the input.
  if (files.length > 1) {
    let failed = false;
    for (const file of files) if (await render([file], args, output) === null) failed = true;
    if (failed) return null;
  }
  const error = stderr.trim().replace(/^.*: defaulted status=draft;.*\n/gm, '') || `renderer exited: ${signal || code}`;
  const location = files.length === 1 && errorLocation(files[0], error);
  problem(location ? `${location}: ${error}` : error);
  return null;
}

function decode(text) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, key) => entities[key]);
}

function plain(html) {
  return decode(html.replace(/<[^>]+>/g, ''));
}

function attributeValues(html, name) {
  return [...html.matchAll(new RegExp(`<[^>]+\\s${name}="([^"]*)"`, 'g'))].map(m => decode(m[1]));
}

function required(value, marker) {
  if (!value) throw new Error(`renderer output changed: missing or inconsistent ${marker}`);
  return value;
}

function panes(html, count) {
  if (count === 1) return [html];
  const parts = html.split(/<div class="lang-pane" [^>]+>/).slice(1);
  required(parts.length === count, '.lang-pane');
  return parts;
}

function validateBlocks(body) {
  const count = pattern => (body.match(pattern) || []).length;
  required(count(/<div class="codeblock">/g) === count(/<pre><code>/g), '.codeblock');
  const matrices = count(/<script type="application\/json"/g);
  required(count(/<div class="matrix" data-matrix>/g) === matrices, '.matrix');
  required(count(/<script type="application\/json" class="matrix__data">/g) === matrices, '.matrix__data');
}

async function readReport(files, args, output) {
  const html = await render(files, args, output);
  if (!html) return null;
  // Matrix JSON and embedded Markdown escape '<', so only renderer tags can match.
  const page = html.replace(/<script>[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  const article = required(page.match(/<article class="article">([\s\S]*?)<\/article>/)?.[1], '.article');
  const articles = panes(article, files.length);
  const toc = required(page.match(/<nav class="toc-rail"[^>]*>([\s\S]*?)<\/nav>/)?.[1], '.toc-rail');
  const tocs = panes(toc, files.length);
  const shared = attributeValues(page.replace(article, ''), 'id');
  const sources = [...page.matchAll(/<textarea id="source-md(?:-[^"]+)?"([^>]*)>([\s\S]*?)<\/textarea>/g)];
  required(sources.length === files.length && page.includes('<textarea id="source-md"'), '#source-md');
  return files.map((file, i) => {
    const [, attrs, source] = sources[i];
    const lang = files.length > 1 ? attrs.match(/data-lang="([^"]+)"/) : page.match(/<html lang="([^"]+)"/);
    const body = articles[i];
    const heading = required(body.match(/<h1>([\s\S]*?)<\/h1>/), 'h1');
    validateBlocks(body);
    const ids = new Set([...shared, ...attributeValues(body, 'id')]);
    const links = attributeValues(tocs[i], 'href').map(href => ({ href, title: 'ToC' }));
    return { file, lang: decode(required(lang, 'language tag')[1]), title: plain(heading[1]), body, ids, links,
      source: decode(source), sections: [] };
  });
}

function language(docs, tag) {
  const key = tag.toLowerCase();
  return docs.find(d => d.lang.toLowerCase() === key) ||
    docs.find(d => d.lang.toLowerCase().split('-')[0] === key.split('-')[0]);
}

function checkLink(doc, { href, title }, docs, targets) {
  if (/^(?:https?:|mailto:)/i.test(href)) return;
  const fail = message => problem(`${doc.file}: ${title}: ${href}: ${message}`);
  try {
    const url = new URL(href, pathToFileURL(path.resolve(docs[0].file)));
    const file = fileURLToPath(url);
    const local = /^[?#]/.test(href);
    const group = local ? docs : targets.get(file);
    if (!group) {
      const candidates = /\.html$/i.test(file) ? [file, file.slice(0, -5) + '.md'] : [file];
      if (!candidates.some(f => fs.statSync(f, { throwIfNoEntry: false })?.isFile())) fail('file not found');
      return;
    }
    const tag = url.searchParams.get('lang');
    const target = tag ? language(group, tag) : local ? doc : group[0];
    if (!target) return fail(`unknown language ${tag}`);
    if (url.hash && !target.ids.has(decodeURIComponent(url.hash.slice(1)))) fail(`missing anchor in ${target.file}`);
  } catch (error) {
    fail(error.message);
  }
}

// The embedded data is already localized. Evidence, search terms and ids are not prose.
function matrixText({ rows, columns, kinds, cells, ui }) {
  const fields = [...Object.values(ui || {})];
  for (const item of [...rows, ...columns, ...kinds]) {
    fields.push(item.label, item.title, item.short, item.group, item.note);
  }
  for (const column of Object.values(cells)) {
    for (const entries of Object.values(column)) {
      for (const e of entries) fields.push(e.text, e.lib?.text, e.inferred && e.why);
    }
  }
  return fields.filter(s => typeof s === 'string').map(s => s.replace(/`[^`]+`/g, ''));
}

function checkText(file, title, html) {
  const parts = new Set();
  const text = html.replace(/<script type="application\/json" class="matrix__data">([\s\S]*?)<\/script>/g, (_, json) => {
    for (const s of matrixText(JSON.parse(json))) parts.add(s);
    return '';
  }).replace(/<code>[\s\S]*?<\/code>/g, '').replace(/<img [^>]* alt="([^"]*)"[^>]*>/g, ' $1 ');
  for (const s of text.split(/<[^>]+>/)) parts.add(decode(s));
  for (const part of parts) {
    const prose = part.replace(/(?:https?:\/\/|mailto:|\/\/)[^\s<>，。]+/gi, '');
    const match = prose.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u);
    if (match) problem(`${file}: ${title}: CJK: ${prose.slice(Math.max(0, match.index - 30), match.index + 40).trim()}`);
  }
}

function section(title) {
  return { title, numbers: [], counts: { table: 0, code: 0, excerpt: 0, image: 0, matrix: 0 } };
}

function inspect(doc, noCjk) {
  // A handwritten [SOURCE] caption can look like an excerpt; require its expanded directive too.
  const refs = [...doc.source.matchAll(/```[ \t]*excerpt\b[^\n]*\n[ >\t]*(.+:\d+-\d+)[ \t\r]*$/gm)].map(m => m[1].trim());
  let title = doc.title;
  let current = section(title);
  doc.sections.push(current);
  for (let chunk of doc.body.split(/(?=<h[234][ >])/)) {
    const heading = chunk.match(/^<h([234])[^>]*>([\s\S]*?)<\/h\1>/);
    if (heading) {
      title = plain(heading[2].replace(/<a class="heading-anchor".*$/, ''));
      if (heading[1] === '2' && !chunk.startsWith('<h2 id="footnotes">')) {
        current = section(title);
        doc.sections.push(current);
      } else if (heading[1] !== '2') {
        // Dotted calendar dates also have whitespace after their last digit.
        const number = title.match(/^(?!\d{4}\.\d{1,2}\.\d{1,2}\s)(\d+(?:\.\d+)*)\s/);
        if (number) current.numbers.push({ value: '#'.repeat(+heading[1]) + ' ' + number[1], title });
      }
    }
    for (const href of attributeValues(chunk, 'href')) doc.links.push({ href, title });
    const { counts } = current;
    counts.table += (chunk.match(/<table>/g) || []).length;
    counts.image += (chunk.match(/<img /g) || []).length;
    counts.matrix += (chunk.match(/<div class="matrix" /g) || []).length;
    chunk = chunk.replace(/(?:<p [^>]*>(?:Source: |出处：|出處：)([^<]+)<\/p>)?<div class="codeblock">[\s\S]*?<\/pre><\/div>/g,
      (block, ref) => {
        const index = ref ? refs.indexOf(decode(ref)) : -1;
        if (index !== -1) {
          required(block.startsWith('<p class="source">'), '.source');
          refs.splice(index, 1);
          counts.excerpt++;
          return '';
        }
        counts.code++;
        return block.slice(0, block.indexOf('<div'));
      });
    if (noCjk) checkText(doc.file, title, chunk);
  }
}

function compare(base, doc) {
  const a = base.sections, b = doc.sections;
  if (a.length !== b.length) {
    const first = Math.min(a.length, b.length);
    const location = b[first] ? b[first].title : doc.title;
    return problem(`${doc.file}: ${location}: section count ${b.length - 1}, expected ${a.length - 1} (${base.file})`);
  }
  const reported = new Set();
  for (let i = 0; i < a.length; i++) {
    const expected = a[i], actual = b[i];
    const report = (kind, title, got, want, reference = expected.title) => {
      if (reported.has(kind)) return;
      reported.add(kind);
      problem(`${doc.file}: ${title}: ${kind} ${got}, expected ${want} (${base.file}: ${reference})`);
    };
    for (let j = 0; j < Math.max(expected.numbers.length, actual.numbers.length); j++) {
      const x = expected.numbers[j], y = actual.numbers[j];
      if (x?.value === y?.value) continue;
      const delta = actual.numbers.length - expected.numbers.length;
      const missing = !y || (delta < 0 && expected.numbers[j - delta]?.value === y.value);
      const extra = !x || (delta > 0 && actual.numbers[j + delta]?.value === x.value);
      report('number', missing ? actual.title : y.title, missing ? 'missing' : y.value,
        extra ? 'none' : x.value, extra ? expected.title : x.title);
      break;
    }
    for (const [kind, count] of Object.entries(actual.counts)) {
      if (count !== expected.counts[kind]) report(`${kind} count`, actual.title, count, expected.counts[kind]);
    }
  }
}

async function main(dir) {
  const { values, positionals: files } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' },
    'src-root': { type: 'string', multiple: true },
    'no-cjk': { type: 'string' },
    'link-target': { type: 'string', multiple: true },
  } });
  if (values.help) return console.log(usage);
  if (values['src-root']?.length > 1) throw new Error('Specify --src-root only once');
  if (!files.length) throw new Error(usage);
  const args = (values['src-root'] || []).map(root => `--src-root=${root}`);
  const output = path.join(dir, 'report.html');
  const docs = await readReport(files, args, output);
  if (!docs) return;
  const targets = new Map();
  for (const spec of values['link-target'] || []) {
    const paths = spec.split(',');
    const target = await readReport(paths, [], output);
    if (target) targets.set(path.resolve(paths[0]).replace(/\.md$/i, '.html'), target);
  }
  const tag = values['no-cjk'];
  const selected = tag && language(docs, tag);
  if (tag !== undefined && !selected) {
    const detected = docs.map(d => `${d.file}: ${d.lang}`).join(', ');
    problem(`unknown language --no-cjk ${tag}; detected ${detected}. Set frontmatter lang: ${tag} in the intended version.`);
  }
  for (const doc of docs) {
    inspect(doc, selected === doc);
    for (const link of doc.links) checkLink(doc, link, docs, targets);
    if (doc !== docs[0]) compare(docs[0], doc);
  }
  if (!process.exitCode) console.log(`OK: ${docs.map(d => d.lang).join(', ')}; ${docs[0].sections.length - 1} sections; ${targets.size} link targets`);
}

process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-check-'));
try {
  await main(dir);
} catch (error) {
  if (!interrupted) problem(error.message);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  if (interrupted) process.exitCode = 128 + os.constants.signals[interrupted];
}
