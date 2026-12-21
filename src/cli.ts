#!/usr/bin/env node
import metadata from '../package.json' with { type: 'json' }
import { Command, Option } from 'commander'
import { showLinks, showMcp } from './inspection.ts'
import { type ProjectOptions, changeLinks, changeMcp, syncMcp } from './links.ts'
import { inventory } from './list.ts'
import { withWork } from './lock.ts'
import { type Context, move, override, remove, stage, update, updateAll } from './manage.ts'
import { configure } from './mcp.ts'
import { fields, preferences } from './overrides.ts'
import { selfUpdate, setup } from './setup.ts'
import { loadSkills } from './skills.ts'
import { ensure, message, registryText, validName } from './store.ts'

const program = new Command()
  .name('skillpeg')
  .version(metadata.version)
  .description(
    'SkillPeg · Install once. Link anywhere.\nManage skills, project links, personal overrides and MCP servers.',
  )
  .showHelpAfterError()
const apply = (command: Command) => command.option('--apply', 'Apply the previewed changes')
const project = (command: Command) =>
  command.option('--project <PATH>', 'Defaults to the Git root or current directory')
const selectedPath = (option?: string | true) => (option === true ? '.' : option)
const run = (action: (context: Context) => void | Promise<unknown>) =>
  withWork((work) => action({ work, data: loadSkills(), prefs: preferences() }))

apply(program.command('setup').description('Install links from this checkout (preview by default)'))
  .option('--zsh', 'Install Oh My Zsh completions')
  .action(setup)
apply(program.command('self-update').description('Update SkillPeg itself (preview by default)')).action(
  (opts) => selfUpdate(opts.apply),
)

program
  .command('list')
  .alias('ls')
  .description('List local skills, verify files and show linked projects')
  .option('--project [PATH]', 'Show the specified project or the current one')
  .action((opts) =>
    run((ctx) => inventory(ctx.data, ctx.prefs, ctx.work, undefined, selectedPath(opts.project))),
  )
program
  .command('check [SKILL...]')
  .alias('chk')
  .description('Compare installed skills with the upstream default branch')
  .action((names) => run((ctx) => inventory(ctx.data, ctx.prefs, ctx.work, names)))
program
  .command('install <OWNER/REPO> <PATH>')
  .alias('i')
  .description('Install from GitHub. Use . for the repository root')
  .option('--library', 'Install on demand for use with skillpeg link')
  .option('--ref <REF>', 'Initial branch, tag or commit. Updates follow the default branch', 'HEAD')
  .option('--apply <COMMIT>', 'Full 40-character commit hash from the reviewed preview')
  .action((repo, path, opts) => run((ctx) => stage(ctx, { repo, path }, opts)))
program
  .command('update [SKILL]')
  .alias('up')
  .description('Update one skill or use --all (preview by default)')
  .option('--all', 'Select all managed skills in both scopes')
  .option('--apply <COMMIT>', 'Full commit hash or the SKILL=COMMIT list from a batch preview')
  .action((name, opts) => {
    if (!!name === !!opts.all) {
      program.error(name ? 'SKILL is not allowed with --all' : 'SKILL or --all is required', { exitCode: 2 })
    }
    return run((ctx) => (opts.all ? updateAll(ctx, opts.apply) : update(ctx, name, opts)))
  })
apply(
  program.command('remove <SKILL>').alias('rm').description('Uninstall a skill and retain its overrides'),
).action((name, opts) => run((ctx) => remove(ctx, name, opts.apply)))
apply(
  program
    .command('scope')
    .alias('sc')
    .description('Change scope (global or on-demand)')
    .argument('<SKILL>')
    .argument('<SCOPE>', 'global (all projects) or library (on demand)'),
).action((name, scope, opts) => {
  ensure(scope === 'global' || scope === 'library', 'Choose global or library.')
  return run((ctx) => move(ctx, name, scope, opts.apply))
})
program
  .command('overrides [SKILL]')
  .alias('ovs')
  .description('Show personal overrides')
  .action((name) =>
    run(({ data, prefs }) => {
      if (name !== undefined) {
        validName(name)
        ensure(data[name] || prefs[name], `Skill ${name} is not registered.`)
      }
      process.stdout.write(registryText(name ? (prefs[name] ?? {}) : prefs))
    }),
  )
