#!/usr/bin/env node
/*
 * render.mjs — convert a Markdown report into a designed HTML report.
 *
 * Usage:
 *   node render.mjs [--src-root DIR] <input.md> [<input.md> ...] <output.html>
 *
 * Several inputs are language versions of one report: the page shows the
 * first by default and switches with ?lang= from a control at the top right.
 *
 * The input may start with a YAML frontmatter block; without a frontmatter
 * title, a leading "# Title" line is the title:
 *
 *   ---
 *   title: ...
 *   summary: ...
 *   generated_by: ...
 *   date: 2026-05-05
 *   tags: [a, b, c]
 *   sources: 14
 *   version: 1
 *   ---
 *
 * Supported Markdown:
 *   - # / ## / ### / #### headings (auto-ids, # anchor links)
 *   - paragraphs with **bold**, *italic*, `code`, [link](url), ==mark==, [^1]
 *   - ordered + unordered lists, nested by indentation, with continuation paragraphs
 *   - tables (pipe syntax, header + separator + rows; align via : in separator)
 *   - fenced code blocks ```lang [path/to/file]
 *   - ```excerpt [lang] with a path:start-end line relative to --src-root or src_root
 *   - :::include relative/path.md on its own line
 *   - blockquotes; with leading [TAG] turns into a callout:
 *       quiet typographic: NOTE, INSIGHT, CAUTION, ASIDE
 *       LEGEND: a quiet, smaller block (paragraphs, lists) for how-to-read notes
 *       SOURCE: a small italic caption line, e.g. the file and lines a code block comes from
 *   ```matrix <path to a JSON file>```: an interactive, filterable table built from the JSON
 *       boxed with icon:   INFO, WARNING, TIP, DANGER
 *   - footnotes: [^1] in body, [^1]: text definitions
 *   - definition lists (term + ": " line)
 *   - horizontal rule (---)
 *   - collapsible block: a ":::details Title" line, Markdown, then a ":::" line
 *   - images: ![caption](url) → framed + zoomable figure; local files are inlined as data URIs
 *
 * Conventions:
 *   - The first italic-only paragraph immediately after an H2 becomes a section lede.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATE_PATH = path.join(__dirname, 'template.html');

// ---------- helpers ----------

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

// GitHub-style: drop punctuation, keep any Unicode letter or digit (CJK included).
function slug(s) {
  const base = String(s).normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return Array.from(base).slice(0, 80).join('').replace(/-+$/, '');
}

function idAllocator(reserved) {
  const used = new Set(reserved);
  return (text) => {
    const base = slug(text) || 'section';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
}

// Ids the page owns outside the rendered body: template chrome plus footnotes.
function reservedIds(template, tokens) {
  const shell = template.replace(/<!-- BEGIN: (ARTICLE BODY|FOOTNOTES|SOURCES|GLOSSARY)[\s\S]*?<!-- END: \1 -->/g, '');
  const ids = [...shell.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  ids.push('footnotes', 'footnotes-section');
  for (const t of tokens) if (t.type === 'fnDef') ids.push(`fn${slug(t.num)}`, `fnref${slug(t.num)}`);
  return ids;
}

// ---------- frontmatter ----------

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const mm = line.match(/^([\w_-]+):\s*(.*)$/);
    if (!mm) continue;
    let [, key, val] = mm;
    val = val.trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else if (/^["'].*["']$/.test(val)) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
  }
  return { meta, body: m[2] };
}

// ---------- local Markdown and source references ----------

class RenderError extends Error {}

const FENCE_OPEN = /^```\s*(\S*)\s*(.*)$/;
const FENCE_CLOSE = /^```\s*$/;

function readBelow(root, base, ref, context) {
  function check(dir, file) {
    const rel = path.relative(dir, file);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      throw new RenderError(`${context}: path outside ${root}`);
    }
  }
  if (path.isAbsolute(ref)) throw new RenderError(`${context}: expected a relative path`);
  const file = path.resolve(base, ref);
  check(root, file);
  try {
    const real = fs.realpathSync(file);
    check(fs.realpathSync(root), real);
    const input = fs.statSync(real);
    if (!input.isFile()) throw new RenderError(`${context}: not a file`);
    const output = fs.statSync(outputPath, { throwIfNoEntry: false });
    if (output && input.dev === output.dev && input.ino === output.ino) {
      throw new RenderError(`${context}: output would overwrite a referenced file`);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(real));
    return { file, real, text };
  } catch (err) {
    if (err instanceof RenderError) throw err;
    throw new RenderError(`${context}: ${err.message}`);
  }
}

// Keep each terminator with its line, without counting a final newline as an extra line.
function linesWithEndings(text) {
  return text ? text.split(/(?<=\n)/) : [];
}

// Keep the originating file for diagnostics, but embed one continuous Markdown document.
function expandIncludes(inputPath, body) {
  const origins = [];
  if (!body.includes(':::include')) return { body, origins };
  const root = path.dirname(inputPath);
  const active = new Set([fs.realpathSync(inputPath)]);
  const lines = [];
  function expand(file, text) {
    let fenced = false;
    for (const line of linesWithEndings(text)) {
      const content = line.trimEnd();
      const include = !fenced && content.match(/^:::include\s+(.+)$/);
      if (!include) {
        fenced = fenced ? !FENCE_CLOSE.test(content) : FENCE_OPEN.test(content);
        lines.push(line);
        origins.push(file);
        continue;
      }
      const ref = include[1];
      const context = `${file}: include "${ref}"`;
      if (!/\.md$/i.test(ref)) throw new RenderError(`${context}: expected a .md file`);
      const part = readBelow(root, path.dirname(file), ref, context);
      if (active.has(part.real)) throw new RenderError(`${context}: include cycle`);
      if (/^---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*\r?(?:\n|$)/.test(part.text)) {
        throw new RenderError(`${context}: included files cannot have frontmatter`);
      }
      active.add(part.real);
      const eol = line.match(/\r?\n$/)?.[0] || '';
      expand(part.file, part.text.endsWith('\n') ? part.text : part.text + eol);
      active.delete(part.real);
    }
    if (fenced && file !== inputPath) throw new RenderError(`${file}: unclosed code fence in included file`);
  }
  expand(inputPath, body);
  return { body: lines.join(''), origins };
}

const EXCERPT_LANGS = {
  '.swift': 'swift', '.kt': 'kt', '.java': 'java', '.m': 'objc', '.js': 'js', '.ts': 'ts',
  '.tsx': 'tsx', '.dart': 'dart', '.xml': 'xml', '.json': 'json', '.gradle': 'gradle', '.kts': 'kt',
};

function sourcePrefix(lang) {
  if (/^zh-(?:TW$|HK$|Hant)/i.test(lang)) return '出處：';
  return /^zh/i.test(lang) ? '出处：' : 'Source: ';
}

function excerptToken(doc, line, lang, buf, closed) {
  const ref = buf.join('\n').trim();
  const context = `${doc.origins[line] || doc.inputPath}: excerpt "${ref}"`;
  const fail = reason => { throw new RenderError(`${context}: ${reason}`); };
  if (!closed) fail('missing closing fence');
  if (/\s/.test(lang.trim())) fail('expected at most one language');
  const match = ref.match(/^(.+):(-?\d+)-(-?\d+)$/);
  if (buf.length !== 1 || !match) fail('expected one line: path:start-end');
  if (!doc.srcRoot) fail('set --src-root or frontmatter src_root');
  const [, file, first, last] = match;
  const start = Number(first), end = Number(last);
  if (start < 1 || start > end) fail('expected 1 <= start <= end');
  const { text } = readBelow(doc.srcRoot, doc.srcRoot, file, context);
  const lines = linesWithEndings(text);
  if (end > lines.length) fail(`end exceeds file length (${lines.length} lines)`);
  // A handwritten fence excludes the line break immediately before its closing marker.
  const body = lines.slice(start - 1, end).join('').replace(/\r?\n$/, '');
  return {
    type: 'excerpt', body,
    caption: sourcePrefix(doc.lang) + ref,
    filename: `${path.basename(file)}:${first}-${last}`,
    lang: lang.trim() || EXCERPT_LANGS[path.extname(file).toLowerCase()] || '',
  };
}

// ---------- images ----------

const IMAGE_TYPES = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

let imageBase = process.cwd();

// Read a URL the way a browser does before it looks for a scheme: drop leading
// and trailing C0 controls and spaces, and every tab, CR and LF. The cleaned
// value is what gets written out, so the scheme judged here is the one the
// browser sees. A report opened from disk resolves //host and \\host against
// file:, i.e. file://host (SMB on Windows): // becomes https://, and a network
// path written with a backslash gets the scheme 'unc', which nothing allows.
function parseUrl(raw) {
  const url = String(raw).replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '');
  if (url.startsWith('//')) return { url: `https:${url}`, scheme: 'https' };
  if (/^[\\/][\\/]/.test(url)) return { url, scheme: 'unc' };
  const m = url.match(/^([a-z][a-z0-9+.-]*):/i);
  return { url, scheme: m ? m[1].toLowerCase() : '' };
}

const LINK_SCHEMES = new Set(['http', 'https', 'mailto']);
const IMAGE_SCHEMES = new Set(['http', 'https', 'data']);

// Remote and data URLs pass through; local paths (relative to the Markdown
// file) are inlined as data URIs so the HTML stays a single file. origin is
// the path relative to the Markdown file, so no absolute path reaches the HTML.
function imageSrc(src) {
  const { url, scheme } = parseUrl(src);
  if (IMAGE_SCHEMES.has(scheme)) return { url, origin: url };
  if (scheme) {
    throw new RenderError(`image "${src}": unsupported URL scheme; use http(s) or a path relative to the Markdown file`);
  }
  if (url.startsWith('#')) {
    throw new RenderError(`image "${src}": #anchor placeholders are not supported; save the figure as a local .svg file and reference its path`);
  }
  const clean = url.replace(/[?#].*$/, '');
  const type = IMAGE_TYPES[path.extname(clean).toLowerCase()];
  if (!type) {
    throw new RenderError(`image "${src}": unsupported type; local images must be ${Object.keys(IMAGE_TYPES).join(', ')}`);
  }
  const candidates = [clean];
  try { candidates.push(decodeURI(clean)); } catch { /* keep the raw path */ }
  const file = candidates.map(c => path.resolve(imageBase, c)).find(f => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file) throw new RenderError(`image not found: ${path.resolve(imageBase, clean)} (referenced as "${src}")`);
  return {
    url: `data:${type};base64,${fs.readFileSync(file).toString('base64')}`,
    origin: path.relative(imageBase, file).split(path.sep).join('/'),
  };
}

