#!/usr/bin/env python3
"""管理全局与按需 Skills、项目关联和远程 MCP。"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import project_mcp as mcp
import skill_overrides as overrides
import skill_projects as projects
from skill_list import Item, Listing
from skill_store import (
    LIBRARY,
    OVERRIDES,
    REGISTRY,
    ROOT,
    SCOPES,
    SELF,
    SKILLS,
    location,
    read_json,
    require,
    valid_name,
    write_json,
)

SHA = r"[0-9a-f]{40}"
SCOPE_LABELS = {SKILLS: "全局", LIBRARY: "按需"}


LOCAL_STATUS = {
    "clean": "校验通过",
    "missing": "目录缺失",
    "modified": "本地已修改",
    "unsafe": "无法安全读取",
}
ACTIONS = {
    "install": "安装",
    "update": "更新",
    "remove": "卸载",
    "override": "应用个人配置",
    "scope": "切换安装范围",
}


def validate_source(repo, path):
    require(
        re.fullmatch(r"[A-Za-z0-9][\w.-]*/[\w][\w.-]*", repo, re.ASCII),
        "请按 OWNER/REPO 格式指定 GitHub 仓库。",
    )
    require(
        path == "."
        or all(
            re.fullmatch(r"[\w. +@-]+", part) and part.lower() not in {".", "..", ".git"}
            for part in path.split("/")
        ),
        "请使用仓库内的相对路径，根目录用 . 表示。",
    )


def validate_entry(name, entry):
    valid_name(name)
    require(entry.get("scope", "global") in SCOPES, f"{name} 的安装范围无效。")
    validate_source(entry["repository"], entry["path"])
    for field in ("commit", "hash", "tree"):
        require(re.fullmatch(SHA, entry[field]), f"Skill {name} 的 {field} 字段无效。")
    require(
        ("overrideBase" in entry) == ("overrideHash" in entry), f"{name} 的 Overrides 记录不完整。"
    )
    if "overrideBase" in entry:
        base = entry["overrideBase"]
        require(
            isinstance(base, dict)
            and isinstance(base.get("agentsDir"), bool)
            and "yaml" in base
            and (base["yaml"] is None or isinstance(base["yaml"], str))
            and re.fullmatch(r"[0-9a-f]{64}", entry["overrideHash"]),
            f"{name} 的 Overrides 记录无效。",
        )


def in_library(entry):
    return entry.get("scope") == "library"


def load_preferences():
    prefs = read_json(OVERRIDES)
    require(isinstance(prefs, dict), "overrides.json 顶层必须是 JSON 对象。")
    for name, settings in prefs.items():
        valid_name(name)
        overrides.validate(settings)
    return prefs


def object_id(kind, data):
    return hashlib.sha1(kind + b" " + str(len(data)).encode() + b"\0" + data).digest()


def tree_id(folder):
    """直接计算 Git 目录哈希，不写入索引，也不调用本地 Git 过滤器。"""
    require(
        not folder.is_symlink() and folder.is_dir(), f"目录不存在或路径不安全，无法访问 {folder}。"
    )
    entries = []
    for file in folder.iterdir():
        require(
            not file.is_symlink() and file.name.lower() != ".git",
            f"检测到不安全的文件路径 {file}。",
        )
        name = os.fsencode(file.name)
        if file.is_dir():
            key, mode, oid = name + b"/", b"40000", bytes.fromhex(tree_id(file))
        else:
            require(file.is_file(), f"不支持特殊文件 {file}。")
            key = name
            mode = b"100755" if file.stat().st_mode & 0o111 else b"100644"
            oid = object_id(b"blob", file.read_bytes())
        entries.append((key, mode + b" " + name + b"\0" + oid))
    return object_id(b"tree", b"".join(data for _, data in sorted(entries))).hex()


def skill_name(folder):
    text = (folder / "SKILL.md").read_text(encoding="utf-8-sig")
    header = re.match(r"---\n(.*?)\n---(?:\n|$)", text, re.DOTALL)
    require(header, "SKILL.md 缺少 YAML 文件头。")
    names = re.findall(r"^name:[ \t]*['\"]?([a-z0-9-]+)['\"]?[ \t]*$", header[1], re.MULTILINE)
    require(
        len(names) == 1 and re.search(r"^description:[ \t]*\S", header[1], re.MULTILINE),
        "SKILL.md 的 YAML 文件头应包含唯一的 name 和非空的 description。",
    )
    return valid_name(names[0])


def status(name, entry):
    folder = location(name, entry)
    if not os.path.lexists(folder):
        return "missing"
    try:
        if tree_id(folder) != entry["hash"] or skill_name(folder) != name:
            return "modified"
    except (OSError, ValueError):
        return "unsafe"
    return "clean"


def git(directory, *args):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_ATTR_NOSYSTEM="1", GIT_LFS_SKIP_SMUDGE="1")
    result = subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", *args],
        check=False,
        cwd=directory,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    if result.returncode:
        raise ValueError(f"Git 命令 {args[0]} 执行失败。{result.stderr.strip()}")
    return result.stdout.strip()


def fetch(work, repo, ref):
    require(
        re.fullmatch(r"[a-zA-Z0-9_][\w./-]*", ref) and ".." not in ref,
        "无效的 Git 分支、标签或提交。",
    )
    db = Path(tempfile.mkdtemp(dir=work))
    git(db, "init", "--bare", "--quiet")
    git(db, "remote", "add", "origin", f"https://github.com/{repo}.git")
    for attempt in range(2):
        try:
            git(
                db,
                "fetch",
                "--quiet",
                "--no-tags",
                "--depth=1",
                "--filter=blob:none",
                "origin",
                ref,
            )
            break
        except ValueError as exc:
            if attempt or not re.search(
                r"SSL_ERROR_SYSCALL|connection reset|timed out|HTTP 50[234]",
                str(exc),
                re.IGNORECASE,
            ):
                raise
    return db, git(db, "rev-parse", "--verify", "FETCH_HEAD^{commit}")


def fetch_sources(work, sources):
    """每个仓库的同一版本只获取一次，各来源独立报告错误。"""
    def inspect(source):
        try:
            return fetch(work, *source)
        except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
            return str(exc)

    unique = list(dict.fromkeys(sources))
    with ThreadPoolExecutor(max_workers=4) as pool:
        return dict(zip(unique, pool.map(inspect, unique)))


def remote_tree(db, commit, path):
    tree = git(db, "rev-parse", "--verify", f"{commit}:{'' if path == '.' else path}")
    require(git(db, "cat-file", "-t", tree) == "tree", f"{path} 不是目录。")
    return tree


def checkout(db, tree, target):
    # 写入文件前检查对象类型。禁用上游 Git Hooks 和过滤器。
    rows = git(db, "ls-tree", "-rz", tree).rstrip("\0").split("\0")
    require(
        all(item.startswith(("100644 blob ", "100755 blob ")) for item in rows),
        "仅支持普通文件，不支持符号链接或子模块。",
    )
    # 只批量获取选定 Skill 缺少的对象，避免 checkout-index 逐文件联网。
    objects = git(db, "rev-list", "--objects", "--missing=print", "--no-object-names", tree)
    missing = [line[1:] for line in objects.splitlines() if line.startswith("?")]
    require(all(re.fullmatch(SHA, oid) for oid in missing), "上游缺失对象的哈希无效。")
    for start in range(0, len(missing), 256):
        git(
            db, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head",
            "--filter=blob:none", "origin", *missing[start:start + 256],
        )
    (db / "info").mkdir(exist_ok=True)
    (db / "info/attributes").write_text("* -filter -text -ident -working-tree-encoding\n")
    target.mkdir()
    git(db, "read-tree", tree)
    git(db, f"--work-tree={target}", "checkout-index", "--all")
    require(tree_id(target) == tree, "检出的目录内容与上游 Git 目录哈希不匹配。")
    return skill_name(target)


def trigger(folder):
    path = folder / "agents/openai.yaml"
    if not path.exists():
        return "自动"
    try:
        lib = str(overrides.LIB)
        if lib not in sys.path:
            sys.path.insert(0, lib)
        from ruamel.yaml import YAML, YAMLError
    except ImportError:
        return "触发策略未知"
    try:
        obj = YAML(typ="safe", pure=True).load(path.read_text()) or {}
        policy = obj.get("policy", {})
        return "仅手动" if policy.get("allow_implicit_invocation") is False else "自动"
    except (YAMLError, AttributeError, OSError, ValueError):
        return "触发策略未知"


def inventory(data, names, online, work, prefs, project=None):
    registered = projects.registered()
    inspection = projects.Inspection(registered) if project is None else None
    if project is not None:
        names = [n for n in names if location(n, data[n]).parent == SKILLS]
    if online:
        upstream = fetch_sources(work, ((data[n]["repository"], "HEAD") for n in names))
    available = errors = 0
    sections = {SKILLS: [], LIBRARY: []}
    failed = 0
    for name in names:
        row = data[name]
        folder = location(name, row)
        local = status(name, row)
        failed += local != "clean"
        mode = trigger(folder) if local == "clean" else "触发策略未知"
        links = preference = ""
        sync = []
        pending = overrides.digest(prefs.get(name)) != row.get("overrideHash")
        if pending:
            preference = "Overrides 待应用"
        elif prefs.get(name):
            preference = "Overrides"
        if folder.parent == LIBRARY:
            paths = projects.users(registered.projects, name)
            links = f"关联 {len(paths)}" if paths else "未关联"
            issues = list(inspection.issues(paths, name))
            if issues:
                sync = [f"双端同步异常 {len(issues)}", *issues]
        warnings = [] if local == "clean" else [LOCAL_STATUS[local]]
        if pending:
            warnings.append(preference)
        update = target = ""
        if online:
            try:
                pair = upstream[row["repository"], "HEAD"]
                require(not isinstance(pair, str), pair)
                db, head = pair
                tree = remote_tree(db, head, row["path"])
                if tree == row["tree"]:
                    update = "已是最新"
                else:
                    update, target = "可更新", head
                    available += 1
            except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
                update = "无法核实"
                warnings.append(" ".join(str(exc).split()))
                errors += 1
        sections[folder.parent].append(
            Item(
                name, mode, links, "" if pending else preference,
                source=f"{row['repository']} @{row['commit'][:12]}",
                warnings=tuple(warnings + sync), update=update, target=target,
            )
        )

    view = Listing()
    view.summary(len(names), failed, available if online else None, errors)
    show_inventory(view, sections, data, registered, project, online)
    return int(bool(errors or failed))


def show_inventory(view, sections, data, registered, project, online):
    for base, items in sections.items():
        if project is not None and base == LIBRARY:
            continue
        if not online and base.exists():
            for folder in sorted(base.iterdir()):
                if folder.name in data and location(folder.name, data[folder.name]) == folder:
                    continue
                if (folder / "SKILL.md").is_file():
                    label = "管理器" if base == SKILLS and folder.name == SELF else "未纳入管理"
                    items.append(Item(folder.name, label))
        view.group(SCOPE_LABELS[base], items)
    if project is not None:
        root = projects.project_root(project)
        items = [
            Item(key, label, source=" ".join(detail))
            for key, label, *detail in projects.project_rows(root, registered)
        ]
        view.group("项目", items, root)
    elif not any(sections.values()):
        print("暂无受管 Skill。" if online else "尚未安装 Skill。")


def verify_target(data, name):
    require(read_json(REGISTRY) == data, "操作期间管理记录发生了变化，请重新检查。")
    if name in data:
        require(
            status(name, data[name]) == "clean",
            f"{name} 未通过本地校验，已停止操作以保护本地文件。",
        )
    else:
        for base in SCOPES.values():
            require(not os.path.lexists(base / name), f"目标路径 {base / name} 已存在。")


def replace(work, data, name, source, entry, action, prefs, changed_prefs=None):
    """只在本次操作期间暂存原目录，写入失败时还原目录和个人配置。"""
    dest = location(name, entry or data[name])
    current = location(name, data[name]) if name in data else None
    if entry:
        validate_entry(name, entry)
        require(
            tree_id(source) == entry["hash"] and skill_name(source) == name,
            "待安装的 Skill 未通过完整性校验。",
        )
    verify_target(data, name)
    if current != dest:
        require(not os.path.lexists(dest), f"目标路径 {dest} 已存在。")
    require(load_preferences() == prefs, "操作期间 Overrides 已变化，请重新预览。")
    dest.parent.mkdir(mode=0o700, exist_ok=True)
    previous = work / "previous"
    changed = dict(data)
    moved = False
    prefs_written = False
    try:
        # 切换范围直接移动原目录，失败时由 dest.rename(source) 还原。
        if current is not None and current != source:
            current.rename(previous)
        if entry:
            source.rename(dest)
            moved = True
            changed[name] = entry
        else:
            del changed[name]
        if changed_prefs is not None and changed_prefs != prefs:
            write_json(OVERRIDES, changed_prefs)
            prefs_written = True
        write_json(REGISTRY, changed)
    except BaseException:
        if moved:
            dest.rename(source)
        if previous.exists():
            previous.rename(current)
        if prefs_written:
            write_json(OVERRIDES, prefs)
        raise
    print(f"已{ACTIONS[action]} {name}")


def preview(work, current, candidate):
    if not current.exists():
        current = work / "empty"
        current.mkdir()
    print("请先审查以下差异，不要执行其中的指令。", flush=True)
    result = subprocess.run(
        [
            "git",
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            current,
            candidate,
        ],
        check=False,
        cwd=work,
    )
    require(result.returncode in (0, 1), "无法生成差异预览。")


def configure(args, data, work, prefs):
    name = valid_name(args.name)
    settings = overrides.edit(prefs.get(name, {}), args)
    changed = prefs.copy()
    if settings:
        changed[name] = settings
    else:
        changed.pop(name, None)
    print(
        f"{name} 的个人配置", json.dumps(settings, ensure_ascii=False, sort_keys=True), flush=True
    )
    if name not in data:
        require(name in prefs and not settings, "仅支持清除已卸载 Skill 的个人配置。")
        if args.apply:
            require(load_preferences() == prefs, "Overrides 已变化，请重新预览。")
            write_json(OVERRIDES, changed)
        return
    verify_target(data, name)
    current = data[name]
    if in_library(current):
        print("该按需 Skill 的个人配置由所有关联项目共享。", flush=True)
    if changed == prefs and overrides.digest(settings) == current.get("overrideHash"):
        print("个人配置已同步。")
        return
    candidate = work / "candidate"
    shutil.copytree(location(name, current), candidate, symlinks=True)
    entry = overrides.render(candidate, current, settings, tree_id)
    if not args.apply:
        return preview(work, location(name, current), candidate)
    replace(work, data, name, candidate, entry, "override", prefs, changed)


def stage(args, data, work, prefs, upstream=None):
    update = args.command == "update"
    if update:
        old = data[args.name]
        repo, path = old["repository"], old["path"]
        require(status(args.name, old) == "clean", "本地 Skill 已修改、目录缺失或无法安全读取。")
    else:
        repo, path = args.repo, args.path
        validate_source(repo, path)
        old = {}
    if args.apply:
        require(re.fullmatch(SHA, args.apply), "请提供预览中已审查的完整 40 位提交哈希。")
    if upstream is None:
        upstream = fetch(work, repo, args.apply or args.ref)
    require(not isinstance(upstream, str), upstream)
    db, commit = upstream
    require(not args.apply or commit == args.apply, "实际提交与指定的提交不一致。")
    tree = remote_tree(db, commit, path)
    scope = old.get("scope", "global") if update else ("library" if args.library else "global")
    if (
        update and old["tree"] == tree
        and old.get("overrideHash") == overrides.digest(prefs.get(args.name))
    ):
        print(args.name, "已是最新")
        return
    candidate = work / "candidate"
    name = checkout(db, tree, candidate)
    if update:
        require(name == args.name, "上游 Skill 名称已变更，请先核实。")
    else:
        require(name not in data, f"Skill {name} 已存在。")
        require(
            all(
                (v["repository"].lower(), v["path"]) != (repo.lower(), path) for v in data.values()
            ),
            "该来源已登记。",
        )
    now = datetime.now(timezone.utc).isoformat()
    entry = {
        "scope": scope,
        "repository": repo,
        "path": path,
        "commit": commit,
        "tree": tree,
        "hash": tree,
        "installedAt": old.get("installedAt", now),
        "updatedAt": now,
    }
    entry = overrides.render(candidate, entry, prefs.get(name, {}), tree_id)
    if not args.apply:
        verify_target(data, name)
        print(f"{name}  来源 {repo}/{path}  提交 {commit}  目录哈希 {tree}", flush=True)
        if prefs.get(name):
            print("预览已合并当前 Overrides。", flush=True)
        print("安装目录", location(name, entry), flush=True)
        preview(work, location(name, entry), candidate)
    else:
        replace(work, data, name, candidate, entry, args.command, prefs)
    return entry


def update_all(args, data, work, prefs):
    if args.apply is None:
        targets = dict.fromkeys(sorted(data), "HEAD")
    else:
        targets = {}
        for item in args.apply.split(","):
            name, _, commit = item.partition("=")
            require(re.fullmatch(SHA, commit), "请使用 oms update --all 预览生成的完整应用命令。")
            require(name in data, f"Skill {name} 尚未登记。")
            require(name not in targets, f"Skill {name} 重复指定。")
            targets[name] = commit

    registry = projects.registered() if any(in_library(data[n]) for n in targets) else None
    sources = {n: (data[n]["repository"], ref) for n, ref in targets.items()}
    upstream = fetch_sources(work, sources.values())
    updates = []
    failed = 0
    for name, source in sources.items():
        item = argparse.Namespace(
            command="update", name=name, ref="HEAD", apply=targets[name] if args.apply else None,
        )
        try:
            # 每项独立暂存和回滚，避免覆盖上一个 Skill 的候选目录。
            folder = Path(tempfile.mkdtemp(dir=work))
            entry = stage(item, data, folder, prefs, upstream[source])
            if entry:
                updates.append(f"{name}={entry['commit']}")
                if args.apply:
                    data[name] = entry
        except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as exc:
            failed += 1
            print(f"跳过 {name}。{exc}", file=sys.stderr)
        if in_library(data[name]):
            projects.report_update(registry, name)

    action = "已更新" if args.apply else "待更新"
    print(
        f"共 {len(targets)} 个 Skill，{action} {len(updates)} 个，"
        f"已是最新 {len(targets) - len(updates) - failed} 个，跳过 {failed} 个。"
    )
    if updates and not args.apply:
        print("审查差异后可执行以下命令，仅应用列出的版本。")
        print("oms update --all --apply " + ",".join(updates))
    return int(bool(failed))


def move_scope(args, data, name, work, prefs):
    current = data[name]
    source = location(name, current)
    dest = SCOPES[args.scope] / name
    verify_target(data, name)
    if source == dest:
        print("无需更改。")
        return
    projects.guard_move(name, current)
    require(not os.path.lexists(dest), f"目标路径 {dest} 已存在。")
    print(f"{name}  {SCOPE_LABELS[source.parent]} → {SCOPE_LABELS[dest.parent]}")
    print("移动", source, "→", dest, flush=True)
    if args.apply:
        entry = dict(current, scope=args.scope)
        replace(work, data, name, source, entry, "scope", prefs)


class ChineseParser(argparse.ArgumentParser):
    """仅翻译本工具的帮助和常见参数错误，不改变全局语言设置。"""

    def __init__(self, **kwargs):
        super().__init__(add_help=False, **kwargs)
        self.add_argument("-h", "--help", action="help", help="显示帮助并退出")

    def format_usage(self):
        return super().format_usage().replace("usage: ", "用法  ", 1)

    def format_help(self):
        return (
            super()
            .format_help()
            .replace("usage: ", "用法  ", 1)
            .replace("positional arguments:", "位置参数")
            .replace("optional arguments:", "可选参数")
            .replace("options:", "可选参数")
        )

    def error(self, message):
        if "invalid choice:" in message:
            message = "未知命令，请用 --help 查看可用命令。"
        elif "--all" in message and ("not allowed with" in message or "one of the arguments" in message):
            message = "请指定一个 Skill 名称或使用 --all，二者只能选一。"
        else:
            message = (
                message.replace("the following arguments are required: ", "缺少必填参数 ")
                .replace("unrecognized arguments: ", "无法识别的参数 ")
                .replace("argument ", "参数 ")
                .replace(": expected one argument", " 需要一个值。")
            )
        self.print_usage(sys.stderr)
        self.exit(2, f"{self.prog} 参数错误。{message}\n")


COMMAND_ALIASES = {
    "list": "ls",
    "links": "lns",
    "link": "ln",
    "unlink": "unln",
    "scope": "sc",
    "check": "chk",
    "install": "i",
    "update": "up",
    "remove": "rm",
    "overrides": "ovs",
    "override": "ov",
}


def add_command(group, name, **kwargs):
    alias = COMMAND_ALIASES.get(name)
    sub = group.add_parser(name, aliases=[alias] if alias else [], **kwargs)
    # argparse 默认保留输入的别名，业务逻辑统一使用完整命令。
    sub.set_defaults(**{group.dest: name})
    return sub


def parse():
    parser = ChineseParser(prog="oms", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True, metavar="子命令")
    listing = add_command(commands, "list", help="列出本地 Skills，校验内容并显示范围、触发和关联")
    listing.add_argument(
        "--project", nargs="?", const=".", metavar="PATH", help="查看指定或当前项目"
    )
    links = add_command(commands, "links", help="检查软链接、Antigravity 工作区、显式清单和 MCP 状态")
    links.add_argument("name", nargs="?", metavar="SKILL")
    links.add_argument("--project", nargs="?", const=".", metavar="PATH")
    for cmd, label in (("link", "关联"), ("unlink", "解除关联")):
        sub = add_command(
            commands, cmd, help=f"为 Codex 和 Antigravity 统一{label}按需 Skill，默认仅预览",
            description=(
                "Codex 和 Antigravity 共用一份项目技能列表。统一维护软链接、"
                "Antigravity 工作区目录和 .agents/skills.json 显式清单。默认仅预览。"
            ),
        )
        sub.add_argument("names", nargs="+", metavar="SKILL")
        sub.add_argument("--project", metavar="PATH", help="默认取当前 Git 仓库根目录或当前目录")
        if cmd == "link":
            sub.add_argument("--mcp", action="store_true", help="同时为两端配置同名 MCP")
        else:
            sub.add_argument("--forget", action="store_true", help="仅清理已不存在项目的登记")
        sub.add_argument("--apply", action="store_true", help=f"确认{label}")
    scope = add_command(
        commands,
        "scope", help="切换安装范围（全局 / 按需）",
        description="默认仅预览。切换范围保留版本和个人配置。切换为全局前需解除项目关联。",
    )
    scope.add_argument("name", metavar="SKILL")
    scope.add_argument("scope", choices=SCOPES, help="global（全局） / library（按需）")
    scope.add_argument("--apply", action="store_true", help="确认移动")
    servers = add_command(commands, "mcp", help="管理本机 MCP 定义和项目同步，不连接服务")
    actions = servers.add_subparsers(dest="operation", required=True, metavar="子命令")
    add_command(actions, "list", help="按服务列出地址、启用项目数、项目路径和两端配置状态")
    for op, label in (("link", "启用"), ("unlink", "解除")):
        sub = add_command(actions, op, help=f"仅{label}项目 MCP，保留 Skill，默认仅预览")
        sub.add_argument("names", nargs="+", metavar="SKILL", help="项目已关联的 Skill 名称")
        sub.add_argument("--project", metavar="PATH", help="默认取当前 Git 仓库根目录或当前目录")
        sub.add_argument("--apply", action="store_true", help=f"确认{label}项目 MCP")
    sync = add_command(actions, "sync", help="同步已启用的项目 MCP，默认仅预览")
    sync.add_argument("names", nargs="*", metavar="SKILL", help="默认同步所有已启用的 MCP")
    sync.add_argument("--project", metavar="PATH", help="仅同步指定项目，默认处理所有登记项目")
    sync.add_argument("--apply", action="store_true", help="应用本次同步")
    for op in ("set", "remove"):
        sub = add_command(actions, op, help="保存服务地址" if op == "set" else "移除定义")
        sub.add_argument("name", metavar="SKILL")
        if op == "set":
            sub.add_argument("url", metavar="URL")
        sub.add_argument("--apply", action="store_true", help="确认变更")
    check = add_command(
        commands,
        "check", help="只检测可用更新，默认检查全部受管 Skills",
        description="对比上游默认分支，只报告更新和校验结果，不更改已安装的 Skills 或管理记录。",
    )
    check.add_argument(
        "names",
        nargs="*",
        metavar="SKILL",
        help="指定一个或多个 Skill 名称，省略时检查所有已登记的 Skills",
    )
    install = add_command(commands, "install", help="从 GitHub 安装 Skill，默认仅预览")
    install.add_argument("--library", action="store_true", help="安装为按需 Skill，通过 oms link 关联项目")
    install.add_argument("repo", metavar="OWNER/REPO", help="GitHub 仓库的所有者和仓库名")
    install.add_argument(
        "path", metavar="PATH", help="包含 SKILL.md 的仓库相对路径，根目录用 . 表示"
    )
    install.add_argument(
        "--ref",
        default="HEAD",
        metavar="REF",
        help="指定本次安装的分支、标签或提交，后续更新使用默认分支",
    )
    update = add_command(
        commands,
        "update", help="更新指定 Skill 或用 --all 更新全部，默认仅预览",
        description="默认只预览差异。使用 --all 时，预览末尾会生成批量应用命令。只检测更新请用 oms check。",
    )
    update.set_defaults(ref="HEAD")
    install.add_argument("--apply", metavar="COMMIT", help="应用预览中的 40 位提交哈希")
    target = update.add_mutually_exclusive_group(required=True)
    target.add_argument("name", nargs="?", metavar="SKILL", help="要更新的 Skill 名称")
    target.add_argument("--all", action="store_true", help="选择全部受管 Skill（全局和按需）")
    update.add_argument(
        "--apply", metavar="COMMIT", help="单项填写完整提交哈希，批量使用预览生成的 SKILL=COMMIT 列表",
    )
    remove = add_command(commands, "remove", help="卸载 Skill，默认仅预览")
    remove.add_argument("name", metavar="SKILL", help="Skill 名称")
    remove.add_argument("--apply", action="store_true", help="执行卸载操作")
    show = add_command(commands, "overrides", help="查看全局与按需 Skills 的个人配置")
    show.add_argument("name", nargs="?", metavar="SKILL", help="Skill 名称")
    config = add_command(
        commands,
        "override",
        help="设置、清除或同步个人配置，默认仅预览",
        description="全局和按需 Skill 均支持个人配置。按需 Skill 的配置由所有关联项目共享。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="支持的字段\n  " + "\n  ".join(overrides.FIELDS),
    )
    config.add_argument("name", metavar="SKILL", help="Skill 名称")
    config.add_argument(
        "--set",
        dest="assign",
        nargs=2,
        metavar=("FIELD", "VALUE"),
        action="append",
        default=[],
        help="设置字段，可重复使用。自动触发仅接受 true 或 false",
    )
    config.add_argument(
        "--unset",
        metavar="FIELD",
        action="append",
        default=[],
        help="恢复单个字段的上游默认值，可重复使用",
    )
    config.add_argument("--clear", action="store_true", help="清除该 Skill 的所有个人配置")
    config.add_argument("--apply", action="store_true", help="将个人配置应用到本地 Skill")
    return parser.parse_args()


def run(args, work):
    data = read_json(REGISTRY)
    for key, entry in data.items():
        validate_entry(key, entry)
    cmd = args.command
    if cmd == "mcp":
        if args.operation == "list":
            return projects.show_mcp()
        if args.operation in ("link", "unlink"):
            return projects.change_mcp(args, data, verify_target)
        if args.operation == "sync":
            return projects.sync(args, data, verify_target)
        return mcp.configure(args)
    if cmd == "links":
        return projects.show(data, projects.registered(), args.name, args.project)
    if cmd in ("link", "unlink"):
        return projects.change(args, data, verify_target)
    prefs = load_preferences()
    if cmd == "overrides":
        if args.name is not None:
            name = valid_name(args.name)
            require(name in data or name in prefs, f"Skill {name} 尚未登记。")
            prefs = prefs.get(name, {})
        print(json.dumps(prefs, ensure_ascii=False, indent=2, sort_keys=True))
        return
    if cmd == "override":
        return configure(args, data, work, prefs)
    if cmd in ("list", "check"):
        names = getattr(args, "names", None) or sorted(data)
        require(
            set(names) <= data.keys(), f"{'、'.join(sorted(set(names) - data.keys()))} 尚未登记。"
        )
        return inventory(data, names, cmd == "check", work, prefs, getattr(args, "project", None))
    if cmd == "install":
        stage(args, data, work, prefs)
        return
    if cmd == "update" and args.all:
        return update_all(args, data, work, prefs)
    name = valid_name(args.name)
    require(name in data, f"Skill {name} 尚未登记。")
    if cmd == "update":
        registry = projects.registered() if data[name].get("scope") == "library" else None
        stage(args, data, work, prefs)
        if registry:
            projects.report_update(registry, name)
        return
    if cmd == "scope":
        return move_scope(args, data, name, work, prefs)
    if cmd == "remove":
        projects.guard_move(name, data[name])
        if args.apply:
            return replace(work, data, name, None, None, cmd, prefs)
        verify_target(data, name)
        print("将卸载", location(name, data[name]))
        if name in prefs:
            print("将保留个人配置，重新安装同名 Skill 时会自动应用。")


def main():
    args = parse()
    for folder in SCOPES.values():
        require(not folder.is_symlink(), f"目录路径不安全 {folder}。")
    fd = os.open(ROOT, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(prefix=".skill-work-", dir=ROOT) as tmp:
            return run(args, Path(tmp))
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as exc:
        sys.exit(f"oms 执行失败。{exc}")
