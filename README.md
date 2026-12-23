# SkillPeg

English · [Simplified Chinese](README.zh-CN.md)

[![Tests](https://github.com/theEfrain08/skillpeg/actions/workflows/tests.yml/badge.svg)](https://github.com/theEfrain08/skillpeg/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Install once. Link anywhere.** SkillPeg is a Node.js and TypeScript CLI for sharing skills across Codex and Antigravity projects. Keep everyday skills global, link others from a shared library, and update one copy for every project that uses it.

## Install or update

On macOS or Linux, use Git and Node.js 22.18 or newer with npm. Pick either command and run it from any directory. Both install from GitHub and can be repeated to update or repair the installation.

**npx**

```sh
npx --yes github:theEfrain08/skillpeg
```

**pnpx** (requires pnpm)

```sh
pnpx github:theEfrain08/skillpeg
```

The GitHub address is required. SkillPeg is distributed through this repository and has no npm release. Both commands run the [installer](bin/skillpeg.mjs), which checks out `main` with its prebuilt CLI (`dist/`), requires no `npm ci` or `node_modules` on end-user machines, and links `sp` and `skillpeg` into `~/.local/bin`. The checkout survives package manager cache cleanup.

- Append `--preview` to inspect the checkout location and upstream revision before installing.
- Append `--dir PATH` to choose a permanent location on first install. The default is `~/.local/share/skillpeg`.
- Append `--zsh` for Oh My Zsh completion of both `sp` and `skillpeg`. Install `jq` to complete names. For plain Zsh, put `fpath=("$HOME/.agents/skills/skillpeg/completions" $fpath)` before `compinit`.

Run `sp ls` to verify. The short command `sp` and the full name `skillpeg` run the same CLI. If your shell cannot find them, add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile and start a new session.

### Existing installations

The installer follows the global skill link and reuses the checkout, including a custom path. It checks the origin and only fast-forwards a clean `main`. Local changes or conflicting files stop the operation. Preview a manager update with `sp self-update` and apply it with `sp self-update --apply`.

Run either GitHub command above to upgrade an existing installation. The installer preserves installed skills and all four registries, removes its old `oms` command and `_oms` completion, and adds `sp` if you already enabled Oh My Zsh completion. Replace `oms` with `sp` in your scripts and open a new Zsh session. Unrelated files and links are left alone.

For the one-time upgrade from a locally built CLI to the prebuilt distribution, use the GitHub installer above rather than the older checkout’s self-update. After successful setup, the installer removes the temporary backup only for a verified original build or an empty directory. It keeps unrecognized versions of the bundle files next to the checkout and prints their location. If the old `dist/` contains other files, move it outside the checkout before retrying.

If Tab still uses the old completion after the upgrade, refresh the mappings in your interactive Zsh session.

```zsh
autoload -Uz _sp _skillpeg
compdef _sp sp
compdef _skillpeg skillpeg
[[ ${_comps[oms]-} == _oms ]] && compdef -d oms
compdump
```

When migrating from Oh My Skills, the installer also replaces the global skill link. Verify `sp ls`, `sp links` and `sp mcp list` before removing the old Python environment.

## Try it in a project

Replace `OWNER/REPO` with a GitHub repository and `PATH` with the directory containing `SKILL.md`. Use `.` for the repository root. Inspect the preview, then use the full 40-character commit hash for `COMMIT`.

```sh
sp install OWNER/REPO PATH --library
sp install OWNER/REPO PATH --library --apply COMMIT
```

Omit `--library` from both commands for a global installation. For a library skill, open the target project and replace `SKILL` with its installed name.

```sh
sp link SKILL
sp link SKILL --apply
sp list --project
```

Codex uses a project symlink. For Antigravity, add the same project root in the desktop app first. Linking grants that workspace access to the entire shared library. An explicit `include_only` list in the project's `.agents/skills.json` selects the skills to load. If no desktop project matches, SkillPeg can still create Codex links. Add the project in Antigravity and repeat the link commands to finish setup.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `sp ls` | Group skills by scope and verify local files, invocation policies and link counts |
| `sp links` | Inspect project symlinks, workspace folders, manifests and MCP status |
| `sp chk` | Compare skills with their upstream default branches |
| `sp up --all` | Preview batch updates and print a command pinned to the reviewed commits |
| `sp scope SKILL library` | Preview moving a global skill to the shared library |
| `sp override SKILL --set policy.allow_implicit_invocation false` | Preview manual invocation in Codex |
| `sp overrides SKILL` | Show personal settings retained across updates and reinstalls |
| `sp mcp list` | Show local server definitions and enabled projects without connecting |
| `sp unlink SKILL` | Preview unlinking a skill from the current project |
| `sp remove SKILL` | Preview uninstalling a skill while retaining its overrides |

Skill changes default to a preview. Use `--apply` for reviewed changes. Skill installs and updates also require the reviewed commit or batch selection. For aliases, MCP configuration, recovery and conflict handling, see [SKILL.md](SKILL.md) or run `sp --help`.

## Client discovery

The desktop apps are the reference workflow. These CLI notes describe discovery paths. Verify what each client actually loads in a new session.

| Client | Discovery |
| --- | --- |
| Codex desktop and CLI | Use the global folder and project links. Start Codex CLI in the relevant project and trust it before using project MCP settings. |
| Antigravity desktop | Uses the matching workspace and the explicit project skills manifest. |
| Antigravity CLI (`agy`) | Can read the shared paths, manifest and project MCP file. SkillPeg needs a matching desktop project to create a new manifest. Check `/skills` and `/mcp` from the same root. |

A client-specific copy can take precedence. Invocation overrides in `agents/openai.yaml` are specific to Codex. See [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Codex configuration](https://learn.chatgpt.com/docs/config-file/config-basic), [Antigravity discovery](https://antigravity.google/docs/customization-discovery/) and [Antigravity MCP](https://antigravity.google/docs/mcp/?tab=cli).

## Local data

| Path | Contents |
| --- | --- |
| `~/.agents/skills/` and `~/.agents/library/` | Global and on-demand skills |
| `~/.agents/skills.json` and `~/.agents/overrides.json` | Version records and personal overrides |
| `~/.agents/projects.json` and `~/.agents/mcp.json` | Project links, ownership records and MCP definitions |
| `~/.agents/skills/skillpeg` | Link to the SkillPeg checkout |
| `~/.local/bin/sp` and `~/.local/bin/skillpeg` | Both commands link to the same bundled CLI |
| `~/.cache/skillpeg/` | Disposable content-addressed Git object and stat cache (respects `XDG_CACHE_HOME`) |

Project links and files under `.agents/skills/`, `.agents/skills.json`, `.agents/mcp_config.json` and `.codex/config.toml` can contain local paths or server URLs. SkillPeg leaves project Git ignore rules alone. Keep credentials out of server URLs.

## Development

```sh
npm ci --ignore-scripts
npm test
node dist/skillpeg.cjs setup --zsh
node dist/skillpeg.cjs setup --zsh --apply
```

The first two commands build the CLI, check TypeScript and run tests in disposable homes with local Git repositories. Zsh completion tests require Zsh and jq. The last two commands preview and install links from this checkout without fetching from GitHub.

Edit [src/cli.ts](src/cli.ts) and the modules in `src/`, then run `npm run build` to refresh `dist/`. Commit updated `dist/` artifacts together with source changes; Git ignores `node_modules/`. End users run the prebuilt `dist/` directly without installing dev dependencies.

## License

[MIT](LICENSE) © 2026 theEfrain08
