import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import contribute from '../../plugins/paseo-worktree-project/index.server.ts';

const root = mkdtempSync(join(tmpdir(), 'owner-hook-'));
after(() => rmSync(root, { recursive: true, force: true }));
const main = join(root, 'main');
const alias = join(root, 'alias');
const linked = join(root, 'linked tree');
execFileSync('git', ['clone', '-q', '--local', '--no-hardlinks', '.', main]);
execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', linked, 'HEAD']);
symlinkSync(main, alias);
mkdirSync(join(root, 'other/main'), { recursive: true });
const project = { projectRootPath: alias, projectId: 'original' };
const other = { projectRootPath: join(root, 'other/main'), projectId: 'other' };
const request = { source: { kind: 'directory', path: linked }, title: 'custom', metadata: { ticket: 10 } };
let hook;
contribute({ addHook(name, callback) {
  assert.equal(name, 'workspace.create.before');
  hook = callback;
} });
const run = projects => hook({ request }, { paseo: { projects: { list: async () => ({ projects }) } } });

test('canonical main path wins without changing the workspace or metadata', async () => {
  const expected = { ...request, source: { ...request.source, projectId: 'original' } };
  assert.deepEqual(await run([other, project]), expected);
  assert.equal(request.source.projectId, undefined);
});

test('zero or ambiguous matches stop before creation', async () => {
  await assert.rejects(run([other]), /Project/);
  await assert.rejects(run([project, { projectRootPath: main, projectId: 'duplicate' }]), /Project/);
});

test('explicit, native, ordinary and main sources bypass project resolution', async () => {
  for (const source of [{ ...request.source, projectId: 'chosen' }, { kind: 'worktree', cwd: linked },
    { kind: 'directory', path: main }, { kind: 'directory', path: root }]) {
    const input = { ...request, source };
    assert.deepEqual(await hook({ request: input }, {}), input);
  }
});
