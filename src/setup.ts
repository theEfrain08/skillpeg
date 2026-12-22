import { execFileSync } from 'node:child_process'
import { existsSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { preferences } from './overrides.ts'
import { Plan } from './plan.ts'
import { loadSkills } from './skills.ts'
import { canonical, checked, ensure, files, home, present, scopes } from './store.ts'

function checkout(): string {
  return dirname(dirname(realpathSync(process.argv[1])))
}

function pointsTo(link: string): string | undefined {
  if (present(checked(link))?.isSymbolicLink()) return resolve(dirname(link), readlinkSync(link))
}

function add(plan: Plan, path: string, target: string): void {
  if (pointsTo(path) === target) return
  ensure(!present(path), `Target already exists. Keeping ${path}`)
  plan.link(path, target)
  console.log('Create symlink', path, '→', target)
}

// Compare the stored target, even when an update has already removed the old file.
function retire(plan: Plan, path: string, targets: string[]): boolean {
  const target = pointsTo(path)
  if (!target || !targets.includes(target)) return false
  console.log('Remove obsolete symlink', path, '→', target)
  plan.unlink(path)
  return true
}

const completions = ['_sp', '_skillpeg']

function planCompletions(plan: Plan, repo: string, oldRoots: string[], requested: boolean): void {
  const directory = join(home, '.oh-my-zsh/custom/completions')
  // Ordinary updates should not follow or require an unrelated Zsh installation.
  if (!requested && (!present(directory) || canonical(directory) !== directory)) return
  const hadLegacyCompletion = retire(
    plan,
    join(directory, '_oms'),
    oldRoots.map((base) => join(base, 'completions/_oms')),
  )
  const links = completions.map((name) => ({
    path: join(directory, name),
    target: join(repo, 'completions', name),
  }))
  if (requested || hadLegacyCompletion || links.some(({ path, target }) => pointsTo(path) === target)) {
    for (const { path, target } of links) add(plan, path, target)
  }
}

export function setup({ apply, zsh }: { apply?: boolean; zsh?: boolean }): void {
  const repo = checkout()
  const cli = join(repo, 'dist/skillpeg.cjs')
  const bin = join(home, '.local/bin')
  const skill = join(scopes.global, 'skillpeg')
  const oldSkill = join(scopes.global, 'oh-my-skills')
  const plan = new Plan()
  const required = ['SKILL.md', 'agents/openai.yaml', 'dist/skillpeg.cjs', 'dist/yaml.cjs', 'dist/toml.cjs']
  for (const file of [...required, ...completions.map((name) => join('completions', name))]) {
    ensure(present(join(repo, file))?.isFile(), `Incomplete SkillPeg checkout. Check ${file}.`)
  }
  ensure(
    !present(scopes.global)?.isSymbolicLink(),
    `The skills directory cannot be a symlink: ${scopes.global}`,
  )
  for (const [path, validate] of [
    [files.skills, loadSkills],
    [files.overrides, preferences],
  ] as const) {
    if (present(path)) validate()
    else plan.change(path, null, '{}\n')
  }
  add(plan, skill, repo)
  add(plan, join(bin, 'sp'), cli)
  add(plan, join(bin, 'skillpeg'), cli)
  const legacy = pointsTo(oldSkill)
  if (legacy) {
    const renamed =
      basename(repo) === 'skillpeg' && legacy === join(dirname(repo), 'oh-my-skills') && !present(legacy)
    ensure(
      legacy === repo || renamed,
      `Another installation uses ${oldSkill}. Keeping both checkouts unchanged.`,
    )
    console.log('Migrate legacy skill', oldSkill)
    plan.unlink(oldSkill)
  }
  // The previous Node installer kept oms after removing the old global skill link.
  const oldRoots = legacy ? [repo, legacy, oldSkill] : [repo]
  retire(plan, join(bin, 'oms'), [
    cli,
    ...oldRoots.flatMap((base) => [join(base, '.venv/bin/oms'), join(base, 'scripts/manage.py')]),
  ])
  planCompletions(plan, repo, oldRoots, !!zsh)
  if (!apply) {
    console.log('Preview only. Add --apply to the same command to install.')
    return
  }
  execFileSync(process.execPath, [cli, '--help'], { stdio: 'ignore' })
  plan.apply()
  console.log('Installation complete. Run ~/.local/bin/sp ls to verify.')
  const selected = process.env.PATH?.split(':')
    .map((dir) => join(dir, 'sp'))
    .find(existsSync)
  if (!selected || realpathSync(selected) !== cli) {
    console.log('To use this installation, add export PATH="$HOME/.local/bin:$PATH" to your shell profile.')
  }
}

export function selfUpdate(apply?: boolean): void {
  const repo = checkout()
  if (!apply) console.log('Previewing the manager update. Use sp self-update --apply to install it.')
  execFileSync(
    process.execPath,
    [join(repo, 'bin/skillpeg.mjs'), '--dir', repo, ...(apply ? [] : ['--preview'])],
    { stdio: 'inherit' },
  )
}
