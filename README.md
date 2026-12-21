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

The GitHub address is required. SkillPeg is distributed through this repository and has no npm release. Both commands run the [installer](bin/skillpeg.mjs), which checks out `main`, installs the dependencies locked in `package-lock.json` with npm, builds the CLI, and links it into `~/.local/bin`. The checkout survives package manager cache cleanup.

- Append `--preview` to inspect the checkout location and upstream revision before installing.
- Append `--dir PATH` to choose a permanent location on first install. The default is `~/.local/share/skillpeg`.
- Append `--zsh` for Oh My Zsh completion. Install `jq` to complete names. For plain Zsh, put `fpath=("$HOME/.agents/skills/skillpeg/completions" $fpath)` before `compinit`.

Run `skillpeg list` to verify. If the command is missing from your shell, add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile and start a new session.

### Existing installations

The installer follows the global skill link and reuses the checkout, including a custom path. It checks the origin and only fast-forwards a clean `main`. Local changes or conflicting files stop the operation. Preview a manager update with `skillpeg self-update` and apply it with `skillpeg self-update --apply`.

Migrating from Oh My Skills keeps the four existing registries and all installed skills. The installer replaces the old global skill link and keeps recognized `oms` and Zsh shortcuts working. New installations use `skillpeg`. The previous Python environment is no longer needed. Verify `skillpeg list`, `skillpeg links` and `skillpeg mcp list` before removing any old environment.

## Try it in a project

Replace `OWNER/REPO` with a GitHub repository and `PATH` with the directory containing `SKILL.md`. Use `.` for the repository root. Inspect the preview, then use the full 40-character commit hash for `COMMIT`.

```sh
skillpeg install OWNER/REPO PATH --library
skillpeg install OWNER/REPO PATH --library --apply COMMIT
```

Omit `--library` from both commands for a global installation. For a library skill, open the target project and replace `SKILL` with its installed name.

```sh
skillpeg link SKILL
skillpeg link SKILL --apply
skillpeg list --project
```

Codex uses a project symlink. For Antigravity, add the same project root in the desktop app first. Linking grants that workspace access to the entire shared library. An explicit `include_only` list in the project's `.agents/skills.json` selects the skills to load. If no desktop project matches, SkillPeg can still create Codex links. Add the project in Antigravity and repeat the link commands to finish setup.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `skillpeg ls` | Group skills by scope and verify local files, invocation policies and link counts |
| `skillpeg links` | Inspect project symlinks, workspace folders, manifests and MCP status |
| `skillpeg chk` | Compare skills with their upstream default branches |
| `skillpeg up --all` | Preview batch updates and print a command pinned to the reviewed commits |
| `skillpeg scope SKILL library` | Preview moving a global skill to the shared library |
| `skillpeg override SKILL --set policy.allow_implicit_invocation false` | Preview manual invocation in Codex |
| `skillpeg overrides SKILL` | Show personal settings retained across updates and reinstalls |
| `skillpeg mcp list` | Show local server definitions and enabled projects without connecting |
| `skillpeg unlink SKILL` | Preview unlinking a skill from the current project |
| `skillpeg remove SKILL` | Preview uninstalling a skill while retaining its overrides |

Skill changes default to a preview. Use `--apply` for reviewed changes. Skill installs and updates also require the reviewed commit or batch selection. For aliases, MCP configuration, recovery and conflict handling, see [SKILL.md](SKILL.md) or run `skillpeg --help`.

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
| `~/.agents/skills/skillpeg` and `~/.local/bin/skillpeg` | Links to the checkout and its bundled CLI |

Project links and files under `.agents/skills/`, `.agents/skills.json`, `.agents/mcp_config.json` and `.codex/config.toml` can contain local paths or server URLs. SkillPeg leaves project Git ignore rules alone. Keep credentials out of server URLs.

## Development

```sh
npm ci --ignore-scripts
npm test
node dist/skillpeg.cjs setup --zsh
node dist/skillpeg.cjs setup --zsh --apply
```

The first two commands build the CLI, check TypeScript and run tests in disposable homes with local Git repositories. Zsh completion tests require Zsh and jq. The last two commands preview and install links from this checkout without fetching from GitHub.

Edit [src/cli.ts](src/cli.ts) and the modules in `src/`, then run `npm run build` to refresh `dist/skillpeg.cjs`. Keep the lockfile in sync with dependency changes. Git ignores `node_modules/` and `dist/`. The source package includes a dependency-free JavaScript launcher so both package runners can start before the TypeScript build.

## License

[MIT](LICENSE) © 2026 theEfrain08
