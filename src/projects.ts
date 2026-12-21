import { readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { projectGit } from './git.ts'
import { type Plan } from './plan.ts'
import { type Skill, location } from './skills.ts'
import {
  canonical,
  checked,
  digestPattern,
  ensure,
  expand,
  files,
  home,
  isObject,
  objectFile,
  present,
  read,
  registryText,
  root,
  scopes,
  strings,
  validName,
} from './store.ts'

export const clients = ['codex', 'antigravity'] as const
export type Client = (typeof clients)[number]
export type LinkRecord = { mcp?: Partial<Record<Client, string>> }
export type Project = {
  skills: Record<string, LinkRecord>
  created?: Partial<Record<Client, 'file' | 'section'>>
  antigravityManifest?: { created: 'file' | 'entries' | 'entry' | 'existing'; added: string[] }
}
export type Registry = { projects: Record<string, Project>; workspaces: Set<string> }
export const skillLink = (path: string, name: string) => join(path, '.agents/skills', name)
export const isDirectory = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory()

export function registered(raw = read(files.projects)): Registry {
  const data = objectFile(files.projects, raw)
  const invalid = 'Invalid registry format in projects.json.'
  const identities = 'antigravityWorkspaces' in data ? data.antigravityWorkspaces : []
  ensure(strings(identities), invalid)
  const workspaces = new Set(identities)
  delete data.antigravityWorkspaces
  for (const [path, entry] of Object.entries(data)) {
    ensure(
      isAbsolute(path) && !path.split('/').includes('..') && isObject(entry) && isObject(entry.skills),
      invalid,
    )
    const skills = entry.skills
    if ('antigravityManifest' in entry) {
      const state = entry.antigravityManifest
      ensure(
        isObject(state) &&
          typeof state.created === 'string' &&
          ['file', 'entries', 'entry', 'existing'].includes(state.created) &&
          strings(state.added) &&
          state.added.every((n) => Object.hasOwn(skills, n)),
        'Invalid Antigravity manifest record in projects.json.',
      )
    }
    // Older clients kept workspace ownership on each root. Migrate it only on a later write.
    if ('antigravityLibrary' in entry) {
      ensure(typeof entry.antigravityLibrary === 'string' && entry.antigravityLibrary, invalid)
      workspaces.add(entry.antigravityLibrary)
      delete entry.antigravityLibrary
    }
    if ('created' in entry) {
      ensure(
        isObject(entry.created) &&
          Object.entries(entry.created).every(
            ([key, value]) => clients.some((c) => c === key) && (value === 'file' || value === 'section'),
          ),
        invalid,
      )
    }
    for (const [name, info] of Object.entries(skills)) {
      validName(name)
      ensure(isObject(info), invalid)
      if ('mcp' in info) {
        ensure(
          isObject(info.mcp) &&
            Object.entries(info.mcp).every(
              ([key, value]) =>
                clients.some((c) => c === key) &&
                typeof value === 'string' &&
                (value === 'external' || digestPattern.test(value)),
            ),
          invalid,
        )
      }
    }
    entry.skills = Object.assign(Object.create(null), skills)
  }
  return { projects: data as Record<string, Project>, workspaces }
}

export function finish(plan: Plan, before: string | null, registry: Registry, apply?: boolean): void {
  if (!isDeepStrictEqual(registry, registered(before))) {
    const after = registryText({
      ...registry.projects,
      ...(registry.workspaces.size ? { antigravityWorkspaces: [...registry.workspaces].sort() } : {}),
    })
    ensure(
      isDeepStrictEqual(registered(after), registry),
      'Cannot save the project registry without data loss.',
    )
    plan.change(files.projects, before, after)
  }
  if (!plan.files.size && !plan.links.length) console.log('No changes needed.')
  else if (apply) {
    plan.apply()
    console.log('Project changes applied.')
  } else console.log('Preview only. Use --apply to save changes.')
}

export function users(registry: Registry, name: string): string[] {
  return Object.keys(registry.projects)
    .filter((p) => Object.hasOwn(registry.projects[p].skills, name))
    .sort()
}

export function guardMove(name: string, skill: Skill): void {
  const paths = users(registered(), name)
  for (const client of ['.gemini/config/skills', '.claude/skills', '.codex/skills', '.cursor/skills']) {
    const folder = join(home, client)
    if (!isDirectory(folder)) continue
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, file.name)
      if (file.isSymbolicLink() && target(path) === location(name, skill)) paths.push(path)
    }
  }
  ensure(!paths.length, 'Unlink these paths first: ' + paths.join(', '))
}

export function projectRoot(path: string): string {
  let directory = realpathSync(expand(path))
  ensure(isDirectory(directory), 'The project path must be a directory.')
  for (let p = directory; ; p = dirname(p)) {
    if (present(join(p, '.git'))) {
      directory = realpathSync(projectGit(directory, 'rev-parse', '--show-toplevel'))
      break
    }
    if (p === dirname(p)) break
  }
  ensure(
    ![home, root, '/'].includes(directory) && !directory.startsWith(root + '/'),
    `The home directory, filesystem root, and manager directories cannot be used as projects: ${directory}`,
  )
  return directory
}

export function target(path: string): string {
  return canonical(resolve(dirname(path), readlinkSync(path)))
}

export function linkState(path: string, name: string): string {
  if (!isDirectory(path)) return 'Invalid project path'
  try {
    const link = checked(skillLink(path, name))
    const info = present(link)
    if (!info?.isSymbolicLink()) return info ? 'Name conflict' : 'Missing link'
    if (target(link) !== join(scopes.library, name)) return 'Target mismatch'
    return statSync(join(link, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()
      ? 'OK'
      : 'Missing source directory'
  } catch {
    return 'Invalid path'
  }
}

export function checkTracking(
  path: string,
  names: string[],
  configs: string[],
  protectedFiles: string[] = [],
): void {
  if (!present(join(path, '.git')) || (!names.length && !configs.length && !protectedFiles.length)) return
  const tracked = projectGit(path, 'ls-files', '-z', '--', '.agents', '.codex').split('\0')
  for (const file of [...names.map((n) => skillLink(path, n)), ...protectedFiles]) {
    const rel = relative(path, file)
    ensure(
      !tracked.some((t) => t === rel || t.startsWith(rel + '/')),
      `Git tracks this project path. Refusing to modify ${file}`,
    )
  }
  for (const file of configs) {
    if (tracked.includes(relative(path, file)))
      console.log('  Warning: Git tracks this MCP configuration:', file)
  }
}
