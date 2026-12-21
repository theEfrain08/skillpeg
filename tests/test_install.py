"""Test previews, conflicts, and symlinks in a temporary home."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


class InstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / ".agents"
        self.oms = self.home / ".local/bin/oms"
        self.completion = self.home / ".oh-my-zsh/custom/completions/_oms"
        self.env = dict(os.environ, HOME=str(self.home), PYTHONDONTWRITEBYTECODE="1")

    def install(self, *args, fail=False):
        result = subprocess.run(
            [sys.executable, REPO / "install.py", *args],
            cwd=self.home, env=self.env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, int(fail), result.stderr)
        return result.stdout

    def test_preview_install_repeat_and_completion(self):
        self.install("--zsh")
        self.assertEqual(list(self.home.iterdir()), [])
        self.install("--apply")
        self.assertTrue(self.oms.samefile(REPO / "scripts/manage.py"))
        self.assertFalse(self.completion.exists())
        output = subprocess.check_output(
            [self.oms, "list"], cwd=self.home, env=self.env, text=True,
        )
        self.assertIn("Global  1", output)
        self.assertIn("oh-my-skills", output)
        prefs = self.root / "overrides.json"
        original = b'{"demo": {}}'
        prefs.write_bytes(original)
        self.install("--zsh", "--apply")
        self.assertTrue(self.completion.samefile(REPO / "completions/_oms"))
        self.assertIn("No changes needed", self.install("--zsh", "--apply"))
        self.assertEqual(prefs.read_bytes(), original)

    def test_conflict_aborts_before_creating_state(self):
        self.oms.parent.mkdir(parents=True)
        self.oms.symlink_to("missing")
        self.install("--apply", fail=True)
        self.assertEqual(os.readlink(self.oms), "missing")
        self.assertFalse(self.root.exists())

    def test_foreign_registry_is_preserved(self):
        self.root.mkdir()
        registry = self.root / "skills.json"
        registry.write_text('{"entries": []}')
        self.install("--apply", fail=True)
        self.assertEqual(registry.read_text(), '{"entries": []}')
        self.assertFalse(self.oms.exists())
        self.assertFalse((self.root / "overrides.json").exists())
