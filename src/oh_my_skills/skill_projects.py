"""Project links, status checks, and MCP records for the local skill library."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

from . import antigravity_manifest as manifest
from . import antigravity_workspace as antigravity
from . import project_mcp as mcp
from .project_files import Plan, check_git_tracking, checked, project_root, read
from .skill_store import (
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
    error = "Invalid registry format in projects.json."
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
        # Older records kept IDs under individual roots. Merge on read and migrate on the next write.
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
    require(not paths, "Unlink these paths first: " + ", ".join(map(str, paths)))


def skill_link(root, name):
    return root / ".agents/skills" / name


def link_state(root, name):
    if not root.is_dir():
        return "Invalid project path"
    try:
        path = checked(skill_link(root, name))
        if path.is_symlink():
            if path.resolve() != LIBRARY / name:
                return "Target mismatch"
            return "OK" if (path / "SKILL.md").is_file() else "Missing source directory"
        return "Name conflict" if path.exists() else "Missing link"
    except (OSError, RuntimeError, ValueError):
        return "Invalid path"


def client_records(root, client):
    relative, key, _ = mcp.CLIENTS[client]
    try:
        return mcp.parse(client, read(root / relative)).get(key, {})
    except (ValueError, TypeError, OSError, RuntimeError):
        return None


def client_status(records, client, name, owner, servers):
    if owner is None:
        return "Unregistered"
    if records is None:
        return "Invalid configuration"
    return mcp.state(records.get(name), owner, servers.get(name, {}).get("url"), client)


class Inspection:
    """Read workspaces and manifests once, then compare both clients for each skill."""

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
        if link == "Invalid project path":
            return link, False
        label, ready, states, default = self.inspect(root)
        explicit = states.get(name, default)
        ok = link == "OK" and ready and explicit == "Explicitly listed"
        return f"{link} · Antigravity {label} · {explicit}", ok

    def issues(self, paths, name):
        for root in paths:
            detail, ok = self.state(root, name)
            if not ok:
                yield f"{root} {detail}"

    def manual(self, root, known, only):
        _, _, states, _ = self.inspect(root)
        for name in sorted(states.keys() - known.keys()):
            if states[name] == "Explicitly listed" and (not only or name == only):
                yield name, "Unregistered manual Antigravity manifest entry. This skill may still load."


def report_update(registry, name):
    paths = users(registry.projects, name)
    if paths:
        issues = list(Inspection(registry).issues(paths, name))
        print(f"{name}  Linked projects: {len(paths)}  Client sync issues: {len(issues)}")
        for issue in issues:
            print(" ", issue, "Check the project and rerun oms link.")


def describe(root, name, info, servers, inspection):
    state, _ = inspection.state(root, name)
    parts = [state]
    if state == "Invalid project path":
        return state
    for client, owner in info.get("mcp", {}).items():
        status = client_status(client_records(root, client), client, name, owner, servers)
        parts.append(f"{client} MCP {status}")
    return " · ".join(parts)


def show_mcp():
    """Group MCP records by service, parsing each project's client files once."""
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
                rows.append((path, "Invalid project path", False))
                continue
            for client in owners:
                if client not in records:
                    records[client] = client_records(root, client)
            statuses = {
                client: client_status(records.get(client), client, name, owners.get(client), servers)
                for client in mcp.CLIENTS
            }
            enabled = any(s in ("OK", "Preconfigured") for s in statuses.values())
            detail = " · ".join(f"{c.capitalize()} {s}" for c, s in statuses.items())
            rows.append((path, detail, enabled))
    if not groups:
        print("No MCP servers defined.")
    for name, rows in sorted(groups.items()):
        url = servers.get(name, {}).get("url", "Missing definition")
        count = sum(enabled for _, _, enabled in rows)
        summary = f"Enabled projects: {count}"
        if count < len(rows):
            summary += f" · Projects needing review: {len(rows) - count}"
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
            yield path.name, "Unregistered link", os.readlink(path)
        elif (path / "SKILL.md").is_file():
            yield path.name, "Project-owned"


def project_rows(root, registry, name=None):
    servers = mcp.definitions()
    inspection = Inspection(registry)
    known = registry.projects.get(str(root), {}).get("skills", {})
    for item, info in sorted(known.items()):
        if not name or item == name:
            yield item, "Linked", describe(root, item, info, servers, inspection)
    yield from local_skills(root, known, name)
    yield from inspection.manual(root, known, name)


