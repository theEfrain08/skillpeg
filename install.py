"""预览或安装 Oh My Skills 的本机入口，不覆盖已有文件。"""

import argparse
import json
import os
import sys
from pathlib import Path


def install(apply, zsh):
    repo = Path(__file__).resolve().parent
    home = Path.home()
    root = home / ".agents"
    skill = root / "skills/oh-my-skills"
    links = {
        skill: repo,
        home / ".local/bin/oms": skill / "scripts/manage.py",
    }
    if zsh:
        links[home / ".oh-my-zsh/custom/completions/_oms"] = skill / "completions/_oms"

    # 先核对所有目标，尤其是可能由其他工具使用的同名登记文件。
    if (root / "skills").is_symlink():
        raise ValueError(f"不支持软链接目录 {root / 'skills'}")
    missing = []
    for file in (root / "skills.json", root / "overrides.json"):
        if not os.path.lexists(file):
            missing.append(file)
            continue
        if file.is_symlink() or not file.is_file():
            raise ValueError(f"请先检查 {file}")
        data = json.loads(file.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not all(isinstance(v, dict) for v in data.values()):
            raise ValueError(f"已有文件格式不兼容，保留原文件 {file}")
        if file.name == "skills.json" and any(
            not {"repository", "path", "commit", "tree", "hash"} <= entry.keys()
            for entry in data.values()
        ):
            raise ValueError(f"已有登记格式不兼容，保留原文件 {file}")

    pending = {}
    for link, target in links.items():
        if link.is_symlink() and link.resolve() == target.resolve():
            continue
        if os.path.lexists(link):
            raise ValueError(f"目标已存在，保留原文件 {link}")
        pending[link] = target

    if not missing and not pending:
        print("已安装，无需更改。")
        return
    for file in missing:
        print("初始化", file)
    for link, target in pending.items():
        print("创建软链接", link, "→", target)
    if not apply:
        print("仅预览。确认后在原命令后加 --apply。")
        return

    for file in missing:
        file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with file.open("x", encoding="utf-8") as out:
            os.fchmod(out.fileno(), 0o600)
            out.write("{}\n")
    for link, target in pending.items():
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)
    print("安装完成。请运行 ~/.local/bin/oms list 核对。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="应用安装计划")
    parser.add_argument("--zsh", action="store_true", help="同时安装 Oh My Zsh 补全")
    args = parser.parse_args()
    try:
        install(args.apply, args.zsh)
    except (OSError, ValueError, RuntimeError) as exc:
        sys.exit(f"安装失败。{exc}")
