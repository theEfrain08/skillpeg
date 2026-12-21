"""List linked skills explicitly. Remove only names and empty containers created by the manager."""

from __future__ import annotations

import json
from pathlib import Path

from .project_files import read
from .skill_store import LIBRARY, require, unique_keys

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
            "Invalid Antigravity manifest record in projects.json.",
        )


def parse(root, raw):
    data = json.loads(raw, object_pairs_hook=unique_keys) if raw is not None else {}
    error = f"Check the format of {root / RELATIVE}"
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
        require(library is None, f"Multiple library entries in {RELATIVE}. Review them first.")
        require(
            strings(row.get("include_only")) and row["include_only"]
            and strings(row.get("exclude", [])),
            f"The library entry in {RELATIVE} needs an explicit, valid include_only list. Keeping the original settings.",
        )
        library = row
    return data, library


def inspect(root):
    try:
        data, row = parse(root, read(root / RELATIVE))
        if row is None:
            return {}, "Missing manifest"
        states = dict.fromkeys(row["include_only"], "Explicitly listed")
        for name in (*data.get("exclude", []), *row.get("exclude", [])):
            states[name] = "Excluded by manifest"
        return states, "Missing from manifest"
    except (OSError, RuntimeError, ValueError):
        return {}, "Invalid manifest"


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
    require(not excluded, f"{file} excludes linked skills {sorted(excluded)}. Keeping the original settings.")
    current = row["include_only"]
    owned = set(state["added"])
    manual = [name for name in current if name not in owned]
    if remaining := sorted(set(manual) - wanted):
        print("  Antigravity: Keeping manual manifest entries. These skills may still load:", ", ".join(remaining))
    added = sorted(wanted - set(manual))
    if wanted:
        entry[KEY] = {"created": state["created"], "added": added}
    if set(current) == set(manual + added):
        return
    if manual or added:
        row["include_only"] = manual + added
        print("  Antigravity include_only", ", ".join(row["include_only"]))
    else:
        require(
            state["created"] != "existing" and row == {"path": SOURCE, "include_only": current},
            f"Library entry in {file} was modified. Keeping the original settings.",
        )
        print("  Remove managed Antigravity library entry from the manifest")
        data["entries"].remove(row)
        if not data["entries"] and state["created"] in ("file", "entries"):
            del data["entries"]
    after = None
    if data or state["created"] != "file":
        after = (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
    plan.change(file, raw, after)
