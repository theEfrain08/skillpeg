# SkillPeg Detailed Reference

Extended rules for Antigravity workspace matching, project MCP synchronization, registry fields, and local development.

## Antigravity desktop projects

- `sp link` reads `~/.gemini/config/projects/*.json` and matches the exact project root against local Git or ordinary folders in `projectResources.resources`. Only a unique match permits editing the folder list. Never infer a match from a display name or branch environment.
- If no project matches, keep the symlink operation and inform the user that client sync is incomplete. For ambiguous or unverifiable matches, report the reason and leave desktop settings unchanged.
- Adding `~/.agents/library` grants that workspace access to the shared library. In the project's `.agents/skills.json`, point `entries[].path` at `~/.agents/library` and keep `include_only` explicit even when every library skill is selected.
- `~/.agents/projects.json` records managed names and containers in `antigravityManifest` and workspace IDs in `antigravityWorkspaces`. Preserve manual entries, extra fields, and preexisting folders. Remove a managed workspace folder only when no root in that workspace has remaining links, manual library manifest entries, or manual library symlinks.
- `sp unlink --forget` drops only selected stale records when the old project directory is gone. Inspect pending workspace IDs with `sp links`.

## Project MCP servers

- `sp mcp list` reads registered local files offline without connecting to servers. A project counts once if either Codex or Antigravity reports **OK** or **Preconfigured**.
- `sp mcp link` / `sp mcp unlink` manage only `.codex/config.toml` and `.agents/mcp_config.json`, leaving skill links and Git ignore rules alone. Matching names/URLs are reused as external; conflicts stop the batch; user-modified and preexisting entries are preserved on unlink.
- `sp mcp sync [SKILL ...] [--project PATH]` checks registered projects and restores missing managed entries. Missing definitions, broken links, missing preexisting entries, or conflicts stop the entire batch without overwriting user edits.

## Registry fields (`~/.agents/skills.json`)

| Field | Meaning |
| :--- | :--- |
| `scope` | `global` or `library` (legacy omitted defaults to `global`). |
| `commit` | Upstream revision SHA. |
| `tree` | Upstream Git tree SHA for the skill directory, used to detect updates. |
| `hash` | Local Git tree SHA including applied overrides, used to detect local edits. |
| `overrideBase` | Original `agents/openai.yaml` content and whether `agents/` existed upstream. |
| `overrideHash` | SHA-256 digest of applied overrides (`Overrides pending` when out of sync with `overrides.json`). |

## Manager installation, cache & development

- Prebuilt CLI artifacts live in `dist/{skillpeg,yaml,toml}.cjs` (no `node_modules` needed on user machines). `~/.agents/skills/skillpeg` links to the checkout; `~/.local/bin/sp` and `~/.local/bin/skillpeg` link to `dist/skillpeg.cjs`.
- Content-addressed Git objects, tree mappings, and stat-cache live under `${XDG_CACHE_HOME:-~/.cache}/skillpeg` and can be safely deleted at any time.
- Install/repair from GitHub: `npx --yes github:theEfrain08/skillpeg [--preview] [--dir PATH] [--zsh]` or `pnpx github:theEfrain08/skillpeg`.
- Development: `npm ci --ignore-scripts && npm test`. Rebuild with `npm run build` after editing `src/*.ts`. Local setup without GitHub fetch: `node dist/skillpeg.cjs setup [--zsh] [--apply]`.
