#!/usr/bin/env python3
"""sync.py 的用例：在临时 HOME 里跑真实脚本，看规则文件的结果。"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parents[2] / "skills/setup-owner-stack"
START = "<!-- SHARED_RULES_START"
END = "<!-- SHARED_RULES_END -->"


class SyncTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home = self.tmp / "home"
        self.home.mkdir()
        self.skill = self.tmp / "skill"
        shutil.copytree(SKILL, self.skill)
        self.core = (self.skill / "core.md").read_text(encoding="utf-8").rstrip("\n")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_sync(self, *args):
        return subprocess.run(
            [sys.executable, str(self.skill / "sync.py"), *args],
            env={**os.environ, "HOME": str(self.home)}, capture_output=True, text=True,
        )

    def test_skips_agents_that_are_not_installed(self):
        result = self.run_sync()
        self.assertEqual(result.returncode, 0, result.stdout)
        for name in (".claude", ".codex", ".pi", ".gemini"):
            self.assertFalse((self.home / name).exists(), name)

    def test_creates_file_for_installed_agent(self):
        (self.home / ".codex").mkdir()
        self.assertEqual(self.run_sync().returncode, 0)
        text = (self.home / ".codex/AGENTS.md").read_text(encoding="utf-8")
        self.assertTrue(text.startswith(START))
        self.assertIn(self.core, text)
        self.assertEqual(self.run_sync("check").returncode, 0)

    def test_first_install_keeps_existing_content_and_backs_it_up(self):
        (self.home / ".claude").mkdir()
        path = self.home / ".claude/CLAUDE.md"
        original = "# 我的习惯\n\n- 回答用中文。\n"
        path.write_text(original, encoding="utf-8")
        self.assertEqual(self.run_sync("check").returncode, 1)
        self.assertEqual(path.read_text(encoding="utf-8"), original)

        self.assertEqual(self.run_sync().returncode, 0)
        text = path.read_text(encoding="utf-8")
        self.assertTrue(text.startswith(START))
        self.assertTrue(text.endswith(END + "\n\n" + original))
        backup = self.home / ".claude/CLAUDE.md.before-owner-stack"
        self.assertEqual(backup.read_text(encoding="utf-8"), original)

        self.assertEqual(self.run_sync().returncode, 0)
        self.assertEqual(path.read_text(encoding="utf-8"), text)
        self.assertEqual(len(list((self.home / ".claude").iterdir())), 2)

    def test_update_replaces_only_the_marked_section(self):
        (self.home / ".gemini").mkdir()
        path = self.home / ".gemini/GEMINI.md"
        path.write_text(f"开头\n{START} 旧说明 -->\n旧约定\n{END}\n## 专属\n- 保留\n", encoding="utf-8")
        (self.skill / "core.md").write_text("# 新约定\n\n- 第一条\n", encoding="utf-8")
        self.assertEqual(self.run_sync("check").returncode, 1)
        self.assertEqual(self.run_sync().returncode, 0)
        text = path.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("开头\n" + START))
        self.assertIn("# 新约定\n\n- 第一条\n" + END + "\n## 专属\n- 保留\n", text)
        self.assertNotIn("旧约定", text)
        self.assertEqual(self.run_sync("check").returncode, 0)

    def test_personal_rules_follow_the_shared_ones(self):
        (self.home / ".codex").mkdir()
        (self.home / ".agents/rules").mkdir(parents=True)
        (self.home / ".agents/rules/personal.md").write_text("# 个人约定\n\n- 只属于我的一条\n", encoding="utf-8")
        self.assertEqual(self.run_sync().returncode, 0)
        text = (self.home / ".codex/AGENTS.md").read_text(encoding="utf-8")
        self.assertIn(self.core + "\n\n# 个人约定\n\n- 只属于我的一条\n" + END, text)
        self.assertEqual(self.run_sync("check").returncode, 0)

    def test_personal_mode_replaces_the_full_section_with_personal_rules_only(self):
        (self.home / ".claude").mkdir()
        path = self.home / ".claude/CLAUDE.md"
        original = "# 我的习惯\n"
        path.write_text(original, encoding="utf-8")
        (self.home / ".agents/rules").mkdir(parents=True)
        (self.home / ".agents/rules/personal.md").write_text("# 个人约定\n\n- 只属于我的一条\n", encoding="utf-8")
        self.assertEqual(self.run_sync().returncode, 0)
        self.assertIn(self.core, path.read_text(encoding="utf-8"))

        self.assertEqual(self.run_sync("personal", "check").returncode, 1)
        self.assertEqual(self.run_sync("personal").returncode, 0)
        text = path.read_text(encoding="utf-8")
        self.assertNotIn(self.core, text)
        self.assertIn("# 个人约定\n\n- 只属于我的一条\n" + END + "\n\n" + original, text)
        self.assertEqual(self.run_sync("personal", "check").returncode, 0)
        self.assertEqual(self.run_sync("check").returncode, 1)

    def test_personal_mode_without_personal_rules_writes_nothing(self):
        (self.home / ".codex").mkdir()
        result = self.run_sync("personal")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("找不到", result.stdout)
        self.assertFalse((self.home / ".codex/AGENTS.md").exists())

    def test_unpaired_marker_writes_nothing_anywhere(self):
        (self.home / ".claude").mkdir()
        (self.home / ".codex").mkdir()
        broken = self.home / ".claude/CLAUDE.md"
        broken.write_text(f"{START} -->\n只有开头标记\n", encoding="utf-8")
        result = self.run_sync()
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertEqual(broken.read_text(encoding="utf-8"), f"{START} -->\n只有开头标记\n")
        self.assertFalse((self.home / ".codex/AGENTS.md").exists())


if __name__ == "__main__":
    unittest.main()
