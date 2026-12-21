"""oms list 和 oms check 共用的分组、终端列宽和样式。"""

from __future__ import annotations

import os
import shutil
import sys
import unicodedata
from dataclasses import dataclass


@dataclass
class Item:
    name: str
    label: str
    links: str = ""
    notes: str = ""
    source: str = ""
    warnings: tuple[str, ...] = ()
    update: str = ""
    target: str = ""


def cells(char):
    if unicodedata.combining(char):
        return 0
    return 2 if unicodedata.east_asian_width(char) in "WF" else 1


def width(text):
    return sum(map(cells, text))


def wrap(text, limit):
    """优先保留完整的状态短语，然后按空格和显示宽度换行。"""
    for separator in (" · ", " "):
        if separator not in text:
            continue
        line = ""
        for part in text.split(separator):
            candidate = line + separator + part if line else part
            if line and width(candidate) > limit:
                yield from wrap(line.rstrip(), limit)
                line = part
            else:
                line = candidate
        if width(line) > limit:
            yield from wrap(line, limit)
        elif line:
            yield line
        return

    line = ""
    size = 0
    for char in text:
        span = cells(char)
        if size + span > limit:
            yield line
            line, size = "", 0
        line += char
        size += span
    if line:
        yield line


class Listing:
    def __init__(self):
        self.columns = max(12, shutil.get_terminal_size().columns)
        self.color = sys.stdout.isatty() and os.getenv("TERM") != "dumb" and not os.getenv("NO_COLOR")

    def style(self, text, code):
        return f"\033[{code}m{text}\033[0m" if self.color and code and text else text

    def detail(self, text, code, indent="    "):
        for line in wrap(text, self.columns - len(indent)):
            print(indent + self.style(line, code))

    def summary(self, total, failed, available=None, errors=0):
        if not total:
            return
        health = f"{failed} 个本地校验异常" if failed else "全部校验通过"
        parts = [f"{total} 个受管 Skill", health]
        if available is not None:
            if errors and not failed:
                parts[1] = "本地校验通过"
            parts.extend((f"{available} 个可更新", f"{total - available - errors} 个已是最新"))
            if errors:
                parts.append(f"{errors} 个无法核实")
        line = "  ·  ".join(parts)
        if width(line) <= self.columns:
            parts[1] = self.style(parts[1], "33" if failed else "32")
            print("  ·  ".join(parts))
        else:
            for part in parts:
                self.detail(part, "", "")

    def group(self, title, items, path=None):
        if not items and path is None:
            return
        print()
        self.detail(f"{title}  {len(items)}", "1;36", "")
        if path is not None:
            self.detail(str(path), "2", "  ")
        if not items:
            self.detail("暂无项目关联或自有 Skill", "2")
            return

        # 同组一起折行，保证所有来源从同一列开始。
        rows = [(i.name, i.label, i.links, i.notes, i.update) for i in items]
        sizes = [max(map(width, column)) for column in zip(*rows)]
        start = sum(s + 2 for s in sizes if s)
        inline = start + 2 + max(width(i.source) for i in items) <= self.columns
        for item, row in zip(items, rows):
            if start > self.columns:
                self.detail(item.name, "1", "  ")
                self.detail(" · ".join(filter(None, row[1:])), "")
            else:
                line = "  "
                status_color = {"可更新": "1;32", "无法核实": "33", "已是最新": "2"}.get(item.update, "")
                colors = ("1", "33" if item.label == "仅手动" else "", "", "36", status_color)
                for text, size, code in zip(row, sizes, colors):
                    if size:
                        line += self.style(text, code) + " " * (size - width(text) + 2)
                if inline and item.source:
                    line += self.style(item.source, "2")
                print(line.rstrip())
            if not inline and item.source:
                self.detail(item.source, "2")
            if item.target:
                self.detail(f"目标提交 {item.target}", "32")
            for warning in item.warnings:
                self.detail("! " + warning, "33")
