"""项目路径检查与可撤销的本次写入。预览期间不创建项目文件。"""

from __future__ import annotations

import errno
import os
import stat
import subprocess
from contextlib import ExitStack
from pathlib import Path

from skill_store import ROOT, require, write_bytes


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
    require(not result.returncode, f"无法核实 Git 工作区 {root}。")
    return result.stdout.rstrip("\n")


def project_root(path):
    root = Path(path).expanduser().resolve(strict=True)
    require(root.is_dir(), "项目路径必须是目录。")
    if any(os.path.lexists(p / ".git") for p in (root, *root.parents)):
        root = Path(git(root, "rev-parse", "--show-toplevel")).resolve(strict=True)
    require(
        root not in (Path.home(), ROOT, Path(root.anchor)) and ROOT not in root.parents,
        f"不能将主目录、文件系统根目录或管理器目录作为项目：{root}",
    )
    return root


def checked(path):
    require(path.parent.resolve() == path.parent, f"父目录含符号链接，已停止访问 {path}。")
    return path


def read(path):
    checked(path)
    if not os.path.lexists(path):
        return None
    require(path.is_file() and not path.is_symlink(), f"拒绝读写非常规文件或符号链接 {path}。")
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
        f"链接已被替换，保留现状，请检查 {path}。",
    )
    path.unlink()


def restore_link(path, target):
    checked(path).symlink_to(target, target_is_directory=True)


def restore(path, raw, mode, expected):
    require(read(path) == expected, f"文件已被其他程序修改，保留现状，请检查 {path}。")
    if raw is None:
        path.unlink()
    else:
        write_bytes(path, raw, mode)


class Plan:
    """先核对全部冲突，应用时再次比对文件，遇错按相反次序撤销。"""

    def __init__(self):
        self.links = []
        self.files = {}

    def change(self, path, before, after):
        if path in self.files:
            original, pending = self.files[path]
            require(pending == before, f"批次内文件变更冲突 {path}。")
            before = original
        if before != after:
            self.files[path] = (before, after)
            print("  写入" if after is not None else "  删除", path)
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
                require(read(path) == before, f"文件已变化，请重新预览 {path}。")
                mode = stat.S_IMODE(path.stat().st_mode) if before is not None else 0o600
                if after is None:
                    path.unlink()
                else:
                    ensure_parent(path, undo)
                    write_bytes(path, after, mode)
                undo.callback(restore, path, before, mode, after)
                require(read(path) == after, f"写入后文件已变化，请检查 {path}。")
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
            f"项目路径已受 Git 跟踪，拒绝修改 {path}。",
        )
    for path in configs:
        relative = str(path.relative_to(root))
        if relative in tracked:
            print("  注意，MCP 配置已受 Git 跟踪", path)
