import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { manifest, relativeManifest, syncManifest } from './manifest.ts'
import { type Plan } from './plan.ts'
import { type Registry, target } from './projects.ts'
import {
  canonical,
  checked,
  ensure,
  home,
  isObject,
  message,
  objectFile,
  present,
  read,
  scopes,
} from './store.ts'

// Match the existing desktop URI format, including percent-encoded path components.
const uri =
  'file://' +
  scopes.library
    .split('/')
    .map((s) =>
      encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()),
    )
    .join('/')
const resource = { folderUri: uri }
const noProject = 'No matching project'
type Workspace = {
  id: string
  label: string
  file: string
  raw: string
  data: Record<string, unknown>
  resources: unknown[]
  roots: Set<string>
  libraries: unknown[]
}
type Catalog = { workspaces: Workspace[]; error?: string }

function folder(item: unknown): string | undefined {
  ensure(isObject(item), 'Invalid project resource')
  const group = 'gitFolder' in item ? item.gitFolder : item
  ensure(isObject(group), 'Invalid Git folder')
  const address = group.folderUri
  if (address === undefined || address === null) return
  ensure(typeof address === 'string', 'Invalid folder URI')
  if (!/^file:/i.test(address)) return
  const match = address.match(/^file:(?:\/\/([^/]*))?(.*)$/i)
  ensure(match, 'Invalid local folder URI')
  if (match[1] && match[1] !== 'localhost') return
  ensure(match[2].startsWith('/') && !/[?#]/.test(match[2]), 'Invalid local folder URI')
  return canonical(decodeURIComponent(match[2]))
}

export function discover(): Catalog {
  const directory = join(home, '.gemini/config/projects')
  const workspaces: Workspace[] = []
  try {
    if (!present(directory)) return { workspaces }
    ensure(canonical(checked(directory)) === directory, 'Project configuration directory contains a symlink')
    for (const name of readdirSync(directory).sort()) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      const file = join(directory, name)
      const raw = read(file)
      ensure(raw !== null, `${name} changed`)
      const data = objectFile(file, raw)
      ensure(data.id === id, `Invalid ID in ${name}`)
      const group = 'projectResources' in data ? data.projectResources : {}
      ensure(isObject(group), `Invalid resources in ${name}`)
      const resources = 'resources' in group ? group.resources : []
      ensure(Array.isArray(resources), `Invalid resource list in ${name}`)
      const roots = new Set<string>()
      const libraries: unknown[] = []
      for (const item of resources) {
        const path = folder(item)
        if (path === scopes.library) libraries.push(item)
        else if (path) roots.add(path)
      }
      workspaces.push({
        id,
        label: `${data.name ?? id} (${id})`,
        file,
        raw,
        data,
        resources,
        roots,
        libraries,
      })
    }
    return { workspaces }
  } catch (error) {
    return { workspaces: [], error: `Cannot verify project settings (${message(error)})` }
  }
}

export function match(catalog: Catalog, path: string): { workspace?: Workspace; error?: string } {
  if (catalog.error) return { error: catalog.error }
  const matches = catalog.workspaces.filter((w) => w.roots.has(path))
  if (!matches.length) return { error: noProject }
  if (matches.length > 1)
    return { error: 'Multiple matching projects: ' + matches.map((w) => w.label).join(', ') }
  const workspace = matches[0]
  if (workspace.libraries.length > 1) return { error: `Duplicate library folders in ${workspace.label}` }
  return { workspace }
}

export function workspaceStatus(workspace: Workspace, owners: Set<string>): string {
  if (!workspace.libraries.length) return 'Library not added'
  return isDeepStrictEqual(workspace.libraries, [resource]) && owners.has(workspace.id)
    ? 'Library added (managed)'
    : 'Library added (preconfigured)'
}

export function pending(catalog: Catalog, registry: Registry): void {
  const ids = new Set(registry.workspaces)
  for (const workspace of catalog.workspaces) {
    if ([...workspace.roots].some((p) => Object.keys(registry.projects[p]?.skills ?? {}).length))
      ids.delete(workspace.id)
  }
  for (const id of [...ids].sort()) {
    console.log(
      'Antigravity: Verify managed folder',
      id,
      catalog.error ?? 'Check for manual references or leftover folders.',
    )
  }
}

function dependency(plan: Plan, workspace: Workspace, registry: Registry): string | undefined {
  const removed = new Set(plan.links.filter((l) => l.identity).map((l) => l.path))
  for (const path of [...workspace.roots].sort()) {
    if (Object.keys(registry.projects[path]?.skills ?? {}).length) return `Links remain in ${path}`
    try {
      const file = join(path, relativeManifest)
      const change = plan.files.get(file)
      if (manifest(path, change ? change.after : read(file)).library)
        return `Manual manifest remains at ${file}`
      const directory = checked(join(path, '.agents/skills'))
      const info = present(directory)
      if (!info) continue
      ensure(info.isDirectory(), `Cannot verify ${directory}`)
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        const link = join(directory, item.name)
        if (!item.isSymbolicLink() || removed.has(link)) continue
        const dest = target(link)
        if (dest === scopes.library || dest.startsWith(scopes.library + '/'))
          return `Manual symlink remains at ${link}`
      }
    } catch (error) {
      return `Cannot verify ${path} (${message(error)})`
    }
  }
}

function save(plan: Plan, workspace: Workspace, add: boolean): void {
  const { file, raw, data, resources, libraries } = workspace
  if (add) resources.push(resource)
  else resources.splice(resources.indexOf(libraries[0]), 1)
  plan.change(file, raw, JSON.stringify(data, null, 2) + (raw.endsWith('\n') ? '\n' : ''))
}

export function planLibrary(plan: Plan, path: string, registry: Registry, linking: boolean): void {
  const entry = registry.projects[path]
  const owners = registry.workspaces
  const { workspace, error } = match(discover(), path)
  if (entry.antigravityManifest || workspace) syncManifest(plan, path, entry)
  const active = Object.keys(entry.skills).length > 0
  if (!workspace) {
    if (active && error === noProject) {
      console.log(
        `  Antigravity: ${error}. Client sync is incomplete. Create a project in the Antigravity app, add the folder ${path}, then rerun skillpeg link.`,
      )
    } else if (active || owners.size) {
      console.log(`  Antigravity: ${error}. Keeping desktop settings and folder records pending review.`)
    }
    return
  }
  console.log('  Antigravity', workspace.label)
  if (active) {
    if (workspace.libraries.length) console.log('  Keep existing library folder', scopes.library)
    else if (linking) {
      console.log('  Add workspace folder', scopes.library)
      save(plan, workspace, true)
      owners.add(workspace.id)
    } else console.log('  Antigravity: Library not added. Rerun skillpeg link for the remaining links.')
    return
  }
  if (!owners.has(workspace.id)) return
  if (workspace.libraries.length) {
    if (!isDeepStrictEqual(workspace.libraries, [resource])) {
      console.log('  Library entry changed. Keep the client settings and stop managing this folder.')
    } else {
      const reason = dependency(plan, workspace, registry)
      if (reason) {
        console.log('  Keep library folder. ' + reason)
        return
      }
      console.log('  Remove managed workspace folder', scopes.library, '(keep files on disk)')
      save(plan, workspace, false)
    }
  }
  owners.delete(workspace.id)
}
