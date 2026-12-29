"""Bind a batch once and preserve original dispatch and result evidence."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from functools import lru_cache
from pathlib import Path


def git(*args, cwd=None):
    return subprocess.check_output(['git', *args], cwd=cwd, text=True).rstrip('\n')


def own_root(cwd=None):
    return Path(git('worktree', 'list', '--porcelain', '-z', cwd=cwd).split('\0', 1)[0].removeprefix('worktree '))


def main_root(cwd=None):
    """主检出的路径；子模块的工作树归到它所在的主仓库。"""
    root = own_root(cwd)
    common = git('rev-parse', '--path-format=absolute', '--git-common-dir', cwd=root)
    bound = subprocess.run(['git', 'config', '--get', 'core.worktree'], cwd=root, capture_output=True, text=True)
    checkout = Path(common, bound.stdout.rstrip('\n')) if bound.returncode == 0 else root
    parent = git('rev-parse', '--show-superproject-working-tree', cwd=checkout) if checkout.is_dir() else ''
    return main_root(parent) if parent else root.resolve(strict=True)


def component(name):
    if not name or name in ('.', '..') or Path(name).name != name:
        raise argparse.ArgumentTypeError('需要单个名称，不能带路径')
    return name


def preference():
    result = subprocess.run(['git', 'config', '--global', '--no-includes', '-z', '--get-all', 'ownerStack.platform'],
                            capture_output=True, text=True)
    if result.returncode == 1:
        sys.exit('未设置平台。核实本批选择或唯一可信宿主后传 --platform。')
    result.check_returncode()
    values = result.stdout.split('\0')[:-1]
    if len(values) != 1 or values[0] not in ('rex', 'paseo'):
        sys.exit('全局平台偏好无效或冲突，请检查 git config --global --get-all ownerStack.platform')
    return values[0]


def exclude_batches(root):
    if git('ls-files', '--', '.owner-mode', cwd=root):
        sys.exit('批次目录包含已跟踪内容，请先核实')
    exclude = Path(git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude', cwd=root))
    if exclude.is_symlink() or exclude.parent.is_symlink():
        sys.exit('不能自动修改软链指向的 Git 排除文件')
    rule = b'/.owner-mode/'
    if not exclude.exists() or rule not in exclude.read_bytes().splitlines():
        exclude.parent.mkdir(exist_ok=True)
        with exclude.open('ab') as output:
            output.write(b'\n' + rule + b'\n')
    git('check-ignore', '-q', '--', '.owner-mode/platform', cwd=root)


def changed_files(task, work):
    """这一轮开始以来工作树变了哪些文件，含未提交和新建的；rex-pack 没留下可靠的起点时返回 None。"""
    quiet = ('git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false')
    try:
        log = subprocess.run(['rex-pack', 'log', '--job', task, '--json'], cwd=work, capture_output=True, check=True)
        rounds = [row for row in json.loads(log.stdout)
                  if row['op'] in ('job.launch', 'job.send') and not row['detail'].get('steered')]
        if not rounds or rounds[-1]['outcome'] != 'ok' or not rounds[-1]['detail'].get('tree'):
            return None
        with tempfile.TemporaryDirectory() as scratch:
            # 在索引副本里登记，不动用户的暂存区。
            index = Path(scratch) / 'index'
            shutil.copyfile(git('rev-parse', '--path-format=absolute', '--git-path', 'index', cwd=work), index)
            env = dict(os.environ, GIT_INDEX_FILE=str(index))
            subprocess.run([*quiet, 'add', '--all'], cwd=work, env=env, capture_output=True, check=True)
            now = subprocess.check_output([*quiet, 'write-tree'], cwd=work, env=env, text=True).strip()
        fields = subprocess.check_output(
            [*quiet, 'diff-tree', '-r', '-z', '--no-renames', '--name-status', rounds[-1]['detail']['tree'], now],
            cwd=work).decode('utf-8', 'replace').split('\0')[:-1]
        return [f'{kind} {path}' for kind, path in zip(fields[::2], fields[1::2])]
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        return None


def rex_report(task, work, current):
    """只收 rex-pack 已判完成、在本票工作树里、且还没收过的一轮。"""
    def rex_pack(*args):
        return subprocess.check_output(['rex-pack', *args], cwd=work).decode('utf-8')

    def status():
        return json.loads(rex_pack('status', task))['job']

    job = status()
    if job['status'] != 'done':
        sys.exit(f"本轮状态是 {job['status']}，不是 done，不收报告")
    if Path(git('rev-parse', '--show-toplevel', cwd=job['workdir'])).resolve() != Path(work).resolve():
        sys.exit(f"任务的工作目录是 {job['workdir']}，不在当前工作树")
    for path in current.glob('*.json'):
        saved = json.loads(path.read_text(encoding='utf-8'))
        if (saved['task'], saved.get('round')) == (task, job['command_id']):
            sys.exit(f'这一轮已收在 {path.name}')
    raw = rex_pack('result', task, '--keep')
    # 编号和正文分两次读，中间可能换了一轮；编号没变、也没有追加在途，正文才是这一轮的。
    after = status()
    if (after['command_id'], after['status']) != (job['command_id'], 'done') or after.get('pending_command_id'):
        sys.exit('读取期间任务进入了新的一轮，没有收报告，请重新核对')
    return raw, dict(round=job['command_id'], turn=job['turn'], changed=changed_files(task, work))


def close_pane(task, command):
    """收据已存好才收起；收不起来只说原因，不影响收据。"""
    done = subprocess.run(['rex-pack', 'cleanup', task, '--done', '--if-reopenable', command],
                          capture_output=True, text=True)
    try:
        row = json.loads(done.stdout)[0]
        pane, reason = row['pane'], row['reason']
    except (ValueError, LookupError, TypeError):
        pane, reason = None, done.stderr.strip() or f'rex-pack 退出 {done.returncode}'
    print('窗格已收起，send 会接着原对话' if pane == 'closed' else f'窗格没有收起：{reason}')


def receipts(current):
    """本脚本存下的收据；批次目录里的其他 JSON 不算，读不懂的也跳过。"""
    saved = {}
    for path in sorted(current.glob('*.json')):
        try:
            entry = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if isinstance(entry, dict) and {'platform', 'task', 'cwd', 'branch', 'head', 'raw'} <= entry.keys():
            saved[path.stem] = entry
    return saved


ROUND = re.compile(r'(?P<ticket>[^-]+)-(?P<purpose>.+?)-r(?P<round>[1-9][0-9]*)(?=$|[-.])')
STOP = '复审仍有阻断就不再派返工，先请评审判断方案是否该换，再交负责人在缩范围、换方案、加轮中选择'


def tickets(names):
    """按收据名 <票号>-<用途>-r<轮次> 归票；首次实现是 r1，第 k 次返工及其复审、验收是 r(k+1)。"""
    found, loose = {}, []
    for name in names:
        match = ROUND.match(name)
        if match:
            found.setdefault(match['ticket'], []).append((match['purpose'], int(match['round'])))
        else:
            loose.append(name)
    return found, loose


def progress(rows, budget):
    """到第几轮、返工了几轮，以及离预算还有多远。"""
    top = max(number for _, number in rows)
    done = top - 1
    if budget is not None:
        state = f'预算 {budget} 轮' + (f'，返工预算已用完：{STOP}' if done >= budget else '')
    elif done >= 3:
        state = f'返工预算已用完（默认 L1/L2 2 轮、L3/L4 3 轮）：{STOP}'
    elif done == 2:
        state = 'L1/L2 默认 2 轮已用完，复审仍有阻断就交负责人；L3/L4 还可返工 1 轮'
    else:
        state = ''
    return top, done, state


def budget_value(text):
    if not text.isdigit():
        raise argparse.ArgumentTypeError('需要非负整数')
    return int(text)


def show(platform, root, current, budget=None):
    """状态现查现列，不靠人抄；手写的看板只标出多久没改。"""
    board = current / 'board.md'
    age = f'{(time.time() - board.stat().st_mtime) / 3600:.1f} 小时前改过' if board.exists() else '还没写'
    print(f'看板 board.md：{age}')
    saved = receipts(current)
    for name, entry in saved.items():
        print(f"收据 {name}：{entry['task']} {entry['branch']}@{entry['head'][:7]}")
    found, loose = tickets(saved)
    for ticket, rows in found.items():
        top, done, state = progress(rows, budget)
        purposes = {}
        for purpose, _ in rows:
            purposes[purpose] = purposes.get(purpose, 0) + 1
        counts = '、'.join(f'{purpose} {count}' for purpose, count in sorted(purposes.items()))
        rework = f'已返工 {done} 轮' if done else '未返工'
        print(f"票 {ticket}：第 {top} 轮，{rework}{'，' + state if state else ''}（{counts}）")
    if loose and found:
        print(f"未按 <票号>-<用途>-r<轮次> 命名，不计轮次：{'、'.join(loose)}")
    if platform != 'rex':
        return

    def rex_pack(*args):
        return json.loads(subprocess.check_output(['rex-pack', *args], cwd=root, stderr=subprocess.PIPE))

    try:
        jobs = {job['id']: job for job in rex_pack('ls', '--all')}
        briefs = {row['job_id']: (row['detail'] or {}).get('brief')
                  for row in rex_pack('log', '--all', '--json') if row['op'] == 'job.launch' and row['job_id']}
    except (OSError, subprocess.SubprocessError, ValueError):
        print('任务读不到，请自己运行 rex-pack ls --all')
        return
    print('任务，按批次目录里的派单文件和收据认：')
    mine = [task for task, brief in briefs.items() if brief and current in Path(brief).parents]
    for task in dict.fromkeys(mine + [entry['task'] for entry in saved.values()]):
        rounds = [entry.get('round') for entry in saved.values() if entry['task'] == task]
        job = jobs.get(task)
        if job is None:
            print(f'  {task} 已清理，收了 {len(rounds)} 份报告')
            continue
        unread = '，本轮未收' if job['status'] == 'done' and job['command_id'] not in rounds else ''
        print(f"  {task} {job['status']}，收了 {len(rounds)} 份报告{unread}，{work_state(job['workdir'])}")


@lru_cache(maxsize=None)
def work_state(work):
    if not Path(work).is_dir():
        return f'{work} 已不在'
    try:
        dirty = '，有未提交' if git('status', '--porcelain', cwd=work) else ''
        return f"{git('branch', '--show-current', cwd=work)}@{git('rev-parse', 'HEAD', cwd=work)[:7]}{dirty}，{work}"
    except subprocess.SubprocessError:
        return f'{work} 不是 Git 工作树'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, help='在该目录运行，等同先进入它；record 指向本票工作树')
    commands = parser.add_subparsers(dest='command', required=True)
    start = commands.add_parser('start')
    start.add_argument('--platform', choices=['rex', 'paseo'])
    record = commands.add_parser('record')
    record.add_argument('--task', required=True)
    record.add_argument('--name', type=component, required=True)
    record.add_argument('--source', type=Path, help='rex 批次省略时按任务 ID 向 rex-pack 取本轮报告')
    record.add_argument('--expected-head')
    shown = commands.add_parser('show')
    for command in (shown, record):
        command.add_argument('--budget', type=budget_value,
                             help='任务书定的返工轮数上限；省略时按 L1/L2 2 轮、L3/L4 3 轮提示')
    for command in (start, shown, record):
        command.add_argument('batch', type=component)
    args = parser.parse_args()
    if args.repo:
        if getattr(args, 'source', None):
            args.source = args.source.absolute()
        os.chdir(args.repo)
    # 以前在子模块里开的批次在子模块自己的位置，先认它，不另开同名的。
    root = own_root().resolve(strict=True)
    if not any((root / folder / args.batch).exists() for folder in ('.owner-mode', '.paseo-owner')):
        root = main_root()
    if git('rev-parse', '--is-bare-repository', cwd=root) != 'false':
        sys.exit('需要非裸仓库的主检出')
    current = root / '.owner-mode' / args.batch
    legacy = root / '.paseo-owner' / args.batch
    if any(path.is_symlink() or path.parent.is_symlink() for path in (current, legacy)):
        sys.exit('批次路径不能是软链')
    binding = current / 'platform'
    if args.command == 'start':
        platform = args.platform or preference()
        if legacy.exists() or current.exists():
            sys.exit('已有批次，先用 show 对账')
        exclude_batches(root)
        current.mkdir(parents=True, mode=0o700)
        with binding.open('x') as output:
            output.write(platform + '\n')
    if legacy.is_dir() and not current.exists():
        if args.command != 'show':
            sys.exit('旧批次沿用原看板和收据，不迁移')
        print(f'paseo {legacy} (legacy)')
        return
    if binding.is_symlink():
        sys.exit('批次绑定不能是软链')
    platform = binding.read_text().strip()
    if legacy.exists() or platform not in ('rex', 'paseo'):
        sys.exit('批次绑定冲突或损坏，请核对原任务')
    print(platform, current)
    if args.command == 'show':
        show(platform, root, current, args.budget)
    if args.command == 'record':
        git('check-ignore', '-q', '--', str(current), cwd=root)
        work = git('rev-parse', '--show-toplevel')
        head = git('rev-parse', 'HEAD')
        if args.expected_head and args.expected_head != head:
            sys.exit('HEAD 与预期不符')
        if args.source:
            raw, origin = args.source.read_bytes().decode('utf-8'), dict(source=str(args.source.resolve()))
        elif platform == 'rex':
            raw, origin = rex_report(args.task, work, current)
        else:
            sys.exit('paseo 批次需要 --source')
        if not raw.strip() or not args.task.strip():
            sys.exit('缺少原始报告或任务 ID')
        entry = dict(platform=platform, task=args.task, cwd=work, branch=git('branch', '--show-current'),
                     head=head, **origin, raw=raw)
        with (current / (args.name + '.json')).open('x', encoding='utf-8') as output:
            json.dump(entry, output, ensure_ascii=False, indent=2)
        if 'changed' in entry:
            files = entry['changed']
            print('本轮改动:', '未知，请自己核对差异' if files is None else ', '.join(files) or '无')
        if 'round' in entry:
            close_pane(args.task, entry['round'])
        saved = receipts(current)
        match = ROUND.match(args.name)
        if match:
            top, done, state = progress(tickets(saved)[0][match['ticket']], args.budget)
            if done:
                print(f"票 {match['ticket']} 到第 {top} 轮，已返工 {done} 轮。" + (
                    state or '同一共因连续两轮仍出新阻断或阻断数不降，就停止逐个修补，回到方案层面或交负责人。'))
            return
        count = sum(entry['task'] == args.task for entry in saved.values())
        if count > 1:
            print(f'这是该任务收下的第 {count} 份报告。还没收拢就先查历次修复共同依赖的前提，再决定改设计、换人或按授权拆出。')


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        sys.exit(str(error))
