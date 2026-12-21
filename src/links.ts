import { basename, join } from 'node:path'
import { type Skills, verify } from './skills.ts'
import { checked, ensure, expand, files, present, read, scopes, validName } from './store.ts'
import { relativeManifest } from './manifest.ts'
import { definitions, planMcp, prune } from './mcp.ts'
import { Plan } from './plan.ts'
import {
  type Project,
  checkTracking,
  finish,
  isDirectory,
  linkState,
  projectRoot,
  registered,
  skillLink,
  target,
} from './projects.ts'
import { planLibrary } from './workspaces.ts'

export type ProjectOptions = { project?: string; apply?: boolean; mcp?: boolean; forget?: boolean }

function planLinks(
  plan: Plan,
  path: string,
  project: Project,
  names: string[],
  linking: boolean,
  data: Skills,
): void {
  const records = project.skills
  const selected = new Set(names)
  for (const name of [...new Set([...names, ...Object.keys(records)])].sort()) {
    const state = linkState(path, name)
    if (!linking && !selected.has(name)) {
      if (state !== 'OK')
        console.log('  Remaining link', name, state, 'Check the project and rerun skillpeg link.')
      continue
    }
    const link = checked(skillLink(path, name))
    const dest = join(scopes.library, name)
    const missing = state === 'Missing link'
    ensure(
      missing || (records[name] && ['OK', 'Missing source directory'].includes(state)),
      `Keeping conflicting file, unregistered link, or mismatched target: ${link}`,
    )
    if (linking) {
      ensure(
        data[name]?.scope === 'library',
        `${name} is not registered as an on-demand skill. Use skillpeg install --library or skillpeg scope ${name} library first.`,
      )
      if (selected.has(name) || missing) verify(data, name)
      if (missing) {
        plan.link(link, dest)
        console.log('  Link', link, '→', dest)
      } else {
        ensure(state === 'OK', `${name}: ${state}`)
        console.log('  Already linked', name)
      }
      records[name] ??= {}
    } else if (missing) console.log('  Link already missing. Clear record for', name)
    else {
      plan.unlink(link)
      ensure(target(link) === dest, `Link target changed: ${link}`)
      console.log('  Unlink', link)
    }
  }
}

export function changeLinks(
  operation: 'link' | 'unlink',
  input: string[],
  options: ProjectOptions,
  data: Skills,
): void {
  const linking = operation === 'link'
  const names = [...new Set(input.map(validName))]
  const before = read(files.projects)
  const registry = registered(before)
  let path: string
  if (options.forget) {
    ensure(options.project, 'Specify --project to forget a stale record.')
    path = expand(options.project)
    ensure(!present(path), 'The project still exists. Use skillpeg unlink to remove the link.')
  } else path = projectRoot(options.project ?? '.')
  console.log('Project', path)
  const entry = (registry.projects[path] ??= { skills: Object.create(null) })
  const plan = new Plan()
  if (!linking) {
    for (const name of names)
      ensure(entry.skills[name], `${name} is not registered for this project. Keeping project files.`)
  }
  let configs: string[] = []
  if (!options.forget) {
    planLinks(plan, path, entry, names, linking, data)
    if (!linking || options.mcp)
      configs = planMcp(plan, path, entry, names, operation, linking ? definitions() : {})
  }
  if (!linking) for (const name of names) delete entry.skills[name]
  if (options.forget) {
    console.log('  Forget stale records only:', names.join(', '))
    prune(entry)
    const manifest = entry.antigravityManifest
    if (manifest) manifest.added = manifest.added.filter((n) => entry.skills[n])
    if (registry.workspaces.size)
      console.log('  Keep the managed workspace ID. Use skillpeg links to check remaining references.')
  } else {
    planLibrary(plan, path, registry, linking)
    const file = join(path, relativeManifest)
    const touched = [...new Set([...names, ...plan.links.map((l) => basename(l.path))])]
    checkTracking(path, touched, configs, plan.files.has(file) ? [file] : [])
  }
  if (!Object.keys(entry.skills).length) delete registry.projects[path]
  finish(plan, before, registry, options.apply)
}

function checkMcpSkill(path: string, name: string, data: Skills): void {
  ensure(data[name]?.scope === 'library', `${name} is not registered as an on-demand skill.`)
  const state = linkState(path, name)
  ensure(state === 'OK', `${name}: ${state}. Check the project link first.`)
}

export function changeMcp(
  operation: 'link' | 'unlink',
  input: string[],
  options: ProjectOptions,
  data: Skills,
): void {
  const path = projectRoot(options.project ?? '.')
  console.log('Project', path)
  const names = [...new Set(input.map(validName))]
  const before = read(files.projects)
  const registry = registered(before)
  const entry = registry.projects[path]
  const linking = operation === 'link'
  for (const name of names) {
    ensure(entry?.skills[name], `Skill ${name} is not linked to this project.`)
    if (linking) {
      checkMcpSkill(path, name, data)
      verify(data, name)
    } else if (!entry.skills[name].mcp) {
      console.log('  No project MCP record for', name)
      continue
    }
    console.log(`  ${linking ? 'Enable' : 'Disable'} project MCP server ${name} and keep the skill`)
  }
  const plan = new Plan()
  const configs = planMcp(plan, path, entry, names, operation, linking ? definitions() : {})
  checkTracking(path, [], configs)
  finish(plan, before, registry, options.apply)
}

export function syncMcp(input: string[], options: ProjectOptions, data: Skills): void {
  const requested = new Set(input.map(validName))
  const only = options.project && projectRoot(options.project)
  const before = read(files.projects)
  const registry = registered(before)
  const servers = definitions()
  const plan = new Plan()
  const verified = new Set<string>()
  for (const path of Object.keys(registry.projects).sort()) {
    if (only && path !== only) continue
    const entry = registry.projects[path]
    const names = Object.keys(entry.skills)
      .filter((n) => entry.skills[n].mcp && (!requested.size || requested.has(n)))
      .sort()
    if (!names.length) continue
    console.log('Project', path)
    ensure(isDirectory(path) && projectRoot(path) === path, `Invalid or changed project path: ${path}`)
    for (const name of names) {
      checkMcpSkill(path, name, data)
      if (!verified.has(name)) {
        verify(data, name)
        verified.add(name)
      }
    }
    const configs = planMcp(plan, path, entry, names, 'sync', servers)
    checkTracking(path, [], configs)
  }
  const missing = [...requested].filter((n) => !verified.has(n)).sort()
  if (missing.length) console.log('No enabled MCP servers found for', missing.join(', '))
  finish(plan, before, registry, options.apply)
}
