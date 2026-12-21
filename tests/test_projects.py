"""Test isolated worktrees, symlinks, and MCP files offline."""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from test_overrides import DISPLAY, POLICY, UPSTREAM, SkillFixture

URL = "https://example.org/mcp"


class ProjectTests(SkillFixture):
    def setUp(self):
        super().setUp()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.project = self.base / "Web Project 🚀"
        self.project.mkdir()
        self.other = self.base / "other"
        self.other.mkdir()
        self.repo_git("init", "-q")
        self.exclude = self.project / ".git/info/exclude"
        self.link = self.project / ".agents/skills/demo"
        self.library = self.root / "library/demo"
        self.records = self.root / "projects.json"
        self.codex = self.project / ".codex/config.toml"
        self.ag = self.project / ".agents/mcp_config.json"

    def repo_git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.project, env=self.env, text=True)

    def move(self):
        self.cli("scope", "demo", "library", "--apply")

    def define(self, name="demo", url=URL):
        self.cli("mcp", "set", name, url, "--apply")

    def change(self, cmd="link", *args, fail=False):
        return self.cli(cmd, "demo", *args, "--project", self.project, "--apply", fail=fail)

    def test_library_install_update_override_remove(self):
        self.config("--set", POLICY, "false")
        self.cli("remove", "demo", "--apply")
        install = ("install", "example/demo", ".", "--library")
        preview = self.cli(*install)
        self.assertIn("library/demo", preview)
        self.assertIn("includes current overrides", preview)
        self.assertIn("demo", json.loads(self.prefs.read_text()))
        self.assertFalse(self.library.exists())
        self.cli(*install, "--apply", self.first)
        self.assertIn("Unlinked", self.cli("list"))
        self.assertIn("allow_implicit_invocation: false", (self.library / "agents/openai.yaml").read_text())
        self.assertFalse(self.skill.exists())
        self.cli("install", "example/demo", ".", "--apply", self.first, fail=True)
        self.change()
        yaml = self.link / "agents/openai.yaml"
        before = self.prefs.read_bytes(), self.registry.read_bytes(), yaml.read_bytes()
        preview = self.cli("ov", "demo", "--set", DISPLAY, "Shared")
        self.assertIn("All linked projects share", preview)
        self.assertEqual(before, (self.prefs.read_bytes(), self.registry.read_bytes(), yaml.read_bytes()))
        self.config("--set", DISPLAY, "Shared")
        self.assertIn("Shared", yaml.read_text())
        self.assertIn("Shared", self.cli("ovs", "demo"))
        self.assertIn("Shared", self.cli("overrides"))
        self.assertIn("Manual  Linked: 1  Overrides", self.cli("list"))
        check = self.cli("check")
        self.assertIn("Manual  Linked: 1  Overrides", check)
        self.assertIn("Available", check)
        self.cli("update", "demo", "--apply", self.second)
        self.assertIn("Shared", yaml.read_text())
        self.assertIn("keep this", yaml.read_text())
        self.assertIn("allow_implicit_invocation: false", yaml.read_text())
        self.config("--unset", DISPLAY)
        self.assertIn("Second", yaml.read_text())
        self.assertIn("Up to date", self.cli("update", "demo"))
        self.assertIn("Up to date", self.cli("check"))
        self.assertFalse(self.skill.exists())
        self.assertIn(str(self.project), self.cli("remove", "demo", "--apply", fail=True))
        self.change("unlink")
        self.cli("remove", "demo", "--apply")
        self.assertFalse(self.library.exists())
        self.assertFalse(json.loads(self.cli("overrides"))["demo"]["policy"]["allow_implicit_invocation"])
        self.cli(*install, "--apply", self.first)
        self.config("--clear")
        self.assertFalse((self.library / "agents").exists())

    def test_library_pending_settings_and_clear(self):
        self.cli("update", "demo", "--apply", self.second)
        self.move()
        yaml = self.library / "agents/openai.yaml"
        self.prefs.write_text('{"demo":{"interface":{"display_name":"Local"}}}')
        listing = self.cli("list")
        self.assertIn("Overrides pending", listing)
        self.assertIn("! Overrides pending", self.cli("chk"))
        self.assertEqual(listing.count("Overrides"), 1)
        self.assertIn("includes current overrides", self.cli("update", "demo"))
        self.assertEqual(yaml.read_text(), UPSTREAM)
        self.config()
        self.assertIn("Up to date", self.cli("update", "demo"))
        self.assertIn("Local", self.cli("override", "demo", "--clear"))
        self.assertIn("Local", yaml.read_text())
        self.config("--clear")
        self.assertEqual(yaml.read_text(), UPSTREAM)
        self.assertEqual(json.loads(self.prefs.read_text()), {})
        self.assertNotIn("overrideBase", json.loads(self.registry.read_text())["demo"])
        self.assertNotIn("Overrides pending", self.cli("list"))

    def test_scope_legacy_multi_project_and_git(self):
        self.config("--set", DISPLAY, "Local")
        original = json.loads(self.registry.read_text())
        original["demo"].pop("scope", None)
        self.registry.write_text(json.dumps(original))
        self.assertIn("Global", self.cli("list"))
        self.assertIn("Global → On-demand", self.cli("scope", "demo", "library"))
        self.assertIn("Local", self.yaml.read_text())
        self.assertIn("demo", json.loads(self.prefs.read_text()))
        self.assertTrue(self.skill.exists())
        self.move()
        self.assertFalse(self.skill.exists())
        self.assertIn("Local", (self.library / "agents/openai.yaml").read_text())
        self.assertIn("Local", self.cli("ovs", "demo"))
        sub = self.project / "sub"
        sub.mkdir()
        self.cli("link", "demo", cwd=sub)
        self.assertFalse(self.records.exists())
        self.assertFalse(self.link.parent.exists())
        initial = self.exclude.read_bytes()
        self.cli("link", "demo", "--apply", cwd=sub)
        self.assertTrue(self.link.is_symlink())
        self.assertEqual(self.link.resolve(), self.library)
        self.assertEqual(initial, self.exclude.read_bytes())
        self.assertFalse((self.project / ".gitignore").exists())
        self.assertIn("No changes needed", self.change())
        self.cli("link", "demo", "--apply", cwd=self.other)
        self.assertIn("Linked: 2", self.cli("list"))
        self.config("--set", DISPLAY, "Shared")
        for root in [self.project, self.other]:
            self.assertIn("Shared", (root / ".agents/skills/demo/agents/openai.yaml").read_text())
        self.config("--set", DISPLAY, "Local")
        self.assertIn(str(self.other), self.cli("links", "demo"))
        self.cli("scope", "demo", "global", "--apply", fail=True)
        self.change("unlink")
        self.assertEqual(initial, self.exclude.read_bytes())
        self.assertTrue((self.other / ".agents/skills/demo").is_symlink())
        self.cli("unlink", "demo", "--apply", cwd=self.other)
        self.cli("scope", "demo", "global", "--apply")
        row = json.loads(self.registry.read_text())["demo"]
        self.assertEqual(row.pop("scope"), "global")
        self.assertEqual(row, original["demo"])
        self.assertIn("Local", self.yaml.read_text())
        self.config("--set", DISPLAY, "New")
        self.assertIn("New", self.yaml.read_text())

    def test_manual_and_broken_links(self):
        self.move()
        self.link.mkdir(parents=True)
        (self.link / "SKILL.md").write_text("own")
        self.assertIn("Project-owned", self.cli("list", "--project", self.project))
        self.change(fail=True)
        self.link.rename(self.link.with_name("own"))
        self.link.symlink_to(self.library)
        self.assertIn("Unregistered link", self.cli("links", "--project", self.project))
        self.change(fail=True)
        self.change("unlink", fail=True)
        self.link.unlink()
        self.change()
        self.link.unlink()
        self.assertIn("Missing link", self.cli("links"))
        self.change()
        self.link.unlink()
        self.link.symlink_to(self.other)
        self.assertIn("Target mismatch", self.cli("links"))
        self.change("unlink", fail=True)
        self.assertEqual(self.link.resolve(), self.other)
        self.link.unlink()
        self.change("unlink")
        self.assertNotIn("oh-my-skills", self.exclude.read_text())
        self.change()
        shutil.rmtree(self.project)
        self.assertIn("Invalid project path", self.cli("links"))
        self.change("unlink", "--forget")
        self.assertIn("Unlinked", self.cli("links"))

    def test_bad_paths_and_tracked_link(self):
        self.move()
        (self.project / ".agents").symlink_to(self.other)
        self.change(fail=True)
        self.assertFalse((self.other / "skills").exists())
        (self.project / ".agents").unlink()
        self.link.parent.mkdir(parents=True)
        self.link.symlink_to(self.other)
        self.repo_git("add", "-f", ".agents/skills/demo")
        self.link.unlink()
        self.change(fail=True)
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(self.records.exists())

    def test_mcp_link_unlink_preserves_skill_and_project_scope(self):
        self.move()
        self.define()
        self.change()
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        link = ("mcp", "link", "demo", "--project", self.project)
        unlink = ("mcp", "unlink", "demo", "--project", self.project)
        inode = self.link.lstat().st_ino
        paths = [
            self.exclude, self.records, self.root / "mcp.json", self.registry,
            self.other / ".codex/config.toml", self.other / ".agents/mcp_config.json",
        ]
        before = {p: p.read_bytes() for p in paths}
        self.assertIn("Preview only", self.cli(*link))
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())
        self.assertEqual(before, {p: p.read_bytes() for p in paths})
        self.cli(*link, "--apply")
        self.assertEqual(self.link.lstat().st_ino, inode)
        self.assertIn("Enabled projects: 2", self.cli("mcp", "list"))
        self.assertIn("No changes needed", self.cli(*link, "--apply"))
        self.assertEqual(self.exclude.read_bytes(), before[self.exclude])
        self.assertFalse((self.project / ".gitignore").exists())
        enabled = {p: p.read_bytes() for p in [*paths, self.codex, self.ag]}
        self.assertIn("Preview only", self.cli(*unlink))
        self.assertEqual(enabled, {p: p.read_bytes() for p in enabled})
        self.fail_registry_write("mcp", "unlink", "demo")
        self.assertEqual(enabled, {p: p.read_bytes() for p in enabled})
        self.cli(*unlink, "--apply")
        self.assertEqual(before, {p: p.read_bytes() for p in paths})
        self.assertIn("No changes needed", self.cli(*unlink, "--apply"))
        self.assertIn("Enabled projects: 1", self.cli("mcp", "list"))
        self.assertNotIn(str(self.project), self.cli("mcp", "list"))
        self.assertIn("No changes needed", self.cli("mcp", "sync", "--apply"))
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())
        self.assertEqual(self.link.lstat().st_ino, inode)
        self.assertEqual(self.link.resolve(), self.library)
        self.cli("mcp", "link", "demo", "--apply", cwd=self.link.parent)
        self.assertEqual(enabled, {p: p.read_bytes() for p in enabled})

    def test_mcp_link_requires_existing_skill_and_definition(self):
        self.move()
        link = ("mcp", "link", "demo", "--apply")
        self.cli(*link, cwd=self.project, fail=True)
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(self.records.exists())
        self.change()
        self.assertIn("Undefined MCP server", self.cli(*link, cwd=self.project, fail=True))
        self.define()
        self.cli("mcp", "link", "demo", "other", "--apply", cwd=self.project, fail=True)
        self.link.unlink()
        self.cli(*link, cwd=self.project, fail=True)
        self.assertFalse(self.link.is_symlink())
        self.link.symlink_to(self.other)
        self.cli(*link, cwd=self.project, fail=True)
        self.assertEqual(self.link.resolve(), self.other)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())

    def test_mcp_link_conflict_and_rollback_keep_skill(self):
        self.move()
        self.define()
        self.change()
        before = self.records.read_bytes()
        rules = self.exclude.read_bytes()
        self.ag.write_text(json.dumps({"mcpServers": {"demo": {"url": URL + "/other"}}}))
        conflict = self.ag.read_bytes()
        self.cli("mcp", "link", "demo", "--apply", cwd=self.project, fail=True)
        self.assertEqual(self.ag.read_bytes(), conflict)
        self.assertFalse(self.codex.exists())
        self.ag.unlink()
        self.fail_registry_write("mcp", "link", "demo")
        self.assertEqual(self.records.read_bytes(), before)
        self.assertEqual(self.exclude.read_bytes(), rules)
        self.assertEqual(self.link.resolve(), self.library)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())

    def test_mcp_unlink_preserves_external_and_modified_entries(self):
        self.move()
        self.define()
        self.change()
        self.ag.write_text(json.dumps({"mcpServers": {"demo": {"url": URL}}}))
        before = self.records.read_bytes()
        self.cli("mcp", "link", "demo", "--apply", cwd=self.project)
        self.codex.write_text(self.codex.read_text() + "enabled = false\n")
        self.cli("mcp", "remove", "demo", "--apply")
        files = [self.codex, self.ag]
        expected = [p.read_bytes() for p in files]
        output = self.cli("mcp", "unlink", "demo", "--apply", cwd=self.project)
        self.assertEqual(output.count("Keep preconfigured or modified"), 2)
        self.assertEqual(expected, [p.read_bytes() for p in files])
        self.assertEqual(self.records.read_bytes(), before)
        self.assertNotIn("oh-my-skills", self.exclude.read_text())
        self.assertNotIn("/.codex/config.toml", self.exclude.read_text())
        self.assertEqual(self.link.resolve(), self.library)

    def test_mcp_list_groups_projects_and_ignores_skill_only_links(self):
        self.assertIn("No MCP servers defined", self.cli("mcp", "list"))
        self.move()
        self.define()
        self.define("unused", URL + "/unused")
        self.change("link", "--mcp")
        self.cli("link", "demo", "--apply", cwd=self.other)
        listing = self.cli("mcp", "list")
        self.assertIn(f"demo\t{URL}\tEnabled projects: 1", listing)
        self.assertIn(f"unused\t{URL}/unused\tEnabled projects: 0", listing)
        self.assertIn(str(self.project), listing)
        self.assertNotIn(str(self.other), listing)
        self.assertIn("Codex OK · Antigravity OK", listing)
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        listing = self.cli("mcp", "list")
        self.assertIn("Enabled projects: 2", listing)
        self.assertEqual(listing.count(str(self.project)), 1)
        self.assertEqual(listing.count(str(self.other)), 1)

    def test_mcp_list_reports_invalid_and_orphaned_configs_without_writing(self):
        self.move()
        self.define()
        self.change("link", "--mcp")
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        self.codex.write_text("[invalid")
        self.ag.unlink()
        shutil.rmtree(self.other)
        paths = [self.codex, self.records, self.exclude, self.root / "mcp.json"]
        before = [p.read_bytes() for p in paths]
        listing = self.cli("mcp", "list")
        self.assertIn("Enabled projects: 0", listing)
        self.assertIn("Codex Invalid configuration · Antigravity Missing", listing)
        self.assertIn(str(self.other), listing)
        self.assertIn("Invalid project path", listing)
        self.assertFalse(self.ag.exists())
        self.assertEqual(before, [p.read_bytes() for p in paths])
        self.cli("mcp", "remove", "demo", "--apply")
        listing = self.cli("mcp", "list")
        self.assertIn("demo\tMissing definition", listing)
        self.assertIn(str(self.project), listing)

    def test_mcp_preview_sync_and_delete(self):
        self.move()
        before = self.exclude.read_bytes()
        self.cli("mcp", "set", "demo", URL)
        self.assertFalse((self.root / "mcp.json").exists())
        self.change("link", "--mcp", fail=True)
        self.define()
        self.assertIn(URL, self.cli("mcp", "list"))
        self.cli("link", "demo", "--mcp", cwd=self.project)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())
        self.change("link", "--mcp")
        self.assertEqual(self.exclude.read_bytes(), before)
        self.assertFalse((self.project / ".gitignore").exists())
        self.assertIn("[mcp_servers.demo]", self.codex.read_text())
        self.assertEqual(json.loads(self.ag.read_text())["mcpServers"]["demo"], {"serverUrl": URL})
        self.assertIn("No changes needed", self.change("link", "--mcp"))
        self.assertIn("codex MCP OK", self.cli("links"))
        self.define(url=URL + "/new")
        self.assertIn("URL or status mismatch", self.cli("links"))
        self.change("link", "--mcp")
        self.assertIn(URL + "/new", self.codex.read_text())
        self.assertIn(URL + "/new", self.ag.read_text())
        self.cli("mcp", "remove", "demo", "--apply")
        self.assertIn("Missing definition", self.cli("links"))
        self.change("unlink")
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())
        self.assertEqual(json.loads(self.records.read_text()), {})
        self.assertEqual(self.exclude.read_bytes(), before)

    def test_mcp_sync_leaves_git_exclude_untouched_and_respects_project_scope(self):
        self.move()
        self.define()
        self.change()
        initial = self.exclude.read_bytes() + b"# user\n/.agents/mcp_config.json\n"
        self.exclude.write_bytes(initial)
        self.change("link", "--mcp")
        self.assertEqual(self.exclude.read_bytes(), initial)
        self.cli("link", "demo", "--apply", cwd=self.other)
        before = [p.read_bytes() for p in (self.codex, self.ag, self.records)]
        sync = ("mcp", "sync", "demo", "--project", self.project)
        self.assertIn("No changes needed", self.cli(*sync))
        self.assertEqual(self.exclude.read_bytes(), initial)
        self.cli(*sync, "--apply")
        self.assertEqual(self.exclude.read_bytes(), initial)
        self.assertFalse((self.project / ".gitignore").exists())
        self.assertEqual(before, [p.read_bytes() for p in (self.codex, self.ag, self.records)])
        self.assertIn("No changes needed", self.cli("mcp", "sync", "--apply"))
        self.assertFalse((self.other / ".codex/config.toml").exists())
        self.assertFalse((self.other / ".agents/mcp_config.json").exists())
        self.change("unlink")
        self.assertEqual(self.exclude.read_bytes(), initial)

    def test_mcp_sync_all_or_nothing_and_filters(self):
        self.move()
        self.define()
        self.change("link", "--mcp")
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        other = self.other / ".codex/config.toml"
        original = other.read_bytes()
        self.define(url=URL + "/v2")
        self.cli("mcp", "sync", "--project", self.other, "--apply")
        self.assertNotIn("/v2", self.codex.read_text())
        self.assertIn("/v2", other.read_text())
        self.define(url=URL + "/v3")
        current = other.read_bytes()
        other.write_bytes(current + b"enabled = false\n")
        records = self.records.read_bytes()
        self.cli("mcp", "sync", "--apply", fail=True)
        self.assertEqual(self.records.read_bytes(), records)
        self.assertEqual(self.codex.read_bytes(), original)
        self.assertIn("false", other.read_text())
        other.write_bytes(current)
        self.ag.unlink()
        self.cli("mcp", "sync", "demo", "--apply")
        for path in self.codex, self.ag, other, self.other / ".agents/mcp_config.json":
            self.assertIn("/v3", path.read_text())
        self.assertIn("No changes needed", self.cli("mcp", "sync"))
        self.link.unlink()
        self.cli("mcp", "sync", "--apply", fail=True)
        self.assertFalse(self.link.is_symlink())

    def test_mcp_preserves_preexisting_and_customized_files_without_touching_exclude(self):
        self.move()
        self.define()
        before = self.exclude.read_bytes()
        self.ag.parent.mkdir()
        self.ag.write_text("{}")
        self.change("link", "--mcp")
        self.assertEqual(self.exclude.read_bytes(), before)
        self.codex.write_bytes(b"# project settings\nmodel = 'custom'\n" + self.codex.read_bytes())
        self.cli("mcp", "sync", "--apply")
        self.assertEqual(self.exclude.read_bytes(), before)
        self.change("unlink")
        self.assertIn("custom", self.codex.read_text())
        self.assertTrue(self.ag.exists())
        self.assertEqual(self.exclude.read_bytes(), before)

    def test_mcp_sync_tracked_file_and_external_service(self):
        self.move()
        self.define()
        self.ag.parent.mkdir()
        self.ag.write_text(json.dumps({"mcpServers": {"demo": {"serverUrl": URL}}}))
        self.change("link", "--mcp")
        self.repo_git("add", "-f", ".codex/config.toml")
        self.assertIn("Git tracks", self.cli("mcp", "sync", "--apply"))
        self.assertNotIn("/.codex/config.toml", self.exclude.read_text())
        self.assertIn(".codex/config.toml", self.repo_git("ls-files"))
        self.ag.unlink()
        self.define(url=URL + "/new")
        self.cli("mcp", "sync", "--apply", fail=True)
        self.assertFalse(self.ag.exists())
        self.assertNotIn("/new", self.codex.read_text())
        self.cli("mcp", "remove", "demo", "--apply")
        self.assertIn("Undefined MCP server", self.cli("mcp", "sync", "--apply", fail=True))

    def test_mcp_sync_worktree_leaves_git_exclude_untouched(self):
        self.move()
        self.define()
        self.repo_git("commit", "--allow-empty", "-qm", "initial")
        self.repo_git("worktree", "add", "-q", "--detach", str(self.other))
        initial = self.exclude.read_bytes()
        self.change("link", "--mcp")
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        self.define(url=URL + "/wt")
        self.cli("mcp", "sync", "--apply")
        self.assertIn("/wt", self.codex.read_text())
        self.assertIn("/wt", (self.other / ".codex/config.toml").read_text())
        self.assertEqual(initial, self.exclude.read_bytes())
        self.change("unlink")
        self.assertTrue((self.other / ".codex/config.toml").exists())
        self.assertEqual(initial, self.exclude.read_bytes())
        self.cli("unlink", "demo", "--apply", cwd=self.other)
        self.assertFalse((self.other / ".codex/config.toml").exists())
        self.assertEqual(initial, self.exclude.read_bytes())

    def test_mcp_preserves_existing_settings(self):
        self.move()
        self.define()
        self.codex.parent.mkdir()
        self.codex.write_text(
            '# keep\n[other]\na = 1 # same\n[mcp_servers.local]\ncommand = "cli"\n'
        )
        self.ag.parent.mkdir()
        settings = {
            "mcpServers": {"demo": {"url": URL, "headers": {"X": "DO_NOT_COPY_TEST_HEADER"}}},
            "test": 1,
        }
        self.ag.write_text(json.dumps(settings))
        self.repo_git("add", ".codex/config.toml")
        self.assertIn("Git tracks", self.change("link", "--mcp"))
        self.assertNotIn("config.toml", self.exclude.read_text())
        self.assertNotIn("mcp_config.json", self.exclude.read_text())
        self.assertNotIn("DO_NOT_COPY_TEST_HEADER", self.records.read_text())
        self.assertIn("Preconfigured", self.cli("links"))
        listing = self.cli("mcp", "list")
        self.assertIn("Codex OK · Antigravity Preconfigured", listing)
        self.assertNotIn("DO_NOT_COPY_TEST_HEADER", listing)
        original = self.codex.read_bytes()
        self.codex.unlink()
        listing = self.cli("mcp", "list")
        self.assertIn("Enabled projects: 1", listing)
        self.assertIn("Codex Missing · Antigravity Preconfigured", listing)
        self.codex.write_bytes(original)
        self.change("unlink")
        self.assertIn("# keep", self.codex.read_text())
        self.assertIn("a = 1 # same", self.codex.read_text())
        self.assertIn('command = "cli"', self.codex.read_text())
        self.assertNotIn("demo", self.codex.read_text())
        self.assertEqual(self.ag.read_text(), json.dumps(settings))

    def test_mcp_conflict_and_modified_entries(self):
        self.move()
        self.define()
        self.ag.parent.mkdir()
        for raw in [
            '{"mcpServers":{"demo":{"serverUrl":"https://elsewhere"}}}',
            '{"mcpServers":{},"mcpServers":{}}',
            "{invalid",
        ]:
            self.ag.write_text(raw)
            self.change("link", "--mcp", fail=True)
            self.assertEqual(self.ag.read_text(), raw)
            self.assertFalse(self.codex.exists())
            self.assertFalse(self.link.is_symlink())
        self.ag.unlink()
        self.ag.symlink_to(self.prefs)
        self.change("link", "--mcp", fail=True)
        self.ag.unlink()
        self.change("link", "--mcp")
        self.codex.write_text(self.codex.read_text() + "enabled = false\n")
        self.assertIn("Modified", self.cli("links"))
        self.change("link", "--mcp", fail=True)
        self.change("unlink")
        self.assertIn("enabled = false", self.codex.read_text())
        self.assertFalse(self.ag.exists())

    def test_invalid_urls(self):
        for address in [
            "https://a:b@test",
            "https://example.org?token=x",
            "ftp://a",
            "http://public",
        ]:
            self.cli("mcp", "set", "demo", address, "--apply", fail=True)
        self.assertFalse((self.root / "mcp.json").exists())

    def fail_registry_write(self, *args):
        code = """
import sys
sys.path.insert(0,sys.argv[1])
import manage, project_files
real = project_files.write_bytes
def fail(path, *args):
    if path.name == 'projects.json':
        raise OSError('expected')
    real(path, *args)
project_files.write_bytes = fail
sys.argv = ['manage.py', *sys.argv[2:], '--apply']
try:
    manage.main()
except OSError as exc:
    assert str(exc) == 'expected'
else:
    raise AssertionError('no failure')
"""
        subprocess.run(
            [sys.executable, "-B", "-c", code, self.script.parent, *args],
            cwd=self.project,
            env=self.env,
            check=True,
            capture_output=True,
        )

    def desktop_project(self):
        desktop = self.home / ".gemini/config/projects/desktop.json"
        desktop.parent.mkdir(parents=True)
        desktop.write_text(json.dumps({
            "id": "desktop",
            "projectResources": {"resources": [{"gitFolder": {"folderUri": self.project.as_uri()}}]},
        }))
        return desktop

    def test_final_write_failure_reverts_project(self):
        self.move()
        self.define()
        desktop = self.desktop_project()
        original = desktop.read_bytes()
        before = self.exclude.read_bytes()
        self.fail_registry_write("link", "demo", "--mcp")
        self.assertEqual(desktop.read_bytes(), original)
        self.assertFalse(self.codex.parent.exists())
        self.assertFalse(self.ag.parent.exists())
        self.assertFalse(self.records.exists())
        self.assertEqual(self.exclude.read_bytes(), before)

    def test_mcp_sync_write_failure_reverts_all_projects(self):
        self.move()
        self.define()
        initial = self.exclude.read_bytes()
        self.change("link", "--mcp")
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.other)
        self.exclude.write_bytes(initial)
        self.define(url=URL + "/new")
        files = [
            self.records, self.exclude, self.codex, self.ag,
            self.other / ".codex/config.toml", self.other / ".agents/mcp_config.json",
        ]
        before = {p: p.read_bytes() for p in files}
        self.fail_registry_write("mcp", "sync")
        self.assertEqual(before, {p: p.read_bytes() for p in files})

    def test_batch_link_and_shared_config(self):
        self.move()
        desktop = self.desktop_project()
        original = json.loads(desktop.read_bytes())
        self.define()
        self.define("extra")
        before = self.exclude.read_bytes()
        self.add_extra()
        self.change("link", "missing", "--mcp", fail=True)
        self.assertFalse(self.link.exists())
        self.change("link", "extra", "--mcp")
        manifest = self.project / ".agents/skills.json"
        linked = desktop.read_bytes()
        self.assertEqual(json.loads(manifest.read_bytes())["entries"][0]["include_only"], ["demo", "extra"])
        self.assertEqual(len(json.loads(linked)["projectResources"]["resources"]), 2)
        self.assertIn("extra", self.codex.read_text())
        self.define(url=URL + "/demo")
        self.define("extra", URL + "/extra")
        self.cli("mcp", "sync", "demo", "--apply")
        self.assertIn("/demo", self.codex.read_text())
        self.assertNotIn("/extra", self.codex.read_text())
        self.cli("mcp", "unlink", "demo", "--apply", cwd=self.project)
        self.assertTrue(self.link.is_symlink())
        self.assertEqual(self.exclude.read_bytes(), before)
        self.assertNotIn("demo", self.codex.read_text())
        self.assertIn("extra", self.ag.read_text())
        self.cli("mcp", "unlink", "demo", "extra", "--apply", cwd=self.project)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.ag.exists())
        self.cli("mcp", "link", "demo", "extra", "--apply", cwd=self.project)
        self.change("unlink")
        self.assertEqual(self.exclude.read_bytes(), before)
        self.assertNotIn("demo", self.codex.read_text())
        self.assertIn("extra", self.codex.read_text())
        self.assertIn("extra", self.ag.read_text())
        self.assertEqual(desktop.read_bytes(), linked)
        self.assertEqual(json.loads(manifest.read_bytes())["entries"][0]["include_only"], ["extra"])
        self.cli("unlink", "extra", "--apply", cwd=self.project)
        self.assertEqual(json.loads(desktop.read_bytes()), original)
        self.assertFalse(manifest.exists())
        self.assertEqual(self.exclude.read_bytes(), before)
        self.assertFalse(self.ag.exists())
        self.assertFalse(self.codex.exists())

    def test_user_toml_comment_blocks_removal(self):
        self.move()
        self.define()
        self.change("link", "--mcp")
        original = self.codex.read_text() + "# Keep my comment\n[other]\na=3\n"
        self.codex.write_text(original)
        self.change("unlink")
        self.assertEqual(self.codex.read_text(), original)

    def test_worktree_links_are_independent_without_git_exclude(self):
        self.move()
        self.repo_git("commit", "--allow-empty", "-qm", "initial")
        self.repo_git("worktree", "add", "-q", "--detach", str(self.other))
        before = self.exclude.read_bytes()
        self.change()
        self.cli("link", "demo", "--apply", cwd=self.other)
        self.assertEqual(self.exclude.read_bytes(), before)
        self.change("unlink")
        self.assertTrue((self.other / ".agents/skills/demo").is_symlink())
        self.assertEqual(self.exclude.read_bytes(), before)
        self.cli("unlink", "demo", "--apply", cwd=self.other)
        self.assertEqual(self.exclude.read_bytes(), before)

    def test_repair_of_unselected_link_respects_git_tracking(self):
        self.move()
        self.add_extra()
        desktop = self.desktop_project()
        self.change()
        self.repo_git("add", "-f", ".agents/skills/demo")
        self.link.unlink()
        paths = [self.records, desktop, self.project / ".agents/skills.json"]
        before = [p.read_bytes() for p in paths]
        output = self.cli("link", "extra", "--apply", cwd=self.project, fail=True)
        self.assertIn("Git tracks", output)
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(self.link.with_name("extra").is_symlink())
        self.assertEqual(before, [p.read_bytes() for p in paths])

    def test_tracked_manifest_is_protected(self):
        self.move()
        desktop = self.desktop_project()
        before = desktop.read_bytes()
        manifest = self.project / ".agents/skills.json"
        manifest.parent.mkdir()
        manifest.write_text("{}")
        self.repo_git("add", "-f", ".agents/skills.json")
        self.assertIn("Git tracks", self.change(fail=True))
        self.assertEqual(manifest.read_text(), "{}")
        self.assertFalse(self.link.is_symlink())
        self.assertEqual(desktop.read_bytes(), before)
