"""Validate overrides and merge agents/openai.yaml only in a temporary copy."""

from __future__ import annotations

import hashlib
import io
import json
import re
import sys
from copy import deepcopy

from skill_store import LIB

FIELDS = (
    "policy.allow_implicit_invocation",
    "interface.display_name",
    "interface.short_description",
    "interface.default_prompt",
    "interface.brand_color",
)


def validate(settings):
    if not isinstance(settings, dict):
        raise TypeError("Overrides for each skill must be a JSON object.")
    for section, values in settings.items():
        if section not in ("policy", "interface") or not isinstance(values, dict) or not values:
            raise ValueError(f"Invalid or empty override section: {section}")
        for key, value in values.items():
            field = f"{section}.{key}"
            if field not in FIELDS:
                raise ValueError(f"Unsupported override field: {field}")
            if field == "policy.allow_implicit_invocation":
                if not isinstance(value, bool):
                    raise ValueError(f"{field} accepts only true or false.")
            elif not isinstance(value, str) or not value.strip() or "\0" in value:
                raise ValueError(f"{field} requires a nonempty string.")
            elif field == "interface.brand_color" and not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
                raise ValueError("Use #RRGGBB for the brand color.")


def edit(settings, args):
    if args.clear:
        if args.assign or args.unset:
            raise ValueError("Cannot combine --clear with --set or --unset.")
        return {}
    result = deepcopy(settings)
    seen = set()
    for field, value in [*args.assign, *((field, None) for field in args.unset)]:
        if field not in FIELDS or field in seen:
            raise ValueError(f"Unsupported or duplicate field: {field}")
        seen.add(field)
        section, key = field.split(".")
        if value is None:
            result.get(section, {}).pop(key, None)
            if not result.get(section):
                result.pop(section, None)
        else:
            if field == "policy.allow_implicit_invocation":
                value = {"true": True, "false": False}.get(value, value)
            result.setdefault(section, {})[key] = value
    validate(result)
    return result


def digest(settings):
    if settings:
        return hashlib.sha256(json.dumps(settings, sort_keys=True).encode()).hexdigest()
    return None


def merge(text, settings):
    """Preserve upstream fields and comments. Reject YAML aliases that could affect other fields."""
    if str(LIB) not in sys.path:
        sys.path.insert(0, str(LIB))
    try:
        from ruamel.yaml import YAML, YAMLError
        from ruamel.yaml.scalarstring import DoubleQuotedScalarString
        from ruamel.yaml.tokens import AliasToken, TagToken
    except ImportError as exc:
        raise ValueError(f"Overrides require ruamel.yaml. Check {LIB}") from exc

    yaml = YAML(typ="rt", pure=True)
    yaml.preserve_quotes = True
    yaml.width = 4096
    yaml.indent(mapping=2, sequence=4, offset=2)
    try:
        if any(isinstance(token, (AliasToken, TagToken)) for token in yaml.scan(text)):
            raise ValueError("Review aliases or explicit tags in openai.yaml manually before continuing.")
        doc = yaml.load(text)
        prefix = ""
        if doc is None and all(
            not line.strip() or line.lstrip().startswith("#") for line in text.splitlines()
        ):
            prefix = text.rstrip() + "\n" if text.strip() else ""
            doc = {}
        if not isinstance(doc, dict):
            raise TypeError("openai.yaml must contain a mapping.")
        for section in ("interface", "policy", "dependencies"):
            if section in doc and not isinstance(doc[section], dict):
                raise TypeError(f"{section} in openai.yaml must be a mapping.")
        for section, values in settings.items():
            target = doc.setdefault(section, {})
            for key, value in values.items():
                target[key] = DoubleQuotedScalarString(value) if isinstance(value, str) else value
        out = io.StringIO()
        yaml.dump(doc, out)
        return prefix + out.getvalue()
    except YAMLError as exc:
        raise ValueError(f"Could not merge openai.yaml. No changes applied. {exc}") from exc


def render(folder, entry, settings, tree_id):
    """Restore the upstream settings for this version before applying overrides."""
    validate(settings)
    entry = entry.copy()
    if not settings and "overrideBase" not in entry:
        return entry
    if tree_id(folder) != entry["hash"]:
        raise ValueError("Directory contents differ from the registry. Merge stopped.")
    agents = folder / "agents"
    path = agents / "openai.yaml"
    base = entry.pop("overrideBase", None)
    entry.pop("overrideHash", None)
    if base is not None:
        if not isinstance(base, dict) or not isinstance(base["agentsDir"], bool):
            raise ValueError("Invalid record of the original settings.")
        if base["yaml"] is None:
            path.unlink()
            if not base["agentsDir"]:
                agents.rmdir()
        else:
            path.write_bytes(base["yaml"].encode("utf-8"))
    if tree_id(folder) != entry["tree"]:
        raise ValueError("The original settings do not match the upstream tree hash. Merge stopped.")
    if settings:
        original = path.read_bytes().decode("utf-8") if path.exists() else None
        entry["overrideBase"] = {"agentsDir": agents.exists(), "yaml": original}
        entry["overrideHash"] = digest(settings)
        result = merge(original or "", settings)
        agents.mkdir(exist_ok=True)
        path.write_bytes(result.encode("utf-8"))
    entry["hash"] = tree_id(folder)
    return entry
