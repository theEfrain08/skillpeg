"""为项目明确列出关联的技能，只清理管理器添加的名称和空容器。"""

from __future__ import annotations

import json
from pathlib import Path

from project_files import read
from skill_store import LIBRARY, require, unique_keys

KEY = "antigravityManifest"
RELATIVE = ".agents/skills.json"
SOURCE = "~/" + LIBRARY.relative_to(Path.home()).as_posix() if LIBRARY.is_relative_to(Path.home()) else str(LIBRARY)


def strings(items):
    return isinstance(items, list) and all(isinstance(n, str) and n for n in items)


def validate(entry):
    state = entry.get(KEY)
    if KEY in entry:
        require(
            isinstance(state, dict)
            and state.get("created") in ("file", "entries", "entry", "existing")
            and strings(state.get("added"))
            and set(state["added"]) <= entry["skills"].keys(),
            "projects.json 的 Antigravity 清单登记无效。",
        )


def parse(root, raw):
    data = json.loads(raw, object_pairs_hook=unique_keys) if raw is not None else {}
    error = f"请检查 {root / RELATIVE} 的格式。"
    require(isinstance(data, dict) and strings(data.get("exclude", [])), error)
    rows = data.get("entries", [])
    require(isinstance(rows, list), error)
    library = None
    for row in rows:
        require(isinstance(row, dict) and isinstance(row.get("path"), str) and row["path"], error)
        path = Path(row["path"])
        if row["path"].startswith("~/"):
            path = path.expanduser()
        if (root / path).resolve() != LIBRARY:
            continue
        require(library is None, f"{RELATIVE} 中存在多个技能库条目，请先核实。")
        require(
            strings(row.get("include_only")) and row["include_only"]
            and strings(row.get("exclude", [])),
            f"{RELATIVE} 的技能库条目缺少有效的显式 include_only，保留原配置。",
        )
        library = row
    return data, library


def inspect(root):
    try:
        data, row = parse(root, read(root / RELATIVE))
        if row is None:
            return {}, "缺少显式清单"
        states = dict.fromkeys(row["include_only"], "已显式列出")
        for name in (*data.get("exclude", []), *row.get("exclude", [])):
            states[name] = "清单有排除项"
        return states, "显式清单缺项"
    except (OSError, RuntimeError, ValueError):
        return {}, "显式清单异常"


def sync(plan, root, entry):
    file = root / RELATIVE
    raw = read(file)
    data, row = parse(root, raw)
    wanted = set(entry["skills"])
    state = entry.get(KEY)
    if row is None:
        if not wanted:
            return
        created = "file" if raw is None else ("entries" if "entries" not in data else "entry")
        row = {"path": SOURCE, "include_only": []}
        data.setdefault("entries", []).append(row)
        state = {"created": created, "added": []}
    elif state is None:
        state = {"created": "existing", "added": []}

    excluded = wanted & (set(data.get("exclude", [])) | set(row.get("exclude", [])))
    require(not excluded, f"{file} 已排除关联技能 {sorted(excluded)}，保留原配置。")
    current = row["include_only"]
    owned = set(state["added"])
    manual = [name for name in current if name not in owned]
    if remaining := sorted(set(manual) - wanted):
        print("  Antigravity 保留手动清单，仍可能加载", "、".join(remaining))
    added = sorted(wanted - set(manual))
    if wanted:
        entry[KEY] = {"created": state["created"], "added": added}
    if set(current) == set(manual + added):
        return
    if manual or added:
        row["include_only"] = manual + added
        print("  Antigravity include_only", "、".join(row["include_only"]))
    else:
        require(
            state["created"] != "existing" and row == {"path": SOURCE, "include_only": current},
            f"{file} 的技能库条目已修改，保留原配置。",
        )
        print("  移除 Antigravity 受管技能库清单条目")
        data["entries"].remove(row)
        if not data["entries"] and state["created"] in ("file", "entries"):
            del data["entries"]
    after = None
    if data or state["created"] != "file":
        after = (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
    plan.change(file, raw, after)
