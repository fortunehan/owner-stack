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

    def test_paseo_models(self):
        profiles = [
            dict(id='1', name='Claude Worker - S', provider='claude', model='claude-sonnet-5-5'),
            dict(id='2', name='GPT Reviewer - A', provider='codex', model='gpt-6.3-astra'),
            dict(id='3', name='Pi Reviewer - Copilot S', provider='pi', model='magpie/copilot/claude-sonnet-5.5'),
            dict(id='4', name='Pi Reviewer - Copilot Sol', provider='pi', model='magpie/copilot/gpt-6.2-sol'),
        ]
        self.env['PASEO_HOME'] = str(self.home)
        (self.home / 'config.json').write_text(json.dumps(dict(daemon=dict(agentProfiles=profiles))))
        check = (sys.executable, TOOLS / 'check_models.py', '--worker', profiles[0]['name'],
                 '--batch-dir', self.home, '--ticket', 'T01', '--reviewer')
        self.call(*check, profiles[2]['name'], ok=False)
        sol = profiles[3]['name']
        self.assertEqual(json.loads(self.call(*check, sol))['Reviewer']['identity'], 'gpt-6.2-sol')
        self.call(*check, sol, '--implemented', 'magpie/auto/gpt-6.2-sol', ok=False)
        self.call(*check, sol, '--implemented', 'magpie/openrouter/deepseek/deepseek-v4.1-flash-1017')
        self.call(*check, sol, '--implemented', 'magpie/unknown', ok=False)
        log = self.home / 'dispatch.jsonl'
        entry = dict(ticket='T02', role='Worker', model='openai-codex/gpt-6.3-astra')
        log.write_text(json.dumps(entry))
        self.assertEqual(json.loads(self.call(*check, profiles[1]['name']))['Reviewer']['id'], '2')
        entry['ticket'] = 'T01'
        log.write_text(json.dumps(entry))
        self.call(*check, profiles[1]['name'], ok=False)

    def test_model_identity(self):
        script = runpy.run_path(str(TOOLS / 'check_models.py'))
        identity, check = script['identity'], script['check']
        same = [
            ('claude-sonnet-5-6', 'magpie/copilot/claude-sonnet-5.6', 'claude-sonnet-5-6[1m]',
             'claude-sonnet-5-6-20261224'),
            ('claude-opus-6', 'magpie/copilot/claude-opus-6'),
            ('magpie/auto/gpt-6.2-sol', 'magpie/copilot/gpt-6.2-sol', 'gpt-6.2-sol-2026-11-05'),
            ('gpt-6.3-astra', 'openai-codex/gpt-6.3-astra'),
            ('magpie/openrouter/deepseek/deepseek-v4.1-flash-1017',
             'magpie/openrouter/deepseek/deepseek-v4.1-flash-1214'),
        ]
        for spellings in same:
            self.assertEqual(len({identity(model) for model in spellings}), 1, spellings)
        distinct = ['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-sonnet-6', 'claude-opus-5-6',
                    'gpt-6.2-sol', 'gpt-6.3-astra', 'magpie/openrouter/deepseek/deepseek-v4.1-flash-1214']
        self.assertEqual(len({identity(model) for model in distinct}), len(distinct))
        for model in ['', None, 5, 'default', 'opus', 'sonnet[1m]', 'magpie/unknown', '待核实']:
            with self.assertRaises(ValueError) as raised:
                identity(model)
            self.assertIn(repr(model), str(raised.exception))
        profiles = [
            dict(id='1', name='A Worker - S', provider='claude', model='claude-sonnet-5-6'),
            dict(id='2', name='P Reviewer - S', provider='pi', model='magpie/copilot/claude-sonnet-5.6'),
            dict(id='3', name='A Reviewer - O', provider='claude', model='claude-opus-5-6'),
        ]
        with self.assertRaisesRegex(ValueError, '冲突'):
            check(profiles, 'A Worker - S', 'P Reviewer - S')
        self.assertEqual(check(profiles, 'A Worker - S', 'A Reviewer - O')['Reviewer']['identity'], 'opus-5.6')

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

    def test_wait_recorded_rows(self):
        self.stub('paseo', '''if [ "$1" = permit ]; then echo '[]'; else echo "$LIST"; fi''')
        # 行的形状录自 Paseo 0.21.1 的 `paseo ls --all --global --json`；backgroundWork 没有后台任务清单时不出现。
        row = dict(id='c4a4b981-0000-4000-8000-000000000000', shortId='c4a4b98', name='-', provider='codex/gpt',
                   thinking='high', status='idle', cwd='~/work', created='21 hours ago',
                   createdAt='2026-12-12T16:39:45.487Z', updatedAt='2026-12-12T16:47:47.260Z',
                   lastUserMessageAt='2026-12-12T16:39:50.030Z', archivedAt=None, waitingOn=0, background=False,
                   labels={}, workspaceId=None)
        wait = (sys.executable, TOOLS / 'wait_agents.py', '--once', row['id'])
        for extra, label in [({}, 'IDLE'), (dict(backgroundWork={'count': 0}), 'IDLE'),
                             (dict(backgroundWork={'count': 2}), 'RUNNING'), (dict(waitingOn=1), 'RUNNING')]:
            self.env['LIST'] = json.dumps([dict(row, **extra)])
            self.assertIn(label, self.call(*wait), extra)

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

    def test_repo_option(self):
        work = self.home / 'ticket'
        self.call('git', 'worktree', 'add', '-q', '--detach', work, 'HEAD')
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'remote', '--platform', 'paseo', cwd=self.home, ok=False)
        self.call(*batch, '--repo', self.home / 'missing', 'show', 'remote', cwd=self.home, ok=False)
        self.call(*batch, '--repo', work, 'start', 'remote', '--platform', 'paseo', cwd=self.home)
        self.assertIn(str(self.repo / '.owner-mode/remote'), self.call(*batch, '--repo', self.repo, 'show', 'remote', cwd=self.home))
        (self.home / 'result.md').write_text('done\n')
        self.call(*batch, '--repo', work, 'record', 'remote', '--name', '10-impl-1', '--task', 'agent-A',
                  '--source', 'result.md', cwd=self.home)
        saved = json.loads((self.repo / '.owner-mode/remote/10-impl-1.json').read_text())
        self.assertEqual((saved['cwd'], saved['raw']), (str(work), 'done\n'))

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

    def test_rex_receipt_refuses_a_round_that_changed_while_read(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'rex')
        self.stub('rex-pack', '''case "$*" in
            "status job-A") if [ -e "$HOME/read" ]; then echo "$AFTER"; else echo "$BEFORE"; fi;;
            "result job-A --keep") touch "$HOME/read"; printf 'round 2';;
            *) exit 2;; esac''')
        row = dict(id='job-A', status='done', workdir=str(self.repo), turn=None, command_id='c1')
        self.env['BEFORE'] = json.dumps(dict(job=row))
        for after in (dict(command_id='c2'), dict(pending_command_id='c2'), dict(status='running')):
            (self.home / 'read').unlink(missing_ok=True)
            self.env['AFTER'] = json.dumps(dict(job=dict(row, **after)))
            self.call(*batch, 'record', 'one', '--name', 'raced', '--task', 'job-A', ok=False)
            self.assertFalse((self.repo / '.owner-mode/one/raced.json').exists())

    def test_rex_receipt_lists_what_the_round_changed(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'rex')
        self.stub('rex-pack', '''case "$*" in
            "status job-A") echo "$STATUS";;
            "result job-A --keep") echo report;;
            "log --job job-A --json") echo "$LOG";;
            *) exit 2;; esac''')
        base = self.call('git', 'rev-parse', 'HEAD').strip()
        (self.repo / 'MIRROR.md').write_text('已有未提交改动\n')
        dirty = self.call('git', 'stash', 'create').strip()
        launched = dict(op='job.launch', outcome='ok', detail=dict(command_id='c1', head=base, tree=base))
        sent = dict(op='job.send', outcome='ok', detail=dict(command_id='c2', steered=False, head=base, tree=dirty))
        steer = dict(op='job.send', outcome='ok', detail=dict(command_id='c2', steered=True))

        def changed(name, *rows):
            self.env['LOG'] = json.dumps(rows)
            self.env['STATUS'] = json.dumps(dict(job=dict(
                id='job-A', status='done', workdir=str(self.repo), turn=None, command_id=name)))
            shown = self.call(*batch, 'record', 'one', '--name', name, '--task', 'job-A')
            saved = json.loads((self.repo / f'.owner-mode/one/{name}.json').read_text())
            return saved['changed'], shown

        # 收据里只有这一轮的变化：评审没动文件就是空的，之前就脏着的文件不算。
        self.assertEqual(changed('review', launched, sent, steer)[0], [])
        (self.repo / 'MIRROR.md').write_text('又改了\n')
        (self.repo / '新 文件').write_text('x')
        files, shown = changed('rework', launched, sent, steer)
        self.assertEqual(files, ['M MIRROR.md', 'A 新 文件'])
        self.assertIn('新 文件', shown)
        self.call('git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'x')
        self.assertEqual(changed('committed', launched, sent)[0], files)
        self.assertEqual(self.call('git', 'status', '--porcelain', '-z'), '?? 新 文件\0')
        # 说不准就写未知，不当作没改。
        unfinished = dict(sent, outcome=None, detail={})
        blind = dict(sent, detail=dict(command_id='c2', steered=False, head=base, tree=None))
        for number, rows in enumerate(([], [launched, unfinished], [launched, blind])):
            files, shown = changed(f'unknown-{number}', *rows)
            self.assertIsNone(files)
            self.assertIn('未知', shown)

    def test_rex_receipt_closes_the_pane_it_collected(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'rex')
        self.stub('rex-pack', '''case "$*" in
            "status job-A") echo "$STATUS";;
            "result job-A --keep") echo report;;
            "cleanup job-A --done --if-reopenable $ROUND")
                [ -s "$RECEIPT" ] || exit 9
                echo "$CLOSED"; exit "$CODE";;
            *) exit 2;; esac''')

        def record(name, closed, code='0'):
            path = self.repo / f'.owner-mode/one/{name}.json'
            row = dict(id='job-A', status='done', workdir=str(self.repo), turn=None, command_id=name)
            self.env.update(STATUS=json.dumps(dict(job=row)), ROUND=name, RECEIPT=str(path), CLOSED=closed, CODE=code)
            shown = self.call(*batch, 'record', 'one', '--name', name, '--task', 'job-A')
            self.assertEqual(json.loads(path.read_text())['raw'], 'report\n')
            return shown

        self.assertIn('窗格已收起', record('closed', '[{"pane":"closed","reason":null}]'))
        kept = record('kept', '[{"pane":"none","reason":"worker pane is focused"}]')
        self.assertIn('窗格没有收起：worker pane is focused', kept)
        unsure = record('unsure', '[{"pane":"unconfirmed","reason":"Rex is unreachable"}]', '1')
        self.assertIn('窗格没有收起：Rex is unreachable', unsure)
        # 旧版 rex-pack 不认这个参数：收据照收，只说没收起。
        self.assertIn('窗格没有收起', record('old', '', '2'))

    def test_show_lists_the_state_nobody_wrote_down(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        work = self.home / 'ticket'
        self.call('git', 'worktree', 'add', '-q', '-b', 'ticket', work, 'HEAD')
        for name in ('one', 'two'):
            self.call(*batch, 'start', name, '--platform', 'rex')
        folder = Path(os.path.realpath(self.repo / '.owner-mode'))
        self.stub('rex-pack', '''case "$*" in
            "ls --all") echo "$JOBS";;
            "log --all --json") echo "$LOG";;
            "status job-A") echo "$STATUS";;
            "result job-A --keep") echo report;;
            *) exit 2;; esac''')
        launched = [('job-A', folder / 'one/A.md'), ('job-B', folder / 'two/B.md'), ('job-C', None),
                    ('job-gone', folder / 'one/gone.md'), (None, folder / 'one/failed.md')]
        log = [dict(op='job.launch', job_id=task, detail=dict(brief=brief and str(brief))) for task, brief in launched]
        self.env['LOG'] = json.dumps([dict(op='wt.create', job_id=None, detail=None), *log])

        def jobs(**fields):
            row = dict(dict(id='job-A', status='done', workdir=str(work), turn=None, command_id='c1'), **fields)
            self.env.update(JOBS=json.dumps([row, dict(row, id='job-B'), dict(row, id='job-C')]),
                            STATUS=json.dumps(dict(job=row)))

        def show():
            return self.call(*batch, 'show', 'one')

        def line(task='job-A'):
            return next(row for row in show().splitlines() if row.startswith(f'  {task} '))

        head = self.call('git', 'rev-parse', '--short=7', 'HEAD').strip()
        # 派单附件不是收据。
        (folder / 'one/dispatch.json').write_text('[]')
        jobs(status='running')
        self.assertIn('还没写', show())
        self.assertNotIn('job-B', show())
        self.assertNotIn('job-C', show())
        self.assertIn('job-B', self.call(*batch, 'show', 'two'))
        self.assertIn('已清理', line('job-gone'))
        self.assertIn(f'running，收了 0 份报告，ticket@{head}，{work}', line())
        jobs()
        self.assertIn('done，收了 0 份报告，本轮未收', line())
        (folder / 'one/dispatch.json').unlink()
        record = (*batch, 'record', 'one', '--task', 'job-A', '--name')
        self.assertNotIn('前提', self.call(*record, 'first', cwd=work))
        self.assertIn('done，收了 1 份报告，ticket', line())
        jobs(command_id='c2')
        self.assertIn('收了 1 份报告，本轮未收', line())
        shown = self.call(*record, 'second', cwd=work)
        self.assertIn('第 2 份', shown)
        self.assertIn('前提', shown)
        board = folder / 'one/board.md'
        board.write_text('x')
        os.utime(board, (board.stat().st_atime, board.stat().st_mtime - 3 * 3600))
        (work / 'new.txt').write_text('x')
        self.assertIn('3.0 小时前改过', show())
        self.assertIn(f'ticket@{head}，有未提交', line())
        # 合入后工作树清掉了，没收报告的任务也还在。
        self.call('git', 'worktree', 'remove', '--force', work)
        jobs(command_id='c3')
        self.assertIn(f'收了 2 份报告，本轮未收，{work} 已不在', line())
        self.env['JOBS'] = 'broken'
        self.assertIn('rex-pack ls --all', show())

    def test_attachments_do_not_count_as_reports(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'paseo')
        for name, text in (('dispatch', '{"task": "a"}'), ('empty', '')):
            (self.repo / f'.owner-mode/one/{name}.json').write_text(text)
        report = self.home / 'result.md'
        report.write_text('round 1')
        self.assertNotIn('前提', self.call(*batch, 'record', 'one', '--name', 'r1', '--task', 'a', '--source', report))
        self.assertIn('收据 r1：a ', self.call(*batch, 'show', 'one'))

    def rounds(self):
        """开一个 paseo 批次，返回收报告、改预算和读票行的三个函数。"""
        batch = (sys.executable, TOOLS / 'batch.py')
        self.call(*batch, 'start', 'one', '--platform', 'paseo')
        report = self.home / 'result.md'
        report.write_text('report')

        def record(name, task='a'):
            shown = self.call(*batch, 'record', 'one', '--name', name, '--task', task, '--source', report)
            return '\n'.join(shown.splitlines()[1:])

        def budget(ticket, *extra, ok=True):
            return self.call(*batch, 'budget', 'one', '--ticket', ticket, *extra, ok=ok)

        def show():
            return self.call(*batch, 'show', 'one')

        def ticket(number):
            return next(row for row in show().splitlines() if row.startswith(f'票 {number}：'))

        def agrees(number, recorded):
            # record 的提示和续批 show 的票行是同一句话。
            self.assertTrue(recorded.startswith(f'票 {number}：'), recorded)
            self.assertTrue(ticket(number).startswith(recorded), (recorded, ticket(number)))
        return record, budget, show, ticket, agrees

    def test_rounds_are_counted_per_ticket(self):
        record, _, _, ticket, agrees = self.rounds()
        # 首轮不提示；评审换了会话也按票数轮次，不按任务。
        self.assertEqual(record('7-implementation-r1', 'impl'), '')
        self.assertEqual(record('7-review-r1', 'rev-1'), '')
        shown = record('7-implementation-r2', 'impl')
        agrees(7, shown)
        self.assertIn('第 2 轮，已返工 1 轮', shown)
        self.assertIn('相邻两轮评审', shown)
        self.assertNotIn('份报告', shown)
        # 默认预算：已返工 2 轮到 L1/L2 上限，3 轮到 L3/L4 上限；处置文案相同。
        shown = record('7-implementation-r3', 'impl')
        agrees(7, shown)
        self.assertIn('L1/L2 默认 2 轮已用完', shown)
        self.assertIn('先请评审判断方案是否该换', shown)
        self.assertIn('按授权缩减范围', shown)
        self.assertIn('L3/L4 还剩 1 轮', shown)
        self.assertIn('相邻两轮评审', shown)
        record('7-review-r3', 'rev-2')
        shown = record('7-implementation-r4', 'impl')
        agrees(7, shown)
        self.assertIn('默认预算已用完', shown)
        self.assertIn('先请评审判断方案是否该换', shown)
        self.assertIn('按授权缩减范围', shown)
        self.assertNotIn('还剩', shown)
        record('7-accept-r4', 'acc')
        self.assertIn('accept 1、implementation 4、review 2', ticket(7))
        record('8-implementation-r1', 'impl')
        self.assertIn('第 1 轮，未返工', ticket(8))

    def test_hyphenated_ticket_numbers_stay_whole(self):
        record, _, show, ticket, agrees = self.rounds()
        for number in range(1, 5):
            record(f'APP-123-implementation-r{number}')
        self.assertEqual(record('APP-124-implementation-r1'), '')
        agrees('APP-124', '票 APP-124：第 1 轮，未返工')
        self.assertIn('第 4 轮，已返工 3 轮', ticket('APP-123'))
        self.assertNotIn('票 APP：', show())
        # 一个票号是另一个加连字符的前缀时分不清用途，两张都不计，也不合票。
        record('APP-124-pre-review-r1')
        shown = show()
        self.assertIn('分不清票号和用途，不计轮次', shown)
        self.assertIn('APP-124-pre-review-r1', shown)
        self.assertNotIn('票 APP-124：', shown)
        self.assertIn('票 APP-123：', shown)

    def test_purposes_may_be_words_in_any_script(self):
        record, budget, _, ticket, agrees = self.rounds()
        budget('T01', '--rounds', '1')
        for name in ('T01-implementation-r1', 'T01-评审-r1', 'T01-返工-r2'):
            record(name, task=name)
        shown = record('T01-复审-r2', task='other')
        agrees('T01', shown)
        self.assertIn('第 2 轮，已返工 1 轮，预算 1 轮已用完', shown)
        self.assertIn('implementation 1、复审 1、评审 1、返工 1', ticket('T01'))
        # 首字符仍不能是数字。
        record('T02-2nd-r1')
        self.assertNotIn('票 T02：', self.call(sys.executable, TOOLS / 'batch.py', 'show', 'one'))

    def test_budgets_are_kept_per_ticket(self):
        record, budget, _, ticket, agrees = self.rounds()
        budget('T01', '--rounds', '1')
        budget('T02', '--rounds', '5')
        budget('T03', '--rounds', '0')
        budget('T01', '--rounds', 'x', ok=False)
        for number in ('T01', 'T02'):
            record(f'{number}-implementation-r1')
            shown = record(f'{number}-implementation-r2')
            agrees(number, shown)
        self.assertIn('预算 1 轮已用完', ticket('T01'))
        self.assertIn('先请评审判断方案是否该换', ticket('T01'))
        self.assertIn('预算 5 轮，还剩 4 轮', ticket('T02'))
        self.assertIn('相邻两轮评审', ticket('T02'))
        # 零预算：首次交回的复审仍有阻断就交负责人。
        shown = record('T03-review-r1')
        agrees('T03', shown)
        self.assertIn('预算 0 轮已用完', shown)
        # 范围变更：r4 评审后改目标，新范围的首次交付 r5 不算返工，旧收据不改名。
        for number in range(1, 5):
            record(f'T04-implementation-r{number}')
            record(f'T04-review-r{number}')
        self.assertIn('默认预算已用完', ticket('T04'))
        self.assertIn('自 r5 起算', budget('T04', '--rounds', '3', '--since', 'r5'))
        self.assertEqual(record('T04-implementation-r5'), '')
        self.assertIn('票 T04：第 5 轮，未返工（自 r5 起算），预算 3 轮，还剩 3 轮', ticket('T04'))
        record('T04-review-r5')
        shown = record('T04-implementation-r6')
        agrees('T04', shown)
        self.assertIn('第 6 轮，已返工 1 轮（自 r5 起算），预算 3 轮，还剩 2 轮', shown)
        # 只改轮数时沿用原起点。
        budget('T04', '--rounds', '1')
        self.assertIn('自 r5 起算），预算 1 轮已用完', ticket('T04'))
        # 登记了预算还没有收据的票，交接时 show 也列出。
        budget('T05', '--rounds', '2')
        self.assertEqual(ticket('T05'), '票 T05：还没有可统计的收据，预算 2 轮')

    def test_rounds_skip_names_that_do_not_follow_the_convention(self):
        record, _, show, ticket, _ = self.rounds()
        # 全部不合约定时也说明无法统计。
        for number in range(1, 3):
            self.assertIn(f'第 {number} 份' if number > 1 else '', record(f'10-review-{number}-result'))
        self.assertIn('无法按票统计轮次：10-review-1-result、10-review-2-result', show())
        # 同轮的补充报告和 L4 终审用后缀，不算返工。
        for name in ('9-implementation-r1.txt', '9-review-r1', '9-review-r1-final', '9-review-r1-2'):
            record(name)
        self.assertIn('票 9：第 1 轮，未返工', ticket(9))
        record('9-accept-r2-supplement')
        self.assertIn('票 9：第 2 轮，已返工 1 轮', ticket(9))
        for name in ('9-fixture-fix', 'review-r5', 'APP-123-r1'):
            record(name)
        self.assertIn('不计轮次：10-review-1-result、10-review-2-result、9-fixture-fix、APP-123-r1、review-r5', show())
        # 不合约定的名字照旧按任务提示收了几份。
        shown = record('loose')
        self.assertIn('第 11 份', shown)
        self.assertNotIn('票 ', shown)

    def test_submodule_worktree_uses_the_batch_of_its_repository(self):
        batch = (sys.executable, TOOLS / 'batch.py')
        source, work = self.home / 'source', self.home / 'module-ticket'
        commit = ('git', '-c', 'user.name=t', '-c', 'user.email=t@example.com',
                  'commit', '-q', '--allow-empty', '-m', 'x')
        self.call('git', 'init', '-q', source, cwd=self.home)
        self.call(*commit, cwd=source)
        self.call('git', '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'module')
        self.call(*commit)
        self.call('git', 'worktree', 'add', '-q', '--detach', work, cwd=self.repo / 'module')
        self.call(*batch, 'start', 'one', '--platform', 'paseo')
        report = self.home / 'result.md'
        report.write_text('round 1')
        for number, folder in enumerate((self.repo / 'module', work)):
            self.call(*batch, 'record', 'one', '--name', f'r{number}', '--task', 'a', '--source', report, cwd=folder)
            saved = json.loads((self.repo / f'.owner-mode/one/r{number}.json').read_text())
            self.assertEqual(saved['cwd'], str(folder))
        # 以前在子模块里开的批次留在它自己的位置：原地续做，不另开，也不错写进主仓库的同名批次。
        own = self.repo / '.git/modules/module'
        for folder, name in (('.owner-mode', 'one'), ('.owner-mode', 'old'), ('.paseo-owner', 'older')):
            (own / folder / name).mkdir(parents=True)
            (own / folder / name / 'platform').write_text('paseo\n')
            self.assertIn(f'.git/modules/module/{folder}/{name}', self.call(*batch, 'show', name, cwd=work))
            self.call(*batch, 'start', name, '--platform', 'rex', cwd=work, ok=False)

    def test_install_conflict(self):
        launcher = self.home / '.local/bin/rex-pack'
        launcher.parent.mkdir(parents=True)
        launcher.write_text('existing')
        self.call(sys.executable, SETUP, 'init', 'rex', '--apply', ok=False)
        self.assertEqual(launcher.read_text(), 'existing')
        self.assertFalse((self.home / '.agents').exists())

    def test_upgrade_preview(self):
        old = self.home / '.local/share/owner-stack' / ('rex-pack-' + 'a' * 40)
        launcher = self.home / '.local/bin/rex-pack'
        skill = self.home / '.agents/skills/rex-pack'
        for folder in (old / 'skills/rex-pack', launcher.parent, skill.parent):
            folder.mkdir(parents=True)
        skill.symlink_to(old / 'skills/rex-pack')
        launcher.write_text(f"CLI_PATH='{old}/dist/cli.js'\n")
        self.assertIn(f'升级，启动器和技能链接改指新目录，旧目录保留: {old}', self.call(sys.executable, SETUP, 'init', 'rex'))
        launcher.write_text('existing')
        self.assertNotIn('升级', self.call(sys.executable, SETUP, 'init', 'rex'))
        self.call(sys.executable, SETUP, 'init', 'rex', '--apply', ok=False)
        self.assertEqual(launcher.read_text(), 'existing')
        self.assertEqual(skill.resolve(), old / 'skills/rex-pack')

    def test_rex_source(self):
        setup = runpy.run_path(str(SETUP))
        preview = self.call(sys.executable, SETUP, 'init', 'rex')
        for pinned in ('PACK', 'PIN', 'TREE'):
            self.assertIn(setup[pinned], preview)
        self.assertRegex(setup['PIN'] + setup['TREE'], '^[0-9a-f]{80}$')
        self.assertEqual(self.call('git', '-C', ROOT, 'ls-files', '--stage', '--', 'plugins/rex-pack', '.gitmodules'), '')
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

    def test_archive_without_remote(self):
        # 没有 remote 的仓库只能合回主检出所在的本地主干；有 remote 时本地分支可能落后，仍只认远端引用。
        url = self.call('git', 'remote', 'get-url', 'origin').strip()
        self.call('git', 'remote', 'remove', 'origin')
        self.call('git', 'switch', '-q', '-c', 'trunk')
        work = self.home / 'work'
        self.call('git', 'worktree', 'add', '-q', '-b', 'ticket', work, 'HEAD')
        head = self.call('git', 'rev-parse', 'HEAD').strip()
        check = (sys.executable, TOOLS / 'archive_check.py', work)
        self.call(*check, 'trunk', head)
        self.call(*check, 'refs/heads/trunk', head)
        # 交付分支自己不是主干：比自己永远“不变”。
        for target in ('ticket', 'HEAD', '@', 'HEAD^'):
            self.call(*check, target, head, ok=False)
        self.call('git', 'branch', 'other', head)
        self.call(*check, 'other', head, ok=False)
        self.call('git', 'update-ref', 'refs/heads/trunk', 'HEAD^')
        self.call(*check, 'trunk', head, ok=False)
        self.call('git', 'update-ref', 'refs/heads/trunk', head)
        # 只配在主检出上的 remote 也算仓库有 remote。
        self.call('git', 'config', 'extensions.worktreeConfig', 'true')
        self.call('git', 'config', '--worktree', 'remote.origin.url', url)
        self.assertEqual(self.call('git', 'remote', cwd=work), '')
        self.call(*check, 'trunk', head, ok=False)
        self.call('git', 'config', '--worktree', '--unset', 'remote.origin.url')
        self.call(*check, 'trunk', head)
        # 主检出不在分支上，或硬切到交付分支，都认不出主干。
        self.call('git', 'switch', '-q', '--detach')
        self.call(*check, 'trunk', head, ok=False)
        self.call('git', 'switch', '-q', '--ignore-other-worktrees', 'ticket')
        for target in ('ticket', 'HEAD'):
            self.call(*check, target, head, ok=False)
        self.call('git', 'switch', '-q', 'trunk')
        # 裸仓库没有主检出：它的 HEAD 不代表主干。
        bare, bare_work = self.home / 'bare.git', self.home / 'bare-work'
        self.call('git', 'init', '-q', '--bare', '-b', 'ticket', bare)
        self.call('git', 'push', '-q', bare, 'trunk', 'ticket')
        self.call('git', 'worktree', 'add', '-q', bare_work, 'ticket', cwd=bare)
        bare_check = (sys.executable, TOOLS / 'archive_check.py', bare_work)
        for target in ('ticket', 'HEAD', 'trunk'):
            self.call(*bare_check, target, head, ok=False)
        self.call('git', 'remote', 'add', 'origin', url)
        self.call(*check, 'trunk', head, ok=False)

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