function imgTag(src, alt) {
  const { url, origin } = imageSrc(src);
  return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" data-origin="${escapeHtml(origin)}" loading="lazy">`;
}

// Links keep http(s), mailto, relative paths and #anchors; anything else is '#'.
function safeHref(raw) {
  const { url, scheme } = parseUrl(raw);
  return !scheme || LINK_SCHEMES.has(scheme) ? url : '#';
}

const CJK_CHAR = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const FULLWIDTH = '\\u3000-\\u303f\\uff00-\\uffef';
const MARKS = '[*_`=~]*';
const TAIL = cls => new RegExp(`[${cls}]${MARKS}$`, 'u');
const HEAD = cls => new RegExp(`^${MARKS}[${cls}]`, 'u');
const CJK_TAIL = TAIL(CJK_CHAR + FULLWIDTH);
const CJK_HEAD = HEAD(CJK_CHAR + FULLWIDTH);
const PUNCT_TAIL = TAIL(FULLWIDTH);
const PUNCT_HEAD = HEAD(FULLWIDTH);

// Soft line breaks become a space, except between two CJK characters or next
// to full-width punctuation, where a space would show up in the text. CJK next
// to Latin text keeps the space, and so does a single * or _ meeting the same
// marker, which would otherwise fuse into ** or __. Bold (** or __ on both
// sides) joins tightly like any other CJK text.
const LONE_TAIL = { '*': /(^|[^*])\*$/, _: /(^|[^_])_$/ };
const LONE_HEAD = { '*': /^\*([^*]|$)/, _: /^_([^_]|$)/ };

function fusesMarkers(out, line) {
  return ['*', '_'].some(c => out.endsWith(c) && line.startsWith(c) && (LONE_TAIL[c].test(out) || LONE_HEAD[c].test(line)));
}

function joinLines(lines) {
  return lines.map(l => l.trim()).filter(Boolean).reduce((out, line) => {
    if (!out) return line;
    const glued = fusesMarkers(out, line);
    const tight = !glued && ((CJK_TAIL.test(out) && CJK_HEAD.test(line)) || PUNCT_TAIL.test(out) || PUNCT_HEAD.test(line));
    return out + (tight ? '' : ' ') + line;
  }, '');
}

// ---------- inline ----------

const FN_USED = new Set();

