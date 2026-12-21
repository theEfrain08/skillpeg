"""Shared paths, name validation, and file I/O for the skill manager."""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

ROOT = (Path.home() / ".agents").resolve()
SKILLS = ROOT / "skills"
LIBRARY = ROOT / "library"
REGISTRY = ROOT / "skills.json"
OVERRIDES = ROOT / "overrides.json"
PROJECTS = ROOT / "projects.json"
SERVERS = ROOT / "mcp.json"
SELF = "oh-my-skills"
LIB = ROOT / f".{SELF}" / "lib"
SCOPES = {"global": SKILLS, "library": LIBRARY}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def valid_name(name):
    require(
        isinstance(name, str)
        and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name)
        and len(name) <= 64
        and name != SELF,
        f"Skill name '{name}' is invalid or reserved.",
    )
    return name


def location(name, entry):
    return SCOPES[entry.get("scope", "global")] / name


def unique_keys(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate keys in a JSON object.")
    return result


def read_json(file):
    require(not file.is_symlink() and file.is_file(), f"Cannot read missing or unsafe file: {file}")
    return json.loads(file.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)


def optional_map(file):
    value = read_json(file) if os.path.lexists(file) else {}
    require(isinstance(value, dict), f"{file.name} must contain a JSON object.")
    return value


def json_bytes(data):
    return (json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode()


def write_bytes(file, content, mode=0o600):
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as out:
            tmp = Path(out.name)
            os.fchmod(out.fileno(), mode)
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, file)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def write_json(file, data):
    write_bytes(file, json_bytes(data))
