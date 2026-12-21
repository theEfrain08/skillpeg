"""Preview or install Oh My Skills locally without overwriting unrelated files."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def sync_environment(repo):
    env = dict(os.environ, UV_PROJECT_ENVIRONMENT=str(repo / ".venv"))
    env.pop("VIRTUAL_ENV", None)
    try:
        subprocess.run(["uv", "sync", "--locked"], cwd=repo, env=env, check=True)
    except FileNotFoundError as exc:
        raise ValueError("Install uv and make sure it is on PATH.") from exc
    # Check the generated command and its imports before changing any home directory entries.
    subprocess.run(
        [repo / ".venv/bin/oms", "--help"], cwd=repo, env=env,
        stdout=subprocess.DEVNULL, check=True,
    )


def install(apply, zsh):
    repo = Path(__file__).resolve().parent
    home = Path.home()
    root = home / ".agents"
    skill = root / "skills/oh-my-skills"
    command = home / ".local/bin/oms"
    entry = repo / ".venv/bin/oms"
    links = {skill: repo, command: entry}
    if zsh:
        links[home / ".oh-my-zsh/custom/completions/_oms"] = skill / "completions/_oms"

    # Check all targets first. Another tool may already use these registry filenames.
    if (repo / ".venv").is_symlink():
        raise ValueError("The project .venv directory cannot be a symlink.")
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
    legacy = skill / "scripts/manage.py"
    migrate = False
    for link, target in links.items():
        if link.is_symlink():
            if link.resolve() == target.resolve():
                continue
            if link == command and link.readlink() == legacy:
                migrate = True
                continue
        if os.path.lexists(link):
            raise ValueError(f"Target already exists. Keeping {link}")
        pending[link] = target

    print("Sync locked dependencies and CLI in", repo / ".venv", flush=True)
    for file in missing:
        print("Initialize", file)
    for link, target in pending.items():
        print("Create symlink", link, "→", target)
    if migrate:
        print("Upgrade command symlink", command, "→", entry)
    if not apply:
        print("Preview only. Add --apply to the same command to install.")
        return

    sync_environment(repo)
    for file in missing:
        file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with file.open("x", encoding="utf-8") as out:
            os.fchmod(out.fileno(), 0o600)
            out.write("{}\n")
    for link, target in pending.items():
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)
    if migrate:
        with tempfile.TemporaryDirectory(dir=command.parent) as tmp:
            replacement = Path(tmp) / "oms"
            replacement.symlink_to(entry)
            if not command.is_symlink() or command.readlink() != legacy:
                raise ValueError(f"Command changed during installation. Keeping {command}")
            replacement.replace(command)
    print("Installation complete. Run ~/.local/bin/oms list to verify.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Apply the installation plan")
    parser.add_argument("--zsh", action="store_true", help="Also install Oh My Zsh completions")
    args = parser.parse_args()
    try:
        install(args.apply, args.zsh)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Installation failed: {exc}")
