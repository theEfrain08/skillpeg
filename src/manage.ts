import { cpSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type Source, checkout, diff, fetchMany, fetchSource, remoteTree } from './git.ts'
import { reportUpdate } from './inspection.ts'
import { type Edits, type Preferences, edit, preferences, render, settingsHash } from './overrides.ts'
import { Plan, transaction } from './plan.ts'
import { guardMove, registered } from './projects.ts'
import {
  type Skill,
  type Skills,
  labels,
  location,
  skillName,
  status,
  treeId,
  validateSkill,
  validateSource,
  verify,
} from './skills.ts'
import {
  type Scope,
  ensure,
  files,
  message,
  present,
  read,
  registryText,
  scopes,
  sha,
  validName,
} from './store.ts'

export type Context = { data: Skills; prefs: Preferences; work: string }
type Revision = { apply?: string; ref?: string; library?: boolean }
type Request = { name: string } | { repo: string; path: string }
type Replacement = {
  name: string
  source?: string
  entry?: Skill
  action: string
  changedPrefs?: Preferences
}

function registeredSkill(data: Skills, name: string): Skill {
  validName(name)
  ensure(data[name], `Skill ${name} is not registered.`)
  return data[name]
}

function preview(work: string, current: string, candidate: string): void {
  if (!present(current)) {
    current = join(work, 'empty')
    mkdirSync(current)
  }
  diff(work, current, candidate)
}

// Commit a single skill and its registry rows together. Later batch items can still
// succeed if this item was changed locally or a remote lookup failed.
export function replace({ data, prefs, work }: Context, change: Replacement): void {
  const { name, source, entry, action, changedPrefs } = change
  const destination = location(name, entry ?? data[name])
  const current = data[name] && location(name, data[name])
  const before = read(files.skills)
  const oldPrefs = read(files.overrides)
  if (entry) {
    validateSkill(name, entry)
    ensure(
      source && treeId(source) === entry.hash && skillName(source) === name,
      'The staged skill failed the integrity check.',
    )
  }
  verify(data, name)
  if (current !== destination) ensure(!present(destination), `Target already exists: ${destination}`)
  ensure(isDeepStrictEqual(preferences(), prefs), 'Overrides changed during this operation. Preview again.')
  mkdirSync(dirname(destination), { mode: 0o700, recursive: true })
  const previous = join(work, 'previous')
  const updated = { ...data }
  if (entry) updated[name] = entry
  else delete updated[name]
  const plan = new Plan()
  if (changedPrefs && !isDeepStrictEqual(changedPrefs, prefs)) {
    plan.change(files.overrides, oldPrefs, registryText(changedPrefs), true)
  }
  plan.change(files.skills, before, registryText(updated), true)
  transaction((undo) => {
    if (current && current !== source) {
      renameSync(current, previous)
      undo.push(() => renameSync(previous, current))
    }
    if (entry && source) {
      renameSync(source, destination)
      undo.push(() => renameSync(destination, source))
    }
    plan.apply()
  })
  console.log(action, name)
}

export function override(context: Context, name: string, edits: Edits & { apply?: boolean }): void {
  const { data, prefs, work } = context
  validName(name)
  const settings = edit(prefs[name] ?? {}, edits)
  const changed: Preferences = Object.assign(Object.create(null), prefs)
  if (Object.keys(settings).length) changed[name] = settings
  else delete changed[name]
  console.log('Overrides for', name, JSON.stringify(settings))
  if (!data[name]) {
    ensure(prefs[name] && !changed[name], 'For an uninstalled skill, you can only clear existing overrides.')
    if (edits.apply) {
      const before = read(files.overrides)
      ensure(isDeepStrictEqual(preferences(), prefs), 'Overrides changed. Preview again.')
      const plan = new Plan()
      plan.change(files.overrides, before, registryText(changed))
      plan.apply()
    }
    return
  }
  verify(data, name)
  const current = data[name]
  if (current.scope === 'library')
    console.log('All linked projects share the overrides for this on-demand skill.')
  if (isDeepStrictEqual(changed, prefs) && settingsHash(settings) === current.overrideHash) {
    console.log('Overrides are in sync.')
    return
  }
  const folder = location(name, current)
  const source = join(work, 'candidate')
  cpSync(folder, source, { recursive: true, verbatimSymlinks: true })
  const entry = render(source, current, settings)
  if (!edits.apply) return preview(work, folder, source)
  replace(context, { name, source, entry, changedPrefs: changed, action: 'Applied overrides to' })
}

export function move(context: Context, name: string, scope: Scope, apply?: boolean): void {
  const current = registeredSkill(context.data, name)
  const source = location(name, current)
  const destination = join(scopes[scope], name)
  verify(context.data, name)
  if (source === destination) {
    console.log('No changes needed.')
    return
  }
  guardMove(name, current)
  ensure(!present(destination), `Target already exists: ${destination}`)
  console.log(`${name}  ${labels[current.scope ?? 'global']} → ${labels[scope]}`)
  console.log('Move', source, '→', destination)
  if (apply) replace(context, { name, source, entry: { ...current, scope }, action: 'Changed scope for' })
}

