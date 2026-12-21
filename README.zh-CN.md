# Oh My Skills

[English](README.md) · 简体中文

[![Tests](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml/badge.svg)](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Oh My Skills（`oms`）是一个面向 Codex 和 Antigravity 桌面端的个人技能管理工具。常用技能全局安装，项目专用技能放进共享库，按需关联到各个项目。每个技能只保存一份，更新后所有关联项目都能使用新版本。

- **预览变更**　安装和更新会展示差异，应用时指定审核过的完整提交哈希。
- **保留个人配置**　可以单独设置显示名称、默认提示词和触发策略，更新时自动合并。
- **共用项目清单**　为 Codex 建立软链接，为 Antigravity 维护显式清单。MCP 服务需要单独启用。

## 客户端兼容性

以桌面端为主要工作流。下表的 CLI 说明依据官方发现路径，不代表已经完成端到端验证。

| 客户端 | 技能和项目 MCP 的发现方式 |
| --- | --- |
| Codex 桌面端和 CLI | 都读取全局技能目录和 `oms link` 创建的项目软链接。使用 Codex CLI 时，从项目内启动；加载项目 MCP 设置前需信任项目。 |
| Antigravity 桌面端 | 先在 App 中添加项目。`oms link` 会维护库对应的工作区文件夹和项目技能清单。 |
| Antigravity CLI（`agy`） | 读取相同的全局技能目录、项目技能清单和项目 MCP 文件。目前 `oms` 只有匹配到桌面端项目时才会生成新的 Antigravity 技能清单。仅用 CLI 的项目，运行 `oms link` 不会完成全部配置。 |

已通过桌面端关联的项目，可从同一项目根目录启动 `agy`，用 `/skills` 和 `/mcp` 核对实际加载结果。CLI 专用目录里的同名技能可能覆盖共享版本。`agents/openai.yaml` 的触发策略仅适用于 Codex。

官方说明：[Codex Skills](https://learn.chatgpt.com/docs/build-skills)、[Codex 项目配置](https://learn.chatgpt.com/docs/config-file/config-basic)、[Antigravity 发现规则](https://antigravity.google/docs/customization-discovery/)和 [Antigravity MCP](https://antigravity.google/docs/mcp/?tab=cli)。

## 安装或更新

在 macOS 或 Linux 上，首次安装和后续更新都可以在任意目录运行同一条命令。需要 Git 和 [uv](https://docs.astral.sh/uv/)。[引导脚本](bootstrap.py) 由 uv 选择 Python 3.9 或更高版本运行。

```sh
uv run https://raw.githubusercontent.com/theEfrain08/oh-my-skills/main/bootstrap.py --apply
```

这条命令会运行本仓库 `main` 分支上的安装脚本。去掉 `--apply` 可以预览仓库路径和上游提交。如需 Oh My Zsh 补全，在命令末尾加上 `--zsh`。名称补全需要 `jq`。

- **首次安装**　默认克隆到 `~/.local/share/oh-my-skills`。可用 `--dir PATH` 指定其他长期保留的位置，也可以指定已有仓库。
- **后续更新**　通过 `~/.agents/skills/oh-my-skills` 软链接复用已安装的仓库。脚本只会快进更新来源匹配且工作区干净的 `main` 分支，遇到本地改动会停止。即使代码已是最新版本，也能补回缺失的命令链接和虚拟环境。
- **每次安装**　本地安装脚本会运行 `uv sync --locked`，验证 CLI 后将 `~/.local/bin/oms` 链接到仓库的 `.venv/bin/oms`。它保留已有配置，只初始化缺失的 `skills.json` 和 `overrides.json`，遇到无关的同名文件或链接会停止。

运行 `oms list` 核对结果。如果终端找不到 `oms`，请将 `export PATH="$HOME/.local/bin:$PATH"` 加入 shell 启动文件。普通 Zsh 可在运行 `compinit` 前添加 `fpath=("$HOME/.agents/skills/oh-my-skills/completions" $fpath)`。

## 从一个项目开始

以下示例从 GitHub 预览安装一个按需 Skill。先核对上游代码和目标提交，再把 `COMMIT` 替换为预览给出的 40 位哈希。

```sh
oms install OWNER/REPO PATH --library
oms install OWNER/REPO PATH --library --apply COMMIT
```

`PATH` 是包含 `SKILL.md` 的仓库相对目录，根目录用 `.`。省略 `--library` 可全局安装。进入目标项目后，用技能的实际名称替换 `SKILL`。

```sh
oms link SKILL
oms link SKILL --apply
oms list --project
```

Antigravity 需要在桌面应用中预先添加相同的项目根目录。匹配成功时，关联操作会授予该工作区对整个共享库的访问权，项目的 `include_only` 清单决定从该目录加载哪些技能。没有匹配项时仍可建立 Codex 软链接，添加桌面项目后再运行关联命令即可补齐。

## 日常使用

| 命令 | 用途 |
| --- | --- |
| `oms ls` | 查看全局和按需技能、本地校验结果及关联数量 |
| `oms links` | 核对软链接、Antigravity 清单和 MCP 配置 |
| `oms chk` | 检测上游更新 |
| `oms up --all` | 预览批量更新，生成可逐项核对的应用命令 |
| `oms override SKILL --set policy.allow_implicit_invocation false` | 预览将技能在 Codex 中设为仅手动触发 |
| `oms mcp list` | 查看本机服务定义及项目启用情况 |
| `oms unlink SKILL` | 预览解除当前项目关联 |

运行 `oms --help` 或 `oms link --help` 查看参数。完整命令、预览规则和冲突处理见 [SKILL.md](SKILL.md)。

## 数据与更新

管理器的 Git 仓库只维护源码、使用说明、补全和测试。以下内容保存在本机，克隆仓库不会同步它们。

| 本机路径 | 内容 |
| --- | --- |
| `~/.agents/skills/`、`~/.agents/library/` | 全局和按需技能 |
| `~/.agents/skills.json`、`~/.agents/overrides.json` | 版本记录和个人配置 |
| `~/.agents/projects.json`、`~/.agents/mcp.json` | 项目关联和 MCP 服务定义 |
| 仓库内的 `.venv/` | 由 uv 管理的命令入口和 Python 依赖，Git 会忽略此目录 |

项目中的 `.agents/skills/`、`.agents/skills.json`、`.agents/mcp_config.json` 和 `.codex/config.toml` 可能包含本机路径或服务地址。请按项目需要配置忽略规则，`oms` 不修改项目的 Git 忽略设置。

安装完成后，也可以在任意项目中用下面的短命令更新管理器，去掉 `--apply` 即可预览。更新受管技能仍使用 `oms up --all`。

```sh
oms self-update --apply
```

如果旧版命令仍指向 `scripts/manage.py`，运行上方的一键安装命令即可迁移命令链接。验证 `oms list` 和 `oms mcp list` 正常后，确认 `~/.agents/.oh-my-skills/` 只含旧版依赖即可删除该目录。

## 开发与测试

要直接使用本地源码且不从 GitHub 拉取更新，可在仓库里运行 `python3 install.py` 预览，再运行 `python3 install.py --apply` 安装。项目以可编辑模式安装，修改源码会直接生效。依赖有变化时运行 `uv sync --locked`。

`pyproject.toml` 声明依赖和 `oms` 命令入口，`uv.lock` 固定解析结果。变更依赖时请一并提交锁文件。CLI 源码位于 `src/oh_my_skills/manage.py`，`agents/openai.yaml` 定义 Skill 显示信息，`completions/_oms` 提供 Zsh 补全。在仓库根目录运行以下命令即可测试，无需先安装全局链接。

```sh
uv run --locked python -B -m unittest discover -s tests
```

测试使用临时主目录和本地 Git 仓库模拟上游，无需 GitHub 凭据。缺少 Zsh 或 jq 时会跳过补全测试。

## 许可证

[MIT](LICENSE) © 2026 theEfrain08
