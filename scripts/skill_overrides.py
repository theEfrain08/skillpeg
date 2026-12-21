"""校验个人配置，只在临时副本上合并 agents/openai.yaml。"""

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
        raise TypeError("每个 Skill 的 Overrides 必须是 JSON 对象。")
    for section, values in settings.items():
        if section not in ("policy", "interface") or not isinstance(values, dict) or not values:
            raise ValueError(f"Overrides 中的 {section} 无效或为空。")
        for key, value in values.items():
            field = f"{section}.{key}"
            if field not in FIELDS:
                raise ValueError(f"不支持的 Overrides 字段 {field}。")
            if field == "policy.allow_implicit_invocation":
                if not isinstance(value, bool):
                    raise ValueError(f"{field} 仅接受 true 或 false。")
            elif not isinstance(value, str) or not value.strip() or "\0" in value:
                raise ValueError(f"{field} 需要非空字符串。")
            elif field == "interface.brand_color" and not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
                raise ValueError("品牌色请使用 #RRGGBB 格式。")


def edit(settings, args):
    if args.clear:
        if args.assign or args.unset:
            raise ValueError("--clear 不能与 --set 或 --unset 同时使用。")
        return {}
    result = deepcopy(settings)
    seen = set()
    for field, value in [*args.assign, *((field, None) for field in args.unset)]:
        if field not in FIELDS or field in seen:
            raise ValueError(f"字段 {field} 不受支持或重复指定。")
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
    """保留上游的其他字段和注释，拒绝可能影响多个字段的 YAML 别名。"""
    if str(LIB) not in sys.path:
        sys.path.insert(0, str(LIB))
    try:
        from ruamel.yaml import YAML, YAMLError
        from ruamel.yaml.scalarstring import DoubleQuotedScalarString
        from ruamel.yaml.tokens import AliasToken, TagToken
    except ImportError as exc:
        raise ValueError(f"Overrides 需要 ruamel.yaml，请检查 {LIB}。") from exc

    yaml = YAML(typ="rt", pure=True)
    yaml.preserve_quotes = True
    yaml.width = 4096
    yaml.indent(mapping=2, sequence=4, offset=2)
    try:
        if any(isinstance(token, (AliasToken, TagToken)) for token in yaml.scan(text)):
            raise ValueError("openai.yaml 含别名或显式标签，请先人工审查。")
        doc = yaml.load(text)
        prefix = ""
        if doc is None and all(
            not line.strip() or line.lstrip().startswith("#") for line in text.splitlines()
        ):
            prefix = text.rstrip() + "\n" if text.strip() else ""
            doc = {}
        if not isinstance(doc, dict):
            raise TypeError("openai.yaml 顶层必须是映射。")
        for section in ("interface", "policy", "dependencies"):
            if section in doc and not isinstance(doc[section], dict):
                raise TypeError(f"openai.yaml 的 {section} 必须是映射。")
        for section, values in settings.items():
            target = doc.setdefault(section, {})
            for key, value in values.items():
                target[key] = DoubleQuotedScalarString(value) if isinstance(value, str) else value
        out = io.StringIO()
        yaml.dump(doc, out)
        return prefix + out.getvalue()
    except YAMLError as exc:
        raise ValueError(f"无法合并 openai.yaml，未应用更改。{exc}") from exc


def render(folder, entry, settings, tree_id):
    """先还原当前版本的上游配置，再应用个人偏好。"""
    validate(settings)
    entry = entry.copy()
    if not settings and "overrideBase" not in entry:
        return entry
    if tree_id(folder) != entry["hash"]:
        raise ValueError("目录内容与记录不一致，已停止合并。")
    agents = folder / "agents"
    path = agents / "openai.yaml"
    base = entry.pop("overrideBase", None)
    entry.pop("overrideHash", None)
    if base is not None:
        if not isinstance(base, dict) or not isinstance(base["agentsDir"], bool):
            raise ValueError("原始配置记录无效。")
        if base["yaml"] is None:
            path.unlink()
            if not base["agentsDir"]:
                agents.rmdir()
        else:
            path.write_bytes(base["yaml"].encode("utf-8"))
    if tree_id(folder) != entry["tree"]:
        raise ValueError("原始配置与上游目录哈希不匹配，已停止合并。")
    if settings:
        original = path.read_bytes().decode("utf-8") if path.exists() else None
        entry["overrideBase"] = {"agentsDir": agents.exists(), "yaml": original}
        entry["overrideHash"] = digest(settings)
        result = merge(original or "", settings)
        agents.mkdir(exist_ok=True)
        path.write_bytes(result.encode("utf-8"))
    entry["hash"] = tree_id(folder)
    return entry