export function remove(context: Context, name: string, apply?: boolean): void {
  const skill = registeredSkill(context.data, name)
  guardMove(name, skill)
  if (apply) return replace(context, { name, action: 'Removed' })
  verify(context.data, name)
  console.log('Would uninstall', location(name, skill))
  if (context.prefs[name])
    console.log('Overrides will be kept and reapplied when a skill with the same name is installed.')
}

export async function stage(
  context: Context,
  request: Request,
  options: Revision,
  upstream?: Source,
): Promise<Skill | undefined> {
  const { data, prefs, work } = context
  const { apply } = options
  const update = 'name' in request
  const old = update ? registeredSkill(data, request.name) : undefined
  const repo = update ? old!.repository : request.repo
  const path = update ? old!.path : request.path
  validateSource(repo, path)
  if (update)
    ensure(
      status(request.name, old!) === 'Verified',
      'The local skill is modified, missing, or unsafe to read.',
    )
  if (apply !== undefined)
    ensure(sha.test(apply), 'Provide the full 40-character commit hash from the reviewed preview.')
  const fetched = upstream ?? (await fetchSource(work, repo, apply ?? options.ref ?? 'HEAD'))
  const { db, commit } = fetched
  ensure(!apply || commit === apply, 'The fetched commit differs from the requested commit.')
  const tree = await remoteTree(fetched, path)
  if (update && old!.tree === tree && old!.overrideHash === settingsHash(prefs[request.name])) {
    console.log(request.name, 'Up to date')
    return
  }
  const source = join(work, 'candidate')
  const name = await checkout(db, tree, source)
  if (update) ensure(name === request.name, 'The upstream skill name changed. Verify the new name first.')
  else {
    ensure(!data[name], `Skill ${name} already exists.`)
    ensure(
      !Object.values(data).some((s) => s.repository.toLowerCase() === repo.toLowerCase() && s.path === path),
      'This source is already registered.',
    )
  }
  const now = new Date().toISOString()
  const entry = render(
    source,
    {
      scope: old ? (old.scope ?? 'global') : options.library ? 'library' : 'global',
      repository: repo,
      path,
      commit,
      tree,
      hash: tree,
      installedAt: old?.installedAt ?? now,
      updatedAt: now,
    },
    prefs[name] ?? {},
  )
  if (!apply) {
    verify(data, name)
    console.log(`${name}  Source: ${repo}/${path}  Commit: ${commit}  Tree: ${tree}`)
    if (prefs[name]) console.log('The preview includes current overrides.')
    console.log('Install path:', location(name, entry))
    preview(work, location(name, entry), source)
  } else replace(context, { name, source, entry, action: update ? 'Updated' : 'Installed' })
  return entry
}

export async function update(context: Context, name: string, options: Revision): Promise<void> {
  const registry = registeredSkill(context.data, name).scope === 'library' ? registered() : undefined
  await stage(context, { name }, options)
  if (registry) reportUpdate(registry, name)
}

export async function updateAll(context: Context, apply?: string): Promise<void> {
  const { data, work } = context
  const targets = new Map<string, string>()
  if (apply === undefined) for (const name of Object.keys(data).sort()) targets.set(name, 'HEAD')
  else {
    for (const item of apply.split(',')) {
      const [name, commit, ...extra] = item.split('=')
      ensure(
        !extra.length && sha.test(commit),
        'Use the full command from the skillpeg update --all preview.',
      )
      registeredSkill(data, name)
      ensure(!targets.has(name), `Skill ${name} was specified more than once.`)
      targets.set(name, commit)
    }
  }
  const registry = [...targets.keys()].some((n) => data[n].scope === 'library') ? registered() : undefined
  const source = await fetchMany(
    work,
    [...targets].map(([name, ref]) => ({ repo: data[name].repository, ref })),
  )
  const updates: string[] = []
  let failed = 0
  for (const [name, ref] of targets) {
    try {
      const folder = mkdtempSync(join(work, 'item-'))
      const entry = await stage(
        { ...context, work: folder },
        { name },
        { apply: apply ? ref : undefined },
        source(data[name].repository, ref),
      )
      if (entry) {
        updates.push(name + '=' + entry.commit)
        if (apply) data[name] = entry
      }
    } catch (error) {
      failed++
      console.error(`Skipping ${name}: ${message(error)}`)
    }
    if (registry && data[name].scope === 'library') reportUpdate(registry, name)
  }
  const action = apply ? 'Updated' : 'Pending'
  console.log(
    `Total: ${targets.size}  ${action}: ${updates.length}  Up to date: ${targets.size - updates.length - failed}  Skipped: ${failed}`,
  )
  if (updates.length && !apply) {
    console.log('After reviewing the diff, run this command to apply only the listed versions.')
    console.log('skillpeg update --all --apply ' + updates.join(','))
  }
  if (failed) process.exitCode = 1
}
