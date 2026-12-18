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
    local = ref.startswith('refs/heads/') and not git('remote')
    if not (ref.startswith('refs/remotes/') or local):
        sys.exit('需要已刷新的远端主干引用；仓库没有 remote 时用本地主干分支')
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
