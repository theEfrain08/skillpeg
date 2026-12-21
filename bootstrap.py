# /// script
# requires-python = ">=3.9"
# dependencies = []
# ///
"""Install or fast-forward Oh My Skills, then sync its environment and links."""

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

UPSTREAM = "https://github.com/theEfrain08/oh-my-skills.git"
BRANCH = "refs/heads/main"


def git(*args, cwd=None):
    # Ignore repository variables inherited from a caller such as a Git hook.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-c", "core.hooksPath=/dev/null", *args],
        cwd=cwd, env=env, text=True,
    ).strip()


def check_checkout(repo):
    if not (repo / ".git").exists() or Path(git("rev-parse", "--show-toplevel", cwd=repo)) != repo:
        raise ValueError(f"Expected an Oh My Skills checkout at {repo}")
    origin = git("config", "--get", "remote.origin.url", cwd=repo)
    if origin.removesuffix(".git").lower() not in {
        UPSTREAM.removesuffix(".git").lower(), "git@github.com:theefrain08/oh-my-skills",
    }:
        raise ValueError(f"Unexpected origin for {repo}. Keeping the checkout unchanged.")
    if git("rev-parse", "--symbolic-full-name", "HEAD", cwd=repo) != BRANCH:
        raise ValueError("Switch the manager checkout to main before updating.")
    if git("status", "--porcelain", "--untracked-files=normal", cwd=repo):
        raise ValueError(f"Local changes in {repo}. Commit or stash them before updating.")


def bootstrap(directory, apply, zsh):
    home = Path.home()
    skill = home / ".agents/skills/oh-my-skills"
    if skill.parent.is_symlink() or (os.path.lexists(skill) and not skill.is_symlink()):
        raise ValueError(f"Conflicting skill path: {skill}")
    if skill.is_symlink():
        repo = skill.resolve(strict=True)
        if directory and directory.expanduser().resolve() != repo:
            raise ValueError(f"An existing installation already points to {repo}")
    else:
        repo = (directory or home / ".local/share/oh-my-skills").expanduser().resolve()

    if not shutil.which("uv"):
        raise ValueError("Install uv and make sure it is on PATH.")
    exists = repo.exists()
    if exists:
        check_checkout(repo)
    if (repo / ".venv").is_symlink():
        raise ValueError("The project .venv directory cannot be a symlink.")

    current = git("rev-parse", "HEAD", cwd=repo) if exists else None
    target = git("ls-remote", "--exit-code", UPSTREAM, BRANCH).split()[0]
    print("Checkout:", repo)
    print("Current:", current or "not installed")
    print("Upstream main:", target)
    print("Sync locked dependencies and install links" + (" including Oh My Zsh" if zsh else ""), flush=True)
    if not apply:
        print("Preview only. Add --apply to install or update.")
        return

    if not exists:
        git("clone", "--branch", "main", "--single-branch", UPSTREAM, str(repo))
    elif current != target:
        git("fetch", "--no-tags", "origin", BRANCH, cwd=repo)
        if git("rev-parse", "FETCH_HEAD", cwd=repo) != target:
            raise ValueError("Upstream changed during the fetch. Retry the update.")
        if git("merge-base", "HEAD", target, cwd=repo) != current:
            raise ValueError("Local commits prevent a fast-forward. Reconcile main manually.")
        git("merge", "--ff-only", "--no-overwrite-ignore", target, cwd=repo)

    if git("rev-parse", "HEAD", cwd=repo) != target:
        raise ValueError("The checkout changed during installation. Retry the update.")
    check_checkout(repo)
    args = [sys.executable, "install.py", "--apply"]
    if zsh:
        args.append("--zsh")
    subprocess.run(args, cwd=repo, check=True)
    command = shutil.which("oms")
    if not command or not Path(command).samefile(repo / ".venv/bin/oms"):
        print('To use this installation, add export PATH="$HOME/.local/bin:$PATH" to your shell profile.')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dir", type=Path, help="Checkout path for a new installation")
    parser.add_argument("--zsh", action="store_true", help="Also install Oh My Zsh completions")
    parser.add_argument("--apply", action="store_true", help="Install or fast-forward to main")
    args = parser.parse_args()
    try:
        bootstrap(args.dir, args.apply, args.zsh)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Setup failed: {exc}")
