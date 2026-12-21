"""Test overrides against two local Git revisions without contacting GitHub."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

MANAGER = Path(__file__).resolve().parents[1]
POLICY = "policy.allow_implicit_invocation"
DISPLAY = "interface.display_name"
UPSTREAM = """# upstream
interface:
  display_name: "Second"
  short_description: "keep this"
policy:
  allow_implicit_invocation: true
dependencies:
  tools:
    - type: "mcp"
      value: "fixture"
"""


class SkillFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.root = self.home / ".agents"
        self.root.mkdir()
        self.registry = self.root / "skills.json"
        self.prefs = self.root / "overrides.json"
        for path in self.registry, self.prefs:
            path.write_text("{}")
        self.skill = self.root / "skills/demo"
        self.yaml = self.skill / "agents/openai.yaml"
        self.script = MANAGER / "scripts/manage.py"
        (self.root / "skills/oh-my-skills").mkdir(parents=True)
        deps = Path.home() / ".agents/.oh-my-skills/lib"
        if deps.is_dir():
            (self.root / ".oh-my-skills").mkdir()
            (self.root / ".oh-my-skills/lib").symlink_to(deps)
        self.repo = self.root / "remote"
        self.repo.mkdir()
        self.env = dict(os.environ, HOME=str(self.home), XDG_CONFIG_HOME=str(self.home))
        (self.home / ".gitconfig").write_text(
            f'[url "{self.repo.as_uri()}"]\n    insteadOf = https://github.com/example/demo.git\n'
            '[protocol]\n    allow = never\n[protocol "file"]\n    allow = always\n'
            "[user]\n    name = Test\n    email = test@example.invalid\n"
        )
        self.git("init", "-q")
        (self.repo / "SKILL.md").write_text("---\nname: demo\ndescription: Fixture\n---\n")
        self.git("add", ".")
        self.git("commit", "-qm", "v1")
        self.first = self.git("rev-parse", "HEAD")
        (self.repo / "agents").mkdir()
        (self.repo / "agents/openai.yaml").write_text(UPSTREAM)
        self.git("add", ".")
        self.git("commit", "-qm", "v2")
        self.second = self.git("rev-parse", "HEAD")
        self.cli("install", "example/demo", ".", "--apply", self.first)

    def git(self, *args):
        return subprocess.check_output(
            ["git", *args], cwd=self.repo, env=self.env, text=True
        ).strip()

    def cli(self, *args, fail=False, cwd=None):
        result = subprocess.run(
            [sys.executable, "-B", self.script, *args],
            check=False,
            cwd=cwd or self.root,
            env=self.env,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, int(fail), result.stderr + result.stdout)
        return result.stdout + result.stderr

    def add_extra(self):
        extra = self.root / "library/extra"
        extra.mkdir(parents=True)
        (extra / "SKILL.md").write_text("---\nname: extra\ndescription: Example\n---\n")
        index = json.loads(self.registry.read_text())
        tree = subprocess.check_output(
            [
                sys.executable,
                "-B",
                "-c",
                "import manage; print(manage.tree_id(manage.LIBRARY / 'extra'))",
            ],
            env=self.env,
            cwd=self.script.parent,
            text=True,
        ).strip()
        index["extra"] = dict(index["demo"], scope="library", tree=tree, hash=tree, path="extra")
        self.registry.write_text(json.dumps(index))

    def config(self, *args, fail=False):
        return self.cli("override", "demo", *args, "--apply", fail=fail)

    def tearDown(self):
        self.assertFalse((self.root / "backups").exists())
        self.assertFalse(list(self.root.glob(".skill-work-*")))


class OverridesTests(SkillFixture):
    def test_commands_and_remove_preview(self):
        help_text = self.cli("--help")
        self.assertIn("oms ", help_text)
        self.assertIn("oms mcp link", self.cli("mcp", "link", "--help"))
        self.assertIn("reserved", self.cli("remove", "oh-my-skills", fail=True))
        for cmd in ("history", "rollback", "pin", "unpin"):
            self.assertNotIn(cmd, help_text)
        before = self.registry.read_bytes()
        self.assertIn("Would uninstall", self.cli("remove", "demo"))
        self.assertEqual(self.registry.read_bytes(), before)
        self.assertTrue((self.skill / "SKILL.md").is_file())
        self.cli("remove", "demo", "--apply")
        self.assertFalse(self.skill.exists())
        self.assertEqual(json.loads(self.registry.read_text()), {})

    def test_update_and_clear(self):
        before = self.registry.read_bytes()
        self.cli("override", "demo", "--set", POLICY, "false")
        self.assertEqual(self.registry.read_bytes(), before)
        self.assertFalse(self.yaml.exists())
        self.config("--set", POLICY, "false", "--set", DISPLAY, "Preference A")
        self.assertIn("allow_implicit_invocation: false", self.yaml.read_text())
        self.assertIn("Manual  Overrides", self.cli("list"))
        self.assertIn("Available", self.cli("check"))
        self.assertIn("keep this", self.cli("update", "demo"))
        self.cli("update", "demo", "--apply", self.second)
        for text in [
            "# upstream",
            "keep this",
            "fixture",
            "Preference A",
            "allow_implicit_invocation: false",
        ]:
            self.assertIn(text, self.yaml.read_text())
        self.assertIn("Up to date", self.cli("check"))
        self.config("--unset", DISPLAY)
        self.assertIn("Second", self.yaml.read_text())
        self.config("--set", DISPLAY, "Preference B", "--unset", POLICY)
        self.assertIn("allow_implicit_invocation: true", self.yaml.read_text())
        self.assertIn("Preference B", self.yaml.read_text())
        self.config("--clear")
        self.assertEqual(self.yaml.read_bytes(), UPSTREAM.encode())
        self.assertEqual(json.loads(self.prefs.read_text()), {})
        row = json.loads(self.registry.read_text())["demo"]
        self.assertEqual(row["tree"], row["hash"])
        self.assertNotIn("overrideBase", row)

    def test_manual_config_remove_and_reinstall(self):
        self.prefs.write_text(json.dumps({"demo": {"interface": {"brand_color": "#ABCDEF"}}}))
        self.assertIn("Overrides pending", self.cli("list"))
        self.config()
        self.config(
            "--set",
            "interface.default_prompt",
            "Use $demo",
            "--set",
            "interface.short_description",
            "Short description",
        )
        self.cli("remove", "demo", "--apply")
        self.assertIn("#ABCDEF", self.cli("overrides", "demo"))
        self.cli("install", "example/demo", ".", "--apply", self.first)
        for text in ["#ABCDEF", "Short description", "$demo"]:
            self.assertIn(text, self.yaml.read_text())
        self.config("--clear")
        self.assertFalse(self.yaml.parent.exists())
        self.config("--set", "interface.brand_color", "#ABCDEF")
        self.cli("update", "demo", "--apply", self.second)
        self.assertIn("#ABCDEF", self.yaml.read_text())
        self.config("--clear")
        self.assertEqual(self.yaml.read_text(), UPSTREAM)

    def test_ref_only_selects_initial_version(self):
        self.cli("remove", "demo", "--apply")
        self.git("tag", "v1", self.first)
        install = ("install", "example/demo", ".", "--ref", "v1")
        self.assertIn(self.first, self.cli(*install))
        self.cli(*install, "--apply", self.first)
        row = json.loads(self.registry.read_text())["demo"]
        self.assertEqual(row["commit"], self.first)
        self.assertNotIn("pinned", row)
        self.assertIn(self.second, self.cli("update", "demo"))
        self.cli("update", "demo", "--apply", self.second)
        self.assertEqual(self.yaml.read_text(), UPSTREAM)

    def test_legacy_pin_does_not_block_update(self):
        data = json.loads(self.registry.read_text())
        data["demo"]["pinned"] = True
        self.registry.write_text(json.dumps(data))
        self.assertNotIn("Pinned", self.cli("list"))
        self.assertIn("Available", self.cli("check"))
        self.cli("update", "demo", "--apply", self.second)
        self.assertNotIn("pinned", json.loads(self.registry.read_text())["demo"])

    def test_invalid_preferences_and_local_changes(self):
        for field, value in [
            (POLICY, "no"),
            ("policy.invalid", "true"),
            ("interface.brand_color", "bad"),
            (DISPLAY, ""),
        ]:
            self.config("--set", field, value, fail=True)
        self.assertFalse(self.yaml.exists())
        self.config("--set", POLICY, "false")
        state = self.registry.read_bytes(), self.prefs.read_bytes()
        self.yaml.write_text("local changes")
        self.config("--clear", fail=True)
        self.cli("remove", "demo", "--apply", fail=True)
        self.cli("update", "demo", "--apply", self.second, fail=True)
        self.assertEqual(self.yaml.read_text(), "local changes")
        self.assertEqual(state, (self.registry.read_bytes(), self.prefs.read_bytes()))

    def test_only_comments_and_existing_agents_directory(self):
        yaml = self.repo / "agents/openai.yaml"
        yaml.write_bytes(b"# upstream only\r\n")
        (self.repo / "agents/icon.txt").write_text("keep")
        self.git("add", ".")
        self.git("commit", "-qm", "comments")
        self.cli("update", "demo", "--apply", self.git("rev-parse", "HEAD"))
        self.config("--set", DISPLAY, "on")
        self.assertIn("# upstream only", self.yaml.read_text())
        self.config("--clear")
        self.assertEqual(self.yaml.read_bytes(), b"# upstream only\r\n")
        self.config("--set", DISPLAY, "on")
        yaml.unlink()
        self.git("commit", "-qam", "no yaml")
        self.cli("update", "demo", "--apply", self.git("rev-parse", "HEAD"))
        self.config("--clear")
        self.assertFalse(self.yaml.exists())
        self.assertEqual((self.yaml.parent / "icon.txt").read_text(), "keep")

    def test_registry_write_failure_restores_files_and_preferences(self):
        self.config("--set", DISPLAY, "Original")
        state = self.registry.read_bytes(), self.prefs.read_bytes(), self.yaml.read_bytes()
        code = """
