#!/usr/bin/env node
import metadata from '../package.json' with { type: 'json' }
import { showLinks, showMcp } from './inspection.ts'
import { type ProjectOptions, changeLinks, changeMcp, syncMcp } from './links.ts'
import { inventory } from './list.ts'
import { ensureRoot, withLock, withReadWork } from './lock.ts'
import { type Context, move, override, remove, stage, update, updateAll } from './manage.ts'
import { configure } from './mcp.ts'
import { fields, preferences } from './overrides.ts'
import { selfUpdate, setup } from './setup.ts'
import { loadSkills } from './skills.ts'
import { ensure, message, registryText, validName } from './store.ts'

class CliError extends Error {
  readonly code: number
  constructor(msg: string, code = 2) {
    super(msg)
    this.code = code
  }
}

const MAIN_HELP = `Usage: sp [options] [command]

SkillPeg · Install once. Link anywhere.
Manage skills, project links, personal overrides and MCP servers.

Options:
  -V, --version                        output the version number
  -h, --help                           display help for command

Commands:
  setup [options]                      Install links from this checkout (preview by default)
  self-update [options]                Update SkillPeg itself (preview by default)
  list|ls [options]                    List local skills, verify files and show linked projects
  check|chk [SKILL...]                 Compare installed skills with the upstream default branch
  install|i [options] <OWNER/REPO> <PATH>  Install from GitHub. Use . for the repository root
  update|up [options] [SKILL]          Update one skill or use --all (preview by default)
  remove|rm [options] <SKILL>          Uninstall a skill and retain its overrides
  scope|sc [options] <SKILL> <SCOPE>   Change scope (global or on-demand)
  overrides|ovs [SKILL]                Show personal overrides
  override|ov [options] <SKILL>        Set, clear or sync personal overrides
  links|lns [options] [SKILL]          Check project links, Antigravity manifests and MCP status
  link|ln [options] <SKILL...>         Link on-demand skills for Codex and Antigravity
  unlink|unln [options] <SKILL...>     Unlink on-demand skills for Codex and Antigravity
  mcp                                  Manage local MCP definitions and project settings without connecting to servers
`

const MCP_HELP = `Usage: sp mcp [options] [command]

Manage local MCP definitions and project settings without connecting to servers

Options:
  -h, --help                           display help for command

Commands:
  list|ls                              Show server URLs, enabled projects and client status
  link|ln [options] <SKILL...>         Enable MCP servers without changing skill links
  unlink|unln [options] <SKILL...>     Disable MCP servers without changing skill links
  sync [options] [SKILL...]            Sync enabled project MCP servers
  set [options] <SKILL> <URL>          Save a remote server URL
  remove|rm [options] <SKILL>          Remove a local server definition
`