function inline(text) {
  // Process in order: code (highest precedence) → fnrefs → links → bold → italic → mark
  // Code spans pull text out so other inline rules don't fire inside.
  const placeholders = [];
  function stash(html) { placeholders.push(html); return `\u0000${placeholders.length - 1}\u0000`; }
  function unstash(s) { return s.replace(/\u0000(\d+)\u0000/g, (_, i) => placeholders[+i]); }

  // 1. inline code
  text = text.replace(/`([^`]+)`/g, (_, c) => stash(`<code>${escapeHtml(c)}</code>`));

  // 1b. a literal <br> is a line break; any other raw HTML stays escaped
  text = text.replace(/<br\s*\/?>/gi, () => stash('<br>'));

  // 2. footnote refs
  text = text.replace(/\[\^([^\]]+)\]/g, (_, n) => {
    FN_USED.add(n);
    return stash(`<a class="fnref" href="#fn${slug(n)}" data-fn="${escapeHtml(n)}" id="fnref${slug(n)}">[${escapeHtml(n)}]</a>`);
  });

  // 3. images: ![alt](url) — handled at block level for figures, but inline images become plain <img>
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => stash(imgTag(src, alt)));

  // 4. links: [text](url); the text gets the same formatting as the rest
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, u) =>
    stash(`<a href="${escapeHtml(safeHref(u))}">${unstash(emphasis(t))}</a>`));

  // 5–6. bold, italic, mark
  return unstash(emphasis(text));
}

function emphasis(text) {
  text = escapeHtml(text);
  // bold before italic because ** must precede *
  text = text.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^\w*])\*([^*\n]+?)\*(?=[^\w*]|$)/g, '$1<em>$2</em>');
  text = text.replace(/(^|[^\w_])_([^_\n]+?)_(?=[^\w_]|$)/g, '$1<em>$2</em>');
  return text.replace(/==([^=]+?)==/g, '<mark>$1</mark>');
}

// ---------- block tokenizer + renderer ----------

const CALLOUT_TAGS = {
  // typographic (quiet)
  NOTE:    { box: false, label: 'Note' },
  INSIGHT: { box: false, label: 'Insight' },
  CAUTION: { box: false, label: 'Caution' },
  ASIDE:   { box: false, label: 'Aside' },
  // block body, no label: explains how to read a table or figure
  LEGEND:  { box: false, label: null, block: true },
  SOURCE:  { box: false, label: null, caption: true },
  // boxed
  INFO:    { box: true,  label: 'Info',    iconKey: 'info' },
  WARNING: { box: true,  label: 'Warning', iconKey: 'warning' },
  TIP:     { box: true,  label: 'Tip',     iconKey: 'tip' },
  DANGER:  { box: true,  label: 'Danger',  iconKey: 'danger' },
};

const ICONS = {
  info:    '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="M11 7.5h.01M10 11h1v4h1"/></svg>',
  warning: '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 3l8.5 15h-17z"/><path d="M11 9v4M11 16h.01"/></svg>',
  tip:     '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16h6"/><path d="M9 19h4"/><path d="M7 11.5a4 4 0 1 1 8 0c0 1.7-1 2.6-1.5 3.2-.3.4-.5.7-.5 1.3H9c0-.6-.2-.9-.5-1.3-.5-.6-1.5-1.5-1.5-3.2z"/></svg>',
  danger:  '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h8l4 4v6l-4 4H7l-4-4V8z"/><path d="M11 8v4M11 15h.01"/></svg>',
};

function copyButton() {
  return `<button class="codeblock__copy" type="button" aria-label="Copy code">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="4" y="4" width="9" height="9" rx="1.5"/>
              <path d="M3 11V3.5C3 3 3.5 2.5 4 2.5h7.5"/>
            </svg>
            <span class="copy-label">Copy</span>
          </button>`;
}

// Keywords are a rough union of common languages; false positives are fine.
const CODE_TOKEN = new RegExp([
  /(['"`])(?:\\.|(?!\1)[^\\])*?\1/.source,
  /\b(?:import|export|from|as|default|return|const|let|var|function|class|extends|new|this|super|if|else|for|while|do|switch|case|break|continue|try|catch|finally|throw|async|await|yield|public|private|protected|static|interface|type|enum|implements|namespace|module|package|def|lambda|None|True|False|nil|null|undefined|in|of|is|not|and|or|pass|with|raise|self|fn|impl|trait|use|mut|pub|where|select|join|on|insert|update|delete)\b/.source,
  /\b\d+\.?\d*\b/.source,
].join('|'), 'g');

function commentPrefix(lang) {
  if (/^(js|ts|tsx|jsx|java|c|cpp|css|scss|go|rs|php|swift|kt)/.test(lang)) return '//';
  if (/^(py|sh|bash|yml|yaml|toml|rb|conf)/.test(lang)) return '#';
  if (/^(sql|hs|lua)/.test(lang)) return '--';
  return null;
}

