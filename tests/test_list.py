"""检查 oms list 和 oms check 的分组、终端显示宽度、换行和异常提示。"""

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
        extra = self.root / "library/本地工具"
        extra.mkdir(parents=True)
        (extra / "SKILL.md").write_text("custom")
        self.env["COLUMNS"] = "128"
        wide = self.cli("list")
        self.assert_fits(wide, 128)
        lines = wide.splitlines()
        self.assertLess(lines.index("全局  2"), lines.index("按需  1"))
        self.assertIn("oh-my-skills  管理器", wide)
        self.assertIn("本地工具  未纳入管理", wide)
        self.assertIn("仅手动  Overrides", wide)
        self.assertIn("example/demo @" + self.first[:12], wide)
        self.env["COLUMNS"] = "42"
        narrow = self.cli("list")
        self.assert_fits(narrow, 42)
        self.assertIn("\n    example/demo @" + self.first[:12], narrow)

    def test_library_rows_show_trigger_links_overrides_and_source(self):
        self.env["COLUMNS"] = "128"
        self.assertIn("切换安装范围（全局 / 按需）", self.cli("--help"))
        self.assertIn("global（全局） / library（按需）", self.cli("scope", "--help"))
        self.assertIn("全局 → 按需", self.cli("scope", "demo", "library", "--apply"))
        self.assertIn("按需 → 全局", self.cli("scope", "demo", "global"))
        self.assertIn("按需  1", self.cli("check").splitlines())
        source = "example/demo @" + self.first[:12]
        listing = self.cli("list")
        self.assertEqual(listing.splitlines()[0], "1 个受管 Skill  ·  全部校验通过")
        self.assertEqual(listing.splitlines()[-1], f"  demo  自动  未关联  {source}")
        with tempfile.TemporaryDirectory() as temp:
            self.cli("link", "demo", "--project", temp, "--apply")
            self.config("--set", POLICY, "false")
            row = "  demo  仅手动  关联 1  Overrides"
            self.assertIn(f"{row}  {source}", self.cli("ls").splitlines())
            self.assertIn(f"{row}  可更新  {source}", self.cli("chk").splitlines())
            self.env["COLUMNS"] = "48"
            self.assertIn(f"{row}\n    {source}", self.cli("list"))
            self.env["COLUMNS"] = "36"
            narrow = self.cli("list")
            self.assert_fits(narrow, 36)
            for field in ("仅手动", "关联 1", "Overrides", source):
                self.assertIn(field, narrow)

    def test_check_groups_errors_and_filtering(self):
        self.add_extra()  # 登记为按需，但上游没有这个路径。
        (self.root / "skills/oh-my-skills/SKILL.md").write_text("# Oh My Skills")
        self.env["COLUMNS"] = "128"
        check = self.cli("check", "extra", "demo", fail=True)
        self.assert_fits(check, 128)
        lines = check.splitlines()
        self.assertLess(lines.index("全局  1"), lines.index("按需  1"))
        self.assertNotIn("oh-my-skills", check)
        self.assertIn("1 个无法核实", lines[0])
        self.assertIn("目标提交 " + self.second, check)
        self.assertIn("extra  自动  未关联  无法核实", check)
        self.assertIn("! Git", check)
        self.env["COLUMNS"] = "36"
        single = self.cli("chk", "demo")
        self.assert_fits(single, 36)
        self.assertIn("全局  1", single)
        self.assertNotIn("按需", single)
        self.assertIn("example/demo @" + self.first[:12], single)

    def test_local_error_and_project_rows(self):
        self.env["COLUMNS"] = "48"
        (self.skill / "extra.txt").write_text("local")
        listing = self.cli("list", fail=True)
        self.assert_fits(listing, 48)
        self.assertIn("! 本地已修改", listing)
        self.assertNotIn("全部校验通过", listing)
        (self.skill / "extra.txt").unlink()
        self.cli("scope", "demo", "library", "--apply")
        with tempfile.TemporaryDirectory(suffix=" 项目") as temp:
            project = Path(temp)
            self.assertIn("暂无项目关联", self.cli("list", "--project", project))
            self.cli("link", "demo", "--project", project, "--apply")
            listing = self.cli("list", "--project", project)
            self.assert_fits(listing, 48)
            self.assertIn("demo  已关联", listing)
            self.assertIn("Antigravity", listing)
            self.assertIn("demo\t已关联\t", self.cli("links", "--project", project))