const HELP: Record<string, string> = {
  setup: `Usage: sp setup [options]\n\nInstall links from this checkout (preview by default)\n\nOptions:\n  --apply  Apply the previewed changes\n  --zsh    Install Oh My Zsh completions\n  -h, --help\n`,
  'self-update': `Usage: sp self-update [options]\n\nUpdate SkillPeg itself (preview by default)\n\nOptions:\n  --apply  Apply the previewed changes\n  -h, --help\n`,
  list: `Usage: sp list|ls [options]\n\nList local skills, verify files and show linked projects\n\nOptions:\n  --project [PATH]  Show the specified project or the current one\n  -h, --help\n`,
  check: `Usage: sp check|chk [SKILL...]\n\nCompare installed skills with the upstream default branch\n`,
  install: `Usage: sp install|i [options] <OWNER/REPO> <PATH>\n\nInstall from GitHub. Use . for the repository root\n\nOptions:\n  --library         Install on demand for use with sp link\n  --ref <REF>       Initial branch, tag or commit. Updates follow the default branch (default: "HEAD")\n  --apply <COMMIT>  Full 40-character commit hash from the reviewed preview\n  --full-diff       Print complete diff output without folding large files\n  -h, --help\n`,
  update: `Usage: sp update|up [options] [SKILL]\n\nUpdate one skill or use --all (preview by default)\n\nOptions:\n  --all             Select all managed skills in both scopes\n  --apply <COMMIT>  Full commit hash or the SKILL=COMMIT list from a batch preview\n  --full-diff       Print complete diff output without folding large files\n  -h, --help\n`,
  remove: `Usage: sp remove|rm [options] <SKILL>\n\nUninstall a skill and retain its overrides\n\nOptions:\n  --apply  Apply the previewed changes\n  -h, --help\n`,
  scope: `Usage: sp scope|sc [options] <SKILL> <SCOPE>\n\nChange scope (global or on-demand)\n\nOptions:\n  --apply  Apply the previewed changes\n  -h, --help\n`,
  overrides: `Usage: sp overrides|ovs [SKILL]\n\nShow personal overrides\n`,
  override: `Usage: sp override|ov [options] <SKILL>\n\nSet, clear or sync personal overrides\n\nOptions:\n  --set <FIELD> <VALUE>  Set a field (repeatable)\n  --unset <FIELD>        Restore the upstream value (repeatable)\n  --clear                Clear all overrides for this skill\n  --apply                Apply the previewed changes\n  --full-diff            Print complete diff output without folding large files\n  -h, --help\n\nSupported fields\n  ${fields.join('\n  ')}\n`,
  links: `Usage: sp links|lns [options] [SKILL]\n\nCheck project links, Antigravity manifests and MCP status\n\nOptions:\n  --project [PATH]  Limit to the specified project or the current one\n  -h, --help\n`,
  link: `Usage: sp link|ln [options] <SKILL...>\n\nLink on-demand skills for Codex and Antigravity\n\nOptions:\n  --project <PATH>  Defaults to the Git root or current directory\n  --mcp             Also enable matching MCP servers for both clients\n  --apply           Apply the previewed changes\n  -h, --help\n`,
  unlink: `Usage: sp unlink|unln [options] <SKILL...>\n\nUnlink on-demand skills for Codex and Antigravity\n\nOptions:\n  --project <PATH>  Defaults to the Git root or current directory\n  --forget          Only forget records for a project that no longer exists\n  --apply           Apply the previewed changes\n  -h, --help\n`,
  'mcp list': `Usage: sp mcp list|ls\n\nShow server URLs, enabled projects and client status\n`,
  'mcp link': `Usage: sp mcp link|ln [options] <SKILL...>\n\nEnable MCP servers without changing skill links\n\nOptions:\n  --project <PATH>  Defaults to the Git root or current directory\n  --apply           Apply the previewed changes\n  -h, --help\n`,
  'mcp unlink': `Usage: sp mcp unlink|unln [options] <SKILL...>\n\nDisable MCP servers without changing skill links\n\nOptions:\n  --project <PATH>  Defaults to the Git root or current directory\n  --apply           Apply the previewed changes\n  -h, --help\n`,
  'mcp sync': `Usage: sp mcp sync [options] [SKILL...]\n\nSync enabled project MCP servers\n\nOptions:\n  --project <PATH>  Limit sync to one project (default: all registered projects)\n  --apply           Apply the previewed changes\n  -h, --help\n`,
  'mcp set': `Usage: sp mcp set [options] <SKILL> <URL>\n\nSave a remote server URL\n\nOptions:\n  --apply  Apply the previewed changes\n  -h, --help\n`,
  'mcp remove': `Usage: sp mcp remove|rm [options] <SKILL>\n\nRemove a local server definition\n\nOptions:\n  --apply  Apply the previewed changes\n  -h, --help\n`,
}

type OptKind = 'bool' | 'string' | 'optString' | 'repeatString' | 'repeatPair'
type OptSpec = Record<string, OptKind>