apply(program.command('override <SKILL>').alias('ov').description('Set, clear or sync personal overrides'))
  .addOption(
    new Option('--set <FIELD> <VALUE>', 'Set a field (repeatable)').argParser(
      (value, prior: [string, string][] = []) => [...prior, JSON.parse(value)],
    ),
  )
  .option('--unset <FIELD>', 'Restore the upstream value (repeatable)', (value, prior: string[] = []) => [
    ...prior,
    value,
  ])
  .option('--clear', 'Clear all overrides for this skill')
  .addHelpText('after', '\nSupported fields\n  ' + fields.join('\n  '))
  .action((name, opts) => run((ctx) => override(ctx, name, opts)))

program
  .command('links [SKILL]')
  .alias('lns')
  .description('Check project links, Antigravity manifests and MCP status')
  .option('--project [PATH]', 'Limit to the specified project or the current one')
  .action((name, opts) => withWork(() => showLinks(loadSkills(), name, selectedPath(opts.project))))

const mcp = program
  .command('mcp')
  .description('Manage local MCP definitions and project settings without connecting to servers')
mcp
  .command('list')
  .alias('ls')
  .description('Show server URLs, enabled projects and client status')
  .action(() => withWork(showMcp))
for (const operation of ['link', 'unlink'] as const) {
  const linking = operation === 'link'
  const alias = linking ? 'ln' : 'unln'
  const command = apply(
    project(
      program
        .command(operation + ' <SKILL...>')
        .alias(alias)
        .description((linking ? 'Link' : 'Unlink') + ' on-demand skills for Codex and Antigravity'),
    ),
  )
  if (linking) command.option('--mcp', 'Also enable matching MCP servers for both clients')
  else command.option('--forget', 'Only forget records for a project that no longer exists')
  command.action((names: string[], opts: ProjectOptions) =>
    withWork(() => changeLinks(operation, names, opts, loadSkills())),
  )
  apply(
    project(
      mcp
        .command(operation + ' <SKILL...>')
        .alias(alias)
        .description((linking ? 'Enable' : 'Disable') + ' MCP servers without changing skill links'),
    ),
  ).action((names, opts) => withWork(() => changeMcp(operation, names, opts, loadSkills())))
}
apply(
  mcp
    .command('sync [SKILL...]')
    .description('Sync enabled project MCP servers')
    .option('--project <PATH>', 'Limit sync to one project (default: all registered projects)'),
).action((names, opts) => withWork(() => syncMcp(names, opts, loadSkills())))
apply(mcp.command('set <SKILL> <URL>').description('Save a remote server URL')).action((name, url, opts) =>
  withWork(() => configure(name, url, opts.apply)),
)
apply(mcp.command('remove <SKILL>').alias('rm').description('Remove a local server definition')).action(
  (name, opts) => withWork(() => configure(name, undefined, opts.apply)),
)

// Commander consumes one option value. Keep the original two-argument, repeatable --set syntax.
function argumentsForCli(args: string[]): string[] {
  if (!['override', 'ov'].includes(args[0])) return args
  const result: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--set') result.push(args[i])
    else {
      const field = args[++i],
        value = args[++i]
      ensure(field && value !== undefined && !value.startsWith('--'), 'Use --set FIELD VALUE.')
      result.push('--set=' + JSON.stringify([field, value]))
    }
  }
  return result
}

async function main() {
  if (process.argv.length < 3) program.help()
  await program.parseAsync(argumentsForCli(process.argv.slice(2)), { from: 'user' })
}

main().catch((error) => {
  console.error('skillpeg failed:', message(error))
  process.exitCode = 1
})