// Tint one line from its raw text, escaping every piece exactly once.
function highlightLine(line, prefix) {
  const indent = line.match(/^\s*/)[0];
  if (prefix && line.slice(indent.length).startsWith(prefix)) {
    return `${indent}<span class="tk-com">${escapeHtml(line.slice(indent.length))}</span>`;
  }
  let out = '';
  let last = 0;
  for (const m of line.matchAll(CODE_TOKEN)) {
    const cls = /^['"`]/.test(m[0]) ? 'tk-str' : /^\d/.test(m[0]) ? 'tk-num' : 'tk-kw';
    out += escapeHtml(line.slice(last, m.index)) + `<span class="${cls}">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(line.slice(last));
}

// Render a code block; very lightweight syntax tinting via 3 tokens
function renderCode(lang, filename, raw) {
  let body = escapeHtml(raw);
  if (lang) {
    const prefix = commentPrefix(lang);
    // A tag between CR and LF would make the HTML parser emit two line breaks.
    body = raw.split(/(\r?\n)/).map((part, i) => i % 2 ? part : highlightLine(part, prefix)).join('');
  }
  const meta = `<div class="codeblock__meta">${lang ? `<span class="codeblock__lang">${escapeHtml(lang)}</span>` : ''}${copyButton()}</div>`;
  const header = (filename || lang)
    ? `<div class="codeblock__header"><span class="codeblock__path">${escapeHtml(filename || '')}</span>${meta}</div>`
    : '';
  return `<div class="codeblock">${header}<pre><code>${body}</code></pre></div>`;
}

// Defer embedding until all language versions have registered their files.
const matrices = [];
function registerMatrix(ref) {
  const rel = ref.trim();
  const file = path.resolve(imageBase, rel);
  if (!rel || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new RenderError(`matrix data file not found: ${file} (referenced as "${rel}")`);
  }
  const source = fs.realpathSync(file);
  const existing = matrices.findIndex(m => m.source === source);
  if (existing !== -1) {
    matrices[existing].shared = true;
    return `<!-- MATRIX ${existing} -->`;
  }
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new RenderError(`matrix ${rel}: invalid JSON (${e.message})`); }
  const need = (cond, msg) => { if (!cond) throw new RenderError(`matrix ${rel}: ${msg}`); };
  const isText = value => typeof value === 'string' || (value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.values(value).every(v => typeof v === 'string'));
  const checkText = (item, key, path) => {
    need(isText(item?.[key]), `${path}.${key}: item has no "${key}" string or non-empty language map of strings`);
  };
  const ids = (list, what, required, optional = []) => {
    need(Array.isArray(list) && list.length, `"${what}" must be a non-empty array`);
    const seen = new Set();
    for (const [i, it] of list.entries()) {
      need(it && typeof it.id === 'string' && it.id, `every item in "${what}" needs an "id"`);
      need(!seen.has(it.id), `duplicate id "${it.id}" in "${what}"`);
      seen.add(it.id);
      const path = `${what}[${i}]`;
      checkText(it, required, path);
      for (const key of optional) if (it[key] !== undefined) checkText(it, key, path);
    }
    return seen;
  };
  const rowIds = ids(data.rows, 'rows', 'label');
  const colIds = ids(data.columns, 'columns', 'title', ['short', 'group', 'note']);
  const kindIds = ids(data.kinds, 'kinds', 'label', ['short']);
  for (const key of Object.keys(data.ui ?? {})) checkText(data.ui, key, 'ui');
  need(data.cells && typeof data.cells === 'object', '"cells" must be an object');
  for (const [col, rows] of Object.entries(data.cells)) {
    need(colIds.has(col), `unknown column "${col}" in cells`);
    for (const [row, list] of Object.entries(rows)) {
      need(rowIds.has(row), `unknown row "${row}" in cells`);
      need(Array.isArray(list), `cells.${col}.${row} must be an array`);
      for (const [i, e] of list.entries()) {
        const path = `cells.${col}.${row}[${i}]`;
        need(kindIds.has(e.kind), `unknown kind "${e.kind}" in cells.${col}.${row}`);
        checkText(e, 'text', path);
        if (e.lib !== undefined) checkText(e.lib, 'text', `${path}.lib`);
        if (e.why !== undefined) checkText(e, 'why', path);
        need(e.state === undefined || ['handled', 'partial', 'gap'].includes(e.state), `entry state in cells.${col}.${row} must be handled, partial or gap`);
      }
    }
  }
  const index = matrices.length;
  matrices.push({ source, data, id: `matrix:${index}`, shared: false });
  return `<!-- MATRIX ${index} -->`;
}

// Also embedded in initMatrix. Only display fields are translatable, never ids or evidence.
function localizeMatrix(data, lang) {
  const tag = lang.toLowerCase();
  const primary = tag.split('-')[0];
  function translate(item, keys) {
    for (const key of keys) {
      const value = item[key];
      if (value && typeof value === 'object') {
        const tags = Object.keys(value);
        const match = tags.find(t => t.toLowerCase() === tag) ?? tags.find(t => t.toLowerCase() === primary);
        item[key] = value[match ?? tags[0]];
      }
    }
  }
  for (const row of data.rows) translate(row, ['label']);
  for (const col of data.columns) translate(col, ['title', 'short', 'group', 'note']);
  for (const kind of data.kinds) translate(kind, ['label', 'short']);
  for (const rows of Object.values(data.cells)) {
    for (const entries of Object.values(rows)) {
      for (const entry of entries) {
        translate(entry, ['text', 'why']);
        if (entry.lib) translate(entry.lib, ['text']);
      }
    }
  }
  if (data.ui) translate(data.ui, Object.keys(data.ui));
  return data;
}

function matrixScript(data, id) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<script type="application/json" class="matrix__data"${id ? ` id="${id}"` : ''}>${json}</script>`;
}

function staticMatrix({ rows, columns, kinds, cells, ui }) {
  const rich = text => escapeHtml(text ?? '').split('`').map((part, i) =>
    i % 2 && part ? `<code>${part}</code>` : part).join('');
  const labels = new Map(kinds.map(k => [k.id, rich(k.label)]));
  function line(entry) {
    let html = `<strong>${labels.get(entry.kind)}</strong>: ${rich(entry.text)}`;
    if (entry.lib) html += ` <em>${rich(ui?.libLabel ?? 'Library default')}: ${rich(entry.lib.text)}</em>`;
    if (entry.inferred && entry.why) html += ` <em>${rich(ui?.whyLabel ?? 'Why inferred')}: ${rich(entry.why)}</em>`;
    return html;
  }
  const groups = new Map();
  for (const col of columns) {
    const group = col.group || '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(col);
  }
  let html = `<details class="details"><summary>${rich(ui?.staticTitle || 'Static tables')}</summary>`;
  for (const [group, cols] of groups) {
    if (group) html += `<p><strong>${rich(group)}</strong></p>`;
    html += `<div class="table-wrap"><table><thead><tr><th>${rich(ui?.rows ?? 'Status')}</th>`;
    for (const col of cols) html += `<th>${rich(col.title)}</th>`;
    html += '</tr></thead><tbody>';
    for (const row of rows) {
      html += `<tr><td>${rich(row.label)}</td>`;
      for (const col of cols) {
        const entries = cells[col.id]?.[row.id];
        html += `<td>${Array.isArray(entries) && entries.length ? entries.map(line).join('<br>') : '—'}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';
    for (const col of cols) if (col.note) html += `<p><em>${rich(col.title)}: ${rich(col.note)}</em></p>`;
  }
  return html + '</details>';
}

function renderMatrix({ data, id, shared }, lang) {
  const local = localizeMatrix(shared ? structuredClone(data) : data, lang);
  const fallback = escapeHtml(local.ui?.noscript || 'This table needs JavaScript.');
  const explorer = shared ? `<div class="matrix" data-matrix="${id}">` : `<div class="matrix" data-matrix>${matrixScript(local)}`;
  return explorer + `<noscript><p class="matrix__empty">${fallback}</p></noscript></div>`
    + (local.static === false ? '' : staticMatrix(local));
}

function renderCallout(tag, body) {
  const conf = CALLOUT_TAGS[tag];
  if (!conf) {
    return `<blockquote>${body}</blockquote>`;
  }
  if (conf.box) {
    return `<div class="callout-box" data-callout="${tag.toLowerCase()}" role="note">
      <span class="callout-box__icon" aria-hidden="true">${ICONS[conf.iconKey]}</span>
      <div class="callout-box__body">${body}</div>
    </div>`;
  }
  return `<blockquote class="callout" data-callout="${tag.toLowerCase()}">
    <span class="callout__label">${conf.label}</span>
    ${body}
  </blockquote>`;
}

function renderHeading(level, text, id) {
  const anchor = `<a class="heading-anchor" href="#${id}" aria-label="Link to ${escapeHtml(text)}">#</a>`;
  if (level === 1) return { html: `<h1>${inline(text)}</h1>`, id, level };
  if (level === 4) return { html: `<h4>${inline(text)}</h4>`, id, level };
  return { html: `<h${level} id="${id}">${inline(text)}${anchor}</h${level}>`, id, level };
}

function isItalicOnly(line) {
  const t = line.trim();
  return /^\*[^*]+\*$/.test(t) || /^_[^_]+_$/.test(t);
}

function stripItalic(line) {
  return line.trim().replace(/^[*_](.+)[*_]$/, '$1');
}

// ---------- lists ----------

const LIST_MARKER = /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;

function expandTabs(line) {
  return line.replace(/^\t+/, tabs => '    '.repeat(tabs.length));
}

function leadingSpaces(line) {
  return line.match(/^ */)[0].length;
}

function listMarker(line) {
  const m = expandTabs(line).match(LIST_MARKER);
  if (!m) return null;
  const indent = m[1].length;
  const ordered = /^\d/.test(m[2]);
  const pad = m[3] ? m[3].length : 1;
  return {
    indent,
    ordered,
    start: ordered ? parseInt(m[2], 10) : 1,
    text: m[4] ?? '',
    contentIndent: indent + m[2].length + (pad > 4 ? 1 : pad),
  };
}

// A list runs while lines are blank, indented under the current item, or
// sibling markers of the same kind. Sub-lists and continuation paragraphs
// only need two spaces of indent, and blank lines never restart numbering.
function parseList(lines, i, tokenizeItem) {
  const first = listMarker(lines[i]);
  const items = [];
  while (i < lines.length) {
    const marker = listMarker(lines[i]);
    if (!marker || marker.ordered !== first.ordered || marker.indent >= first.indent + 2) break;
    const itemStart = i;
    const nested = marker.indent + 2;
    const body = [];
    i++;
    while (i < lines.length) {
      const line = expandTabs(lines[i]);
      if (/^\s*$/.test(line)) {
        let j = i;
        while (j < lines.length && /^\s*$/.test(lines[j])) j++;
        if (j < lines.length && leadingSpaces(expandTabs(lines[j])) >= nested) {
          while (i < j) { body.push(''); i++; }
          continue;
        }
        break;
      }
      if (leadingSpaces(line) < nested) break;
      body.push(line);
      i++;
    }
    const indents = body.filter(l => l.trim()).map(leadingSpaces);
    const dedent = Math.min(marker.contentIndent, ...indents);
    const content = [marker.text, ...body.map(l => l.slice(Math.min(dedent, leadingSpaces(l))))];
    items.push(tokenizeItem(content.join('\n'), itemStart));
    let j = i;
    while (j < lines.length && /^\s*$/.test(lines[j])) j++;
    const next = j < lines.length ? listMarker(lines[j]) : null;
    if (!next || next.ordered !== first.ordered || next.indent >= first.indent + 2) break;
    i = j;
  }
  return { token: { type: 'list', ordered: first.ordered, start: first.start, items }, next: i };
}

function renderList(t, nextId) {
  const tag = t.ordered ? 'ol' : 'ul';
  const start = t.ordered && t.start !== 1 ? ` start="${t.start}"` : '';
  const items = t.items.map(tokens => {
    const [lead, ...rest] = tokens;
    const head = lead && lead.type === 'p' ? inline(lead.text) : '';
    const blocks = head ? rest : tokens;
    return `<li>${head}${blocks.length ? render(blocks, nextId).html : ''}</li>`;
  }).join('');
  return `<${tag}${start}>${items}</${tag}>`;
}

// Split a table row on | outside inline code; \| is a literal pipe anywhere.
function splitTableRow(row) {
  const s = row.trim().replace(/^\|/, '');
  const cells = [];
  let cell = '';
  let tick = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cell += '|'; i++; continue; }
    if (s[i] === '`') {
      const run = s.slice(i).match(/^`+/)[0];
      tick = tick === 0 ? run.length : (run.length === tick ? 0 : tick);
      cell += run;
      i += run.length - 1;
      continue;
    }
    if (s[i] === '|' && tick === 0) { cells.push(cell.trim()); cell = ''; continue; }
    cell += s[i];
  }
  if (cell.trim() || cells.length === 0) cells.push(cell.trim());
  return cells;
}

// Lines that end a paragraph instead of continuing it.
function startsBlock(line) {
  return /^ {0,3}(#{1,6}\s|>|```|---+\s*$|:::)/.test(line)
    || /^!\[.*\]\(.*\)\s*$/.test(line)
    || (listMarker(line)?.indent ?? 4) <= 3;
}

function tokenize(md, doc, offset = 0) {
  const nested = (text, start) => tokenize(text, doc, offset + start);
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const out = [];

  while (i < lines.length) {
    const line = lines[i];

    // skip blank
    if (/^\s*$/.test(line)) { i++; continue; }

    // footnote def
    const fnDef = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (fnDef) {
      const num = fnDef[1];
      const body = [fnDef[2]];
      i++;
      while (i < lines.length && /^\s+\S/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      out.push({ type: 'fnDef', num, body: joinLines(body) });
      continue;
    }

    // hr
    if (/^---+\s*$/.test(line)) { out.push({ type: 'hr' }); i++; continue; }

    // collapsible block, collapsed by default; no nesting
    const det = line.match(/^:::details\s+(.+?)\s*$/);
    if (det) {
      const buf = [];
      const start = ++i;
      while (i < lines.length && !/^:::\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; // skip closing :::
      out.push({ type: 'details', title: det[1], tokens: nested(buf.join('\n'), start) });
      continue;
    }

    // heading
    const h = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (h) { out.push({ type: 'heading', level: h[1].length, text: h[2] }); i++; continue; }

    // fenced code
    const fence = line.match(FENCE_OPEN);
    if (fence) {
      const lang = fence[1] || '';
      const filename = fence[2] || '';
      const buf = [];
      const opening = i++;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) { buf.push(lines[i]); i++; }
      out.push(lang === 'excerpt'
        ? excerptToken(doc, offset + opening, filename, buf, i < lines.length)
        : { type: 'code', lang, filename, body: buf.join('\n') });
      i++; // skip closing fence
      continue;
    }

    // table — header line + separator
    if (line.includes('|') && i + 1 < lines.length && /^[\s|:\-]+$/.test(lines[i+1]) && lines[i+1].includes('-')) {
      const splitRow = splitTableRow;
      const header = splitRow(line);
      const sep = splitRow(lines[i+1]);
      const aligns = sep.map(s => {
        if (s.startsWith(':') && s.endsWith(':')) return 'center';
        if (s.endsWith(':')) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      out.push({ type: 'table', header, aligns, rows });
      continue;
    }

    // blockquote (incl. callouts)
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      const joined = buf.join('\n').trim();
      const cm = joined.match(/^\[(\w+)\]\s*([\s\S]*)$/);
      if (cm && CALLOUT_TAGS[cm[1].toUpperCase()]) {
        const tag = cm[1].toUpperCase();
        const body = cm[2].split('\n');
        out.push({ type: 'callout', tag, body: joinLines(body),
          tokens: CALLOUT_TAGS[tag].block ? nested(cm[2], i - body.length) : null });
      } else {
        out.push({ type: 'blockquote', body: joined });
      }
      continue;
    }

    // list (ordered or unordered, nested by indentation)
    const marker = listMarker(line);
    if (marker && marker.indent <= 3) {
      const { token, next } = parseList(lines, i, nested);
      out.push(token);
      i = next;
      continue;
    }

    // image (block-level → framed figure when on its own line)
    const img = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (img) { out.push({ type: 'figure', caption: img[1], src: img[2] }); i++; continue; }

    // definition list: term followed by `: text`
    if (i + 1 < lines.length && /^:\s+/.test(lines[i+1])) {
      const pairs = [];
      while (i + 1 < lines.length && /^:\s+/.test(lines[i+1]) && !/^\s*$/.test(lines[i])) {
        const term = lines[i].trim();
        i++;
        const dd = [lines[i].replace(/^:\s+/, '')];
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i])) { dd.push(lines[i]); i++; }
        pairs.push({ term, dd: joinLines(dd) });
        // skip blank between pairs
        while (i < lines.length && /^\s*$/.test(lines[i])) i++;
      }
      out.push({ type: 'dl', pairs });
      continue;
    }

    // paragraph (consume until blank)
    const buf = [line];
    i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !startsBlock(lines[i])) {
      buf.push(lines[i]); i++;
    }
    out.push({ type: 'p', text: joinLines(buf) });
  }
  return out;
}

function render(tokens, nextId) {
  const headings = [];
  let html = '';
  let pendingSectionLede = false;
  let inSection = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    if (t.type === 'heading') {
      const id = t.level === 2 || t.level === 3 ? nextId(t.text) : '';
      const h = renderHeading(t.level, t.text, id);
      if (t.level === 2) {
        if (inSection) html += '</section>';
        html += `\n<section aria-labelledby="${id}">\n`;
        inSection = true;
        pendingSectionLede = true;
        headings.push({ level: 2, id, text: t.text });
      } else if (t.level === 3) {
        headings.push({ level: 3, id, text: t.text, parent: headings.findLast(x => x.level === 2)?.id });
      }
      html += h.html;
      continue;
    }

    if (t.type === 'p') {
      let cls = '';
      if (pendingSectionLede && isItalicOnly(t.text)) {
        cls = ' class="section-lede"';
        const inner = inline(stripItalic(t.text));
        html += `<p${cls}><em>${inner}</em></p>`;
        pendingSectionLede = false;
        continue;
      }
      pendingSectionLede = false;
      html += `<p${cls}>${inline(t.text)}</p>`;
      continue;
    }

    pendingSectionLede = false;

    if (t.type === 'list') {
      html += renderList(t, nextId);
      continue;
    }
    if (t.type === 'hr') {
      html += '<hr>';
      continue;
    }
    if (t.type === 'code' && t.lang === 'matrix') {
      html += registerMatrix(t.body);
      continue;
    }
    if (t.type === 'code' || t.type === 'excerpt') {
      if (t.type === 'excerpt') html += `<p class="source">${escapeHtml(t.caption)}</p>`;
      html += renderCode(t.lang, t.filename, t.body);
      continue;
    }
    if (t.type === 'callout' && CALLOUT_TAGS[t.tag].caption) {
      html += `<p class="source">${inline(t.body)}</p>`;
      continue;
    }
    if (t.type === 'callout' && CALLOUT_TAGS[t.tag].block) {
      html += `<div class="legend" role="note">${render(t.tokens, nextId).html}</div>`;
      continue;
    }
    if (t.type === 'callout') {
      html += renderCallout(t.tag, `<p>${inline(t.body)}</p>`);
      continue;
    }
    if (t.type === 'blockquote') {
      html += `<blockquote>${inline(t.body).split('\n').map(l => `<p>${l}</p>`).join('')}</blockquote>`;
      continue;
    }
    if (t.type === 'details') {
      html += `<details class="details"><summary>${inline(t.title)}</summary>${render(t.tokens, nextId).html}</details>`;
      continue;
    }
    if (t.type === 'table') {
      const thead = '<thead><tr>' + t.header.map((h, k) => `<th${t.aligns[k] === 'right' ? ' class="num"' : ''}>${inline(h)}</th>`).join('') + '</tr></thead>';
      // Equal neighbouring cells in the first column merge into one cell.
      const span = t.rows.map(() => 1);
      for (let k = t.rows.length - 1; k > 0; k--) {
        if (t.rows[k][0] !== '' && t.rows[k][0] === t.rows[k - 1][0]) { span[k - 1] += span[k]; span[k] = 0; }
      }
      const cell = (c, k) => `<td${t.aligns[k] === 'right' ? ' class="num"' : ''}>${inline(c)}</td>`;
      const tbody = '<tbody>' + t.rows.map((r, n) => {
        if (span[n] === 0) return '<tr class="cont">' + r.slice(1).map((c, k) => cell(c, k + 1)).join('') + '</tr>';
        const first = span[n] > 1 ? `<td rowspan="${span[n]}"${t.aligns[0] === 'right' ? ' class="num"' : ''}>${inline(r[0])}</td>` : cell(r[0], 0);
        return '<tr>' + first + r.slice(1).map((c, k) => cell(c, k + 1)).join('') + '</tr>';
      }).join('') + '</tbody>';
      html += `<div class="table-wrap"><table>${thead}${tbody}</table></div>`;
      continue;
    }
    if (t.type === 'figure') {
      const inner = imgTag(t.src, t.caption);
      html += `<figure class="framed">
        <div class="zoomable" tabindex="0" role="button" aria-label="Open image in viewer">${inner}</div>
        ${t.caption ? `<figcaption>${inline(t.caption)}</figcaption>` : ''}
      </figure>`;
      continue;
    }
    if (t.type === 'dl') {
      const inner = t.pairs.map(p => `<div class="def__entry"><dt>${inline(p.term)}</dt><dd>${inline(p.dd)}</dd></div>`).join('');
      html += `<dl class="def">${inner}</dl>`;
      continue;
    }
    // fnDef handled separately at end
  }

  if (inSection) html += '</section>';
  return { html, headings };
}

function renderFootnotes(tokens) {
  const defs = tokens.filter(t => t.type === 'fnDef');
  if (defs.length === 0) return '';
  let items = defs.map(d =>
    `<li id="fn${slug(d.num)}">${inline(d.body)} <a class="fn-back" href="#fnref${slug(d.num)}" aria-label="Back to reference ${escapeHtml(d.num)}">↩</a></li>`
  ).join('');
  return `\n<section class="footnotes" aria-labelledby="footnotes" id="footnotes-section">
    <h2 id="footnotes">Footnotes<a class="heading-anchor" href="#footnotes" aria-label="Link to Footnotes">#</a></h2>
    <ol>${items}</ol>
  </section>`;
}

function renderToc(headings) {
  // Build nested ToC: h2 items, optionally containing h3 sub-items.
  let html = '<ol class="toc__list">';
  let openSub = false;
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    if (h.level === 2) {
      if (openSub) { html += '</ol></li>'; openSub = false; }
      // Look ahead — does this h2 have h3 children?
      const hasChildren = headings.slice(i + 1).findIndex(x => x.level === 2) !== 0
        && headings.slice(i + 1).some((x, k, arr) => x.level === 3 && (arr.slice(0, k).findIndex(y => y.level === 2) === -1));
      // simpler: peek next; if next is h3 with parent === h.id, open sub
      const next = headings[i + 1];
      if (next && next.level === 3 && next.parent === h.id) {
        html += `<li class="toc__item"><a class="toc__link" href="#${h.id}">${escapeHtml(h.text)}</a><ol class="toc__list">`;
        openSub = true;
      } else {
        html += `<li class="toc__item"><a class="toc__link" href="#${h.id}">${escapeHtml(h.text)}</a></li>`;
      }
    } else if (h.level === 3) {
      if (!openSub) {
        // Should not happen if h3 follows h2; orphan h3
        html += `<li class="toc__item"><a class="toc__link" href="#${h.id}">${escapeHtml(h.text)}</a></li>`;
      } else {
        html += `<li class="toc__item"><a class="toc__link" href="#${h.id}">${escapeHtml(h.text)}</a></li>`;
      }
    }
  }
  if (openSub) html += '</ol></li>';
  html += '</ol>';
  return html;
}

// ---------- main ----------

function usage() {
  console.error('Usage: node render.mjs [--src-root DIR] <input.md> [<input.md> ...] <output.html>');
}

const positional = [];
let cliRoot;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--src-root' || arg.startsWith('--src-root=')) {
    const dir = arg === '--src-root' ? process.argv[++i] : arg.slice('--src-root='.length);
    if (!dir || cliRoot) { usage(); process.exit(1); }
    cliRoot = path.resolve(dir);
  } else {
    positional.push(arg);
  }
}
if (positional.length < 2) { usage(); process.exit(1); }

