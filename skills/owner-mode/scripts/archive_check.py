"""Read-only preflight for a linked worktree at an approved commit."""
import argparse
import subprocess
import sys
from pathlib import Path


def git_at(root, *args):
    output = subprocess.check_output(['git', '--no-optional-locks', '-C', root, *args])
    return output.decode(errors='surrogateescape').rstrip('\n')


def check_clean(root):
    if git_at(root, 'status', '--porcelain', '--untracked-files=all', '--ignored', '--ignore-submodules=none'):
        sys.exit(f'工作树含修改、未跟踪或忽略文件：{root}')
    for entry in git_at(root, 'ls-files', '--stage', '-z').split('\0'):
        if not entry.startswith('160000 '):
            continue
        metadata, name = entry.split('\t', 1)
        module = root / name
        if module.is_symlink():
            sys.exit(f'子模块路径是软链：{module}')
        if not module.exists() or not any(module.iterdir()):
            continue
        if not (module / '.git').exists() or git_at(module, 'rev-parse', 'HEAD') != metadata.split()[1]:
            sys.exit(f'子模块目录非空但未初始化或版本不符：{module}')
        check_clean(module)


def branch_of(root):
    result = subprocess.run(['git', '--no-optional-locks', '-C', root, 'symbolic-ref', '-q', 'HEAD'],
                            capture_output=True, text=True)
    return result.stdout.rstrip('\n')


def check_local_trunk(work, ref):
    """没有 remote 时，本地主干就是主检出当前所在的分支；交付分支和别的分支都不算。"""
    first = git_at(work, 'worktree', 'list', '--porcelain', '-z').split('\0\0', 1)[0].split('\0')
    if 'bare' in first:
        sys.exit('裸仓库没有主检出，认不出本地主干')
    main = Path(first[0].removeprefix('worktree '))
    if git_at(work, 'remote') or git_at(main, 'remote'):
        sys.exit('仓库有 remote，需要已刷新的远端主干引用')
    if ref == branch_of(work):
        sys.exit('本地目标不能是交付工作树自己的分支')
    trunk = branch_of(main)
    if ref != trunk:
        sys.exit(f'本地目标须是主检出所在的主干分支：{trunk or "主检出不在分支上"}')


def check(work, target, commit):
    def git(*args):
        return git_at(work, *args)

    if not work.is_absolute() or work.resolve() != Path(git('rev-parse', '--show-toplevel')).resolve():
        sys.exit('需要工作树根目录的绝对路径')
    if git('rev-parse', '--absolute-git-dir') == git('rev-parse', '--path-format=absolute', '--git-common-dir'):
        sys.exit('不能归档主检出')
    if git('rev-parse', 'HEAD') != commit:
        sys.exit('HEAD 与交付提交不同')
    ref = git('rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', target)
    if ref.startswith('refs/heads/'):
        check_local_trunk(work, ref)
    elif not ref.startswith('refs/remotes/'):
        sys.exit('需要已刷新的远端主干引用；仓库没有 remote 时用主检出所在的本地主干')
    check_clean(work)
    base = git('rev-parse', '--verify', ref)
    if git('merge-tree', '--write-tree', base, commit) != git('rev-parse', base + '^{tree}'):
        sys.exit('合回主干会改变内容')
    print(f'内容检查通过 {commit} -> {base}；尚需核实合入记录、占用、收据和清理授权')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('worktree', type=Path)
    parser.add_argument('remote', help='已刷新的远端主干，如 origin/main；仓库没有 remote 时用本地主干，如 main')
    parser.add_argument('commit')
    args = parser.parse_args()
    try:
        check(args.worktree, args.remote, args.commit)
    except (OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
