import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / 'skills/owner-mode/scripts'
SETUP = ROOT / 'skills/setup-owner-stack/scripts/setup.py'
STACK = ROOT / '.github/scripts/stack.py'


class OwnerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.repo = self.home / 'repo'
        self.env = dict(os.environ, HOME=str(self.home), XDG_CONFIG_HOME=str(self.home),
                        GIT_CONFIG_GLOBAL=str(self.home / '.gitconfig'), GIT_CONFIG_NOSYSTEM='1',
                        PATH=f'{self.home}:/usr/bin:/bin')
        self.call('git', 'clone', '-q', '--local', '--no-hardlinks', ROOT, self.repo, cwd=self.home)

    def call(self, *args, cwd=None, ok=True):
        result = subprocess.run(args, cwd=cwd or self.repo, env=self.env, text=True,
                                capture_output=True, timeout=15)
        self.assertEqual(result.returncode == 0, ok, (args, result.stdout, result.stderr))
        return result.stdout

    def stub(self, name, body):
        path = self.home / name
        path.write_text('#!/bin/sh\n' + body)
        path.chmod(0o755)

    def test_missing(self):
        self.stub('sleep', 'exit 0')
        self.stub('paseo', '''if [ "$1" = permit ]; then echo '[]'; else
        echo '[{"id":"7654321","status":"running"}]'; fi''')
        self.call(sys.executable, TOOLS / 'wait_agents.py', '1234567', ok=False)

    def test_wait(self):
        self.stub('paseo', '''if [ "$1" = permit ]; then echo "$PERMIT"; else echo "$LIST"; fi''')
        agent = dict(id='1234567-a', status='idle', backgroundWork={'count': 0}, waitingOn=0)
        self.env.update(PERMIT='[]', LIST=json.dumps([agent]))
        wait = (sys.executable, TOOLS / 'wait_agents.py', '--once', '1234567')
        self.assertIn('IDLE', self.call(*wait))
        for state in ['running', 'paused', 'unknown', 'error']:
            self.env['LIST'] = json.dumps([dict(agent, status=state)])
            self.assertNotIn('IDLE', self.call(*wait, ok=state == 'running'))
        self.env['LIST'] = json.dumps([agent, dict(agent, id='1234567-b')])
        self.call(*wait, ok=False)
        self.env['LIST'] = json.dumps([agent])
        for name, label in [('request_user_input', 'ASK'), ('Bash', 'PERMIT')]:
            self.env['PERMIT'] = json.dumps([dict(agentId=agent['id'], id='req', name=name)])
            for attempt in range(2):
                self.assertIn(label, self.call(*wait))
        self.env['PERMIT'] = 'broken'
        self.call(*wait, ok=False)
        self.stub('paseo', 'exit 1')
        self.call(*wait, ok=False)

    def test_defaults_and_binding(self):
        setup = (sys.executable, SETUP)
        batch = (sys.executable, TOOLS / 'batch.py')
        other = self.home / 'other'
        self.call('git', 'clone', '-q', '--local', '--no-hardlinks', ROOT, other)
        self.call('git', 'config', '--local', 'ownerStack.platform', 'paseo')
        self.call(*setup, 'use', 'rex', cwd=self.home)
        self.assertIn('默认: rex', self.call(*setup, 'status'))
        for repo in (self.repo, other):
            self.assertTrue(self.call(*batch, 'start', 'one', cwd=repo).startswith('rex '))
        self.assertTrue(self.call(*batch, 'start', 'two', '--platform', 'paseo').startswith('paseo '))
        self.call(*setup, 'use', 'paseo', cwd=other)
        self.assertTrue(self.call(*batch, 'start', 'three').startswith('paseo '))
        self.assertTrue(self.call(*batch, 'show', 'one').startswith('rex '))
        self.call(*batch, 'start', 'one', '--platform', 'paseo', ok=False)
        self.call(*batch, 'start', '../bad', ok=False)
        (self.repo / '.paseo-owner/old').mkdir(parents=True)
        self.assertIn('paseo', self.call(*batch, 'show', 'old'))
        self.call(*batch, 'start', 'old', ok=False)
        self.call(*setup, 'reset')
        self.call(*setup, 'reset')
        self.assertIn('默认: 未设置', self.call(*setup, 'status'))
        self.assertEqual(self.call('git', 'config', '--local', '--get', 'ownerStack.platform').strip(), 'paseo')
        self.call(*batch, 'start', 'unset', ok=False)
        self.call('git', 'config', '--global', '--add', 'ownerStack.platform', 'bad')
        self.call(*batch, 'start', 'bad', ok=False)
        self.call('git', 'config', '--global', 'ownerStack.platform', 'paseo')
        self.call('git', 'config', '--global', '--add', 'ownerStack.platform', 'rex')
        self.call(*setup, 'use', 'paseo', ok=False)
        self.call(*setup, 'status', ok=False)
        self.call(*batch, 'start', 'conflict', ok=False)

    def test_setup_preview(self):
        setup = (sys.executable, SETUP)
        config = self.repo / '.git/config'
        before = config.read_bytes()
        for args in [('status',), ('init', 'paseo'), ('init', 'rex')]:
            self.call(*setup, *args)
        for flag in ('--global', '--repo'):
            self.call(*setup, 'use', 'rex', flag, ok=False)
            self.call(*setup, 'reset', flag, ok=False)
        self.assertEqual(config.read_bytes(), before)
        self.assertFalse((self.home / '.gitconfig').exists())
        self.assertFalse((self.home / '.local').exists())
        self.call(*setup, 'use', 'rex')
        self.assertEqual(self.call('git', 'config', '--global', '--get', 'ownerStack.platform').strip(), 'rex')
        self.assertEqual(config.read_bytes(), before)

    def test_standalone_receipt(self):
        work = self.home / 'ticket'
        self.call('git', 'worktree', 'add', '-q', '--detach', work, 'HEAD')
        copied = self.home / 'owner-mode'
        shutil.copytree(TOOLS.parent, copied)
        batch = (sys.executable, copied / 'scripts/batch.py')
        self.call(*batch, 'start', 'rollout', '--platform', 'rex', cwd=work)
        self.assertIn(str(self.repo / '.owner-mode/rollout'), self.call(*batch, 'show', 'rollout'))
        head = self.call('git', 'rev-parse', 'HEAD').strip()
        report = self.home / 'result.md'
        record = (*batch, 'record', 'rollout', '--name', '10-review-1', '--task', 'job-A', '--source', report)
        self.call(*record, cwd=work, ok=False)
        report.write_text('  ')
        self.call(*record, cwd=work, ok=False)
        report.write_text('round 1\n')
        self.call(*record, '--expected-head', 'wrong', cwd=work, ok=False)
        self.call(*record, '--expected-head', head, cwd=work)
        report.write_text('round 2')
        self.call(*record, cwd=work, ok=False)
        saved = json.loads((self.repo / '.owner-mode/rollout/10-review-1.json').read_text())
        self.assertEqual((saved['cwd'], saved['raw'], saved['head']), (str(work), 'round 1\n', head))
        self.assertEqual(self.call('git', 'status', '--porcelain'), '')

    def test_rex_job_receipt(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'rex')
        self.call(*batch, 'start', 'two', '--platform', 'paseo')
        self.stub('rex-pack', '''case "$*" in
            "status job-A") echo "$STATUS";;
            "result job-A --keep") printf %s "$REPORT";;
            *) exit 2;; esac''')

        def job(**fields):
            row = dict(id='job-A', status='done', workdir=str(self.repo), turn=1, command_id='c1')
            self.env['STATUS'] = json.dumps(dict(job=dict(row, **fields)))

        def record(name, ok=True, batch_name='one'):
            self.call(*batch, 'record', batch_name, '--name', name, '--task', 'job-A', ok=ok)
            return self.repo / f'.owner-mode/{batch_name}/{name}.json'

        self.env['REPORT'] = 'round 1\n'
        for status in ('running', 'blocked', 'no_result', 'error'):
            job(status=status)
            self.assertFalse(record('early', ok=False).exists())
        job(workdir=str(self.home))
        self.assertFalse(record('elsewhere', ok=False).exists())
        job()
        saved = json.loads(record('round-1').read_text())
        self.assertEqual((saved['raw'], saved['round'], saved['turn']), ('round 1\n', 'c1', 1))
        self.assertFalse(record('round-2', ok=False).exists())
        self.env['REPORT'] = 'round 2\n'
        job(turn=2, command_id='c2')
        self.assertEqual(json.loads(record('round-2').read_text())['raw'], 'round 2\n')
        job(command_id='c3')
        self.env['REPORT'] = ''
        self.assertFalse(record('empty', ok=False).exists())
        self.env['REPORT'] = 'x'
        self.assertFalse(record('paseo', ok=False, batch_name='two').exists())

    def test_install_conflict(self):
        launcher = self.home / '.local/bin/rex-pack'
        launcher.parent.mkdir(parents=True)
        launcher.write_text('existing')
        self.call(sys.executable, SETUP, 'init', 'rex', '--apply', ok=False)
        self.assertEqual(launcher.read_text(), 'existing')
        self.assertFalse((self.home / '.agents').exists())

    def test_rex_source(self):
        setup = runpy.run_path(str(SETUP))
        url = self.call('git', 'config', '-f', ROOT / '.gitmodules', '--get', 'submodule.plugins/rex-pack.url')
        self.assertEqual(setup['PACK'], url.strip())
        entry = self.call('git', '-C', ROOT, 'ls-files', '--stage', '--', 'plugins/rex-pack')
        self.assertEqual(entry.split(), ['160000', setup['PIN'], '0', 'plugins/rex-pack'])
        preview = self.call(sys.executable, SETUP, 'init', 'rex')
        self.assertIn(setup['TREE'], preview)
        self.assertFalse((self.home / '.local').exists())

    def test_archive(self):
        work = self.home / 'work'
        self.call('git', 'worktree', 'add', '-q', '--detach', work, 'HEAD')
        head = self.call('git', 'rev-parse', 'HEAD').strip()
        self.call('git', 'update-ref', 'refs/remotes/test/main', head)
        check = (sys.executable, TOOLS / 'archive_check.py', work, 'test/main')
        self.call(*check, head)
        self.call(*check, '0' * 40, ok=False)
        self.call(*check[:-1], 'HEAD^', head, ok=False)
        self.call('git', 'update-ref', 'refs/remotes/test/main', 'HEAD^')
        self.call(*check, head, ok=False)
        self.call('git', 'update-ref', 'refs/remotes/test/main', head)
        for name in ['pending', 'ignored.log', 'skills/setup-owner-stack/core.md']:
            path = work / name
            original = path.read_bytes() if path.exists() else None
            path.write_text('pending')
            self.call(*check, head, ok=False)
            if original is None:
                path.unlink()
            else:
                path.write_bytes(original)

    def test_link(self):
        first = self.home / '.claude/skills/paseo-owner'
        second = self.home / '.gemini/config/skills/paseo-owner'
        for link, target in [(first, ROOT / 'skills/paseo-owner'), (second, first)]:
            link.parent.mkdir(parents=True)
            link.symlink_to(target)
        unrelated = first.parent / 'external'
        unrelated.symlink_to(self.home / 'absent')
        for attempt in range(2):
            self.call(sys.executable, STACK, 'link', 'claude', 'antigravity')
        for link in (first, second):
            self.assertFalse(link.is_symlink())
            self.assertTrue((link.parent / 'owner-mode/SKILL.md').exists())
        self.assertTrue(unrelated.is_symlink())


if __name__ == '__main__':
    unittest.main()
