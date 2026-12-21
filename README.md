# Oh My Skills

English · [Simplified Chinese](README.zh-CN.md)

[![Tests](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml/badge.svg)](https://github.com/theEfrain08/oh-my-skills/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Oh My Skills (`oms`) is a personal tool for managing skills in the Codex and Antigravity desktop apps. Install everyday skills globally and keep project-specific skills in a shared library. Each skill has one local copy. Update it once and every linked project gets the new version.

- **Preview changes.** Review the diff before installing or updating a skill, then apply the exact commit you reviewed.
- **Keep personal settings.** Override display names, default prompts, and invocation policies. Updates reapply your overrides.
- **Share project selections.** A single list drives Codex symlinks and the explicit Antigravity manifest. Enable MCP servers separately when needed.

## Client compatibility

The desktop apps are the reference workflow. The CLI notes below describe documented discovery paths, not a full end-to-end compatibility claim.

| Client | How it finds skills and project MCP |
| --- | --- |
| Codex desktop and CLI | Both use the global skills folder and the project symlinks created by `oms link`. Start Codex CLI in the project and trust it before relying on project MCP settings. |
| Antigravity desktop | Add the project in the app first. `oms link` then maintains both the library workspace folder and the project's skills manifest. |
| Antigravity CLI (`agy`) | Reads the same global skills folder, project skills manifest, and project MCP file. Today `oms` only generates a new Antigravity skills manifest when it finds a matching desktop project. A CLI-only checkout is not fully set up by `oms link`. |

For example, if you already linked a project through the desktop workflow, launch `agy` from that same root and use `/skills` and `/mcp` to verify what it actually loads. A same-named skill in a CLI-specific directory can override the shared copy. The invocation-policy override in `agents/openai.yaml` is Codex-specific.

Discovery references: [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Codex project configuration](https://learn.chatgpt.com/docs/config-file/config-basic), [Antigravity discovery](https://antigravity.google/docs/customization-discovery/), and [Antigravity MCP](https://antigravity.google/docs/mcp/?tab=cli).

## Install or update

Run the same command from any directory on macOS or Linux. You need Git and [uv](https://docs.astral.sh/uv/). The [bootstrap script](bootstrap.py) requires Python 3.9 or later and lets uv select the interpreter.

```sh
uv run https://raw.githubusercontent.com/theEfrain08/oh-my-skills/main/bootstrap.py --apply
```

This runs the installer from this repository's `main` branch. Omit `--apply` to preview the checkout path and upstream commit. Add `--zsh` for Oh My Zsh completions. Name completion requires `jq`.

- **First install.** The script clones into `~/.local/share/oh-my-skills`. Use `--dir PATH` to choose another permanent location, including an existing checkout.
- **Later runs.** The script follows `~/.agents/skills/oh-my-skills` to reuse the installed checkout. It only fast-forwards a clean `main` from this repository and stops on conflicting local work. It also repairs missing command links and environments when the checkout is current.
- **Every install.** The local installer runs `uv sync --locked`, checks the CLI, and links `~/.local/bin/oms` to the checkout's `.venv/bin/oms`. It preserves existing settings, initializes missing `skills.json` and `overrides.json`, and leaves unrelated files and links alone.

Verify with `oms list`. If your shell cannot find `oms`, add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile. For plain Zsh, set `fpath=("$HOME/.agents/skills/oh-my-skills/completions" $fpath)` before `compinit`.

## Try it in a project

Replace `OWNER/REPO` with a GitHub repository and `PATH` with the directory containing `SKILL.md` relative to its root. Use `.` for the root itself. Preview the installation, inspect the upstream code, and replace `COMMIT` with the full 40-character hash from the preview.

```sh
oms install OWNER/REPO PATH --library
oms install OWNER/REPO PATH --library --apply COMMIT
```

Omit `--library` from both commands for a global installation. To link an on-demand skill, enter the target project and replace `SKILL` with the installed skill name.

```sh
oms link SKILL
oms link SKILL --apply
oms list --project
```

For Antigravity, add the same project root in the desktop app. Linking gives the matched workspace access to the entire shared library. The project's `include_only` list controls which skills the manifest loads from it. If no project matches, Codex symlinks can still be created. Add the desktop project and repeat the link commands to complete the setup.

## Everyday commands

| Command | What it does |
| --- | --- |
| `oms ls` | List global and on-demand skills, local checks, and link counts |
| `oms links` | Check symlinks, Antigravity manifests, and MCP settings |
| `oms chk` | Check upstream versions |
| `oms up --all` | Preview batch updates and print the command to apply reviewed versions |
| `oms override SKILL --set policy.allow_implicit_invocation false` | Preview a Codex-only manual invocation setting |
| `oms mcp list` | Show local server definitions and the projects using them |
| `oms unlink SKILL` | Preview unlinking a skill from the current project |

Run `oms --help` or `oms link --help` for options. See [SKILL.md](SKILL.md) for the full command reference, preview rules, and conflict handling.

## Local data and updates

The repository contains the manager, its instructions, completions, and tests. Cloning it leaves your local state separate.

| Local path | Contents |
| --- | --- |
| `~/.agents/skills/`, `~/.agents/library/` | Global and on-demand skills |
| `~/.agents/skills.json`, `~/.agents/overrides.json` | Version records and personal settings |
| `~/.agents/projects.json`, `~/.agents/mcp.json` | Project links and MCP server definitions |
| `.venv/` in the checkout | CLI and Python dependencies managed by uv and ignored by Git |

Project files under `.agents/skills/`, along with `.agents/skills.json`, `.agents/mcp_config.json`, and `.codex/config.toml`, may contain local paths or server URLs. Configure ignore rules in each project as appropriate. `oms` leaves Git ignore settings alone.

Once installed, you can also update the manager from any project with the shorter command below. Omit `--apply` for a preview. Use `oms up --all` separately to update managed skills.

```sh
oms self-update --apply
```

For older installations that still point to `scripts/manage.py`, run the one-command installer above to migrate the command link. After verifying `oms list` and `oms mcp list`, you can remove `~/.agents/.oh-my-skills/` if it contains only the old dependencies.

## Development and testing

To use a local checkout without fetching from GitHub, run `python3 install.py` there to preview and `python3 install.py --apply` to install. The editable installation picks up source changes immediately. Run `uv sync --locked` after dependency changes.

`pyproject.toml` declares dependencies and the `oms` entry point. Commit `uv.lock` alongside dependency changes. The CLI lives in `src/oh_my_skills/manage.py`, skill metadata in `agents/openai.yaml`, and Zsh completions in `completions/_oms`. Run the suite from the checkout without installing global links.

```sh
uv run --locked python -B -m unittest discover -s tests
```

Tests use temporary home directories and local Git repositories. They require no GitHub credentials. The completion test skips itself if Zsh or jq is missing.

## License

[MIT](LICENSE) © 2026 theEfrain08
