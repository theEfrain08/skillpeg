import { cpSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { clearStatCacheMemory, loadStatCache, pruneCacheIfLarge, saveStatCache } from './cache.ts'
import { type Source, checkout, diff, fetchMany, fetchSource, remoteTree } from './git.ts'
import { Inspection, reportUpdate } from './inspection.ts'
import { withWork } from './lock.ts'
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
  root,
  scopes,
  sha,
  validName,
} from './store.ts'

export type Context = { data: Skills; prefs: Preferences; work: string }
type Revision = { apply?: string; ref?: string; library?: boolean; fullDiff?: boolean }
type Request = { name: string } | { repo: string; path: string }
type Replacement = {
  name: string
  source?: string
  entry?: Skill
  action: string
  changedPrefs?: Preferences
  verifiedSourceHash?: string
}

function registeredSkill(data: Skills, name: string): Skill {
  validName(name)
  ensure(data[name], `Skill ${name} is not registered.`)
  return data[name]
}

function preview(work: string, current: string, candidate: string, fullDiff?: boolean): void {
  if (!present(current)) {
    current = join(work, 'empty')
    mkdirSync(current, { recursive: true })
  }
  diff(work, current, candidate, fullDiff)
}

function moveToSameFs(source: string, commitWork: string): { path: string; copied: boolean } {
  if (source.startsWith(root + '/')) return { path: source, copied: false }
  const staged = join(commitWork, 'staged')
  try {
    renameSync(source, staged)
    return { path: staged, copied: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    cpSync(source, staged, { recursive: true, verbatimSymlinks: true })
    return { path: staged, copied: true }
  }
}

function invalidateStatPaths(...paths: (string | undefined)[]): void {
  const cache = loadStatCache()
  let changed = false
  for (const p of paths) {
    if (p && p in cache) {
      delete cache[p]
      changed = true
    }
  }
  if (changed) saveStatCache(cache)
  clearStatCacheMemory()
}

// Commit a single skill and its registry rows together under a narrow write lock.
// Later batch items can still succeed if this item was changed locally or a remote lookup failed.
export async function replace({ data, prefs }: Context, change: Replacement): Promise<void> {
  const { name, source, entry, action, changedPrefs, verifiedSourceHash } = change
  const destination = location(name, entry ?? data[name])
  const current = data[name] && location(name, data[name])
  if (entry) {
    validateSkill(name, entry)
    ensure(
      source &&
        (verifiedSourceHash === entry.hash || treeId(source) === entry.hash) &&
        skillName(source) === name,
      'The staged skill failed the integrity check.',
    )
  }

  await withWork((commitWork) => {
    const before = read(files.skills)
    const oldPrefs = read(files.overrides)
    verify(data, name)
    if (current !== destination) ensure(!present(destination), `Target already exists: ${destination}`)
    ensure(isDeepStrictEqual(preferences(), prefs), 'Overrides changed during this operation. Preview again.')
    mkdirSync(dirname(destination), { mode: 0o700, recursive: true })
    const previous = join(commitWork, 'previous')
    const updated = { ...data }
    if (entry) updated[name] = entry
    else delete updated[name]
    const plan = new Plan()
    if (changedPrefs && !isDeepStrictEqual(changedPrefs, prefs)) {
      plan.change(files.overrides, oldPrefs, registryText(changedPrefs), true)
    }
    plan.change(files.skills, before, registryText(updated), true)
    const readySource =
      entry && source && current !== source ? moveToSameFs(source, commitWork) : undefined
    const effectiveSource = readySource ? readySource.path : source
    transaction((undo) => {
      if (current && current !== effectiveSource) {
        renameSync(current, previous)
        undo.push(() => renameSync(previous, current))
      }
      if (entry && effectiveSource) {
        renameSync(effectiveSource, destination)
        undo.push(() => renameSync(destination, effectiveSource))
      }
      plan.apply()
    })
  })
  invalidateStatPaths(current, destination)
  pruneCacheIfLarge()
  console.log(action, name)
}

export async function override(
  context: Context,
  name: string,
  edits: Edits & { apply?: boolean; fullDiff?: boolean },
): Promise<void> {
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
      await withWork(() => {
        const before = read(files.overrides)
        ensure(isDeepStrictEqual(preferences(), prefs), 'Overrides changed. Preview again.')
        const plan = new Plan()
        plan.change(files.overrides, before, registryText(changed))
        plan.apply()
      })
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
  const entry = render(source, current, settings, current.hash)
  if (!edits.apply) return preview(work, folder, source, edits.fullDiff)
  await replace(context, {
    name,
    source,
    entry,
    changedPrefs: changed,
    action: 'Applied overrides to',
    verifiedSourceHash: entry.hash,
  })
}

export async function move(context: Context, name: string, scope: Scope, apply?: boolean): Promise<void> {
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
  if (apply) {
    await replace(context, {
      name,
      source,
      entry: { ...current, scope },
      action: 'Changed scope for',
      verifiedSourceHash: current.hash,
    })
  }
}

export async function remove(context: Context, name: string, apply?: boolean): Promise<void> {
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
  preResolvedTree?: string,
): Promise<Skill | undefined> {
  const { data, prefs, work } = context
  const { apply, fullDiff } = options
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
  const fetched =
    upstream ?? (await fetchSource(work, repo, apply ?? options.ref ?? 'HEAD', { paths: [path] }))
  const { commit } = fetched
  ensure(!apply || commit === apply, 'The fetched commit differs from the requested commit.')
  const tree = preResolvedTree ?? (await remoteTree(fetched, path, work))
  if (update && old!.tree === tree && old!.overrideHash === settingsHash(prefs[request.name])) {
    console.log(request.name, 'Up to date')
    return
  }
  const source = join(work, 'candidate')
  const localKnownDir = update ? location(request.name, old!) : undefined
  const name = await checkout(fetched, tree, source, work, localKnownDir)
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
    tree,
  )
  if (!apply) {
    verify(data, name)
    console.log(`${name}  Source: ${repo}/${path}  Commit: ${commit}  Tree: ${tree}`)
    if (prefs[name]) console.log('The preview includes current overrides.')
    console.log('Install path:', location(name, entry))
    preview(work, location(name, entry), source, fullDiff)
  } else {
    await replace(context, {
      name,
      source,
      entry,
      action: update ? 'Updated' : 'Installed',
      verifiedSourceHash: entry.hash,
    })
  }
  return entry
}

