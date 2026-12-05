#!/usr/bin/env python3
"""owner-stack 仓库的维护工具。

用法：
  stack.py check                检查自有内容与上游内容的边界，不通过时退出码 1
  stack.py report <旧> <新>     用 Markdown 报告上游两个提交之间需要回看的变化
  stack.py link [agent…]        本地开发：把自有技能软链进 agent 的技能目录（默认 claude）
  stack.py unlink               删除指向本克隆的软链
  stack.py status               列出自有技能在各家技能目录里的状态

agent 可选：claude、codex、pi、gemini、antigravity。
"""
from __future__ import annotations

import filecmp
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OWN_SKILLS = ["paseo-owner", "setup-owner-stack"]
OWN_PATHS = [f"skills/{name}/" for name in OWN_SKILLS] + [".github/"]
TRACK = "origin/pstack"
SOURCES = ROOT / ".github/UPSTREAM.md"
SCRIPT_EXT = {".py", ".sh", ".bash", ".zsh", ".mjs", ".cjs", ".js", ".ts", ".rb", ".pl", ".ps1"}
IGNORED = {"__pycache__", ".DS_Store"}


def git(*args: str, check: bool = True) -> str:
    result = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True)
    if check and result.returncode:
        sys.exit(f"git {' '.join(args)} 失败：{result.stderr.strip()}")
    return result.stdout


def lines(text: str) -> list[str]:
    return [line for line in text.split("\n") if line]


def sources() -> list[tuple[str, str, str]]:
    """对照表的行：上游文件、我们的落点、取了什么。"""
    rows = []
    for line in SOURCES.read_text(encoding="utf-8").split("\n"):
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) == 3 and cells[0].startswith("`skills/"):
            rows.append((cells[0].strip("`"), cells[1], cells[2]))
    return rows


def explicit_only(text: str) -> bool:
    body = text.split("\n")
    if not body or body[0].strip() != "---":
        return False
    for line in body[1:]:
        if line.strip() == "---":
            return False
        if line.strip() == "disable-model-invocation: true":
            return True
    return False


def skills_at(ref: str) -> set[str]:
    files = lines(git("ls-tree", "-r", "--name-only", ref, "skills/"))
    return {f.split("/")[1] for f in files if re.fullmatch(r"skills/[^/]+/SKILL\.md", f)}


def playbooks_at(ref: str) -> set[str]:
    files = lines(git("ls-tree", "-r", "--name-only", ref, "skills/poteto-mode/playbooks/"))
    return {Path(f).name for f in files if f.endswith(".md")}


def show(ref: str, path: str) -> str:
    return git("show", f"{ref}:{path}", check=False)


def check() -> int:
    if subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--verify", "-q", TRACK], capture_output=True).returncode:
        sys.exit(f"找不到 {TRACK}，先运行 git fetch origin")
    problems = []

    base = git("merge-base", TRACK, "HEAD").strip()
    changed = set(lines(git("diff", "--name-only", base))) | set(lines(git("ls-files", "--others", "--exclude-standard")))
    outside = sorted(f for f in changed if not any(f.startswith(p) for p in OWN_PATHS))
    if outside:
        problems.append("改到了自有路径以外的文件（上游文件应保持原样）：\n  " + "\n  ".join(outside))

    upstream_skills = skills_at(TRACK)
    for name in OWN_SKILLS:
        if name in upstream_skills:
            problems.append(f"上游出现了与自有技能同名的技能：{name}")
        skill_md = ROOT / "skills" / name / "SKILL.md"
        if not skill_md.exists():
            problems.append(f"自有技能缺少 SKILL.md：{name}")
        elif not re.search(rf"^name: {re.escape(name)}$", skill_md.read_text(encoding="utf-8"), re.M):
            problems.append(f"自有技能的 name 与目录名不一致：{name}")

    rows = sources()
    if not rows:
        problems.append(f"{SOURCES.relative_to(ROOT)} 里没有读到对照表")
    for path, ours, _ in rows:
        if not (ROOT / path).exists():
            problems.append(f"对照表里的来源文件已不存在：{path}（落点：{ours}）")

    if problems:
        print("\n".join(problems))
        return 1
    print(f"通过：与上游 {base[:7]} 相比，改动只在 {len(OWN_PATHS)} 个自有路径内；对照表 {len(rows)} 行的来源文件都在")
    return 0


