"""本地技能库的项目关联、状态查询和 MCP 登记。"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

import antigravity_manifest as manifest
import antigravity_workspace as antigravity
import project_mcp as mcp
from project_files import Plan, check_git_tracking, checked, project_root, read
from skill_store import (
    LIBRARY,
    PROJECTS,
    json_bytes,
    location,
    require,
    unique_keys,
    valid_name,
)


WORKSPACES = "antigravityWorkspaces"


@dataclass
class Registry:
    projects: dict
    workspaces: set[str]

    def dump(self):
        items = dict(self.projects)
        if self.workspaces:
            items[WORKSPACES] = sorted(self.workspaces)
        return json_bytes(items)


def load(raw=None):
    items = json.loads(raw, object_pairs_hook=unique_keys) if raw is not None else {}
    error = "projects.json 登记格式无效。"
    require(isinstance(items, dict), error)
    identities = items.pop(WORKSPACES, [])
    require(manifest.strings(identities), error)
    workspaces = set(identities)
    for root, entry in items.items():
        require(
            Path(root).is_absolute()
            and ".." not in Path(root).parts
            and isinstance(entry, dict)
            and isinstance(entry.get("skills"), dict),
            error,
        )
        manifest.validate(entry)
        # 旧版由某个根目录持有 ID。读取时合并，下次实际变更时再迁移。
        if "antigravityLibrary" in entry:
            owner = entry.pop("antigravityLibrary")
            require(isinstance(owner, str) and bool(owner), error)
            workspaces.add(owner)
        created = entry.get("created", {})
        require(
            isinstance(created, dict)
            and all(k in mcp.CLIENTS and v in ("file", "section") for k, v in created.items()),
            error,
        )
        for name, info in entry["skills"].items():
            valid_name(name)
            require(isinstance(info, dict), error)
            owners = info.get("mcp", {})
            require(
                isinstance(owners, dict)
                and all(
                    k in mcp.CLIENTS
                    and isinstance(v, str)
                    and re.fullmatch("external|[a-f0-9]{64}", v)
                    for k, v in owners.items()
                ),
                error,
            )
    return Registry(items, workspaces)


def registered():
    return load(read(PROJECTS))


def users(projects, name):
    return sorted(Path(p) for p, entry in projects.items() if name in entry["skills"])


def guard_move(name, entry):
    paths = users(registered().projects, name)
    for root in (".gemini/config/skills", ".claude/skills", ".codex/skills", ".cursor/skills"):
        folder = Path.home() / root
        if folder.is_dir():
            paths.extend(
                p
                for p in folder.iterdir()
                if p.is_symlink() and p.resolve() == location(name, entry)
            )
    require(not paths, "请先解除以下关联：" + "、".join(map(str, paths)))


def skill_link(root, name):
    return root / ".agents/skills" / name


def link_state(root, name):
    if not root.is_dir():
        return "项目路径失效"
    try:
        path = checked(skill_link(root, name))
        if path.is_symlink():
            if path.resolve() != LIBRARY / name:
                return "目标不匹配"
            return "正常" if (path / "SKILL.md").is_file() else "源目录缺失"
        return "同名文件或目录" if path.exists() else "链接缺失"
    except (OSError, RuntimeError, ValueError):
        return "路径异常"


def client_records(root, client):
    relative, key, _ = mcp.CLIENTS[client]
    try:
        return mcp.parse(client, read(root / relative)).get(key, {})
    except (ValueError, TypeError, OSError, RuntimeError):
        return None


def client_status(records, client, name, owner, servers):
    if owner is None:
        return "未登记"
    if records is None:
        return "配置异常"
    return mcp.state(records.get(name), owner, servers.get(name, {}).get("url"), client)


class Inspection:
    """一次读取工作区目录和各项目清单，逐个技能比较双端状态。"""

    def __init__(self, registry):
        self.registry = registry
        self.catalog = antigravity.discover()
        self.cache = {}

    def inspect(self, root):
        if root not in self.cache:
            workspace, error = antigravity.match(self.catalog, root)
            label = antigravity.status(workspace, error, self.registry.workspaces)
            states, default = manifest.inspect(root)
            self.cache[root] = label, bool(workspace and workspace.libraries), states, default
        return self.cache[root]

    def state(self, root, name):
        link = link_state(root, name)
        if link == "项目路径失效":
            return link, False
        label, ready, states, default = self.inspect(root)
        explicit = states.get(name, default)
        ok = link == "正常" and ready and explicit == "已显式列出"
        return f"{link} · Antigravity {label} · {explicit}", ok

    def issues(self, paths, name):
        for root in paths:
            detail, ok = self.state(root, name)
            if not ok:
                yield f"{root} {detail}"

    def manual(self, root, known, only):
        _, _, states, _ = self.inspect(root)
        for name in sorted(states.keys() - known.keys()):
            if states[name] == "已显式列出" and (not only or name == only):
                yield name, "Antigravity 手动清单，未登记，仍可能加载"


def report_update(registry, name):
    paths = users(registry.projects, name)
    if paths:
        issues = list(Inspection(registry).issues(paths, name))
        print(f"{name} 关联 {len(paths)} 个项目，双端同步异常 {len(issues)} 个。")
        for issue in issues:
            print(" ", issue, "请核实后重新执行 link。")


def describe(root, name, info, servers, inspection):
    state, _ = inspection.state(root, name)
    parts = [state]
    if state == "项目路径失效":
        return state
    for client, owner in info.get("mcp", {}).items():
        status = client_status(client_records(root, client), client, name, owner, servers)
        parts.append(f"{client} MCP {status}")
    return " · ".join(parts)


def show_mcp():
    """按服务汇总已登记的 MCP，每个项目的客户端文件只解析一次。"""
    servers = mcp.definitions()
    groups = {name: [] for name in servers}
    for path, entry in sorted(registered().projects.items()):
        root = Path(path)
        records = {}
        for name, info in entry["skills"].items():
            owners = info.get("mcp")
            if not owners:
                continue
            rows = groups.setdefault(name, [])
            if not root.is_dir():
                rows.append((path, "项目路径失效", False))
                continue
            for client in owners:
                if client not in records:
                    records[client] = client_records(root, client)
            statuses = {
                client: client_status(records.get(client), client, name, owners.get(client), servers)
                for client in mcp.CLIENTS
            }
            enabled = any(s in ("正常", "已有配置") for s in statuses.values())
            detail = " · ".join(f"{c.capitalize()} {s}" for c, s in statuses.items())
            rows.append((path, detail, enabled))
    if not groups:
        print("尚未定义 MCP。")
    for name, rows in sorted(groups.items()):
        url = servers.get(name, {}).get("url", "定义缺失")
        count = sum(enabled for _, _, enabled in rows)
        summary = f"已启用 {count} 个项目"
        if count < len(rows):
            summary += f" · 另有 {len(rows) - count} 个项目需检查"
        print(name, url, summary, sep="\t")
        for path, detail, _ in rows:
            print(f"  {path}\n    {detail}")


def local_skills(root, known, only=None):
    folder = checked(root / ".agents/skills")
    if not folder.is_dir():
        return
    for path in sorted(folder.iterdir()):
        if path.name in known or (only and path.name != only):
            continue
        if path.is_symlink():
            yield path.name, "未登记链接", os.readlink(path)
        elif (path / "SKILL.md").is_file():
            yield path.name, "项目自有"


def project_rows(root, registry, name=None):
    servers = mcp.definitions()
    inspection = Inspection(registry)
    known = registry.projects.get(str(root), {}).get("skills", {})
    for item, info in sorted(known.items()):
        if not name or item == name:
            yield item, "已关联", describe(root, item, info, servers, inspection)
    yield from local_skills(root, known, name)
    yield from inspection.manual(root, known, name)


def show(data, registry, name=None, project=None):
    if project is not None:
        root = project_root(project)
        print("项目", root)
        for row in project_rows(root, registry, name):
            print(*row, sep="\t")
        return
    projects = registry.projects
    servers = mcp.definitions()
    inspection = Inspection(registry)
    antigravity.show_pending(inspection.catalog, registry)
    names = {n for n, row in data.items() if location(n, row).parent == LIBRARY}
    for entry in projects.values():
        names.update(entry["skills"])
    if name:
        require(name in names, f"未找到按需 Skill {name} 的记录。")
    if not names:
        print("暂无按需 Skill 或项目关联。")
    for item in [name] if name else sorted(names):
        paths = users(projects, item)
        print(item, f"{len(paths)} 个项目" if paths else "未关联", sep="\t")
        for root in paths:
            info = projects[str(root)]["skills"][item]
            print(" ", root, describe(root, item, info, servers, inspection))


def prune_containers(entry):
    created = entry.get("created", {})
    for client in list(created):
        if not any(client in info.get("mcp", {}) for info in entry["skills"].values()):
            del created[client]
    if not created:
        entry.pop("created", None)


def plan_mcp(plan, root, entry, names, operation, definitions):
    """link 可新增服务，sync 和 unlink 仅处理每个客户端已有的登记。"""
    urls = {}
    if operation != "unlink":
        for name in names:
            require(name in definitions, f"未定义 MCP {name}，请先用 mcp set 添加地址。")
            urls[name] = definitions[name]["url"]
    configs = []
    for client, (relative, _, _) in mcp.CLIENTS.items():
        selected = [
            n
            for n in names
            if operation == "link" or client in entry["skills"][n].get("mcp", {})
        ]
        if not selected:
            continue
        file = root / relative
        raw = read(file)
        result = mcp.edit(client, raw, entry, selected, urls, operation)
        plan.change(file, raw, result)
        if operation == "unlink":
            for name in selected:
                info = entry["skills"][name]
                del info["mcp"][client]
                if not info["mcp"]:
                    del info["mcp"]
        configs.append(file)
    if operation == "unlink" and configs:
        prune_containers(entry)
    return configs


def finish(plan, before, registry, apply):
    if registry != load(before):
        after = registry.dump()
        require(load(after) == registry, "项目登记无法无损写入。")
        plan.change(PROJECTS, before, after)
    if not plan.links and not plan.files:
        print("无需更改。")
    elif apply:
        plan.apply()
        print("已应用项目变更。")
    else:
        print("仅预览，使用 --apply 应用。")


def check_mcp_skill(root, name, data):
    require(
        name in data and location(name, data[name]) == LIBRARY / name,
        f"{name} 未登记为按需 Skill。",
    )
    state = link_state(root, name)
    require(state == "正常", f"{name} {state}，请先检查项目关联。")


def change_mcp(args, data, verify):
    """只编辑指定项目的 MCP 配置和登记，不创建或移除 Skill 链接。"""
    root = project_root(args.project or ".")
    print("项目", root)
    names = list(dict.fromkeys(valid_name(n) for n in args.names))
    before = read(PROJECTS)
    registry = load(before)
    entry = registry.projects.get(str(root))
    linking = args.operation == "link"
    for name in names:
        require(entry and name in entry["skills"], f"本项目未关联 Skill {name}。")
        if linking:
            check_mcp_skill(root, name, data)
            verify(data, name)
        elif not entry["skills"][name].get("mcp"):
            print("  未登记项目 MCP", name)
            continue
        action = "启用" if linking else "解除"
        print(f"  {action}项目 MCP {name}，保留 Skill")

    plan = Plan()
    definitions = mcp.definitions() if linking else {}
    configs = plan_mcp(plan, root, entry, names, args.operation, definitions)
    if configs:
        check_git_tracking(root, [], configs)
    finish(plan, before, registry, args.apply)


def sync(args, data, verify):
    requested = {valid_name(n) for n in args.names}
    only = str(project_root(args.project)) if args.project is not None else None
    before = read(PROJECTS)
    registry = load(before)
    definitions = mcp.definitions()
    plan = Plan()
    verified = set()
    for path, entry in sorted(registry.projects.items()):
        if only is not None and path != only:
            continue
        names = sorted(
            name
            for name, info in entry["skills"].items()
            if info.get("mcp") and (not requested or name in requested)
        )
        if not names:
            continue
        print("项目", path)
        root = Path(path)
        require(root.is_dir() and project_root(root) == root, f"项目路径失效或已变化 {root}。")
        for name in names:
            check_mcp_skill(root, name, data)
            if name not in verified:
                verify(data, name)
                verified.add(name)
        configs = plan_mcp(plan, root, entry, names, "sync", definitions)
        check_git_tracking(root, [], configs)
    if requested - verified:
        print("未找到已启用的 MCP", "、".join(sorted(requested - verified)))
    finish(plan, before, registry, args.apply)


def plan_links(plan, root, records, names, linking, data, verify):
    """link 同时补回其他缺失链接，unlink 只删除明确指定的链接。"""
    selected = set(names)
    for name in sorted(selected | records.keys()):
        state = link_state(root, name)
        if not linking and name not in selected:
            if state != "正常":
                print("  剩余关联", name, state, "请核实后重新执行 link。")
            continue
        path = checked(skill_link(root, name))
        target = LIBRARY / name
        missing = state == "链接缺失"
        require(
            missing or (name in records and state in ("正常", "源目录缺失")),
            f"保留同名文件、未登记链接或目标不匹配的路径 {path}。",
        )
        if linking:
            require(
                name in data and location(name, data[name]) == target,
                f"{name} 未登记为按需 Skill，请先使用 oms install --library 或 oms scope {name} library。",
            )
            if name in selected or missing:
                verify(data, name)
            if missing:
                plan.links.append((path, str(target), None))
                print("  关联", path, "→", target)
            else:
                require(state == "正常", f"{name} {state}。")
                print("  已关联", name)
            records.setdefault(name, {})
        elif missing:
            print("  链接已缺失，清理登记", name)
        else:
            identity = path.lstat()
            require(path.resolve() == target, f"链接目标已变化 {path}。")
            plan.links.append((path, os.readlink(path), identity))
            print("  解除", path)


def change(args, data, verify):
    linking = args.command == "link"
    names = list(dict.fromkeys(valid_name(n) for n in args.names))
    before = read(PROJECTS)
    registry = load(before)
    forget = getattr(args, "forget", False)
    if forget:
        require(args.project is not None, "清除失效记录需要指定 --project。")
        root = Path(args.project).expanduser().absolute()
        require(not os.path.lexists(root), "项目仍存在，请用 unlink 解除关联。")
    else:
        root = project_root(args.project or ".")
    print("项目", root)
    entry = registry.projects.setdefault(str(root), {"skills": {}})
    records = entry["skills"]
    plan = Plan()
    if not linking:
        for name in names:
            require(name in records, f"{name} 未在本项目登记，保留项目文件。")

    configs = []
    if not forget:
        plan_links(plan, root, records, names, linking, data, verify)
        if not linking or args.mcp:
            definitions = mcp.definitions() if linking else {}
            configs = plan_mcp(plan, root, entry, names, args.command, definitions)
    if not linking:
        for name in names:
            del records[name]

    if forget:
        print("  仅清除失效登记", "、".join(names))
        prune_containers(entry)
        if manifest.KEY in entry:
            state = entry[manifest.KEY]
            state["added"] = [n for n in state["added"] if n in records]
        if registry.workspaces:
            print("  保留受管工作区 ID，使用 links 核实剩余引用。")
    else:
        antigravity.plan_library(plan, root, registry, linking)
        protected = plan.files.keys() & {root / manifest.RELATIVE}
        touched = set(names) | {path.name for path, _, _ in plan.links}
        check_git_tracking(root, touched, configs, protected=protected)
    if not records:
        del registry.projects[str(root)]
    finish(plan, before, registry, args.apply)
