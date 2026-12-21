import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const skillDir = path.dirname(new URL(import.meta.url).pathname);
const RENDER = path.join(skillDir, 'render.mjs');

function makeFixtureDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'report-sweep-'));
}

function writeReport(dir, name, frontmatter, body = '## A section\n\nBody.') {
  const fmLines = Object.entries(frontmatter).map(([k, v]) =>
    Array.isArray(v) ? `${k}: [${v.join(', ')}]` : `${k}: ${v}`
  ).join('\n');
  const md = `---\n${fmLines}\n---\n\n${body}\n`;
  const inputPath = path.join(dir, `${name}.md`);
  fs.writeFileSync(inputPath, md, 'utf8');
  return inputPath;
}

test('render rejects unknown status values', () => {
  const dir = makeFixtureDir();
  const input = writeReport(dir, 'bad-status', {
    title: 'Bad status',
    summary: 'Test.',
    generated_by: 'node:test',
    date: '2026-05-12',
    status: 'pending', // not in the closed set
  });
  let err;
  try {
    execFileSync('node', [RENDER, input, input.replace(/\.md$/, '.html')], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) { err = e; }
  assert.ok(err, 'render should have exited non-zero');
  const stderr = (err.stderr || '') + (err.stdout || '');
  assert.match(stderr, /status/);
  assert.match(stderr, /draft|in-review|reviewed|final/);
});

test('render defaults missing status to draft and warns', () => {
  const dir = makeFixtureDir();
  const input = writeReport(dir, 'no-status', {
    title: 'No status',
    summary: 'Test.',
    generated_by: 'node:test',
    date: '2026-05-12',
  });
  const res = spawnSync('node', [RENDER, input, input.replace(/\.md$/, '.html')], { encoding: 'utf8' });
  assert.equal(res.status, 0, `render should succeed; stderr=${res.stderr}`);
  assert.match(res.stderr, /defaulted status=draft/);
});
