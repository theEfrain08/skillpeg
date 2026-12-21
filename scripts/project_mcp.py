"""按项目合并两种远程 MCP 配置。只登记自己写入的条目摘要，不保存客户端配置。"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections.abc import MutableMapping
from copy import deepcopy
from urllib.parse import urlsplit

from skill_store import (
    LIB,
    SERVERS,
    optional_map,
    require,
    unique_keys,
    valid_name,
    write_json,
)

CLIENTS = {
    "codex": (".codex/config.toml", "mcp_servers", "url"),
    "antigravity": (".agents/mcp_config.json", "mcpServers", "serverUrl"),
}


def validate_url(url):
    msg = "请使用公开的 HTTPS 服务地址或本机 HTTP 地址，不含账号、密码、查询参数或片段。"
    require(isinstance(url, str) and not re.search(r"[\s\x00-\x1f\\?#]", url), msg)
    try:
        parsed = urlsplit(url)
        host = parsed.hostname
        port = parsed.port
    except ValueError:
        raise ValueError(msg) from None
    local = host in ("localhost", "127.0.0.1", "::1")
    require(
        host
        and parsed.username is None
        and port != 0
        and (parsed.scheme == "https" or (local and parsed.scheme == "http")),
        msg,
    )
    return url


def definitions():
    items = optional_map(SERVERS)
    for name, spec in items.items():
        valid_name(name)
        require(isinstance(spec, dict) and set(spec) == {"url"}, f"MCP {name} 仅支持 url。")
        validate_url(spec["url"])
    return items


def configure(args):
    items = definitions()
    name = valid_name(args.name)
    if args.operation == "set":
        items[name] = {"url": validate_url(args.url)}
        print("设置 MCP", name, args.url)
    else:
        require(name in items, f"未定义 MCP {name}。")
        del items[name]
        print("删除 MCP 定义", name)
    print("仅变更本机定义，项目配置不会随之改写。")
    if args.apply:
        write_json(SERVERS, items)


def toml():
    lib = str(LIB)
    if lib not in sys.path:
        sys.path.insert(0, lib)
    try:
        import tomlkit
    except ImportError as exc:
        raise ValueError(f"编辑 Codex MCP 需要 tomlkit，请检查 {lib}。") from exc
    return tomlkit


def parse(client, raw):
    text = raw.decode("utf-8") if raw is not None else ""
    if client == "codex":
        parser = toml()
        try:
            doc = parser.parse(text)
        except (parser.exceptions.TOMLKitError, ValueError) as exc:
            raise ValueError("Codex TOML 无法解析。") from exc
    else:
        doc = json.loads(text, object_pairs_hook=unique_keys) if raw is not None else {}
    key = CLIENTS[client][1]
    require(
        isinstance(doc, MutableMapping) and isinstance(doc.get(key, {}), MutableMapping),
        f"{client} 的 {key} 必须是映射。",
    )
    return doc


def fingerprint(record):
    # TOML 表的注释也由用户维护。相邻表引起的尾部空白不计入摘要。
    if hasattr(record, "as_string"):
        text = record.trivia.comment + "\n" + record.as_string().rstrip()
    else:
        text = json.dumps(record, sort_keys=True, default=str)
    return hashlib.sha256(text.encode()).hexdigest()


def matches(record, url, client):
    if not isinstance(record, MutableMapping) or "command" in record:
        return False
    if client == "codex" and "serverUrl" in record:
        return False
    addresses = [record[k] for k in ("url", "serverUrl") if k in record]
    return addresses == [url] and not record.get("disabled") and record.get("enabled", True)


def state(record, owner, url, client):
    if record is None:
        return "缺失"
    if owner != "external" and fingerprint(record) != owner:
        return "已改动"
    if not url:
        return "定义缺失"
    if not matches(record, url, client):
        return "地址或状态不符"
    return "已有配置" if owner == "external" else "正常"


def edit(client, raw, project, names, urls, operation):
    """按客户端一次合并全部变更。现有同址条目只引用，不接管。"""
    _, key, field = CLIENTS[client]
    doc = parse(client, raw)
    original = doc.unwrap() if client == "codex" else deepcopy(doc)
    containers = project.setdefault("created", {})
    if operation != "unlink" and key not in doc:
        containers[client] = "file" if raw is None else "section"
        doc[key] = {}
    servers = doc.get(key, {})
    changed = False
    for name in names:
        owners = project["skills"][name].setdefault("mcp", {})
        owner = owners.get(client)
        owned = owner and owner != "external"
        record = servers.get(name)
        if name in servers:
            require(isinstance(record, MutableMapping), f"{client} MCP {name} 格式冲突。")
        intact = owned and record is not None and fingerprint(record) == owner
        if operation == "unlink":
            if intact:
                print(f"  {client} 删除受管 MCP {name}")
                del servers[name]
                changed = True
            elif record is not None:
                print(f"  {client} 保留已有或已改动的 MCP {name}")
            continue
        url = urls[name]
        if operation == "sync" and owner == "external" and record is None:
            raise ValueError(f"{client} 原有 MCP {name} 已缺失，未接管。")
        if record is not None and not intact:
            require(
                not owned and matches(record, url, client),
                f"{client} MCP {name} 已改动或与定义冲突，未覆盖。",
            )
            owners[client] = "external"
            print(f"  {client} 沿用已有 MCP {name}")
        elif not intact or record.get(field) != url:
            print(f"  {client} {'更新' if intact else '添加'} MCP {name} → {url}")
            servers[name] = {field: url}
            owners[client] = fingerprint(servers[name])
            changed = True
        else:
            print(f"  {client} MCP {name} 已同步")
    if not changed:
        return raw
    if not servers and client in containers:
        created = containers.pop(client)
        del doc[key]
        if created == "file" and not doc and (client != "codex" or not toml().dumps(doc).strip()):
            return None
    if client == "codex":
        output = toml().dumps(doc).encode()
        expected = doc.unwrap()
    else:
        output = (json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
        expected = doc
    check = parse(client, output)
    require(check == expected, f"{client} 配置无法无损写入。")
    # 避免编辑复杂 TOML 表时意外改变其他服务或无关配置。
    for view in (original, expected):
        section = view.get(key, {})
        for name in names:
            section.pop(name, None)
        if not section:
            view.pop(key, None)
    require(original == expected, f"{client} 的其他配置发生变化，已停止。")
    return output
