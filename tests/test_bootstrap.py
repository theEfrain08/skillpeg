"""Exercise the one-command installer against a local Git upstream."""

import os
import subprocess
import sys

from test_install import InstallFixture


class BootstrapTests(InstallFixture):
    def setUp(self):
        super().setUp()
        self.remote = self.repo
        self.skill = self.root / "skills/oh-my-skills"
        self.default = self.home / ".local/share/oh-my-skills"
        (self.home / ".gitconfig").write_text(
            f'[url "{self.remote.as_uri()}"]\n    insteadOf = https://github.com/theEfrain08/oh-my-skills.git\n'
            '[protocol]\n    allow = never\n[protocol "file"]\n    allow = always\n'
            '[user]\n    name = Test\n    email = test@example.invalid\n'
        )
        self.git(self.remote, "init", "-q", "-b", "main")
        self.git(self.remote, "add", ".")
        self.git(self.remote, "commit", "-qm", "initial")

    def git(self, repo, *args):
        return subprocess.check_output(["git", *args], cwd=repo, env=self.env, text=True).strip()

    def run_cli(self, *args, fail=False):
        result = subprocess.run(
            args, cwd=self.home, env=self.env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, int(fail), result.stdout + result.stderr)
        return result.stdout + result.stderr

    def bootstrap(self, *args, fail=False):
        return self.run_cli(sys.executable, self.remote / "bootstrap.py", *args, fail=fail)

    def publish(self):
        (self.remote / "README.md").write_text("New revision")
        self.git(self.remote, "commit", "-qam", "next")
        return self.git(self.remote, "rev-parse", "HEAD")

    def test_fresh_install_preview_update_and_repair(self):
        self.assertIn("Preview only", self.bootstrap())
        self.assertFalse(self.default.exists())
        self.assertFalse(self.skill.is_symlink())
        self.bootstrap("--apply", "--zsh")
        self.assertTrue(self.skill.samefile(self.default))
        self.assertTrue(self.oms.samefile(self.default / ".venv/bin/oms"))
        self.assertTrue(self.completion.samefile(self.default / "completions/_oms"))
        self.assertIn("Manager", self.run_cli(self.oms, "list"))
        original = self.git(self.default, "rev-parse", "HEAD")
        settings = self.home / ".agents/overrides.json"
        settings.write_text('{"example": {}}')
        target = self.publish()
        self.assertIn(target, self.run_cli(self.oms, "self-update"))
        self.assertEqual(self.git(self.default, "rev-parse", "HEAD"), original)
        self.run_cli(self.oms, "self-update", "--apply")
        self.assertEqual(self.git(self.default, "rev-parse", "HEAD"), target)
        self.oms.unlink()
        self.bootstrap("--apply")
        self.assertTrue(self.oms.is_file())
        self.assertEqual(settings.read_text(), '{"example": {}}')

    def test_reuses_custom_checkout_and_protects_local_work(self):
        custom = self.home / "custom location"
        self.bootstrap("--dir", custom, "--apply")
        target = self.publish()
        self.bootstrap("--apply")
        self.assertTrue(self.skill.samefile(custom))
        self.assertFalse(self.default.exists())
        self.assertEqual(self.git(custom, "rev-parse", "HEAD"), target)
        self.assertIn("already points", self.bootstrap("--dir", self.default, "--apply", fail=True))
        notes = custom / "notes"
        notes.write_text("local")
        self.assertIn("Local changes", self.bootstrap("--apply", fail=True))
        self.git(custom, "add", "notes")
        self.assertIn("Local changes", self.bootstrap("--apply", fail=True))
        self.git(custom, "commit", "-qm", "local changes")
        self.assertIn("fast-forward", self.bootstrap("--apply", fail=True))
        self.git(custom, "checkout", "-qb", "feature")
        self.assertIn("main", self.bootstrap("--apply", fail=True))
        self.assertEqual(notes.read_text(), "local")

    def test_rejects_unrelated_directories_and_remotes(self):
        self.default.mkdir(parents=True)
        self.assertIn("Expected an Oh My Skills checkout", self.bootstrap("--apply", fail=True))
        self.git(self.default, "init", "-q", "-b", "main")
        self.git(self.default, "remote", "add", "origin", "https://example.invalid/other.git")
        self.assertIn("Unexpected origin", self.bootstrap("--apply", fail=True))
        self.assertFalse(self.oms.exists())
        self.assertFalse(os.path.lexists(self.skill))
