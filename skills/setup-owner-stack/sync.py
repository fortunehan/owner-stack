#!/usr/bin/env python3
"""把同目录的 core.md 和个人约定写进各家 agent 的全局规则文件。

用法：
  sync.py                  写入。文件里还没有标记段时，先备份再把标记段插到开头。
  sync.py check            只比对不写入，有不一致时退出码 1。
  sync.py personal         只写入个人约定，不写 core.md。
  sync.py personal check   只比对个人约定。

只处理本机已安装的 agent。标记段以外的内容不动。
有 ~/.agents/rules/personal.md 时，它的内容接在 core.md 之后一起写入：个人的习惯放那里，不进仓库。
协作约定只放在执行者 profile 里时用 personal；此时 personal.md 必须存在。
任何一个文件的标记不成对时，所有文件都不写，退出码 2。
"""
from __future__ import annotations

import os
import shutil
import sys
import time
from pathlib import Path

CORE = Path(__file__).resolve().parent / "core.md"
START = "<!-- SHARED_RULES_START"
START_LINE = START + " 由 setup-owner-stack 技能的 sync.py 写入；改内容请改 core.md 或 ~/.agents/rules/personal.md 后重新同步 -->"
END_LINE = "<!-- SHARED_RULES_END -->"


def targets() -> list[tuple[str, Path, Path]]:
    home = Path.home()
    return [
        ("Claude Code", home / ".claude", home / ".claude/CLAUDE.md"),
        ("Codex", home / ".codex", home / ".codex/AGENTS.md"),
        ("Pi", home / ".pi/agent", home / ".pi/agent/AGENTS.md"),
        ("Gemini CLI 与 Antigravity", home / ".gemini", home / ".gemini/GEMINI.md"),
    ]


def render(old: str | None, core: str) -> tuple[str, str]:
    """返回（动作, 新内容）。动作：新建、插入、替换、一致、标记不成对。"""
    block = [START_LINE, *core.rstrip("\n").split("\n"), END_LINE]
    if old is None:
        return "新建", "\n".join(block) + "\n"
    lines = old.split("\n")
    starts = [i for i, line in enumerate(lines) if line.startswith(START)]
    ends = [i for i, line in enumerate(lines) if line.strip() == END_LINE]
    if not starts and not ends:
        rest = old.lstrip("\n")
        return "插入", "\n".join(block) + ("\n\n" + rest if rest.strip() else "\n")
    if len(starts) != 1 or len(ends) != 1 or ends[0] < starts[0]:
        return "标记不成对", old
    new = "\n".join(lines[: starts[0]] + block + lines[ends[0] + 1 :])
    return ("一致" if new == old else "替换"), new


def write_atomic(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp-owner-stack")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def backup(path: Path) -> Path:
    dest = path.with_name(path.name + ".before-owner-stack")
    if dest.exists():
        dest = path.with_name(f"{path.name}.before-owner-stack-{time.strftime('%Y%m%d-%H%M%S')}")
    shutil.copy2(path, dest)
    return dest


def main() -> int:
    args = sys.argv[1:]
    only_personal = args[:1] == ["personal"]
    if only_personal:
        args = args[1:]
    if args not in ([], ["check"]):
        print(__doc__)
        return 2
    write = not args
    personal = Path.home() / ".agents/rules/personal.md"
    if only_personal:
        if not personal.exists():
            print(f"找不到 {personal}，没有改动任何文件。")
            return 2
        core = personal.read_text(encoding="utf-8")
    else:
        core = CORE.read_text(encoding="utf-8")
        if personal.exists():
            core = core.rstrip("\n") + "\n\n" + personal.read_text(encoding="utf-8")

    plan = []
    for name, home, path in targets():
        if not home.is_dir():
            print(f"未安装，跳过  {name}")
            continue
        old = path.read_text(encoding="utf-8") if path.exists() else None
        action, new = render(old, core)
        plan.append((name, path, action, new))

    broken = [path for _, path, action, _ in plan if action == "标记不成对"]
    if broken:
        for path in broken:
            print(f"标记不成对  {path}")
        print("SHARED_RULES_START 与 SHARED_RULES_END 应各出现一次且先后正确。没有改动任何文件。")
        return 2

    drift = 0
    for name, path, action, new in plan:
        if action == "一致":
            print(f"一致  {path}")
            continue
        drift += 1
        if not write:
            print(f"不一致（需要{action}）  {path}")
            continue
        note = ""
        if action == "插入":
            note = f"，原文件备份在 {backup(path)}"
        write_atomic(path, new)
        print(f"已{action}  {path}{note}")
    return 1 if drift and not write else 0


if __name__ == "__main__":
    sys.exit(main())
