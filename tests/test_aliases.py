"""Verify aliases share arguments, previews, and behavior with full commands."""

import tempfile
from pathlib import Path

from test_overrides import DISPLAY, SkillFixture


class AliasTests(SkillFixture):
    def test_install_update_and_remove(self):
        self.assertEqual(self.cli("ls"), self.cli("list"))
        self.assertEqual(self.cli("chk"), self.cli("check"))
        before = self.registry.read_bytes()
        self.assertIn("Pending: 1", self.cli("up", "--all"))
        self.assertIn("Would uninstall", self.cli("rm", "demo"))
        self.assertEqual(self.registry.read_bytes(), before)
        self.cli("up", "demo", "--apply", self.second)
        self.assertTrue(self.yaml.is_file())
        self.cli("rm", "demo", "--apply")
        self.assertFalse(self.skill.exists())
        self.cli("i", "example/demo", ".", "--apply", self.first)
        self.assertTrue(self.skill.is_dir())

    def test_project_and_mcp_aliases(self):
        self.cli("ov", "demo", "--set", DISPLAY, "Local", "--apply")
        self.assertIn("Local", self.cli("ovs", "demo"))
        self.cli("sc", "demo", "library", "--apply")
        self.cli("mcp", "set", "demo", "https://example.org/mcp", "--apply")
        with tempfile.TemporaryDirectory() as temp:
            project = Path(temp).resolve()
            args = ("demo", "--project", project, "--apply")
            self.cli("ln", *args)
            self.assertIn(str(project), self.cli("lns"))
            self.cli("mcp", "ln", *args)
            self.assertEqual(self.cli("mcp", "ls"), self.cli("mcp", "list"))
            self.assertIn(str(project), self.cli("mcp", "ls"))
            self.cli("mcp", "unln", *args)
            self.assertNotIn(str(project), self.cli("mcp", "ls"))
            self.cli("unln", *args)
            self.assertNotIn(str(project), self.cli("lns"))
        self.cli("mcp", "rm", "demo", "--apply")
        self.assertNotIn("example.org", self.cli("mcp", "ls"))
