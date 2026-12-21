# Oh My Skills

[English](README.md) · 简体中文

[![Tests](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml/badge.svg)](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

用一条 `oms` 命令管理 Codex 和 Antigravity 的 Skills。常用技能全局安装，项目专用技能放进共享库，按需关联到各个项目。每个技能只保存一份，更新后所有关联项目都能使用新版本。

- **预览变更**　安装和更新会展示差异，应用时指定审核过的完整提交哈希。
- **保留个人配置**　可以单独设置显示名称、默认提示词和触发策略，更新时自动合并。
- **共用项目清单**　为 Codex 建立软链接，为 Antigravity 维护显式清单。MCP 服务需要单独启用。

## 安装

面向 macOS 和 Linux。需要 Git、Python 3.9 或更高版本。下面使用 [uv](https://docs.astral.sh/uv/) 将依赖装到管理器专用目录。Zsh 名称补全另需 `jq`。

```sh
git clone https://github.com/theEfrain08/oh-my-skills.git
cd oh-my-skills
uv pip install --target ~/.agents/.oh-my-skills/lib -r requirements.txt
python3 install.py
```

检查预览中的路径。确认后执行以下命令，使用 Oh My Zsh 时可在预览和应用两步都加上 `--zsh`。

```sh
python3 install.py --apply
export PATH="$HOME/.local/bin:$PATH"
oms list
```

如果新终端找不到 `oms`，把上面的 `export` 加到 shell 启动文件。普通 Zsh 可在运行 `compinit` 前添加 `fpath=("$HOME/.agents/skills/oh-my-skills/completions" $fpath)`。

安装脚本将 `~/.agents/skills/oh-my-skills` 链接到本地仓库，并创建 `~/.local/bin/oms` 命令入口。请保留仓库目录。首次安装会初始化缺失的 `skills.json` 和 `overrides.json`。遇到同名入口冲突时会停止，重复安装会保留已有配置。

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
| `oms override SKILL --set policy.allow_implicit_invocation false` | 预览将技能改为仅手动触发 |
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
| `~/.agents/.oh-my-skills/lib/` | 管理器的 Python 依赖 |

项目中的 `.agents/skills/`、`.agents/skills.json`、`.agents/mcp_config.json` 和 `.codex/config.toml` 可能包含本机路径或服务地址。请按项目需要配置忽略规则，`oms` 不修改项目的 Git 忽略设置。

`oms up --all` 只更新受管技能。更新管理器本身时，在本地仓库执行以下命令。软链接会直接使用检出的版本。

```sh
git pull --ff-only
uv pip install --target ~/.agents/.oh-my-skills/lib -r requirements.txt
oms list
```

## 开发与测试

`scripts/manage.py` 是 CLI 入口，`agents/openai.yaml` 定义 Skill 显示信息，`completions/_oms` 提供 Zsh 补全。安装依赖后，在仓库根目录运行测试。

```sh
python3 -B -m unittest discover -s tests
```

测试使用临时主目录和本地 Git 仓库模拟上游，无需 GitHub 凭据。缺少 Zsh 或 jq 时会跳过补全测试。

## 许可证

[MIT](LICENSE) © 2026 theEfrain08
