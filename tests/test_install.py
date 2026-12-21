"""Test previews, conflicts, and symlinks in a temporary home."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


class InstallFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        # Run a real offline installation without syncing the developer's environment.
        self.repo = Path(temp.name).resolve() / "local checkout"
        self.home = self.repo.parent / "home"
        self.home.mkdir()
        self.root = self.home / ".agents"
        self.oms = self.home / ".local/bin/oms"
        self.completion = self.home / ".oh-my-zsh/custom/completions/_oms"
        self.repo.mkdir()
        for name in ("pyproject.toml", "uv.lock", "README.md", "SKILL.md", "install.py",
                     "bootstrap.py", ".gitignore"):
            shutil.copyfile(REPO / name, self.repo / name)
        for name in ("src", "completions"):
            shutil.copytree(REPO / name, self.repo / name, ignore=shutil.ignore_patterns("__pycache__"))
        cache = subprocess.check_output(["uv", "cache", "dir"], text=True).strip()
        self.env = dict(
            os.environ, HOME=str(self.home), PYTHONDONTWRITEBYTECODE="1",
            UV_CACHE_DIR=cache, UV_OFFLINE="1", UV_PYTHON=sys.executable,
        )

    def install(self, *args, fail=False):
        result = subprocess.run(
            [sys.executable, self.repo / "install.py", *args],
            cwd=self.home, env=self.env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, int(fail), result.stderr)
        return result.stdout


class InstallTests(InstallFixture):
    def test_preview_install_repeat_and_completion(self):
        self.install("--zsh")
        self.assertEqual(list(self.home.iterdir()), [])
        self.assertFalse((self.repo / ".venv").exists())
        self.install("--apply")
        self.assertTrue(self.oms.samefile(self.repo / ".venv/bin/oms"))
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
        self.assertTrue(self.completion.samefile(self.repo / "completions/_oms"))
        shutil.rmtree(self.repo / ".venv")
        self.install("--zsh", "--apply")
        self.assertTrue(self.oms.is_file())
        self.assertEqual(prefs.read_bytes(), original)

    def test_upgrades_only_the_legacy_command_after_sync(self):
        skill = self.root / "skills/oh-my-skills"
        skill.parent.mkdir(parents=True)
        skill.symlink_to(self.repo)
        self.oms.parent.mkdir(parents=True)
        old = skill / "scripts/manage.py"
        self.oms.symlink_to(old)
        self.assertIn("Upgrade command symlink", self.install())
        self.assertEqual(self.oms.readlink(), old)
        lock = self.repo / "uv.lock"
        original = lock.read_bytes()
        lock.unlink()
        self.install("--apply", fail=True)
        self.assertEqual(self.oms.readlink(), old)
        self.assertFalse((self.root / "skills.json").exists())
        self.assertFalse(lock.exists())
        lock.write_bytes(original)
        self.install("--apply")
        self.assertTrue(self.oms.samefile(self.repo / ".venv/bin/oms"))
        self.assertFalse((self.root / ".oh-my-skills").exists())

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
