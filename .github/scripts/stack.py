#!/usr/bin/env python3
"""owner-stack 仓库的维护工具。

用法：
  stack.py check                检查自有内容与上游内容的边界，不通过时退出码 1
  stack.py report <旧> <新>     用 Markdown 报告上游两个提交之间需要回看的变化
  stack.py merge <提交>         把上游的提交合进当前分支，不取的内容保持删除；清单外有冲突时退出码 1
  stack.py link [agent…]        把仓库里的全部技能软链进 agent 的技能目录（默认本机装了的每一家）
  stack.py update               拉取当前分支，补链新技能、清掉失效的软链
  stack.py unlink               删除指向本克隆的软链
  stack.py status               列出各家技能目录里本仓库技能的状态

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
EXPLICIT_SKILLS = {"setup-owner-stack", "report"}
TRACK = "origin/pstack"
SOURCES = ROOT / ".github/UPSTREAM.md"
# 自有路径只写在 UPSTREAM.md 的“自有内容只在”一行：以 / 结尾的是目录，其余是单个路径。
OWN = re.findall(r"`([^`]+)`", next(
    (line for line in SOURCES.read_text(encoding="utf-8").split("\n") if line.startswith("- 自有内容只在")), ""))
OWN_PATHS = [path for path in OWN if path.endswith("/")]
OWN_FILES = set(OWN) - set(OWN_PATHS)
OWN_SKILLS = [path.split("/")[1] for path in OWN_PATHS if path.startswith("skills/")]
SCRIPT_EXT = {".py", ".sh", ".bash", ".zsh", ".mjs", ".cjs", ".js", ".ts", ".rb", ".pl", ".ps1"}
IGNORED = {"__pycache__", ".DS_Store"}


def git(*args: str, check: bool = True) -> str:
    result = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True)
    if check and result.returncode:
        sys.exit(f"git {' '.join(args)} 失败：{result.stderr.strip()}")
    return result.stdout


def lines(text: str) -> list[str]:
    return [line for line in text.split("\n") if line]


def table(heading: str) -> list[list[str]]:
    """UPSTREAM.md 里某个二级标题下，第一列是反引号路径的表格行。"""
    rows, inside = [], False
    for line in SOURCES.read_text(encoding="utf-8").split("\n"):
        if line.startswith("## "):
            inside = line[3:].strip() == heading
        elif inside and line.startswith("| `"):
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            rows.append([cells[0].strip("`")] + cells[1:])
    return rows


def sources() -> list[tuple[str, str, str]]:
    """对照表的行：上游文件、我们的落点、取了什么。"""
    return [(r[0], r[1], r[2]) for r in table("取用对照表") if len(r) == 3]


def removed() -> list[str]:
    """不取的上游路径；以 / 结尾的是整个目录。"""
    return [r[0] for r in table("不取的上游内容")]


def is_removed(path: str) -> bool:
    return any(path == r or (r.endswith("/") and path.startswith(r)) for r in removed())


def exists_at(ref: str, path: str) -> bool:
    return bool(git("ls-tree", "--name-only", ref, path.rstrip("/"), check=False).strip())


def dangling() -> list[str]:
    """留下的上游技能里，指向已不取技能的句子。"""
    gone = [r.split("/")[1] for r in removed() if r.startswith("skills/")]
    if not gone:
        return []
    names = "|".join(re.escape(n) for n in gone)
    pattern = re.compile(rf"`/?({names})`|\*\*({names})\*\*|\.\./({names})/")
    hits = []
    for md in sorted((ROOT / "skills").glob("*/**/*.md")):
        rel = md.relative_to(ROOT).as_posix()
        if any(rel.startswith(p) for p in OWN_PATHS):
            continue
        for number, line in enumerate(md.read_text(encoding="utf-8").split("\n"), 1):
            found = sorted({next(g for g in m.groups() if g) for m in pattern.finditer(line)})
            if found:
                hits.append(f"{rel}:{number}  {'、'.join(found)}")
    return hits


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
    if not OWN:
        problems.append(f"{SOURCES.relative_to(ROOT)} 里没有读到“自有内容只在”一行")

    base = git("merge-base", TRACK, "HEAD").strip()
    changed = {}
    for line in lines(git("diff", "--name-status", "--no-renames", base)):
        mark, path = line.split("\t", 1)
        changed[path] = mark[0]
    for path in lines(git("ls-files", "--others", "--exclude-standard")):
        changed[path] = "A"
    outside = sorted(
        f for f, mark in changed.items()
        if f not in OWN_FILES and not any(f.startswith(p) for p in OWN_PATHS) and not (mark == "D" and is_removed(f))
    )
    if outside:
        problems.append("改到了自有路径以外的文件（上游文件要么原样留，要么列进“不取的上游内容”整个删）：\n  " + "\n  ".join(outside))
    for path in removed():
        if (ROOT / path).exists():
            problems.append(f"“不取的上游内容”里的路径还在仓库里：{path}")
        if not exists_at(TRACK, path):
            problems.append(f"“不取的上游内容”里的路径上游已经没有了，从表里去掉：{path}")

    upstream_skills = skills_at(TRACK)
    for name in OWN_SKILLS:
        if name in upstream_skills:
            problems.append(f"上游出现了与自有技能同名的技能：{name}")
        skill_md = ROOT / "skills" / name / "SKILL.md"
        if not skill_md.exists():
            problems.append(f"自有技能缺少 SKILL.md：{name}")
            continue
        text = skill_md.read_text(encoding="utf-8")
        front, separator, body = text.partition("\n---\n")
        header = front.splitlines()
        fields = {line.partition(": ")[0] for line in header[1:]}
        expected = {"name", "description"}
        if name in EXPLICIT_SKILLS:
            expected.add("disable-model-invocation")
        if (not separator or not body.strip() or header[:1] != ["---"] or fields != expected or len(header) != len(expected) + 1
                or f"name: {name}" not in header or not any(re.match(r"description: \S", line) for line in header)
                or explicit_only(text) != (name in EXPLICIT_SKILLS)):
            problems.append(f"自有技能的元数据或触发方式不符：{name}")
        for doc in skill_md.parent.rglob("*.md"):
            for target in re.findall(r"\]\(([^#:)]+)(?:#[^)]*)?\)", doc.read_text(encoding="utf-8")):
                path = (doc.parent / target).resolve()
                if not path.is_relative_to(skill_md.parent.resolve()) or not path.is_file():
                    problems.append(f"技能内资源不可用：{doc.name} -> {target}")

    listed = set(re.findall(r"`([a-z-]+)`", "\n".join(
        line for line in (ROOT / "skills/owner-mode/references/principles.md").read_text(encoding="utf-8").split("\n")
        if line.startswith("| ")
    )))
    have = {name[len("principle-"):] for name in repo_skills() if name.startswith("principle-")}
    if have - listed:
        problems.append("仓库里有、owner-mode/references/principles.md 没安排时机的原则：" + "、".join(sorted(have - listed)))
    if listed - have:
        problems.append("owner-mode/references/principles.md 点了、仓库里没有的原则：" + "、".join(sorted(listed - have)))

    craft = set(re.findall(r"`([a-z0-9-]+)`", "\n".join(
        line for line in (ROOT / "skills/owner-mode/references/craft.md").read_text(encoding="utf-8").split("\n")
        if line.startswith("| ")
    )))
    misplaced = sorted(craft - (set(repo_skills()) - {"owner-mode", "setup-owner-stack"}) | {n for n in craft if n.startswith("principle-")})
    if misplaced:
        problems.append("owner-mode/references/craft.md 点了仓库里没有的技能，或把原则放进了这张表：" + "、".join(misplaced))

    rows = sources()
    if not rows:
        problems.append(f"{SOURCES.relative_to(ROOT)} 里没有读到对照表")
    for path, ours, _ in rows:
        if not exists_at(TRACK, path):
            problems.append(f"对照表里的来源文件上游已经没有了：{path}（落点：{ours}）")

    if problems:
        print("\n".join(problems))
        return 1
    print(
        f"通过：与上游 {base[:7]} 相比，改动只在 {len(OWN_PATHS) + len(OWN_FILES)} 个自有路径内，"
        f"另有 {len(removed())} 处上游内容整个不取；对照表 {len(rows)} 行的来源文件上游都在"
    )
    hits = dangling()
    if hits:
        print(f"留下的上游技能里有 {len(hits)} 处指向不取的技能（不改上游文件，仅供知情）：\n  " + "\n  ".join(hits))
    return 0


def merge(ref: str) -> int:
    """合入上游提交。不取的路径上，上游的修改与新增一律保持删除；其余冲突留给人。"""
    result = subprocess.run(
        ["git", "-C", str(ROOT), "merge", "--no-ff", "--no-commit", ref], capture_output=True, text=True
    )
    if not git("rev-parse", "-q", "--verify", "MERGE_HEAD", check=False).strip():
        print((result.stdout + result.stderr).strip() or "没有可合入的内容")
        return result.returncode
    for path in removed():
        git("rm", "-r", "-f", "-q", "--ignore-unmatch", "--", path.rstrip("/"))
    left = lines(git("diff", "--name-only", "--diff-filter=U"))
    if left:
        print("合并有冲突，且不在“不取的上游内容”里，需要人工处理：\n  " + "\n  ".join(left))
        return 1
    git("commit", "-q", "--no-edit", "-m", f"合入上游 {git('rev-parse', '--short', ref).strip()}")
    print(f"已合入上游 {git('rev-parse', '--short', ref).strip()}")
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


def repo_skills() -> list[str]:
    return sorted(p.parent.name for p in (ROOT / "skills").glob("*/SKILL.md"))


def here(dest: Path) -> bool:
    """dest 是不是指向本克隆 skills/ 下的软链（目标不在了也算）。"""
    return dest.is_symlink() and Path(os.path.realpath(dest)).parent == (ROOT / "skills").resolve()


def link(agents: list[str]) -> int:
    dirs = agent_dirs()
    unknown = [a for a in agents if a not in dirs]
    if unknown:
        sys.exit(f"不认识的 agent：{'、'.join(unknown)}。可选：{'、'.join(dirs)}")
    backup_root = Path.home() / ".cache/owner-stack" / f"replaced-{time.strftime('%Y%m%d-%H%M%S')}"
    names = repo_skills()
    refused = 0
    selected = list(dict.fromkeys(agents or dirs))
    stale_links = {
        agent: [dest for dest in dirs[agent].iterdir() if here(dest) and not dest.exists()]
        for agent in selected if dirs[agent].is_dir()
    }
    for agent in selected:
        base = dirs[agent]
        if not base.is_dir():
            if agents:
                print(f"{agent}：未安装，跳过（{base}）")
            continue
        done = kept_as_is = 0
        for name in names:
            src, dest = ROOT / "skills" / name, base / name
            if dest.is_symlink():
                target = Path(os.path.realpath(dest))
                if target == src.resolve():
                    kept_as_is += 1
                    continue
                if managed_elsewhere(target):
                    refused += 1
                    print(f"拒绝  {dest} 由别的工具管理（指向 {target}），先在那里卸载这个技能")
                    continue
                dest.unlink()
                dest.symlink_to(src)
                done += 1
                print(f"已改指向本克隆  {dest}（原指向 {target}）")
            elif dest.exists():
                diff = different_files(dest, src)
                if diff:
                    refused += 1
                    print(f"拒绝  {dest} 是真实目录且与克隆内容不同：{'、'.join(diff[:5])}。先把差异合进克隆或移走它")
                    continue
                kept = backup_root / agent / name
                kept.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(dest), str(kept))
                dest.symlink_to(src)
                done += 1
                print(f"已链接  {dest}（内容相同的原目录移到 {kept}）")
            else:
                dest.symlink_to(src)
                done += 1
        stale = [dest for dest in stale_links[agent] if dest.is_symlink() and not dest.exists()]
        for dest in stale:
            dest.unlink()
            print(f"已清掉失效的软链  {dest}")
        print(f"{agent}：新链 {done} 个，原已链接 {kept_as_is} 个，清掉失效 {len(stale)} 个（{base}）")
    return 1 if refused else 0


def update() -> int:
    branch = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    print(f"拉取 {branch}")
    pulled = subprocess.run(["git", "-C", str(ROOT), "pull", "--ff-only"])
    if pulled.returncode:
        return pulled.returncode
    return link([])


def status(remove: bool = False) -> int:
    names = repo_skills()
    for agent, base in agent_dirs().items():
        if not base.is_dir():
            continue
        linked, other = [], []
        for name in names:
            dest = base / name
            if here(dest):
                linked.append(dest)
            elif dest.is_symlink():
                other.append(f"{name} 链到别处 {os.path.realpath(dest)}")
            elif dest.exists():
                other.append(f"{name} 是真实目录")
            else:
                other.append(f"{name} 没装")
        stale = [d for d in sorted(base.iterdir()) if here(d) and not d.exists()]
        if remove:
            for dest in linked + stale:
                dest.unlink()
            print(f"{agent}：已删除 {len(linked) + len(stale)} 个指向本克隆的软链（{base}）")
            continue
        print(f"{agent}：{len(linked)}/{len(names)} 链到本克隆，失效 {len(stale)} 个（{base}）")
        for line in other + [f"{d.name} 的软链已失效" for d in stale]:
            print(f"  {line}")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if args == ["check"]:
        return check()
    if len(args) == 3 and args[0] == "report":
        return report(args[1], args[2])
    if len(args) == 2 and args[0] == "merge":
        return merge(args[1])
    if args and args[0] == "link":
        return link(args[1:])
    if args == ["update"]:
        return update()
    if args == ["unlink"]:
        return status(remove=True)
    if args == ["status"]:
        return status()
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
