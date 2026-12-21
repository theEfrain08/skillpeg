"""Test isolated Antigravity desktop project settings."""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from test_overrides import SkillFixture


class WorkspaceTests(SkillFixture):
    def setUp(self):
        super().setUp()
        self.cli("scope", "demo", "library", "--apply")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.project = self.base / "Web Project 🚀 #1"
        self.project.mkdir()
        self.other = self.base / "other"
        self.other.mkdir()
        self.configs = self.home / ".gemini/config/projects"
        self.configs.mkdir(parents=True)
        self.file = self.configs / "example.json"
        self.records = self.root / "projects.json"
        self.library = {"folderUri": (self.root / "library").as_uri()}
        self.git = {"gitFolder": {"folderUri": self.project.as_uri()}}
        self.link = self.project / ".agents/skills/demo"
        self.manifest = self.project / ".agents/skills.json"

    def create(self, *resources, file=None):
        file = file or self.file
        data = {
            "id": file.stem,
            "name": "Web Project 🚀",
            "projectResources": {"resources": list(resources)},
            "environments": {"environments": [{"resources": {"resources": [self.git]}}]},
            "permissionGrants": {"v2Migrated": True},
            "settings": {"unrelated": True},
        }
        file.write_text(json.dumps(data, ensure_ascii=False, indent=2))
        return data

    def edit(self, action="link", project=None, apply=True):
        return self.cli(action, "demo", "--project", project or self.project,
                        *(["--apply"] if apply else []))

    def status(self):
        return self.cli("links", "demo", "--project", self.project)

    def test_roundtrip_repair_and_preview(self):
        original = self.create(self.git)
        before = self.file.read_bytes()
        self.file.chmod(0o640)
        self.assertIn("Add workspace folder", self.edit(apply=False))
        self.assertFalse(self.link.exists())
        self.assertFalse(self.records.exists())
        self.assertEqual(self.file.read_bytes(), before)
        self.edit()
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o640)
        original["projectResources"]["resources"].append(self.library)
        self.assertEqual(json.loads(self.file.read_bytes()), original)
        self.assertIn("managed", self.status())
        self.assertIn("managed", self.cli("list", "--project", self.project))
        self.assertIn("No changes needed", self.edit())
        self.file.write_bytes(before)
        self.assertIn("Library not added", self.status())
        self.edit()
        self.assertIn("Remove managed workspace folder", self.edit("unlink", apply=False))
        self.assertTrue(self.link.is_symlink())
        self.assertEqual(json.loads(self.file.read_bytes()), original)
        self.edit("unlink")
        self.assertEqual(self.file.read_bytes(), before)
        self.assertTrue((self.root / "library/demo/SKILL.md").is_file())

    def test_existing_folder_is_never_claimed(self):
        for library in (self.library, {"folderUri": self.library["folderUri"] + "/"},
                        {"gitFolder": self.library}):
            self.create({"folderUri": self.project.as_uri() + "/"}, library)
            before = self.file.read_bytes()
            self.edit()
            self.assertIn("preconfigured", self.status())
            self.edit("unlink")
            self.assertEqual(self.file.read_bytes(), before)

    def test_no_match_does_not_follow_environments_or_display_names(self):
        self.create({"folderUri": self.other.as_uri()}, {"folderUri": "file://remote/data"})
        before = self.file.read_bytes()
        for apply in (False, True):
            output = self.edit(apply=apply)
            self.assertIn("No matching project", output)
            self.assertIn("Create a project in the Antigravity app", output)
            self.assertIn("rerun oms link", output)
        manifest = self.project / ".agents/skills.json"
        self.assertFalse(manifest.exists())
        self.assertTrue(self.link.is_symlink())
        self.assertEqual(self.file.read_bytes(), before)
        self.create(self.git)
        self.edit()
        self.assertIn("managed", self.status())
        self.assertEqual(json.loads(manifest.read_bytes())["entries"][0]["include_only"], ["demo"])
        self.assertEqual(self.link.resolve(), self.root / "library/demo")

    def test_ambiguous_and_invalid_projects(self):
        other = self.configs / "duplicate.json"
        self.create(self.git)
        self.create(self.git, file=other)
        before = self.file.read_bytes(), other.read_bytes()
        self.assertIn("Multiple matching projects:", self.edit())
        self.assertIn("Multiple matching projects:", self.status())
        self.assertEqual((self.file.read_bytes(), other.read_bytes()), before)
        other.write_text("{")
        self.assertIn("Cannot verify", self.edit())
        other.unlink()
        other.symlink_to(self.file)
        self.assertIn("Cannot verify", self.edit())
        self.assertEqual(self.file.read_bytes(), before[0])
        self.assertTrue(self.link.is_symlink())

    def test_changed_entry_and_replaced_project_survive_cleanup(self):
        self.create(self.git)
        self.edit()
        self.create(self.git, dict(self.library, userField="keep"))
        changed = self.file.read_bytes()
        self.edit("unlink")
        self.assertEqual(self.file.read_bytes(), changed)
        self.create(self.git)
        self.edit()
        self.file.unlink()
        other = self.configs / "replacement.json"
        self.create(self.git, self.library, file=other)
        before = other.read_bytes()
        self.edit("unlink")
        self.assertEqual(other.read_bytes(), before)

    def test_two_roots_in_one_workspace(self):
        self.create(self.git, {"folderUri": self.other.as_uri()})
        before = self.file.read_bytes()
        self.edit()
        self.edit(project=self.other)
        self.edit("unlink")
        self.assertIn(self.library, json.loads(self.file.read_bytes())["projectResources"]["resources"])
        self.edit("unlink", self.other)
        self.assertEqual(self.file.read_bytes(), before)

    def test_forget_only_changes_registry(self):
        self.create(self.git)
        self.edit()
        before = self.file.read_bytes()
        shutil.rmtree(self.project)
        self.cli("unlink", "demo", "--project", self.project, "--forget", "--apply")
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(json.loads(self.records.read_bytes()), {"antigravityWorkspaces": ["example"]})
        self.assertIn("Verify managed folder", self.cli("links"))

    def test_partial_forget_prunes_manifest_and_mcp_without_losing_shared_workspace(self):
        self.create(self.git, {"folderUri": self.other.as_uri()})
        original = self.file.read_bytes()
        self.add_extra()
        self.cli("mcp", "set", "demo", "https://example.org/mcp", "--apply")
        self.cli("link", "demo", "--mcp", "--apply", cwd=self.project)
        self.cli("link", "extra", "--apply", cwd=self.project)
        self.edit(project=self.other)
        previous = self.file.read_bytes()
        # Simulate a legacy record that assigns folder ownership to the first project.
        registry = json.loads(self.records.read_bytes())
        registry[str(self.project)]["antigravityLibrary"] = registry.pop("antigravityWorkspaces")[0]
        self.records.write_text(json.dumps(registry))
        shutil.rmtree(self.project)
        self.cli("unlink", "demo", "--project", self.project, "--forget", "--apply")
        saved = json.loads(self.records.read_bytes())
        self.assertEqual(saved["antigravityWorkspaces"], ["example"])
        entry = saved[str(self.project)]
        self.assertNotIn("created", entry)
        self.assertNotIn("antigravityLibrary", entry)
        self.assertEqual(entry["antigravityManifest"]["added"], ["extra"])
        self.assertEqual(entry["skills"], {"extra": {}})
        self.assertIn("Invalid project path", self.cli("list"))
        self.assertIn("managed", self.cli("links", "demo", "--project", self.other))
        self.cli("unlink", "extra", "--project", self.project, "--forget", "--apply")
        self.assertEqual(self.file.read_bytes(), previous)
        self.edit("unlink", self.other)
        self.assertEqual(self.file.read_bytes(), original)
        self.assertEqual(json.loads(self.records.read_bytes()), {})

    def test_unreadable_catalog_retains_cleanup_until_relink(self):
        self.create(self.git)
        original = self.file.read_bytes()
        self.edit()
        before = self.file.read_bytes()
        broken = self.configs / "broken.json"
        broken.write_text("{")
        self.assertIn("pending review", self.edit("unlink"))
        self.assertEqual(self.file.read_bytes(), before)
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(self.manifest.exists())
        self.assertIn("example", self.cli("links"))
        broken.unlink()
        self.edit()
        self.assertIn("managed", self.status())
        self.edit("unlink")
        self.assertEqual(self.file.read_bytes(), original)

    def test_reconcile_all_links_and_report_individual_manifest_drift(self):
        self.create(self.git)
        self.add_extra()
        self.edit()
        self.link.unlink()
        self.cli("link", "extra", cwd=self.project)
        self.assertFalse(self.link.is_symlink())
        self.cli("link", "extra", "--apply", cwd=self.project)
        self.assertTrue(self.link.samefile(self.root / "library/demo"))
        data = json.loads(self.manifest.read_bytes())
        data["entries"][0]["include_only"] = ["extra"]
        self.manifest.write_text(json.dumps(data))
        self.assertIn("Missing from manifest", self.status())
        self.assertNotIn("Missing from manifest", self.cli("links", "extra"))
        self.assertEqual(self.cli("list").count("Client sync issues: 1"), 1)
        self.cli("link", "extra", "--apply", cwd=self.project)
        self.assertNotIn("Client sync issues:", self.cli("list"))
        self.link.unlink()
        self.link.write_text("manual")
        self.cli("link", "extra", "--apply", cwd=self.project, fail=True)
        self.assertEqual(self.link.read_text(), "manual")

    def test_unlink_reports_remaining_drift_without_granting_access(self):
        self.create(self.git)
        self.add_extra()
        self.cli("link", "demo", "extra", "--apply", cwd=self.project)
        self.create(self.git)
        self.link.unlink()
        output = self.cli("unlink", "extra", "--apply", cwd=self.project)
        self.assertIn("Library not added", output)
        self.assertIn("Missing link", output)
        self.assertFalse(self.link.is_symlink())
        self.assertIn("Library not added", self.status())
        self.edit()
        self.assertNotIn("Client sync issues:", self.cli("list"))

    def test_update_reports_all_affected_projects_even_when_current(self):
        self.create(self.git)
        other = self.configs / "other.json"
        self.create({"folderUri": self.other.as_uri()}, file=other)
        self.edit()
        self.edit(project=self.other)
        self.create(self.git)
        (self.other / ".agents/skills/demo").unlink()
        files = [self.manifest, self.file, self.records, other, self.other / ".agents/skills.json"]
        before = [p.read_bytes() for p in files]
        for args in ((), ("--apply", self.second), ()):
            output = self.cli("update", "demo", *args)
            self.assertIn("Client sync issues: 2", output)
            self.assertIn("Library not added", output)
            self.assertIn("Missing link", output)
            self.assertEqual(before, [p.read_bytes() for p in files])
        self.assertIn("Up to date", output)
        self.assertTrue((self.link / "agents/openai.yaml").exists())

    def test_manual_reference_retains_access_and_is_visible_after_unlink(self):
        self.create(self.git)
        self.manifest.parent.mkdir()
        self.manifest.write_text(json.dumps({"entries": [
            {"path": "~/.agents/library", "include_only": ["demo", "custom"]}
        ]}))
        original = self.manifest.read_bytes()
        self.edit()
        before = self.file.read_bytes()
        self.assertIn("may still load", self.edit("unlink"))
        self.assertFalse(self.link.is_symlink())
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(self.manifest.read_bytes(), original)
        self.assertIn("manual Antigravity manifest", self.status())

    def test_other_root_manual_references_keep_workspace(self):
        self.create(self.git, {"folderUri": self.other.as_uri()})
        self.edit()
        before = self.file.read_bytes()
        manual = self.other / ".agents/skills.json"
        manual.parent.mkdir()
        manual.write_text(json.dumps({"entries": [{"path": "~/.agents/library", "include_only": ["custom"]}]}))
        self.assertIn("Manual manifest", self.edit("unlink"))
        self.assertEqual(self.file.read_bytes(), before)
        manual.unlink()
        self.edit()
        link = self.other / ".agents/skills/custom"
        link.parent.mkdir()
        link.symlink_to(self.root / "library/demo")
        self.assertIn("Manual symlink", self.edit("unlink"))
        self.assertEqual(self.file.read_bytes(), before)

    def test_invalid_final_registry_aborts_before_any_write(self):
        code = """
import sys
sys.path.insert(0, sys.argv[1])
import manage, skill_projects
sync = skill_projects.manifest.sync
def inject(plan, root, entry):
    sync(plan, root, entry)
    entry['antigravityManifest']['added'].append('stale')
skill_projects.manifest.sync = inject
sys.argv = ['manage.py', 'link', 'demo', '--apply']
try:
    manage.main()
except ValueError as exc:
    assert 'Invalid Antigravity manifest record' in str(exc), exc
else:
    raise AssertionError('invalid registry accepted')
"""
        self.create(self.git)
        original = self.file.read_bytes()
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, self.script.parent],
            cwd=self.project, env=self.env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.records.exists())
        self.assertFalse(self.manifest.parent.exists())
        self.assertEqual(self.file.read_bytes(), original)

    def test_rollback_keeps_concurrent_replacement(self):
        code = """
import sys
sys.path.insert(0, sys.argv[1])
import manage, project_files
from pathlib import Path
link = Path(sys.argv[2])
replacement = sys.argv[3]
write = project_files.write_bytes
def inject(path, *args):
    if path.name == 'projects.json':
        link.rename(link.with_name('original'))
        if replacement == 'file':
            link.write_text('changed')
        else:
            link.symlink_to(manage.LIBRARY / 'demo')
        raise OSError('simulated registry error')
    write(path, *args)
project_files.write_bytes = inject
sys.argv = ['manage.py', 'link', 'demo', '--apply']
try:
    manage.main()
except ValueError as exc:
    assert 'was replaced' in str(exc), exc
else:
    raise AssertionError('expected a conflict')
"""
        self.create(self.git)
        original = self.file.read_bytes()
        for replacement in ("file", "symlink"):
            result = subprocess.run(
                [sys.executable, "-B", "-c", code, self.script.parent, self.link, replacement],
                cwd=self.project, env=self.env, capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            if replacement == "file":
                self.assertEqual(self.link.read_text(), "changed")
            else:
                self.assertTrue(self.link.is_symlink())
            self.assertFalse(self.records.exists())
            self.assertFalse(self.manifest.exists())
            self.assertEqual(self.file.read_bytes(), original)
            self.link.unlink()
            self.link.with_name("original").unlink()

    def test_concurrent_client_edit_survives_apply_and_rollback(self):
        code = """
import sys
sys.path.insert(0, sys.argv[1])
import manage, project_files
from pathlib import Path
desktop = Path(sys.argv[2])
stage = sys.argv[3]
real = project_files.Plan.apply
write = project_files.write_bytes
def apply(self):
    assert desktop in self.files
    if stage == 'before':
        desktop.write_bytes(b'{"client":"before"}')
    real(self)
def inject(path, *args):
    if stage == 'after' and path.name == 'projects.json':
        desktop.write_bytes(b'{"client":"after"}')
        raise OSError('simulated registry error')
    write(path, *args)
project_files.Plan.apply = apply
project_files.write_bytes = inject
sys.argv = ['manage.py', 'link', 'demo', '--apply']
try:
    manage.main()
except ValueError as exc:
    assert str(desktop) in str(exc)
else:
    raise AssertionError('expected a conflict')
"""
        for stage in ("before", "after"):
            self.create(self.git)
            result = subprocess.run(
                [sys.executable, "-B", "-c", code, self.script.parent, self.file, stage],
                cwd=self.project, env=self.env, capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(self.file.read_bytes()), {"client": stage})
            self.assertFalse(self.link.is_symlink())
            self.assertFalse(self.records.exists())

    def test_explicit_manifest_created_repaired_and_removed(self):
        manifest = self.project / ".agents/skills.json"
        self.create(self.git, self.library)
        self.assertIn("include_only", self.edit(apply=False))
        self.assertFalse(manifest.exists())
        self.edit()
        expected = {"entries": [{"path": "~/.agents/library", "include_only": ["demo"]}]}
        self.assertEqual(json.loads(manifest.read_bytes()), expected)
        self.assertIn("Explicitly listed", self.status())
        self.assertIn("No changes needed", self.edit())
        manifest.unlink()
        self.assertIn("Missing manifest", self.status())
        self.edit()
        self.assertEqual(json.loads(manifest.read_bytes()), expected)
        self.edit("unlink")
        self.assertFalse(manifest.exists())
        self.assertFalse(self.link.is_symlink())

    def test_existing_manifest_retains_manual_names_and_unrelated_settings(self):
        manifest = self.project / ".agents/skills.json"
        manifest.parent.mkdir()
        self.create(self.git, self.library)
        for rows in ([], [{"path": str(self.root / "library"), "include_only": ["custom"]}],
                     [{"path": "~/.agents/library", "include_only": ["demo", "custom"]}]):
            original = {"entries": [{"path": "tools"}, *rows], "exclude": ["other"],
                        "inherits": [{"path": "shared.json"}]}
            manifest.write_text(json.dumps(original))
            self.edit()
            result = json.loads(manifest.read_bytes())
            self.assertIn("demo", result["entries"][-1]["include_only"])
            self.edit("unlink")
            self.assertEqual(json.loads(manifest.read_bytes()), original)

    def test_manual_additions_survive_last_unlink(self):
        self.create(self.git, self.library)
        self.edit()
        manifest = self.project / ".agents/skills.json"
        data = json.loads(manifest.read_bytes())
        data["entries"][0]["include_only"].append("custom")
        data["exclude"] = ["other"]
        manifest.write_text(json.dumps(data))
        self.edit("unlink")
        data["entries"][0]["include_only"].remove("demo")
        self.assertEqual(json.loads(manifest.read_bytes()), data)

    def test_protect_invalid_broad_excluded_and_symlinked_manifests(self):
        self.create(self.git)
        before = self.file.read_bytes()
        manifest = self.project / ".agents/skills.json"
        manifest.parent.mkdir()
        for raw in ('{', '{"entries": [], "entries": []}', '{"exclude":["demo"]}',
                    '{"entries":[{"path":"~/.agents/library"}]}',
                    '{"entries":[{"path":"~/.agents/library","include_only":[]}]}'):
            manifest.write_text(raw)
            self.cli("link", "demo", "--project", self.project, "--apply", fail=True)
            self.assertEqual(manifest.read_text(), raw)
        manifest.unlink()
        manifest.symlink_to(self.file)
        self.cli("link", "demo", "--project", self.project, "--apply", fail=True)
        self.assertTrue(manifest.is_symlink())
        self.assertEqual(self.file.read_bytes(), before)
        self.assertFalse(self.records.exists())
        self.assertFalse(self.link.is_symlink())
