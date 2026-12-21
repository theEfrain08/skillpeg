"""Preview or install Oh My Skills locally without overwriting existing files."""

import argparse
import json
import os
import sys
from pathlib import Path


def install(apply, zsh):
    repo = Path(__file__).resolve().parent
    home = Path.home()
    root = home / ".agents"
    skill = root / "skills/oh-my-skills"
    links = {
        skill: repo,
        home / ".local/bin/oms": skill / "scripts/manage.py",
    }
    if zsh:
        links[home / ".oh-my-zsh/custom/completions/_oms"] = skill / "completions/_oms"

    # Check all targets first. Another tool may already use these registry filenames.
    if (root / "skills").is_symlink():
        raise ValueError(f"The skills directory cannot be a symlink: {root / 'skills'}")
    missing = []
    for file in (root / "skills.json", root / "overrides.json"):
        if not os.path.lexists(file):
            missing.append(file)
            continue
        if file.is_symlink() or not file.is_file():
            raise ValueError(f"Check the file before continuing: {file}")
        data = json.loads(file.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not all(isinstance(v, dict) for v in data.values()):
            raise ValueError(f"Incompatible file format. Keeping {file}")
        if file.name == "skills.json" and any(
            not {"repository", "path", "commit", "tree", "hash"} <= entry.keys()
            for entry in data.values()
        ):
            raise ValueError(f"Incompatible registry format. Keeping {file}")

    pending = {}
    for link, target in links.items():
        if link.is_symlink() and link.resolve() == target.resolve():
            continue
        if os.path.lexists(link):
            raise ValueError(f"Target already exists. Keeping {link}")
        pending[link] = target

    if not missing and not pending:
        print("Already installed. No changes needed.")
        return
    for file in missing:
        print("Initialize", file)
    for link, target in pending.items():
        print("Create symlink", link, "→", target)
    if not apply:
        print("Preview only. Add --apply to the same command to install.")
        return

    for file in missing:
        file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with file.open("x", encoding="utf-8") as out:
            os.fchmod(out.fileno(), 0o600)
            out.write("{}\n")
    for link, target in pending.items():
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)
    print("Installation complete. Run ~/.local/bin/oms list to verify.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Apply the installation plan")
    parser.add_argument("--zsh", action="store_true", help="Also install Oh My Zsh completions")
    args = parser.parse_args()
    try:
        install(args.apply, args.zsh)
    except (OSError, ValueError, RuntimeError) as exc:
        sys.exit(f"Installation failed: {exc}")