def report(old: str, new: str) -> int:
    status = {}
    for line in lines(git("diff", "--name-status", "--no-renames", old, new)):
        mark, path = line.split("\t", 1)
        status[path] = {"A": "新增", "D": "删除", "M": "修改"}.get(mark[0], mark)
    out = [f"上游 `{old[:7]}` 到 `{new[:7]}`：{git('rev-list', '--count', f'{old}..{new}').strip()} 个提交，{len(status)} 个文件有变化。", ""]

    out.append("### 我们取用过的来源")
    hit = [(p, o, w) for p, o, w in sources() if p in status]
    if hit:
        out += ["", "| 上游文件 | 变化 | 我们的落点 | 取了什么 |", "| --- | --- | --- | --- |"]
        out += [f"| `{p}` | {status[p]} | {o} | {w} |" for p, o, w in hit]
        out += ["", "逐行回看：落点要不要跟着改，在本 PR 里一起改。"]
    else:
        out.append("没有变化。")

    old_skills, new_skills = skills_at(old), skills_at(new)
    old_books, new_books = playbooks_at(old), playbooks_at(new)
    out += ["", "### 技能与步骤表的增减"]
    moved = [
        ("新增技能", sorted(new_skills - old_skills)), ("删除技能", sorted(old_skills - new_skills)),
        ("新增步骤表", sorted(new_books - old_books)), ("删除步骤表", sorted(old_books - new_books)),
    ]
    if any(names for _, names in moved):
        out += [f"- {label}：" + "、".join(f"`{n}`" for n in names) for label, names in moved if names]
    else:
        out.append("没有增减。")
    clash = sorted(set(OWN_SKILLS) & new_skills)
    if clash:
        out.append("- **与自有技能重名，需要先处理**：" + "、".join(f"`{n}`" for n in clash))

    out += ["", "### 触发方式"]
    auto = []
    for name in sorted(new_skills):
        now_explicit = explicit_only(show(new, f"skills/{name}/SKILL.md"))
        if name not in old_skills and not now_explicit:
            auto.append(f"- `{name}`：新增，可被模型自动触发")
        elif name in old_skills and not now_explicit and explicit_only(show(old, f"skills/{name}/SKILL.md")):
            auto.append(f"- `{name}`：从仅手动触发变成可被模型自动触发")
    out += auto or ["没有技能变成可被模型自动触发。"]

    out += ["", "### 可执行文件"]
    modes = {}
    for line in lines(git("ls-tree", "-r", new)):
        meta, path = line.split("\t", 1)
        modes[path] = meta.split()[0]
    scripts = sorted(
        p for p, s in status.items()
        if s != "删除" and (Path(p).suffix in SCRIPT_EXT or modes.get(p) == "100755")
    )
    if scripts:
        out += [f"- `{p}`（{status[p]}）" for p in scripts]
        out.append("")
        out.append("这些文件会在本机被执行，合入前读一遍 diff。")
    else:
        out.append("没有新增或修改。")
    print("\n".join(out))
    return 0


def agent_dirs() -> dict[str, Path]:
    home = Path.home()
    return {
        "claude": home / ".claude/skills",
        "codex": home / ".codex/skills",
        "pi": home / ".pi/agent/skills",
        "gemini": home / ".gemini/skills",
        "antigravity": home / ".gemini/config/skills",
    }


def managed_elsewhere(target: Path) -> bool:
    home = Path.home()
    return any(str(target).startswith(str(home / p) + os.sep) for p in (".cc-switch/skills", ".agents/skills"))


def different_files(a: Path, b: Path) -> list[str]:
    diff = []

    def walk(cmp: filecmp.dircmp, prefix: str) -> None:
        names = cmp.left_only + cmp.right_only + cmp.funny_files
        _, mismatch, errors = filecmp.cmpfiles(cmp.left, cmp.right, cmp.common_files, shallow=False)
        diff.extend(prefix + n for n in names + mismatch + errors)
        for name, sub in cmp.subdirs.items():
            walk(sub, prefix + name + "/")

    walk(filecmp.dircmp(a, b, ignore=list(IGNORED)), "")
    return diff


def link(agents: list[str]) -> int:
    dirs = agent_dirs()
    unknown = [a for a in agents if a not in dirs]
    if unknown:
        sys.exit(f"不认识的 agent：{'、'.join(unknown)}。可选：{'、'.join(dirs)}")
    backup_root = Path.home() / ".cache/owner-stack" / f"replaced-{time.strftime('%Y%m%d-%H%M%S')}"
    refused = 0
    for agent in agents or ["claude"]:
        if not dirs[agent].is_dir():
            print(f"未安装，跳过  {agent}（{dirs[agent]}）")
            continue
        for name in OWN_SKILLS:
            src, dest = ROOT / "skills" / name, dirs[agent] / name
            if dest.is_symlink():
                target = Path(os.path.realpath(dest))
                if target == src.resolve():
                    print(f"已链接  {dest}")
                    continue
                if managed_elsewhere(target):
                    refused += 1
                    print(f"拒绝  {dest} 由别的工具管理（指向 {target}），先在那里卸载这个技能")
                    continue
                dest.unlink()
                dest.symlink_to(src)
                print(f"已改指向本克隆  {dest}（原指向 {target}）")
            elif dest.exists():
                diff = different_files(dest, src)
                if diff:
                    refused += 1
                    print(f"拒绝  {dest} 是真实目录且与克隆内容不同：{'、'.join(diff)}。先把差异合进克隆")
                    continue
                kept = backup_root / agent / name
                kept.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(dest), str(kept))
                dest.symlink_to(src)
                print(f"已链接  {dest}（内容相同的原目录移到 {kept}）")
            else:
                dest.symlink_to(src)
                print(f"已链接  {dest}")
    return 1 if refused else 0


def status(remove: bool = False) -> int:
    found = []
    for base in agent_dirs().values():
        for name in OWN_SKILLS:
            dest = base / name
            if dest.is_symlink():
                target = Path(os.path.realpath(dest))
                here = target == (ROOT / "skills" / name).resolve()
                found.append((dest, "链到本克隆" if here else f"链到别处 {target}", here))
            elif dest.exists():
                found.append((dest, "真实目录", False))
    for dest, state, here in found:
        if not remove:
            print(f"{state}  {dest}")
        elif here:
            dest.unlink()
            print(f"已删除软链  {dest}")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if args == ["check"]:
        return check()
    if len(args) == 3 and args[0] == "report":
        return report(args[1], args[2])
    if args and args[0] == "link":
        return link(args[1:])
    if args == ["unlink"]:
        return status(remove=True)
    if args == ["status"]:
        return status()
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
