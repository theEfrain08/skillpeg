"""Match Antigravity desktop projects by workspace. Manage only the library folder resource."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import antigravity_manifest as manifest
from .project_files import checked, read
from .skill_store import LIBRARY, require, unique_keys

RESOURCE = {"folderUri": LIBRARY.as_uri()}
NO_PROJECT = "No matching project"


def folder(resource):
    """Match local folders only. Ignore remote resources, branch environments, and display names."""
    require(isinstance(resource, dict), "Invalid project resource")
    item = resource.get("gitFolder", resource)
    require(isinstance(item, dict), "Invalid Git folder")
    uri = item.get("folderUri")
    if uri is None:
        return None
    require(isinstance(uri, str), "Invalid folder URI")
    parsed = urlsplit(uri)
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return None
    require(
        not parsed.query and not parsed.fragment and parsed.path.startswith("/")
        and not re.search(r"%(?![0-9a-fA-F]{2})", parsed.path),
        "Invalid local folder URI",
    )
    return Path(unquote(parsed.path, errors="strict")).resolve()


@dataclass
class Workspace:
    file: Path
    raw: bytes
    data: dict
    roots: set[Path]
    libraries: list

    @property
    def label(self):
        return f"{self.data.get('name', self.file.stem)} ({self.file.stem})"

    def save(self, plan, add):
        resources = self.data["projectResources"]["resources"]
        if add:
            resources.append(RESOURCE)
        else:
            resources.remove(RESOURCE)
        # Keep desktop field order and indentation. Preserve resources, environments, and permissions.
        after = json.dumps(self.data, ensure_ascii=False, indent=2, allow_nan=False).encode()
        if self.raw.endswith(b"\n"):
            after += b"\n"
        plan.change(self.file, self.raw, after)


def discover():
    directory = Path.home() / ".gemini/config/projects"
    workspaces = []
    try:
        if not os.path.lexists(directory):
            return [], None
        require(checked(directory).resolve() == directory, "Project configuration directory contains a symlink")
        for file in sorted(directory.iterdir()):
            if file.suffix != ".json":
                continue
            raw = read(file)
            require(raw is not None, f"{file.name} changed")
            data = json.loads(raw, object_pairs_hook=unique_keys)
            require(isinstance(data, dict) and data.get("id") == file.stem, f"Invalid ID in {file.name}")
            group = data.get("projectResources", {})
            require(isinstance(group, dict), f"Invalid resources in {file.name}")
            resources = group.get("resources", [])
            require(isinstance(resources, list), f"Invalid resource list in {file.name}")
            paths = [folder(item) for item in resources]
            libraries = [item for item, path in zip(resources, paths) if path == LIBRARY]
            roots = set(paths) - {None, LIBRARY}
            workspaces.append(Workspace(file, raw, data, roots, libraries))
    except (ValueError, OSError, RuntimeError) as exc:
        # Leave client settings alone if the match is uncertain. Symlinks can still work independently.
        return [], f"Cannot verify project settings ({exc})"
    return workspaces, None


def match(catalog, root):
    workspaces, error = catalog
    if error:
        return None, error
    found = [w for w in workspaces if root in w.roots]
    if not found:
        return None, NO_PROJECT
    if len(found) > 1:
        return None, "Multiple matching projects: " + ", ".join(w.label for w in found)
    workspace = found[0]
    if len(workspace.libraries) > 1:
        return None, f"Duplicate library folders in {workspace.label}"
    return workspace, None


def status(workspace, error, owners):
    if error:
        return error
    if not workspace.libraries:
        return "Library not added"
    if workspace.libraries == [RESOURCE] and workspace.file.stem in owners:
        return "Library added (managed)"
    return "Library added (preconfigured)"


def show_pending(catalog, registry):
    """Keep workspace IDs without managed links until verification or a later unlink."""
    if not registry.workspaces:
        return
    workspaces, error = catalog
    active = {
        w.file.stem for w in workspaces
        if any(registry.projects.get(str(root), {}).get("skills") for root in w.roots)
    }
    for identity in sorted(registry.workspaces - active):
        print("Antigravity: Verify managed folder", identity, error or "Check for manual references or leftover folders.")


def dependency(plan, workspace, projects):
    """Check references across all roots after changes, including manual manifests and symlinks."""
    removed = {path for path, _, identity in plan.links if identity is not None}
    for root in sorted(workspace.roots):
        if projects.get(str(root), {}).get("skills"):
            return f"Links remain in {root}"
        try:
            file = root / manifest.RELATIVE
            raw = plan.files[file][1] if file in plan.files else read(file)
            if manifest.parse(root, raw)[1] is not None:
                return f"Manual manifest remains at {file}"
            folder = checked(root / ".agents/skills")
            if not os.path.lexists(folder):
                continue
            require(folder.is_dir() and not folder.is_symlink(), f"Cannot verify {folder}")
            for path in folder.iterdir():
                if path not in removed and path.is_symlink() and path.resolve().is_relative_to(LIBRARY):
                    return f"Manual symlink remains at {path}"
        except (OSError, RuntimeError, ValueError) as exc:
            return f"Cannot verify {root} ({exc})"
    return None


def plan_library(plan, root, registry, linking):
    projects, owners = registry.projects, registry.workspaces
    entry = projects[str(root)]
    workspace, error = match(discover(), root)
    if manifest.KEY in entry or workspace:
        manifest.sync(plan, root, entry)
    if error:
        if entry["skills"] and error == NO_PROJECT:
            print(
                f"  Antigravity: {error}. Client sync is incomplete. Create a project in the Antigravity app, "
                f"add the folder {root}, then rerun oms link."
            )
        elif entry["skills"] or owners:
            print(f"  Antigravity: {error}. Keeping desktop settings and folder records pending review.")
        return

    identity = workspace.file.stem
    print("  Antigravity", workspace.label)
    if entry["skills"]:
        if workspace.libraries:
            print("  Keep existing library folder", LIBRARY)
        elif linking:
            print("  Add workspace folder", LIBRARY)
            workspace.save(plan, add=True)
            owners.add(identity)
        else:
            print("  Antigravity: Library not added. Rerun oms link for the remaining links.")
        return

    if identity not in owners:
        return
    if not workspace.libraries:
        owners.remove(identity)
        return
    if workspace.libraries != [RESOURCE]:
        print("  Library entry changed. Keep the client settings and stop managing this folder.")
        owners.remove(identity)
        return
    reason = dependency(plan, workspace, projects)
    if reason:
        print("  Keep library folder. " + reason)
        return
    print("  Remove managed workspace folder", LIBRARY, "(keep files on disk)")
    workspace.save(plan, add=False)
    owners.remove(identity)
