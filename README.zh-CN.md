# SkillPeg

[English](README.md) · 简体中文

[![测试](https://github.com/theEfrain08/skillpeg/actions/workflows/tests.yml/badge.svg)](https://github.com/theEfrain08/skillpeg/actions/workflows/tests.yml)
[![许可证 MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**安装一次，按需关联。** SkillPeg 是用 Node.js 和 TypeScript 编写的命令行工具，供 Codex 和 Antigravity 项目共享技能。常用技能全局安装，其他技能放进共享库，按项目关联。更新一份源码，所有关联项目都能使用新版本。

## 安装或更新

支持 macOS 和 Linux。需要 Git、Node.js 22.18 或更高版本，以及 npm。在任意目录任选一条命令即可从 GitHub 安装。以后重复运行同一条命令，就能更新或修复安装。

**使用 npx**

```sh
npx --yes github:theEfrain08/skillpeg
```

**使用 pnpx**（需安装 pnpm）

```sh
pnpx github:theEfrain08/skillpeg
```

SkillPeg 目前只通过 GitHub 分发，尚未发布到 npm，请保留命令中的仓库地址。两条命令都会运行[安装脚本](bin/skillpeg.mjs)，浅克隆 `main` 分支中已预构建的 CLI（`dist/`），无需在用户机器上安装 `node_modules` 或执行 `npm ci`，直接将 `sp` 和 `skillpeg` 链接到 `~/.local/bin`。清理包管理器缓存后仍可正常使用。

- 添加 `--preview` 可先查看安装目录和上游提交。
- 首次安装时可添加 `--dir PATH` 指定长期保留的目录。默认位置为 `~/.local/share/skillpeg`。
- 添加 `--zsh` 可为 `sp` 和 `skillpeg` 安装 Oh My Zsh 补全。补全技能名和服务名需要 `jq`。使用普通 Zsh 时，请在 `compinit` 前加入 `fpath=("$HOME/.agents/skills/skillpeg/completions" $fpath)`。

运行 `sp ls` 验证安装。短命令 `sp` 和全名 `skillpeg` 运行的是同一个程序。如果终端找不到命令，请将 `export PATH="$HOME/.local/bin:$PATH"` 加入 shell 启动文件并打开新会话。

### 已有安装

安装器会通过全局技能链接找到并复用现有仓库，包括自定义目录。安装器会核对远程来源，只对工作区干净的 `main` 分支做快进更新。遇到本地改动或文件冲突时会停止。安装后也可以用 `sp self-update` 预览管理器更新，用 `sp self-update --apply` 应用。

已有安装可直接运行上方任一 GitHub 命令升级。安装器会保留已安装的技能和四份本地配置，移除由它创建的旧命令 `oms` 和补全 `_oms`。如果之前启用过 Oh My Zsh 补全，升级时会自动为 `sp` 添加补全。请将脚本中的 `oms` 换成 `sp`，并打开新的 Zsh 会话。其他工具的同名文件和链接会原样保留。

从旧版需要本地构建的 CLI 首次升级到预构建版本时，请使用上方 GitHub 安装器，而不是旧版本的 self-update。安装成功后，安装器仅清理已核实的原版构建产物或空目录的临时备份。对于无法核实内容的同名构建文件，安装器会保留仓库旁的备份并打印位置。如果旧 `dist/` 中包含其他文件，请先将它移到仓库之外，再重试。

如果升级后按 Tab 仍使用旧补全，可在当前 Zsh 会话中运行以下命令刷新缓存。

```zsh
autoload -Uz _sp _skillpeg
compdef _sp sp
compdef _skillpeg skillpeg
[[ ${_comps[oms]-} == _oms ]] && compdef -d oms
compdump
```

从 Oh My Skills 迁移时，安装器还会更换全局技能链接。清理旧 Python 环境前，请先运行 `sp ls`、`sp links` 和 `sp mcp list` 核对结果。

## 在项目中使用

将 `OWNER/REPO` 换成 GitHub 仓库，将 `PATH` 换成仓库内含有 `SKILL.md` 的目录。仓库根目录用 `.` 表示。先检查预览，再将 `COMMIT` 换成预览中完整的 40 位提交哈希。

```sh
sp install OWNER/REPO PATH --library
sp install OWNER/REPO PATH --library --apply COMMIT
```

如需全局安装，在两条命令里都去掉 `--library`。按需安装后，进入目标项目，将 `SKILL` 换成安装好的技能名。

```sh
sp link SKILL
sp link SKILL --apply
sp list --project
```

Codex 通过项目软链接发现技能。使用 Antigravity 时，请先在桌面应用里添加同一个项目根目录。建立关联后，该工作区可以访问整个共享库。项目 `.agents/skills.json` 中的 `include_only` 会逐项列出要加载的技能。如果没有匹配的桌面项目，SkillPeg 仍可创建 Codex 链接。之后在 Antigravity 中添加项目并重复关联命令即可补全配置。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `sp ls` | 按作用域查看技能，核对本地文件、触发策略和关联数量 |
| `sp links` | 检查项目软链接、工作区目录、技能清单和 MCP 状态 |
| `sp chk` | 对比上游默认分支，检查技能更新 |
| `sp up --all` | 预览批量更新，生成锁定到已审阅提交的应用命令 |
| `sp scope SKILL library` | 预览将全局技能移入共享库 |
| `sp override SKILL --set policy.allow_implicit_invocation false` | 预览将技能设为仅在 Codex 中手动触发 |
| `sp overrides SKILL` | 查看更新和重装时保留的个人设置 |
| `sp mcp list` | 查看本地服务定义和启用项目，不连接服务 |
| `sp unlink SKILL` | 预览解除当前项目的技能关联 |
| `sp remove SKILL` | 预览卸载技能并保留个人设置 |

更改技能的命令默认先预览。检查后再加 `--apply` 执行。安装和更新技能还需要提供已审阅的提交哈希或批量版本清单。别名、MCP 配置、恢复与冲突处理见 [SKILL.md](SKILL.md) 和 `sp --help`。

## 客户端发现方式

主要使用场景是桌面应用。下表列出各客户端的发现路径，实际加载情况请在新会话中核对。

| 客户端 | 发现方式 |
| --- | --- |
| Codex 桌面端和 CLI | 读取全局目录和项目软链接。使用 Codex CLI 时，从对应项目启动，并在使用项目 MCP 设置前信任该项目。 |
| Antigravity 桌面端 | 使用与项目根目录匹配的工作区和逐项列出的技能清单。 |
| Antigravity CLI（`agy`） | 可读取共享目录、项目清单和 MCP 文件。SkillPeg 需要匹配到桌面项目才能新建清单。请从同一根目录启动并通过 `/skills` 和 `/mcp` 核对。 |

客户端专属目录中的同名技能可能优先加载。`agents/openai.yaml` 中的触发策略仅作用于 Codex。可查阅 [Codex 技能](https://learn.chatgpt.com/docs/build-skills)、[Codex 配置](https://learn.chatgpt.com/docs/config-file/config-basic)、[Antigravity 技能发现](https://antigravity.google/docs/customization-discovery/)和 [Antigravity MCP](https://antigravity.google/docs/mcp/?tab=cli)。

## 本地数据

| 路径 | 内容 |
| --- | --- |
| `~/.agents/skills/` 和 `~/.agents/library/` | 全局技能和按需技能 |
| `~/.agents/skills.json` 和 `~/.agents/overrides.json` | 版本记录和个人覆盖设置 |
| `~/.agents/projects.json` 和 `~/.agents/mcp.json` | 项目关联、托管记录和 MCP 服务定义 |
| `~/.agents/skills/skillpeg` | 指向 SkillPeg 仓库的软链接 |
| `~/.local/bin/sp` 和 `~/.local/bin/skillpeg` | 两个命令均指向同一个已构建的 CLI |
| `~/.cache/skillpeg/` | 可随时清理的内容寻址 Git 对象与文件状态缓存（遵循 `XDG_CACHE_HOME`） |

项目内的 `.agents/skills/`、`.agents/skills.json`、`.agents/mcp_config.json` 和 `.codex/config.toml` 可能包含本地路径或服务地址。SkillPeg 会保留各项目已有的 Git 忽略规则。请勿在服务地址里填写凭据。

## 开发和测试

```sh
npm ci --ignore-scripts
npm test
node dist/skillpeg.cjs setup --zsh
node dist/skillpeg.cjs setup --zsh --apply
```

前两条命令安装依赖、构建 CLI、检查 TypeScript 类型，并在临时用户目录和本地 Git 仓库中运行测试。补全测试需要 Zsh 和 jq。后两条命令用于预览和安装当前源码目录的入口，无需从 GitHub 拉取代码。

CLI 入口在 [src/cli.ts](src/cli.ts)。修改 `src/` 中的 TypeScript 后，运行 `npm run build` 重新生成 `dist/` 并与源码一并提交。Git 会忽略 `node_modules/`；终端用户直接运行预构建产物，无需在本地安装开发依赖。

## 许可证

[MIT](LICENSE) © 2026 theEfrain08
