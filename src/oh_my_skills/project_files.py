"""Validate project paths and support rollback. Previews never create project files."""

from __future__ import annotations

import errno
import os
import stat
import subprocess
from contextlib import ExitStack
from pathlib import Path

from .skill_store import ROOT, require, write_bytes


def git(root, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    result = subprocess.run(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", *args],
        check=False,
        cwd=root,
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
    )
    require(not result.returncode, f"Could not verify Git worktree: {root}")
    return result.stdout.rstrip("\n")


def project_root(path):
    root = Path(path).expanduser().resolve(strict=True)
    require(root.is_dir(), "The project path must be a directory.")
    if any(os.path.lexists(p / ".git") for p in (root, *root.parents)):
        root = Path(git(root, "rev-parse", "--show-toplevel")).resolve(strict=True)
    require(
        root not in (Path.home(), ROOT, Path(root.anchor)) and ROOT not in root.parents,
        f"The home directory, filesystem root, and manager directories cannot be used as projects: {root}",
    )
    return root


def checked(path):
    require(path.parent.resolve() == path.parent, f"A parent directory is a symlink. Refusing to access {path}")
    return path


def read(path):
    checked(path)
    if not os.path.lexists(path):
        return None
    require(path.is_file() and not path.is_symlink(), f"Refusing to access a symlink or non-regular file: {path}")
    return path.read_bytes()


def remove_empty(parent):
    try:
        checked(parent).rmdir()
    except OSError as exc:
        if exc.errno not in (errno.ENOTEMPTY, errno.ENOENT):
            raise


def ensure_parent(path, undo):
    checked(path)
    for parent in reversed(path.parents):
        if not parent.exists():
            parent.mkdir(mode=0o700)
            undo.callback(remove_empty, parent)


def remove_link(path, target, identity):
    checked(path)
    current = path.lstat()
    require(
        stat.S_ISLNK(current.st_mode) and os.path.samestat(current, identity)
        and current.st_ctime_ns == identity.st_ctime_ns and os.readlink(path) == target,
        f"The link was replaced. Leaving it unchanged. Check {path}",
    )
    path.unlink()


def restore_link(path, target):
    checked(path).symlink_to(target, target_is_directory=True)


def restore(path, raw, mode, expected):
    require(read(path) == expected, f"Another process modified this file. Leaving it unchanged. Check {path}")
    if raw is None:
        path.unlink()
    else:
        write_bytes(path, raw, mode)


class Plan:
    """Check conflicts first, recheck files on apply, and roll back in reverse order on failure."""

    def __init__(self):
        self.links = []
        self.files = {}

    def change(self, path, before, after):
        if path in self.files:
            original, pending = self.files[path]
            require(pending == before, f"Conflicting changes in this batch for {path}")
            before = original
        if before != after:
            self.files[path] = (before, after)
            print("  Write" if after is not None else "  Delete", path)
        else:
            self.files.pop(path, None)

    def apply(self):
        with ExitStack() as undo:
            for link, target, identity in self.links:
                checked(link)
                if identity is None:
                    ensure_parent(link, undo)
                    link.symlink_to(target, target_is_directory=True)
                    undo.callback(remove_link, link, target, link.lstat())
                else:
                    remove_link(link, target, identity)
                    undo.callback(restore_link, link, target)
            for path, (before, after) in self.files.items():
                require(read(path) == before, f"File changed. Preview again: {path}")
                mode = stat.S_IMODE(path.stat().st_mode) if before is not None else 0o600
                if after is None:
                    path.unlink()
                else:
                    ensure_parent(path, undo)
                    write_bytes(path, after, mode)
                undo.callback(restore, path, before, mode, after)
                require(read(path) == after, f"File changed after writing. Check {path}")
            undo.pop_all()


def check_git_tracking(root, names, configs=(), *, protected=()):
    if not os.path.lexists(root / ".git") or (not names and not configs and not protected):
        return
    tracked = set(git(root, "ls-files", "-z", "--", ".agents", ".codex").split("\0"))
    paths = [root / ".agents/skills" / name for name in names]
    for path in [*paths, *protected]:
        relative = str(path.relative_to(root))
        require(
            not any(f == relative or f.startswith(relative + "/") for f in tracked),
            f"Git tracks this project path. Refusing to modify {path}",
        )
    for path in configs:
        relative = str(path.relative_to(root))
        if relative in tracked:
            print("  Warning: Git tracks this MCP configuration:", path)