def show(data, registry, name=None, project=None):
    if project is not None:
        root = project_root(project)
        print("Project", root)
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
        require(name in names, f"No record for on-demand skill {name}.")
    if not names:
        print("No on-demand skills or project links.")
    for item in [name] if name else sorted(names):
        paths = users(projects, item)
        print(item, f"{len(paths)} project{'s' if len(paths) != 1 else ''}" if paths else "Unlinked", sep="\t")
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
    """Only link can add servers. Sync and unlink use existing records for each client."""
    urls = {}
    if operation != "unlink":
        for name in names:
            require(name in definitions, f"Undefined MCP server: {name}. Add a URL with oms mcp set first.")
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
        require(load(after) == registry, "Cannot save the project registry without data loss.")
        plan.change(PROJECTS, before, after)
    if not plan.links and not plan.files:
        print("No changes needed.")
    elif apply:
        plan.apply()
        print("Project changes applied.")
    else:
        print("Preview only. Use --apply to save changes.")


def check_mcp_skill(root, name, data):
    require(
        name in data and location(name, data[name]) == LIBRARY / name,
        f"{name} is not registered as an on-demand skill.",
    )
    state = link_state(root, name)
    require(state == "OK", f"{name}: {state}. Check the project link first.")


def change_mcp(args, data, verify):
    """Edit MCP settings and records for one project without changing skill links."""
    root = project_root(args.project or ".")
    print("Project", root)
    names = list(dict.fromkeys(valid_name(n) for n in args.names))
    before = read(PROJECTS)
    registry = load(before)
    entry = registry.projects.get(str(root))
    linking = args.operation == "link"
    for name in names:
        require(entry and name in entry["skills"], f"Skill {name} is not linked to this project.")
        if linking:
            check_mcp_skill(root, name, data)
            verify(data, name)
        elif not entry["skills"][name].get("mcp"):
            print("  No project MCP record for", name)
            continue
        action = "Enable" if linking else "Disable"
        print(f"  {action} project MCP server {name} and keep the skill")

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
        print("Project", path)
        root = Path(path)
        require(root.is_dir() and project_root(root) == root, f"Invalid or changed project path: {root}")
        for name in names:
            check_mcp_skill(root, name, data)
            if name not in verified:
                verify(data, name)
                verified.add(name)
        configs = plan_mcp(plan, root, entry, names, "sync", definitions)
        check_git_tracking(root, [], configs)
    if requested - verified:
        print("No enabled MCP servers found for", ", ".join(sorted(requested - verified)))
    finish(plan, before, registry, args.apply)


def plan_links(plan, root, records, names, linking, data, verify):
    """Link repairs other missing links. Unlink removes only the requested ones."""
    selected = set(names)
    for name in sorted(selected | records.keys()):
        state = link_state(root, name)
        if not linking and name not in selected:
            if state != "OK":
                print("  Remaining link", name, state, "Check the project and rerun oms link.")
            continue
        path = checked(skill_link(root, name))
        target = LIBRARY / name
        missing = state == "Missing link"
        require(
            missing or (name in records and state in ("OK", "Missing source directory")),
            f"Keeping conflicting file, unregistered link, or mismatched target: {path}",
        )
        if linking:
            require(
                name in data and location(name, data[name]) == target,
                f"{name} is not registered as an on-demand skill. Use oms install --library or oms scope {name} library first.",
            )
            if name in selected or missing:
                verify(data, name)
            if missing:
                plan.links.append((path, str(target), None))
                print("  Link", path, "→", target)
            else:
                require(state == "OK", f"{name}: {state}")
                print("  Already linked", name)
            records.setdefault(name, {})
        elif missing:
            print("  Link already missing. Clear record for", name)
        else:
            identity = path.lstat()
            require(path.resolve() == target, f"Link target changed: {path}")
            plan.links.append((path, os.readlink(path), identity))
            print("  Unlink", path)


def change(args, data, verify):
    linking = args.command == "link"
    names = list(dict.fromkeys(valid_name(n) for n in args.names))
    before = read(PROJECTS)
    registry = load(before)
    forget = getattr(args, "forget", False)
    if forget:
        require(args.project is not None, "Specify --project to forget a stale record.")
        root = Path(args.project).expanduser().absolute()
        require(not os.path.lexists(root), "The project still exists. Use oms unlink to remove the link.")
    else:
        root = project_root(args.project or ".")
    print("Project", root)
    entry = registry.projects.setdefault(str(root), {"skills": {}})
    records = entry["skills"]
    plan = Plan()
    if not linking:
        for name in names:
            require(name in records, f"{name} is not registered for this project. Keeping project files.")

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
        print("  Forget stale records only:", ", ".join(names))
        prune_containers(entry)
        if manifest.KEY in entry:
            state = entry[manifest.KEY]
            state["added"] = [n for n in state["added"] if n in records]
        if registry.workspaces:
            print("  Keep the managed workspace ID. Use oms links to check remaining references.")
    else:
        antigravity.plan_library(plan, root, registry, linking)
        protected = plan.files.keys() & {root / manifest.RELATIVE}
        touched = set(names) | {path.name for path, _, _ in plan.links}
        check_git_tracking(root, touched, configs, protected=protected)
    if not records:
        del registry.projects[str(root)]
    finish(plan, before, registry, args.apply)