const inputPaths = positional.slice(0, -1).map(p => path.resolve(p));
const outputPath = path.resolve(positional[positional.length - 1]);
for (const inputPath of inputPaths) {
  if (!fs.existsSync(inputPath)) {
    console.error(`error: input file not found: ${inputPath}`);
    process.exit(1);
  }
}
if (inputPaths.includes(outputPath)) {
  console.error('error: output path must differ from the input Markdown file');
  process.exit(1);
}

const STATUS_VALUES = new Set(['draft', 'in-review', 'reviewed', 'final']);
const LANG_LABELS = { en: 'EN', zh: '中文', ja: '日本語', ko: '한국어' };

let template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
const pristine = template;

// Function replacers keep `$&`, `$'` and friends in report text literal.
function fill(pattern, html) {
  template = template.replace(pattern, () => html);
}

// One input is one language version of the report.
function loadDoc(inputPath) {
  const raw = fs.readFileSync(inputPath, 'utf8');
  const parsed = parseFrontmatter(raw);
  const meta = parsed.meta;
  const expanded = expandIncludes(inputPath, parsed.body);
  let body = expanded.body;
  let offset = 0;

  // Without a frontmatter title, a leading "# Title" line is the title.
  if (!meta.title) {
    const h1 = body.match(/^\s*#\s+(.+?)\s*#*\s*(?:\n|$)/);
    if (h1) {
      meta.title = h1[1];
      body = body.slice(h1[0].length);
      offset = h1[0].split('\n').length - 1;
    }
  }

  if (!meta.title) {
    console.error('error: add a "title" to the frontmatter or start the report with a "# Title" line');
    process.exit(1);
  }

  if (meta.status === undefined || meta.status === '') {
    process.stderr.write(`${path.basename(inputPath)}: defaulted status=draft; add 'status:' to frontmatter\n`);
    meta.status = 'draft';
  } else if (!STATUS_VALUES.has(meta.status)) {
    console.error(`error: frontmatter "status" must be one of: ${[...STATUS_VALUES].join(', ')} (got "${meta.status}")`);
    process.exit(1);
  }

  FN_USED.clear();
  imageBase = path.dirname(inputPath);
  const lang = meta.lang || (/\p{Script=Han}/u.test(meta.title + body) ? 'zh-CN' : 'en');
  const srcRoot = cliRoot || (typeof meta.src_root === 'string' && meta.src_root && path.resolve(imageBase, meta.src_root));
  const tokens = tokenize(body, { inputPath, origins: expanded.origins, srcRoot, lang }, offset);
  const { html: articleHtml, headings } = render(tokens, idAllocator(reservedIds(pristine, tokens)));
  const footnotesHtml = renderFootnotes(tokens);

  // Header: the eyebrow and the title only. Other frontmatter fields (summary,
  // generated_by, date, tags, sources, version) stay in the source as a record.
  const articleHeader = `<header class="article-header">
  ${meta.eyebrow ? `<p class="eyebrow">${escapeHtml(meta.eyebrow)}</p>` : ''}
  <h1>${inline(meta.title)}</h1>
</header>`;

  return {
    raw: raw.slice(0, raw.length - parsed.body.length) + expanded.body,
    meta,
    lang,
    articleHeader,
    articleHtml,
    tocHtml: renderToc(headings),
    footnotesHtml: footnotesHtml || '',
    sourceBasename: path.basename(inputPath),
  };
}

let docs;
try {
  docs = inputPaths.map(loadDoc);
} catch (err) {
  if (!(err instanceof RenderError)) throw err;
  console.error(`error: ${err.message}`);
  process.exit(1);
}
const seen = new Map();
for (const [i, d] of docs.entries()) {
  const key = d.lang.toLowerCase();
  if (seen.has(key)) {
    console.error(`error: ${path.basename(inputPaths[seen.get(key)])} and ${path.basename(inputPaths[i])} are in the same language (${d.lang}); set "lang:" in the frontmatter`);
    process.exit(1);
  }
  seen.set(key, i);
}
const [first] = docs;
const multi = docs.length > 1;

// Leave reports without static copies byte-identical.
if (!matrices.some(m => m.data.static !== false)) {
  fill(/  \/\* BEGIN: MATRIX PRINT \*\/[\s\S]*?\/\* END: MATRIX PRINT \*\/\r?\n/, '');
}
// Keep unshared data inline and omit the shared lookup from standalone explorers.
const sharedMatrices = matrices.filter(m => m.shared);
fill(/\/\* MATRIX REF \*\//, sharedMatrices.length ? ' || document.getElementById(root.dataset.matrix)' : '');
fill(/    \/\* MATRIX LANGUAGE \*\/\r?\n/, sharedMatrices.length ? `    (${localizeMatrix})(data, document.documentElement.lang);\n` : '');
fill(/<!-- MATRIX DATA -->\r?\n/, sharedMatrices.map(m => matrixScript(m.data, m.id) + '\n').join(''));
for (const doc of docs) {
  doc.articleHtml = doc.articleHtml.replace(/<!-- MATRIX (\d+) -->/g, (_, index) => renderMatrix(matrices[index], doc.lang));
}

fill(/<html lang="[^"]*">/, `<html lang="${escapeHtml(first.lang)}">`);
fill(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(first.meta.title)}</title>`);

const pane = (d, html, attrs = '') => `<div class="lang-pane" data-lang="${escapeHtml(d.lang)}"${attrs}>${html}</div>`;

// With several languages each one is a pane. The head script picks one from
// ?lang= (full tag or primary subtag), defaulting to the first input, and the
// CSS hides the others until the page script removes them.
if (multi) {
  const json = v => JSON.stringify(v).replace(/</g, '\\u003c');
  const langs = docs.map(d => d.lang);
  const titles = Object.fromEntries(docs.map(d => [d.lang, d.meta.title]));
  const pick = `<script>(() => {
  const langs = ${json(langs)}, titles = ${json(titles)};
  const q = (new URLSearchParams(location.search).get('lang') || '').toLowerCase();
  const lang = (q && (langs.find(l => l.toLowerCase() === q) || langs.find(l => l.split('-')[0].toLowerCase() === q.split('-')[0]))) || langs[0];
  document.documentElement.setAttribute('data-lang', lang);
  document.documentElement.lang = lang;
  document.title = titles[lang];
})();</script>
<style>${langs.map(l => `html[data-lang="${escapeHtml(l)}"] .lang-pane:not([data-lang="${escapeHtml(l)}"])`).join(',\n')} { display: none; }</style>`;
  fill(/<!-- LANG PICK -->/, pick);
  const links = docs.map(d => {
    const label = LANG_LABELS[d.lang.split('-')[0].toLowerCase()] || d.lang.toUpperCase();
    return `<a href="?lang=${escapeHtml(d.lang)}" data-lang="${escapeHtml(d.lang)}" hreflang="${escapeHtml(d.lang)}">${escapeHtml(label)}</a>`;
  }).join('');
  fill(/<!-- LANG SWITCH -->/, `<nav class="lang-switch" aria-label="Language">${links}</nav>`);
} else {
  fill(/<!-- LANG PICK -->\n/, '');
  fill(/<!-- LANG SWITCH -->\n/, '');
}

fill(/<!-- BEGIN: ARTICLE HEADER -->[\s\S]*?<!-- END: ARTICLE HEADER -->/, multi ? '' : first.articleHeader);
fill(/<!-- BEGIN: ARTICLE BODY[\s\S]*?<!-- END: ARTICLE BODY -->/, multi
  ? docs.map(d => pane(d, d.articleHeader + d.articleHtml + d.footnotesHtml, ` lang="${escapeHtml(d.lang)}"`)).join('\n')
  : first.articleHtml);

// Replace the entire ToC block (between BEGIN/END markers) so the documentation
// comment in the template doesn't confuse a more permissive regex.
const tocBlock = `<nav class="toc-rail" id="toc-rail" aria-label="On this page">
    <button class="toc-rail__toggle" type="button" aria-expanded="false" aria-controls="toc">
      <span>On this page</span>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
    </button>
    <div class="toc" id="toc">
      <h2 class="toc__heading">On this page</h2>
      ${multi ? docs.map(d => pane(d, d.tocHtml)).join('') : first.tocHtml}
    </div>
  </nav>`;
fill(/<!-- BEGIN: TABLE OF CONTENTS[\s\S]*?<!-- END: TABLE OF CONTENTS -->/, tocBlock);

// Insert footnotes section before the existing footnotes block, then remove the stub
fill(/<!-- BEGIN: FOOTNOTES[\s\S]*?<!-- END: FOOTNOTES -->/, multi ? '' : first.footnotesHtml);

// Remove the SOURCES stub if no sources content was authored — for v1, leave an empty marker.
fill(/<!-- BEGIN: SOURCES[\s\S]*?<!-- END: SOURCES -->/, '');
fill(/<!-- BEGIN: GLOSSARY[\s\S]*?<!-- END: GLOSSARY -->/, '');

// Embed each Markdown source with includes expanded and excerpts intact: the first
// as #source-md, the others as #source-md-<lang>. In a textarea with & and <
// escaped, no source text can open or close markup; the newline after the
// start tag is dropped by the HTML parser.
fill(/<textarea id="source-md"[\s\S]*?<\/textarea>/, docs.map((d, i) => {
  const id = i === 0 ? 'source-md' : `source-md-${d.lang}`;
  const embedded = d.raw.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const langAttr = multi ? ` data-lang="${escapeHtml(d.lang)}"` : '';
  return `<textarea id="${escapeHtml(id)}" hidden readonly autocomplete="off" data-source-path="${escapeHtml(d.sourceBasename)}"${langAttr}>\n${embedded}</textarea>`;
}).join('\n'));

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, template, 'utf8');

console.log(`✓ rendered: ${outputPath}`);