export async function update(context: Context, name: string, options: Revision): Promise<void> {
  const registry = registeredSkill(context.data, name).scope === 'library' ? registered() : undefined
  await stage(context, { name }, options)
  if (registry) reportUpdate(registry, name)
}

export async function updateAll(context: Context, apply?: string, fullDiff?: boolean): Promise<void> {
  const { data, work } = context
  const targets = new Map<string, string>()
  if (apply === undefined) for (const name of Object.keys(data).sort()) targets.set(name, 'HEAD')
  else {
    for (const item of apply.split(',')) {
      const [name, commit, ...extra] = item.split('=')
      ensure(
        !extra.length && sha.test(commit),
        'Use the full command from the sp update --all preview.',
      )
      registeredSkill(data, name)
      ensure(!targets.has(name), `Skill ${name} was specified more than once.`)
      targets.set(name, commit)
    }
  }
  const registry = [...targets.keys()].some((n) => data[n].scope === 'library') ? registered() : undefined
  const inspection = registry ? new Inspection(registry) : undefined
  const source = await fetchMany(
    work,
    [...targets].map(([name, ref]) => ({
      repo: data[name].repository,
      ref,
      paths: [data[name].path],
      knownCommit: ref === 'HEAD' ? data[name].commit : undefined,
    })),
  )

  // Resolve all upstream trees in parallel before staging/applying in deterministic name order.
  const entries = [...targets.entries()]
  const resolved = await Promise.all(
    entries.map(async ([name, ref]) => {
      try {
        const upstream = source(data[name].repository, ref)
        const tree = await remoteTree(upstream, data[name].path, work)
        return { ok: true as const, upstream, tree }
      } catch (error) {
        return { ok: false as const, error }
      }
    }),
  )

  // Pre-checkout changed skills into CAS concurrently so the ordered preview/apply loop runs instantaneously.
  await Promise.all(
    entries.map(async ([name], i) => {
      const item = resolved[i]
      if (!item.ok) return
      const old = data[name]
      if (old.tree === item.tree || status(name, old) !== 'Verified') return
      try {
        const folder = mkdtempSync(join(work, 'pre-'))
        await checkout(item.upstream, item.tree, join(folder, 'candidate'), work, location(name, old))
      } catch {
        // Any error is reported deterministically per skill in the ordered loop below.
      }
    }),
  )

  const updates: string[] = []
  let failed = 0
  for (let i = 0; i < entries.length; i++) {
    const [name, ref] = entries[i]
    try {
      const item = resolved[i]
      if (!item.ok) throw item.error
      const folder = mkdtempSync(join(work, 'item-'))
      const entry = await stage(
        { ...context, work: folder },
        { name },
        { apply: apply ? ref : undefined, fullDiff },
        item.upstream,
        item.tree,
      )
      if (entry) {
        updates.push(name + '=' + entry.commit)
        if (apply) data[name] = entry
      }
    } catch (error) {
      failed++
      console.error(`Skipping ${name}: ${message(error)}`)
    }
    if (registry && data[name].scope === 'library') reportUpdate(registry, name, inspection)
  }
  const action = apply ? 'Updated' : 'Pending'
  console.log(
    `Total: ${targets.size}  ${action}: ${updates.length}  Up to date: ${targets.size - updates.length - failed}  Skipped: ${failed}`,
  )
  if (updates.length && !apply) {
    console.log('After reviewing the diff, run this command to apply only the listed versions.')
    console.log('sp update --all --apply ' + updates.join(','))
  }
  if (failed) process.exitCode = 1
}
