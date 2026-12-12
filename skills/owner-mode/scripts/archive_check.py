"""Read-only preflight for a linked worktree at an approved commit."""
import argparse
import subprocess
import sys
from pathlib import Path


def check(work, target, commit):
    def git(*args):
        return subprocess.check_output(['git', '--no-optional-locks', '-C', work, *args], text=True).rstrip('\n')

    if not work.is_absolute() or work.resolve() != Path(git('rev-parse', '--show-toplevel')).resolve():
        sys.exit('需要工作树根目录的绝对路径')
    if git('rev-parse', '--absolute-git-dir') == git('rev-parse', '--path-format=absolute', '--git-common-dir'):
        sys.exit('不能归档主检出')
    if git('rev-parse', 'HEAD') != commit:
        sys.exit('HEAD 与交付提交不同')
    ref = git('rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', target)
    if not ref.startswith('refs/remotes/'):
        sys.exit('需要已刷新的远端主干引用')
    status = ('status', '--porcelain', '--untracked-files=all', '--ignored', '--ignore-submodules=none')
    if git(*status):
        sys.exit('工作树含修改、未跟踪或忽略文件')
    for line in git('submodule', 'status', '--recursive').splitlines():
        if not line.startswith(' '):
            sys.exit('子模块未初始化或版本不符')
    git('submodule', 'foreach', '--quiet', '--recursive',
        'changes=$(git --no-optional-locks status --porcelain --ignored --untracked-files=all --ignore-submodules=none) && test -z "$changes"')
    base = git('rev-parse', '--verify', ref)
    if git('merge-tree', '--write-tree', base, commit) != git('rev-parse', base + '^{tree}'):
        sys.exit('合回远端主干会改变内容')
    print(f'内容检查通过 {commit} -> {base}；尚需核实合入记录、占用、收据和清理授权')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('worktree', type=Path)
    parser.add_argument('remote')
    parser.add_argument('commit')
    args = parser.parse_args()
    try:
        check(args.worktree, args.remote, args.commit)
    except (OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
