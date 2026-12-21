"""Test Tab in an isolated Zsh line editor without executing commands."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

MANAGER = Path(__file__).resolve().parents[1]

# vared needs a terminal. Send Tab and Enter through ZLE and capture the result.
COMPLETE = r"""
zmodload zsh/zpty
script='
  fpath=("$PWD/completions" $fpath)
  autoload -Uz compinit
  compinit -i -D
  bindkey "^I" complete-word
  compcontext=oms
  zle-line-init() { zle -U "$(printf "\t\r")" }
  zle -N zle-line-init
  for input; do
    vared input
    print -r -- "RESULT=$input"
  done
'
zpty tab zsh -f -c ${(q)script} zsh ${(q)@}
zpty -r tab
"""


@unittest.skipUnless(shutil.which("zsh") and shutil.which("jq"), "Requires zsh and jq")
class ZshCompletionTests(unittest.TestCase):
    def test_tab(self):
        cases = {
            "oms sel": "oms self-update",
            "oms self-update --ap": "oms self-update --apply",
            "oms upd": "oms update",
            "oms ls --pr": "oms ls --project",
            "oms i --lib": "oms i --library",
            "oms up --al": "oms up --all",
            "oms chk de": "oms chk demo",
            "oms rm de": "oms rm demo",
            "oms sc demo gl": "oms sc demo global",
            "oms lns ed": "oms lns editor",
            "oms ln ed": "oms ln editor",
            "oms unln editor --for": "oms unln editor --forget",
            "oms ov demo --un": "oms ov demo --unset",
            "oms ovs de": "oms ovs demo",
            "oms mcp r": "oms mcp r",
            "oms mcp ln ed": "oms mcp ln editor",
            "oms mcp unln ed": "oms mcp unln editor",
            "oms mcp rm se": "oms mcp rm service",
            "oms mcp sy": "oms mcp sync",
            "oms install --lib": "oms install --library",
            "oms link editor --mc": "oms link editor --mcp",
            "oms unlink editor --for": "oms unlink editor --forget",
            "oms scope demo gl": "oms scope demo global",
            "oms scope demo li": "oms scope demo library",
            "oms override de": "oms override demo",
            "oms override ed": "oms override editor",
            "oms overrides ed": "oms overrides editor",
            "oms ov ed": "oms ov editor",
            "oms ovs ed": "oms ovs editor",
            "oms overrides ol": "oms overrides old",
            "oms override demo --unset interface.br": "oms override demo --unset interface.brand_color",
            "oms override demo --set policy.allow_implicit_invocation t": "oms override demo --set policy.allow_implicit_invocation true",
            "oms update de": "oms update demo",
            "oms update --al": "oms update --all",
            "oms update --all de": "oms update --all de",
            "oms update --all --ap": "oms update --all --apply",
            "oms check demo ed": "oms check demo editor",
            "oms check editor ed": "oms check editor ed",
            "oms link de": "oms link de",
            "oms link --project /tmp ed": "oms link --project /tmp editor",
            "oms mcp link ed": "oms mcp link editor",
            "oms mcp remove se": "oms mcp remove service",
            "oms list --project ~/my-pro": "oms list --project ~/my-project",
        }
        with tempfile.TemporaryDirectory() as home:
            root = Path(home) / ".agents"
            root.mkdir()
            (Path(home) / "my-project").mkdir()
            skills = {"demo": {}, "editor": {"scope": "library"}}
            (root / "skills.json").write_text(json.dumps(skills))
            (root / "overrides.json").write_text('{"demo": {}, "old": {}}')
            (root / "mcp.json").write_text('{"service": {}}')
            output = subprocess.check_output(
                ["zsh", "-f", "-c", COMPLETE, "zsh", *cases],
                cwd=MANAGER,
                env=dict(os.environ, HOME=home, ZDOTDIR=home, TERM="xterm"),
                text=True,
                timeout=10,
            )
        results = [s.removeprefix("RESULT=") for s in output.splitlines() if s.startswith("RESULT=")]
        self.assertEqual(results, list(cases.values()), output)
