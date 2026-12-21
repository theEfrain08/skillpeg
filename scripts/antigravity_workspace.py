"""按本地工作区匹配 Antigravity 桌面项目，只维护技能库目录资源。"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlsplit

import antigravity_manifest as manifest
from project_files import checked, read
from skill_store import LIBRARY, require, unique_keys

RESOURCE = {"folderUri": LIBRARY.as_uri()}
NO_PROJECT = "未匹配项目"


def folder(resource):
    """只认本机文件夹，不将远程资源、分支环境或显示名称用于匹配。"""
    require(isinstance(resource, dict), "项目资源格式异常")
    item = resource.get("gitFolder", resource)
    require(isinstance(item, dict), "Git 文件夹格式异常")
    uri = item.get("folderUri")
    if uri is None:
        return None
    require(isinstance(uri, str), "文件夹 URI 格式异常")
    parsed = urlsplit(uri)
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return None
    require(
        not parsed.query and not parsed.fragment and parsed.path.startswith("/")
        and not re.search(r"%(?![0-9a-fA-F]{2})", parsed.path),
        "本地文件夹 URI 格式异常",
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
        # 沿用桌面端的字段顺序和缩进，不改动其他资源、环境和权限。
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
        require(checked(directory).resolve() == directory, "项目配置目录含符号链接")
        for file in sorted(directory.iterdir()):
            if file.suffix != ".json":
                continue
            raw = read(file)
            require(raw is not None, f"{file.name} 已变化")
            data = json.loads(raw, object_pairs_hook=unique_keys)
            require(isinstance(data, dict) and data.get("id") == file.stem, f"{file.name} 标识异常")
            group = data.get("projectResources", {})
            require(isinstance(group, dict), f"{file.name} 资源格式异常")
            resources = group.get("resources", [])
            require(isinstance(resources, list), f"{file.name} 资源列表异常")
            paths = [folder(item) for item in resources]
            libraries = [item for item, path in zip(resources, paths) if path == LIBRARY]
            roots = set(paths) - {None, LIBRARY}
            workspaces.append(Workspace(file, raw, data, roots, libraries))
    except (ValueError, OSError, RuntimeError) as exc:
        # 不能确认唯一匹配时不写客户端配置，仍允许独立使用软链接。
        return [], f"项目配置无法核实（{exc}）"
    return workspaces, None


def match(catalog, root):
    workspaces, error = catalog
    if error:
        return None, error
    found = [w for w in workspaces if root in w.roots]
    if not found:
        return None, NO_PROJECT
    if len(found) > 1:
        return None, "匹配多个项目 " + "、".join(w.label for w in found)
    workspace = found[0]
    if len(workspace.libraries) > 1:
        return None, f"{workspace.label} 技能库目录重复"
    return workspace, None


def status(workspace, error, owners):
    if error:
        return error
    if not workspace.libraries:
        return "未添加技能库"
    if workspace.libraries == [RESOURCE] and workspace.file.stem in owners:
        return "技能库已添加（受管）"
    return "技能库已添加（已有配置）"


def show_pending(catalog, registry):
    """没有受管关联的工作区仍保留 ID，等待核实或下次解除关联。"""
    if not registry.workspaces:
        return
    workspaces, error = catalog
    active = {
        w.file.stem for w in workspaces
        if any(registry.projects.get(str(root), {}).get("skills") for root in w.roots)
    }
    for identity in sorted(registry.workspaces - active):
        print("Antigravity 受管目录待核实", identity, error or "请检查手动引用或残留目录。")


def dependency(plan, workspace, projects):
    """核对整组根目录变更后的引用，包含没有登记的手动清单和软链接。"""
    removed = {path for path, _, identity in plan.links if identity is not None}
    for root in sorted(workspace.roots):
        if projects.get(str(root), {}).get("skills"):
            return f"仍有关联 {root}"
        try:
            file = root / manifest.RELATIVE
            raw = plan.files[file][1] if file in plan.files else read(file)
            if manifest.parse(root, raw)[1] is not None:
                return f"仍有手动清单 {file}"
            folder = checked(root / ".agents/skills")
            if not os.path.lexists(folder):
                continue
            require(folder.is_dir() and not folder.is_symlink(), f"无法核实 {folder}")
            for path in folder.iterdir():
                if path not in removed and path.is_symlink() and path.resolve().is_relative_to(LIBRARY):
                    return f"仍有手动链接 {path}"
        except (OSError, RuntimeError, ValueError) as exc:
            return f"无法核实 {root}（{exc}）"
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
                f"  Antigravity {error}，双端同步待完成。请先在 Antigravity App 中新建项目，"
                f"添加文件夹 {root}，然后重新执行 link。"
            )
        elif entry["skills"] or owners:
            print(f"  Antigravity {error}，保留桌面配置和受管目录登记，待核实。")
        return

    identity = workspace.file.stem
    print("  Antigravity", workspace.label)
    if entry["skills"]:
        if workspace.libraries:
            print("  已有技能库目录，保留", LIBRARY)
        elif linking:
            print("  添加工作区目录", LIBRARY)
            workspace.save(plan, add=True)
            owners.add(identity)
        else:
            print("  Antigravity 未添加技能库，剩余关联需重新执行 link。")
        return

    if identity not in owners:
        return
    if not workspace.libraries:
        owners.remove(identity)
        return
    if workspace.libraries != [RESOURCE]:
        print("  技能库条目已变化，保留客户端配置，停止管理该目录。")
        owners.remove(identity)
        return
    reason = dependency(plan, workspace, projects)
    if reason:
        print("  保留技能库目录，" + reason)
        return
    print("  移除受管工作区目录", LIBRARY, "（保留磁盘文件）")
    workspace.save(plan, add=False)
    owners.remove(identity)
