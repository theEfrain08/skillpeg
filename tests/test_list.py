"""Check grouping, display widths, wrapping, and warnings for oms list and oms check."""

import tempfile
import unicodedata
from pathlib import Path

from test_overrides import POLICY, SkillFixture


class ListTests(SkillFixture):
    def assert_fits(self, text, columns):
        self.assertNotIn("\t", text)
        self.assertNotIn("\x1b", text)
        for line in text.splitlines():
            size = sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line)
            self.assertLessEqual(size, columns, line)

    def test_group_and_wrap(self):
        self.config("--set", POLICY, "false")
        (self.root / "skills/oh-my-skills/SKILL.md").write_text("# Oh My Skills")
        extra = self.root / "library/Local tools 📚"
        extra.mkdir(parents=True)
        (extra / "SKILL.md").write_text("custom")
        self.env["COLUMNS"] = "128"
        wide = self.cli("list")
        self.assert_fits(wide, 128)
        lines = wide.splitlines()
        self.assertLess(lines.index("Global  2"), lines.index("On-demand  1"))
        self.assertIn("oh-my-skills  Manager", wide)
        self.assertIn("Local tools 📚  Unmanaged", wide)
        self.assertIn("Manual   Overrides", wide)
        self.assertIn("example/demo @" + self.first[:12], wide)
        self.env["COLUMNS"] = "42"
        narrow = self.cli("list")
        self.assert_fits(narrow, 42)
        self.assertIn("\n    example/demo @" + self.first[:12], narrow)

    def test_library_rows_show_trigger_links_overrides_and_source(self):
        self.env["COLUMNS"] = "128"
        self.assertIn("Change scope (global or on-demand)", self.cli("--help"))
        self.assertIn("global (all projects) or library (on demand)", self.cli("scope", "--help"))
        self.assertIn("Global → On-demand", self.cli("scope", "demo", "library", "--apply"))
        self.assertIn("On-demand → Global", self.cli("scope", "demo", "global"))
        self.assertIn("On-demand  1", self.cli("check").splitlines())
        source = "example/demo @" + self.first[:12]
        listing = self.cli("list")
        self.assertEqual(listing.splitlines()[0], "1 managed skill  ·  All checks passed")
        self.assertEqual(listing.splitlines()[-1], f"  demo  Auto  Unlinked  {source}")
        with tempfile.TemporaryDirectory() as temp:
            self.cli("link", "demo", "--project", temp, "--apply")
            self.config("--set", POLICY, "false")
            row = "  demo  Manual  Linked: 1  Overrides"
            self.assertIn(f"{row}  {source}", self.cli("ls").splitlines())
            self.assertIn(f"{row}  Available  {source}", self.cli("chk").splitlines())
            self.env["COLUMNS"] = "48"
            self.assertIn(f"{row}\n    {source}", self.cli("list"))
            self.env["COLUMNS"] = "36"
            narrow = self.cli("list")
            self.assert_fits(narrow, 36)
            for field in ("Manual", "Linked: 1", "Overrides", source):
                self.assertIn(field, narrow)

    def test_check_groups_errors_and_filtering(self):
        self.add_extra()  # Registered on demand, but missing upstream.
        (self.root / "skills/oh-my-skills/SKILL.md").write_text("# Oh My Skills")
        self.env["COLUMNS"] = "128"
        check = self.cli("check", "extra", "demo", fail=True)
        self.assert_fits(check, 128)
        lines = check.splitlines()
        self.assertLess(lines.index("Global  1"), lines.index("On-demand  1"))
        self.assertNotIn("oh-my-skills", check)
        self.assertIn("1 unverified", lines[0])
        self.assertIn("Target commit: " + self.second, check)
        self.assertIn("extra  Auto  Unlinked  Unverified", check)
        self.assertIn("! Git", check)
        self.env["COLUMNS"] = "36"
        single = self.cli("chk", "demo")
        self.assert_fits(single, 36)
        self.assertIn("Global  1", single)
        self.assertNotIn("On-demand", single)
        self.assertIn("example/demo @" + self.first[:12], single)

    def test_local_error_and_project_rows(self):
        self.env["COLUMNS"] = "48"
        (self.skill / "extra.txt").write_text("local")
        listing = self.cli("list", fail=True)
        self.assert_fits(listing, 48)
        self.assertIn("! Modified locally", listing)
        self.assertNotIn("All checks passed", listing)
        (self.skill / "extra.txt").unlink()
        self.cli("scope", "demo", "library", "--apply")
        with tempfile.TemporaryDirectory(suffix=" Project 🚀") as temp:
            project = Path(temp)
            self.assertIn("No linked or project-owned skills", self.cli("list", "--project", project))
            self.cli("link", "demo", "--project", project, "--apply")
            listing = self.cli("list", "--project", project)
            self.assert_fits(listing, 48)
            self.assertIn("demo  Linked", listing)
            self.assertIn("Antigravity", listing)
            self.assertIn("demo\tLinked\t", self.cli("links", "--project", project))
