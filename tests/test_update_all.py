"""Test batch previews, version selection, and failure isolation in a local Git repository."""

import json
import subprocess
import sys

from test_overrides import DISPLAY, SkillFixture


class BatchUpdateTests(SkillFixture):
    def add_library_skill(self):
        folder = self.repo / "extra"
        folder.mkdir()
        (folder / "SKILL.md").write_text("---\nname: extra\ndescription: Example\n---\n")
        self.git("add", ".")
        self.git("commit", "-qm", "add extra")
        first = self.git("rev-parse", "HEAD")
        self.cli("install", "example/demo", "extra", "--library", "--apply", first)
        (folder / "version").write_text("reviewed")
        self.git("add", ".")
        self.git("commit", "-qm", "update extra")
        return self.git("rev-parse", "HEAD")

    def test_check_preview_and_apply_exact_versions(self):
        self.git("config", "uploadpack.allowFilter", "true")
        self.git("config", "uploadpack.allowAnySHA1InWant", "true")
        commit = self.add_library_skill()
        self.config("--set", DISPLAY, "Local")
        self.cli("ov", "extra", "--set", DISPLAY, "Shared", "--apply")
        shared = self.root / "library/extra/agents/openai.yaml"
        files = [self.registry, self.prefs, self.yaml, shared]
        before = [file.read_bytes() for file in files]
        check = self.cli("check")
        self.assertIn("2 available", check.splitlines()[0])
        self.assertEqual(check.count("Target commit: " + commit), 2)
        self.assertNotIn("diff --git", check)
        preview = self.cli("update", "--all")
        self.assertIn("diff --git", preview)
        self.assertIn("Pending: 2", preview)
        command = preview.splitlines()[-1].split()
        self.assertEqual(command, ["oms", "update", "--all", "--apply", f"demo={commit},extra={commit}"])
        self.assertEqual(before, [file.read_bytes() for file in files])
        self.assertFalse((self.root / "library/extra/version").exists())
        (self.repo / "extra/version").write_text("newer")
        self.git("commit", "-qam", "newer")
        output = self.cli(*command[1:])
        self.assertIn("Updated: 2", output)
        self.assertIn("Local", self.yaml.read_text())
        self.assertIn("Shared", shared.read_text())
        self.assertEqual(self.prefs.read_bytes(), before[1])
        self.assertEqual((self.root / "library/extra/version").read_text(), "reviewed")
        self.assertEqual({r["commit"] for r in json.loads(self.registry.read_text()).values()}, {commit})
        self.assertIn("Up to date: 2", self.cli(*command[1:]))

    def test_local_changes_do_not_block_other_updates(self):
        commit = self.add_library_skill()
        dirty = self.skill / "local"
        dirty.write_text("keep")
        preview = self.cli("update", "--all", fail=True)
        self.assertIn("Skipping demo", preview)
        self.assertIn(f"oms update --all --apply extra={commit}", preview)
        self.assertNotIn(f"demo={commit}", preview)
        output = self.cli("update", "--all", "--apply", f"demo={commit},extra={commit}", fail=True)
        self.assertIn("Updated: 1", output)
        self.assertEqual(dirty.read_text(), "keep")
        self.assertEqual((self.root / "library/extra/version").read_text(), "reviewed")

    def test_requires_explicit_target_and_validates_whole_list_before_writing(self):
        original = self.registry.read_bytes()
        for args in [(), ("demo", "--all"), ("--all", "demo")]:
            result = subprocess.run(
                [sys.executable, "-B", "-m", "oh_my_skills.manage", "update", *args],
                env=self.env, cwd=self.root, capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 2)
            self.assertIn("--all", result.stderr)
            self.assertIn("required" if not args else "not allowed", result.stderr)
        valid = f"demo={self.second}"
        for value in [self.second, f"{valid},bad", f"{valid},{valid}", f"{valid},other={self.first}"]:
            self.cli("update", "--all", "--apply", value, fail=True)
        self.assertEqual(self.registry.read_bytes(), original)
        self.assertFalse(self.yaml.exists())
