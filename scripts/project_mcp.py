"""Merge project MCP settings for both clients. Store hashes of managed entries, never client settings."""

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
    msg = "Use public HTTPS or local HTTP without credentials, query parameters, or fragments."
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
        require(isinstance(spec, dict) and set(spec) == {"url"}, f"MCP server {name} supports only the url field.")
        validate_url(spec["url"])
    return items


def configure(args):
    items = definitions()
    name = valid_name(args.name)
    if args.operation == "set":
        items[name] = {"url": validate_url(args.url)}
        print("Set MCP server", name, args.url)
    else:
        require(name in items, f"Undefined MCP server: {name}")
        del items[name]
        print("Remove MCP definition", name)
    print("Only local definitions change. Project settings stay unchanged.")
    if args.apply:
        write_json(SERVERS, items)


def toml():
    lib = str(LIB)
    if lib not in sys.path:
        sys.path.insert(0, lib)
    try:
        import tomlkit
    except ImportError as exc:
        raise ValueError(f"Editing Codex MCP settings requires tomlkit. Check {lib}") from exc
    return tomlkit


def parse(client, raw):
    text = raw.decode("utf-8") if raw is not None else ""
    if client == "codex":
        parser = toml()
        try:
            doc = parser.parse(text)
        except (parser.exceptions.TOMLKitError, ValueError) as exc:
            raise ValueError("Could not parse Codex TOML.") from exc
    else:
        doc = json.loads(text, object_pairs_hook=unique_keys) if raw is not None else {}
    key = CLIENTS[client][1]
    require(
        isinstance(doc, MutableMapping) and isinstance(doc.get(key, {}), MutableMapping),
        f"{key} in {client} must be a mapping.",
    )
    return doc


def fingerprint(record):
    # Include user comments in the digest, ignoring trailing space introduced by adjacent tables.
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
        return "Missing"
    if owner != "external" and fingerprint(record) != owner:
        return "Modified"
    if not url:
        return "Missing definition"
    if not matches(record, url, client):
        return "URL or status mismatch"
    return "Preconfigured" if owner == "external" else "OK"


def edit(client, raw, project, names, urls, operation):
    """Merge once per client. Reuse matching entries without taking ownership."""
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
            require(isinstance(record, MutableMapping), f"Conflicting format for {client} MCP server {name}.")
        intact = owned and record is not None and fingerprint(record) == owner
        if operation == "unlink":
            if intact:
                print(f"  {client}: Remove managed MCP server {name}")
                del servers[name]
                changed = True
            elif record is not None:
                print(f"  {client}: Keep preconfigured or modified MCP server {name}")
            continue
        url = urls[name]
        if operation == "sync" and owner == "external" and record is None:
            raise ValueError(f"The preconfigured {client} MCP server {name} is missing. Refusing to take ownership.")
        if record is not None and not intact:
            require(
                not owned and matches(record, url, client),
                f"{client} MCP server {name} changed or conflicts with the definition. Keeping it unchanged.",
            )
            owners[client] = "external"
            print(f"  {client}: Reuse existing MCP server {name}")
        elif not intact or record.get(field) != url:
            print(f"  {client}: {'Update' if intact else 'Add'} MCP server {name} → {url}")
            servers[name] = {field: url}
            owners[client] = fingerprint(servers[name])
            changed = True
        else:
            print(f"  {client}: MCP server {name} is in sync")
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
    require(check == expected, f"Cannot save the {client} configuration without data loss.")
    # Check that edits to complex TOML tables preserve other services and unrelated settings.
    for view in (original, expected):
        section = view.get(key, {})
        for name in names:
            section.pop(name, None)
        if not section:
            view.pop(key, None)
    require(original == expected, f"Other {client} settings changed. Stopping.")
    return output
