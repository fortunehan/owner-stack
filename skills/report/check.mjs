#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const renderer = fileURLToPath(new URL('./render.mjs', import.meta.url));
const usage = 'Usage: node check.mjs [--src-root DIR] [--no-cjk LANG] [--link-target other.md,other.zh.md] report.md [report.zh.md ...]';

function problem(message) {
  console.error(message);
  process.exitCode = 1;
}

function errorLocation(file, error) {
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const ref = error.match(/(?:referenced as|image|excerpt|include) "([^"]+)"/)?.[1]
    || error.match(/error: matrix (.+?): /)?.[1];
  const line = ref ? lines.findIndex(s => s.includes(ref))
    : lines.findIndex(s => /^(status|lang):/.test(s) && error.includes(s.split(':')[0]));
  if (line >= 0) return `${file}:${line + 1}`;
  const title = lines.find(s => /^(title:|# )/.test(s));
  return title ? `${file}: ${title}` : file;
}

function render(files, args, output) {
  const result = spawnSync(process.execPath, [renderer, ...args, ...files, output], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status === 0) return fs.readFileSync(output, 'utf8');
  // A combined render stops on the first error and may not name the input.
  if (files.length > 1) {
    const individual = files.map(file => render([file], args, output));
    if (individual.includes(null)) return null;
  }
  const error = result.stderr.trim().replace(/^.*: defaulted status=draft;.*\n/gm, '');
  problem(`${files.map(file => errorLocation(file, error)).join(', ')}: ${error || result.signal}`);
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

function panes(html, count) {
  if (count === 1) return [html];
  const parts = html.split(/<div class="lang-pane" [^>]+>/).slice(1);
  if (parts.length !== count) throw new Error('Cannot identify rendered language panes');
  return parts;
}

function readReport(files, args, output) {
  const html = render(files, args, output);
  if (!html) return null;
  // Matrix JSON and embedded Markdown escape '<', so only renderer tags can match.
  const page = html.replace(/<script>[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  const article = page.match(/<article class="article">([\s\S]*?)<\/article>/)[1];
  const articles = panes(article, files.length);
  const tocs = panes(page.match(/<nav class="toc-rail"[^>]*>([\s\S]*?)<\/nav>/)[1], files.length);
  const shared = attributeValues(page.replace(article, ''), 'id');
  const sources = [...page.matchAll(/<textarea id="source-md[^"]*"([^>]*)>([\s\S]*?)<\/textarea>/g)];
  return files.map((file, i) => {
    const [, attrs, source] = sources[i];
    const lang = decode((attrs.match(/data-lang="([^"]+)"/) || page.match(/<html lang="([^"]+)"/))[1]);
    const body = articles[i];
    const ids = new Set([...shared, ...attributeValues(body, 'id')]);
    const links = attributeValues(tocs[i], 'href').map(href => ({ href, title: 'ToC' }));
    return { file, lang, body, ids, links, source: decode(source), sections: [] };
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
    const url = new URL(href, pathToFileURL(path.resolve(doc.file)));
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
  let title = plain(doc.body.match(/<h1>([\s\S]*?)<\/h1>/)[1]);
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
        const number = title.match(/^\s*(\d+(?:\.\d+)+|\d+(?=[.、)]))/);
        if (number) current.numbers.push({ value: '#'.repeat(+heading[1]) + ' ' + number[1], title });
      }
    }
    for (const href of attributeValues(chunk, 'href')) doc.links.push({ href, title });
    const { counts } = current;
    counts.table += (chunk.match(/<table>/g) || []).length;
    counts.image += (chunk.match(/<img /g) || []).length;
    counts.matrix += (chunk.match(/<div class="matrix" /g) || []).length;
    chunk = chunk.replace(/(?:<p class="source">(?:Source: |出处：|出處：)([^<]+)<\/p>)?<div class="codeblock">[\s\S]*?<\/pre><\/div>/g,
      (block, ref) => {
        const index = ref ? refs.indexOf(decode(ref)) : -1;
        if (index !== -1) {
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
    const location = b[first] ? b[first].title : `missing section ${first} (${base.file}: ${a[first].title})`;
    problem(`${doc.file}: ${location}: section count ${b.length - 1}, expected ${a.length - 1} (${base.file})`);
  }
  const reported = new Set();
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const expected = a[i], actual = b[i];
    const report = (kind, title, got, want) => {
      if (reported.has(kind)) return;
      reported.add(kind);
      problem(`${doc.file}: ${title}: ${kind} ${got}, expected ${want} (${base.file}: ${expected.title})`);
    };
    for (let j = 0; j < Math.max(expected.numbers.length, actual.numbers.length); j++) {
      const x = expected.numbers[j], y = actual.numbers[j];
      if (x?.value !== y?.value) report('number', y?.title || actual.title, y?.value || 'missing', x?.value || 'none');
    }
    for (const [kind, count] of Object.entries(actual.counts)) {
      if (count !== expected.counts[kind]) report(`${kind} count`, actual.title, count, expected.counts[kind]);
    }
  }
}

function main(dir) {
  const { values, positionals: files } = parseArgs({ allowPositionals: true, options: {
    'src-root': { type: 'string', multiple: true },
    'no-cjk': { type: 'string' },
    'link-target': { type: 'string', multiple: true },
  } });
  if (!files.length) throw new Error(usage);
  const args = (values['src-root'] || []).map(root => `--src-root=${root}`);
  const output = path.join(dir, 'report.html');
  const docs = readReport(files, args, output);
  if (!docs) return;
  const targets = new Map();
  for (const spec of values['link-target'] || []) {
    const paths = spec.split(',');
    const target = readReport(paths, args, output);
    if (target) targets.set(path.resolve(paths[0]).replace(/\.md$/i, '.html'), target);
  }
  const tag = values['no-cjk'];
  const selected = tag && language(docs, tag);
  if (tag !== undefined && !selected) problem(`${files.join(', ')}: unknown language --no-cjk ${tag}`);
  for (const doc of docs) {
    inspect(doc, selected === doc);
    for (const link of doc.links) checkLink(doc, link, docs, targets);
    if (doc !== docs[0]) compare(docs[0], doc);
  }
  if (!process.exitCode) console.log(`OK: ${docs.map(d => d.lang).join(', ')}; ${docs[0].sections.length - 1} sections; ${targets.size} link targets`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-check-'));
try {
  main(dir);
} catch (error) {
  problem(error.message);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