function parseCommand(args: string[], spec: OptSpec, helpKey: string) {
  const opts: Record<string, unknown> = {}
  const positionals: string[] = []
  let stopOpts = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!stopOpts && (arg === '-h' || arg === '--help')) {
      process.stdout.write(HELP[helpKey] ?? MAIN_HELP)
      return null
    }
    if (!stopOpts && arg === '--') {
      stopOpts = true
      continue
    }
    if (!stopOpts && arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq > 0 ? arg.slice(2, eq) : arg.slice(2)
      const inlineVal = eq > 0 ? arg.slice(eq + 1) : undefined
      const kind = spec[name]
      if (!kind) throw new CliError(`Unknown option: --${name}`)
      if (kind === 'bool') {
        if (inlineVal !== undefined) throw new CliError(`Option --${name} does not take a value.`)
        opts[name] = true
      } else if (kind === 'string') {
        const val = inlineVal !== undefined ? inlineVal : args[++i]
        if (val === undefined) throw new CliError(`Option --${name} requires a value.`)
        opts[name] = val
      } else if (kind === 'optString') {
        if (inlineVal !== undefined) opts[name] = inlineVal
        else if (i + 1 < args.length && !args[i + 1].startsWith('-')) opts[name] = args[++i]
        else opts[name] = '.'
      } else if (kind === 'repeatString') {
        const val = inlineVal !== undefined ? inlineVal : args[++i]
        if (val === undefined) throw new CliError(`Option --${name} requires a value.`)
        const arr = (opts[name] as string[] | undefined) ?? []
        arr.push(val)
        opts[name] = arr
      } else if (kind === 'repeatPair') {
        const field = inlineVal !== undefined ? inlineVal : args[++i]
        const value = args[++i]
        ensure(field && value !== undefined && !value.startsWith('--'), 'Use --set FIELD VALUE.')
        const arr = (opts[name] as [string, string][] | undefined) ?? []
        arr.push([field, value])
        opts[name] = arr
      }
      continue
    }
    if (!stopOpts && arg.startsWith('-') && arg.length > 1) {
      throw new CliError(`Unknown option: ${arg}`)
    }
    positionals.push(arg)
  }
  return { opts, positionals }
}

function needArgs(pos: string[], min: number, max: number, label: string): void {
  if (pos.length < min || pos.length > max) throw new CliError(`Invalid arguments for ${label}.`)
}

const ALIASES: Record<string, string> = {
  ls: 'list',
  chk: 'check',
  i: 'install',
  up: 'update',
  rm: 'remove',
  sc: 'scope',
  ovs: 'overrides',
  ov: 'override',
  lns: 'links',
  ln: 'link',
  unln: 'unlink',
}

const MCP_ALIASES: Record<string, string> = {
  ls: 'list',
  ln: 'link',
  unln: 'unlink',
  rm: 'remove',
}

// Read-only context without locking or creating ~/.agents/.skill-work-*.
function readContext(): Context {
  ensureRoot()
  return { work: '', data: loadSkills(), prefs: preferences() }
}

// Read-only / preview / network-staging context with a lock-free temporary directory outside ~/.agents.
function runStaging(action: (ctx: Context) => void | Promise<unknown>) {
  return withReadWork((work) => action({ work, data: loadSkills(), prefs: preferences() }))
}

// Lock only when mutating project/MCP registries with --apply; preview runs lock-free.
function runProjectOp(apply: boolean | undefined, action: () => void | Promise<unknown>) {
  if (apply) return withLock(action)
  ensureRoot()
  return action()
}