import sys
sys.path.insert(0, str(sys.argv[1]))
import manage
real_write = manage.write_json
def fail(path, data):
    if path == manage.REGISTRY:
        raise OSError('test')
    real_write(path, data)
manage.write_json = fail
sys.argv = ['manage.py', *sys.argv[2:]]
try:
    manage.main()
except OSError as exc:
    assert str(exc) == 'test'
else:
    raise AssertionError('no failure')
"""
        for args in [
            ("override", "demo", "--set", DISPLAY, "Changed", "--apply"),
            ("scope", "demo", "library", "--apply"),
            ("update", "demo", "--apply", self.second),
            ("remove", "demo", "--apply"),
        ]:
            with self.subTest(command=args[0]):
                subprocess.run(
                    [sys.executable, "-B", "-c", code, self.script.parent, *args],
                    cwd=self.root,
                    env=self.env,
                    check=True,
                    capture_output=True,
                )
                self.assertEqual(
                    state,
                    (self.registry.read_bytes(), self.prefs.read_bytes(), self.yaml.read_bytes()),
                )
                self.assertIn("checks passed", self.cli("list"))

    def test_unsafe_yaml_and_damaged_override_base(self):
        self.config("--set", POLICY, "false")
        before = self.registry.read_bytes()
        for text in [
            "policy: [broken",
            "interface: 1",
            "a: &a {}\npolicy: *a",
            "policy: {}\npolicy: {}",
        ]:
            (self.repo / "agents/openai.yaml").write_text(text)
            self.git("commit", "-qam", "invalid")
            self.cli("update", "demo", "--apply", self.git("rev-parse", "HEAD"), fail=True)
            self.assertEqual(before, self.registry.read_bytes())
        self.cli("update", "demo", "--apply", self.second)
        self.config("--set", DISPLAY, "Local")
        data = json.loads(self.registry.read_text())
        data["demo"]["overrideBase"]["yaml"] = "invalid"
        self.registry.write_text(json.dumps(data))
        self.config("--clear", fail=True)
        self.assertIn("Local", self.yaml.read_text())


if __name__ == "__main__":
    unittest.main()
