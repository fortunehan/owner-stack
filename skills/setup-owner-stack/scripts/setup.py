"""Inspect local tools, install selected dependencies or set a Git preference."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


KEY = 'ownerStack.platform'
PLATFORMS = ('paseo', 'rex')
PACK = 'https://github.com/lideming0815/rex-pack.git'
PIN = 'c97bd704da5f13726e6e5393f1d6b55926a00657'
TREE = '0c2153c0319a3b9233355dd2c4c5c61d54659fc3'
MODULE = Path(__file__).resolve().parents[3] / 'plugins/rex-pack'
PLUGIN = 'owner-worktree-project'


def read(*args):
    return subprocess.check_output(args, text=True, timeout=30, stderr=subprocess.PIPE).strip()


def config():
    result = subprocess.run(['git', 'config', '--global', '--no-includes', '-z', '--show-origin', '--get-all', KEY],
                            capture_output=True, text=True)
    if result.returncode == 1:
        return None, None
    if result.returncode:
        sys.exit(result.stderr)
    fields = result.stdout.split('\0')[:-1]
    if len(fields) != 2:
        sys.exit('全局平台偏好有多个值，请检查 git config --global --get-all ownerStack.platform')
    return fields


def defaults():
    origin, value = config()
    if origin:
        print('全局配置来源:', origin)
        if value not in PLATFORMS:
            sys.exit('全局平台偏好无效，请用 use 或 reset 修正')
    print('新批次全局默认:', value or '未设置')


def change(args):
    before = config()[1]
    after = args.platform if args.command == 'use' else None
    if before != after:
        flags = [KEY, after] if after else ['--unset', KEY]
        subprocess.run(['git', 'config', '--global', *flags], check=True)
        if config()[1] != after:
            sys.exit('写后校验失败，请核对 Git 配置来源')
    defaults()


def inspect(platform, home):
    for tool in (['paseo'] if platform == 'paseo' else ['rex', 'rex-pack', 'node', 'npm', 'jq']):
        print(tool, shutil.which(tool) or '未找到')
    try:
        if platform == 'paseo':
            status = json.loads(read('paseo', 'daemon', 'status', '--home', home, '--json'))
            print(home, status.get('serverId'), status.get('daemonVersion'), status.get('connectedDaemon'))
            if status.get('connectedDaemon') != 'reachable':
                return None
            plugins = json.loads(read('paseo', 'plugin', 'ls', '--home', home, '--json'))
            plugin = next((item for item in plugins if item['id'] == PLUGIN), None)
            if plugin:
                print(PLUGIN, plugin['status'], plugin['path'])
            else:
                print(PLUGIN, '未安装（可选）')
            return plugins
        json.loads(read('rex', '--autostart=false', 'session', 'ls', '--json'))
        print('Rex 可连接；未核实目标 session、block 和 worker')
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        print('未能确认连接或组件状态:', error)
    return None


def previous(root, launcher, skill):
    """本脚本装的旧版本目录：技能链接和启动器都指向它，PATH 上也没有别的 rex-pack。"""
    if root.exists() or not skill.is_symlink() or not launcher.is_file():
        return None
    old = skill.resolve().parents[1]
    found = shutil.which('rex-pack')
    if (old.is_dir() and old.parent == root.parent.resolve() and re.fullmatch('rex-pack-[0-9a-f]{40}', old.name)
            and str(old / 'dist/cli.js') in launcher.read_text(errors='replace')
            and (not found or Path(found).resolve() == launcher.resolve())):
        return old
    return None


def rex(apply):
    root = Path.home() / '.local/share/owner-stack' / f'rex-pack-{TREE}'
    bin_dir = Path.home() / '.local/bin'
    skill = Path.home() / '.agents/skills/rex-pack'
    source = MODULE if (MODULE / '.git').exists() else PACK
    print(PACK, PIN, '来源:', source, '源码树:', TREE)
    print('Node >=26、npm、jq；将安装到', root, bin_dir / 'rex-pack', skill)
    launcher = bin_dir / 'rex-pack'
    old = previous(root, launcher, skill)
    if old:
        print('将从本脚本装的旧版本升级，启动器和技能链接改指新目录，旧目录保留:', old)
    if not apply:
        return
    if (root.is_dir() and launcher.is_file() and skill.is_symlink()
            and skill.resolve() == root / 'skills/rex-pack' and (skill / 'SKILL.md').is_file()
            and read('git', '-C', root, 'rev-parse', 'HEAD') == PIN
            and read('git', '-C', root, 'write-tree') == TREE
            and not read('git', '-C', root, 'diff', '--name-only')
            and str(root / 'dist/cli.js') in launcher.read_text()):
        print('已有固定版本和技能链接，未改动；派单前另核对 PATH 和登录。')
        return
    if not old and (shutil.which('rex-pack') or any(os.path.lexists(path) for path in (root, launcher, skill))):
        sys.exit('已有 rex-pack 或目标占用，仅核验，不覆盖。')
    if not all(shutil.which(name) for name in ('node', 'npm', 'jq', 'rex')) or int(read('node', '-p', 'process.versions.node.split(".")[0]')) < 26:
        sys.exit('先准备 Rex、Node >=26、npm 和 jq')
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
        stage = Path(tmp) / 'pack'
        subprocess.run(['git', 'clone', '--no-checkout', '--no-hardlinks', source, stage], check=True)
        subprocess.run(['git', 'checkout', '--detach', PIN], cwd=stage, check=True)
        if read('git', '-C', stage, 'write-tree') != TREE:
            sys.exit('rex-pack 源码树与固定版本不符，已停止构建')
        for command in (['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], ['npm', 'run', 'build']):
            subprocess.run(command, cwd=stage, check=True)
        stage.rename(root)
    subprocess.run(['node', root / 'dist/cli.js', 'install-cli', '--dir', bin_dir], check=True)
    skill.parent.mkdir(parents=True, exist_ok=True)
    if old:
        skill.unlink()
    skill.symlink_to(root / 'skills/rex-pack')
    if not (skill / 'SKILL.md').is_file():
        sys.exit('未找到配套技能')
    subprocess.run([launcher, 'playbooks'], check=True)
    subprocess.run([launcher, 'workers', '--check'], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('use').add_argument('platform', choices=PLATFORMS)
    commands.add_parser('reset')
    status = commands.add_parser('status')
    init = commands.add_parser('init')
    for command in (status, init):
        command.add_argument('--home', type=Path)
    init.add_argument('platform', choices=PLATFORMS)
    init.add_argument('--plugin', type=Path)
    init.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.command in ('use', 'reset'):
        change(args)
        return
    home = args.home or Path(os.environ.get('PASEO_HOME', '~/.paseo')).expanduser()
    if args.command == 'status':
        defaults()
        for platform in PLATFORMS:
            inspect(platform, home)
    elif args.platform == 'rex':
        if args.plugin or args.home:
            parser.error('Rex 不使用 Paseo 参数')
        inspect('rex', None)
        rex(args.apply)
    else:
        plugins = inspect('paseo', home)
        print('手动核实 Host、Profile 和主 Project。可选插件目录:', args.plugin or '未指定')
        if args.apply:
            if plugins is None or not home.is_absolute() or not args.plugin or not args.plugin.is_absolute():
                sys.exit('需要可连接的 daemon 和明确的可信插件绝对路径')
            source = args.plugin.resolve(strict=True)
            for item in plugins:
                if item['id'] == PLUGIN:
                    if item['status'] == 'running' and Path(item['path']).resolve() == source:
                        print('所选插件已在运行，未改动')
                        return
                    sys.exit('已有同名插件，不接管；请核对来源、启用状态和版本')
            if json.loads((source / 'paseo-plugin.json').read_text())['id'] != PLUGIN:
                sys.exit('插件 ID 不匹配')
            subprocess.run(['paseo', 'plugin', 'install', source, '--home', home, '--json'], check=True)
            verified = inspect('paseo', home) or []
            if not any(item['id'] == PLUGIN and item['status'] == 'running' and Path(item['path']).resolve() == source for item in verified):
                sys.exit('未确认所选插件正在运行，请检查 daemon 插件设置和日志')


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        sys.exit(str(error))
