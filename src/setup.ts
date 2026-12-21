import { execFileSync } from 'node:child_process'
import { existsSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { preferences } from './overrides.ts'
import { Plan } from './plan.ts'
import { loadSkills } from './skills.ts'
import { checked, ensure, files, home, present, scopes } from './store.ts'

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

export function setup({ apply, zsh }: { apply?: boolean; zsh?: boolean }): void {
  const repo = checkout()
  const cli = join(repo, 'dist/skillpeg.cjs')
  const bin = join(home, '.local/bin')
  const completions = join(home, '.oh-my-zsh/custom/completions')
  const skill = join(scopes.global, 'skillpeg')
  const oldSkill = join(scopes.global, 'oh-my-skills')
  const plan = new Plan()
  for (const file of ['SKILL.md', 'agents/openai.yaml', 'dist/skillpeg.cjs', 'completions/_skillpeg']) {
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
    // Keep existing shortcuts only if they were installed by the previous manager.
    const oldCommand = join(bin, 'oms')
    const command = pointsTo(oldCommand)
    if (
      command &&
      [
        join(legacy, '.venv/bin/oms'),
        join(oldSkill, 'scripts/manage.py'),
        join(legacy, 'scripts/manage.py'),
      ].includes(command)
    ) {
      console.log('Upgrade command symlink', oldCommand, '→', cli)
      plan.unlink(oldCommand)
      plan.link(oldCommand, cli)
    }
    const oldCompletion = join(completions, '_oms')
    const completion = pointsTo(oldCompletion)
    if (
      completion &&
      [join(oldSkill, 'completions/_oms'), join(legacy, 'completions/_oms')].includes(completion)
    ) {
      zsh = true
      plan.unlink(oldCompletion)
      plan.link(oldCompletion, join(repo, 'completions/_oms'))
    }
  }
  if (zsh) add(plan, join(completions, '_skillpeg'), join(repo, 'completions/_skillpeg'))
  if (!apply) {
    console.log('Preview only. Add --apply to the same command to install.')
    return
  }
  execFileSync(process.execPath, [cli, '--help'], { stdio: 'ignore' })
  plan.apply()
  console.log('Installation complete. Run ~/.local/bin/skillpeg list to verify.')
  const selected = process.env.PATH?.split(':')
    .map((dir) => join(dir, 'skillpeg'))
    .find(existsSync)
  if (!selected || realpathSync(selected) !== cli) {
    console.log('To use this installation, add export PATH="$HOME/.local/bin:$PATH" to your shell profile.')
  }
}

export function selfUpdate(apply?: boolean): void {
  const repo = checkout()
  if (!apply) console.log('Previewing the manager update. Use skillpeg self-update --apply to install it.')
  execFileSync(
    process.execPath,
    [join(repo, 'bin/skillpeg.mjs'), '--dir', repo, ...(apply ? [] : ['--preview'])],
    { stdio: 'inherit' },
  )
}