async function main() {
  const argv = process.argv.slice(2)
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
    process.stdout.write(MAIN_HELP)
    return
  }
  if (argv[0] === '-V' || argv[0] === '--version') {
    console.log(metadata.version)
    return
  }

  const rawCmd = argv[0]
  const cmd = ALIASES[rawCmd] ?? rawCmd
  const rest = argv.slice(1)

  if (cmd === 'setup') {
    const parsed = parseCommand(rest, { apply: 'bool', zsh: 'bool' }, 'setup')
    if (!parsed) return
    needArgs(parsed.positionals, 0, 0, 'setup')
    setup({ apply: !!parsed.opts.apply, zsh: !!parsed.opts.zsh })
    return
  }

  if (cmd === 'self-update') {
    const parsed = parseCommand(rest, { apply: 'bool' }, 'self-update')
    if (!parsed) return
    needArgs(parsed.positionals, 0, 0, 'self-update')
    selfUpdate(!!parsed.opts.apply)
    return
  }

  if (cmd === 'list') {
    const parsed = parseCommand(rest, { project: 'optString' }, 'list')
    if (!parsed) return
    needArgs(parsed.positionals, 0, 0, 'list')
    const ctx = readContext()
    await inventory(ctx.data, ctx.prefs, '', undefined, parsed.opts.project as string | undefined)
    return
  }

  if (cmd === 'check') {
    const parsed = parseCommand(rest, {}, 'check')
    if (!parsed) return
    await runStaging((ctx) => inventory(ctx.data, ctx.prefs, ctx.work, parsed.positionals))
    return
  }

  if (cmd === 'install') {
    const parsed = parseCommand(
      rest,
      { library: 'bool', ref: 'string', apply: 'string', 'full-diff': 'bool' },
      'install',
    )
    if (!parsed) return
    needArgs(parsed.positionals, 2, 2, 'install <OWNER/REPO> <PATH>')
    const [repo, path] = parsed.positionals
    await runStaging((ctx) =>
      stage(ctx, { repo, path }, {
        library: !!parsed.opts.library,
        ref: (parsed.opts.ref as string | undefined) ?? 'HEAD',
        apply: parsed.opts.apply as string | undefined,
        fullDiff: !!parsed.opts['full-diff'],
      }),
    )
    return
  }

  if (cmd === 'update') {
    const parsed = parseCommand(
      rest,
      { all: 'bool', apply: 'string', 'full-diff': 'bool' },
      'update',
    )
    if (!parsed) return
    needArgs(parsed.positionals, 0, 1, 'update [SKILL]')
    const name = parsed.positionals[0]
    const all = !!parsed.opts.all
    if (!!name === all) {
      throw new CliError(name ? 'SKILL is not allowed with --all' : 'SKILL or --all is required', 2)
    }
    const apply = parsed.opts.apply as string | undefined
    const fullDiff = !!parsed.opts['full-diff']
    await runStaging((ctx) => (all ? updateAll(ctx, apply, fullDiff) : update(ctx, name, { apply, fullDiff })))
    return
  }

  if (cmd === 'remove') {
    const parsed = parseCommand(rest, { apply: 'bool' }, 'remove')
    if (!parsed) return
    needArgs(parsed.positionals, 1, 1, 'remove <SKILL>')
    const ctx = readContext()
    await remove(ctx, parsed.positionals[0], !!parsed.opts.apply)
    return
  }

  if (cmd === 'scope') {
    const parsed = parseCommand(rest, { apply: 'bool' }, 'scope')
    if (!parsed) return
    needArgs(parsed.positionals, 2, 2, 'scope <SKILL> <SCOPE>')
    const [name, scope] = parsed.positionals
    ensure(scope === 'global' || scope === 'library', 'Choose global or library.')
    const ctx = readContext()
    await move(ctx, name, scope, !!parsed.opts.apply)
    return
  }

  if (cmd === 'overrides') {
    const parsed = parseCommand(rest, {}, 'overrides')
    if (!parsed) return
    needArgs(parsed.positionals, 0, 1, 'overrides [SKILL]')
    const name = parsed.positionals[0]
    const { data, prefs } = readContext()
    if (name !== undefined) {
      validName(name)
      ensure(data[name] || prefs[name], `Skill ${name} is not registered.`)
    }
    process.stdout.write(registryText(name ? (prefs[name] ?? {}) : prefs))
    return
  }

  if (cmd === 'override') {
    const parsed = parseCommand(
      rest,
      {
        set: 'repeatPair',
        unset: 'repeatString',
        clear: 'bool',
        apply: 'bool',
        'full-diff': 'bool',
      },
      'override',
    )
    if (!parsed) return
    needArgs(parsed.positionals, 1, 1, 'override <SKILL>')
    await runStaging((ctx) =>
      override(ctx, parsed.positionals[0], {
        set: parsed.opts.set as [string, string][] | undefined,
        unset: parsed.opts.unset as string[] | undefined,
        clear: !!parsed.opts.clear,
        apply: !!parsed.opts.apply,
        fullDiff: !!parsed.opts['full-diff'],
      }),
    )
    return
  }

  if (cmd === 'links') {
    const parsed = parseCommand(rest, { project: 'optString' }, 'links')
    if (!parsed) return
    needArgs(parsed.positionals, 0, 1, 'links [SKILL]')
    ensureRoot()
    showLinks(loadSkills(), parsed.positionals[0], parsed.opts.project as string | undefined)
    return
  }

  if (cmd === 'link' || cmd === 'unlink') {
    const linking = cmd === 'link'
    const parsed = parseCommand(
      rest,
      linking
        ? { project: 'string', mcp: 'bool', apply: 'bool' }
        : { project: 'string', forget: 'bool', apply: 'bool' },
      cmd,
    )
    if (!parsed) return
    needArgs(parsed.positionals, 1, Infinity, `${cmd} <SKILL...>`)
    const options: ProjectOptions = {
      project: parsed.opts.project as string | undefined,
      apply: !!parsed.opts.apply,
      mcp: !!parsed.opts.mcp,
      forget: !!parsed.opts.forget,
    }
    await runProjectOp(options.apply, () => changeLinks(cmd, parsed.positionals, options, loadSkills()))
    return
  }

  if (cmd === 'mcp') {
    if (!rest.length || rest[0] === '-h' || rest[0] === '--help') {
      process.stdout.write(MCP_HELP)
      return
    }
    const sub = MCP_ALIASES[rest[0]] ?? rest[0]
    const subRest = rest.slice(1)
    if (sub === 'list') {
      const parsed = parseCommand(subRest, {}, 'mcp list')
      if (!parsed) return
      needArgs(parsed.positionals, 0, 0, 'mcp list')
      ensureRoot()
      showMcp()
      return
    }
    if (sub === 'link' || sub === 'unlink') {
      const parsed = parseCommand(subRest, { project: 'string', apply: 'bool' }, `mcp ${sub}`)
      if (!parsed) return
      needArgs(parsed.positionals, 1, Infinity, `mcp ${sub} <SKILL...>`)
      const options: ProjectOptions = {
        project: parsed.opts.project as string | undefined,
        apply: !!parsed.opts.apply,
      }
      await runProjectOp(options.apply, () => changeMcp(sub, parsed.positionals, options, loadSkills()))
      return
    }
    if (sub === 'sync') {
      const parsed = parseCommand(subRest, { project: 'string', apply: 'bool' }, 'mcp sync')
      if (!parsed) return
      const options: ProjectOptions = {
        project: parsed.opts.project as string | undefined,
        apply: !!parsed.opts.apply,
      }
      await runProjectOp(options.apply, () => syncMcp(parsed.positionals, options, loadSkills()))
      return
    }
    if (sub === 'set') {
      const parsed = parseCommand(subRest, { apply: 'bool' }, 'mcp set')
      if (!parsed) return
      needArgs(parsed.positionals, 2, 2, 'mcp set <SKILL> <URL>')
      const apply = !!parsed.opts.apply
      await runProjectOp(apply, () => configure(parsed.positionals[0], parsed.positionals[1], apply))
      return
    }
    if (sub === 'remove') {
      const parsed = parseCommand(subRest, { apply: 'bool' }, 'mcp remove')
      if (!parsed) return
      needArgs(parsed.positionals, 1, 1, 'mcp remove <SKILL>')
      const apply = !!parsed.opts.apply
      await runProjectOp(apply, () => configure(parsed.positionals[0], undefined, apply))
      return
    }
    throw new CliError(`Unknown mcp command: ${rest[0]}`)
  }

  throw new CliError(`Unknown command: ${rawCmd}`)
}

main().catch((error) => {
  if (error instanceof CliError) {
    console.error('error:', error.message)
    process.exitCode = error.code
    return
  }
  console.error('sp failed:', message(error))
  process.exitCode = 1
})
