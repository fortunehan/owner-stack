"""Bind a batch once and preserve original dispatch and result evidence."""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


def git(*args, cwd=None):
    return subprocess.check_output(['git', *args], cwd=cwd, text=True).rstrip('\n')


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, help='在该目录运行，等同先进入它；record 指向本票工作树')
    commands = parser.add_subparsers(dest='command', required=True)
    start = commands.add_parser('start')
    start.add_argument('--platform', choices=['rex', 'paseo'])
    record = commands.add_parser('record')
    record.add_argument('--task', required=True)
    record.add_argument('--name', type=component, required=True)
    record.add_argument('--source', type=Path, required=True)
    record.add_argument('--expected-head')
    for command in (start, commands.add_parser('show'), record):
        command.add_argument('batch', type=component)
    args = parser.parse_args()
    if args.repo:
        if getattr(args, 'source', None):
            args.source = args.source.absolute()
        os.chdir(args.repo)
    main_path = git('worktree', 'list', '--porcelain', '-z').split('\0', 1)[0].removeprefix('worktree ')
    root = Path(main_path).resolve(strict=True)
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
    if args.command == 'record':
        git('check-ignore', '-q', '--', str(current), cwd=root)
        work = git('rev-parse', '--show-toplevel')
        head = git('rev-parse', 'HEAD')
        if args.expected_head and args.expected_head != head:
            sys.exit('HEAD 与预期不符')
        raw = args.source.read_bytes().decode('utf-8')
        if not raw.strip() or not args.task.strip():
            sys.exit('缺少原始报告或任务 ID')
        entry = dict(platform=platform, task=args.task, cwd=work, branch=git('branch', '--show-current'),
                     head=head, source=str(args.source.resolve()), raw=raw)
        with (current / (args.name + '.json')).open('x', encoding='utf-8') as output:
            json.dump(entry, output, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        sys.exit(str(error))
