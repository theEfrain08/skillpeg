import { readdirSync, readlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { inspectManifest } from './manifest.ts'
import { type Servers, clientRecords, clientStatus, definitions } from './mcp.ts'
import {
  type Client,
  type LinkRecord,
  type Registry,
  clients,
  isDirectory,
  linkState,
  projectRoot,
  registered,
  users,
} from './projects.ts'
import { type Skills } from './skills.ts'
import { checked, ensure, present } from './store.ts'
import { discover, match, pending, workspaceStatus } from './workspaces.ts'

type View = ReturnType<typeof inspectManifest> & { label: string; ready: boolean }
type Row = [name: string, label: string, detail?: string]

export class Inspection {
  readonly catalog = discover()
  private registry: Registry
  private cache = new Map<string, View>()
  private clients = new Map<string, ReturnType<typeof clientRecords>>()

  constructor(registry: Registry) {
    this.registry = registry
  }

  inspect(path: string): View {
    const cached = this.cache.get(path)
    if (cached) return cached
    const { workspace, error } = match(this.catalog, path)
    const label = workspace ? workspaceStatus(workspace, this.registry.workspaces) : error!
    const view = { ...inspectManifest(path), label, ready: !!workspace?.libraries.length }
    this.cache.set(path, view)
    return view
  }

  state(path: string, name: string) {
    const link = linkState(path, name)
    if (link === 'Invalid project path') return { detail: link, ok: false }
    const { label, ready, states, missing } = this.inspect(path)
    const listed = states.get(name) ?? missing
    return {
      detail: `${link} · Antigravity ${label} · ${listed}`,
      ok: link === 'OK' && ready && listed === 'Explicitly listed',
    }
  }

  issues(paths: string[], name: string): string[] {
    const issues: string[] = []
    for (const path of paths) {
      const { detail, ok } = this.state(path, name)
      if (!ok) issues.push(path + ' ' + detail)
    }
    return issues
  }

  client(path: string, client: Client, name: string, info: LinkRecord, servers: Servers): string {
    const key = path + '\0' + client
    if (!this.clients.has(key)) this.clients.set(key, clientRecords(path, client))
    return clientStatus(this.clients.get(key)!, client, name, info.mcp?.[client], servers[name]?.url)
  }

  describe(path: string, name: string, info: LinkRecord, servers: Servers): string {
    const { detail } = this.state(path, name)
    if (detail === 'Invalid project path') return detail
    const parts = [detail]
    for (const client of Object.keys(info.mcp ?? {}) as Client[]) {
      parts.push(`${client} MCP ${this.client(path, client, name, info, servers)}`)
    }
    return parts.join(' · ')
  }
}

export function reportUpdate(registry: Registry, name: string, inspection?: Inspection): void {
  const paths = users(registry, name)
  if (!paths.length) return
  const issues = (inspection ?? new Inspection(registry)).issues(paths, name)
  console.log(`${name}  Linked projects: ${paths.length}  Client sync issues: ${issues.length}`)
  for (const issue of issues) console.log(' ', issue, 'Check the project and rerun sp link.')
}

export function showMcp(): void {
  const servers = definitions()
  const registry = registered()
  const view = new Inspection(registry)
  const groups = new Map<string, { path: string; detail: string; enabled: boolean }[]>()
  for (const name of Object.keys(servers)) groups.set(name, [])
  for (const path of Object.keys(registry.projects).sort()) {
    for (const [name, info] of Object.entries(registry.projects[path].skills)) {
      if (!info.mcp || !Object.keys(info.mcp).length) continue
      if (!groups.has(name)) groups.set(name, [])
      const rows = groups.get(name)!
      if (!isDirectory(path)) {
        rows.push({ path, detail: 'Invalid project path', enabled: false })
        continue
      }
      const states = clients.map((c) => view.client(path, c, name, info, servers))
      rows.push({
        path,
        detail: `Codex ${states[0]} · Antigravity ${states[1]}`,
        enabled: states.some((s) => s === 'OK' || s === 'Preconfigured'),
      })
    }
  }
  if (!groups.size) console.log('No MCP servers defined.')
  for (const name of [...groups.keys()].sort()) {
    const rows = groups.get(name)!
    const count = rows.filter((r) => r.enabled).length
    let summary = `Enabled projects: ${count}`
    if (count < rows.length) summary += ` · Projects needing review: ${rows.length - count}`
    console.log([name, servers[name]?.url ?? 'Missing definition', summary].join('\t'))
    for (const row of rows) console.log(`  ${row.path}\n    ${row.detail}`)
  }
}

export function projectRows(path: string, registry: Registry, only?: string): Row[] {
  const servers = definitions()
  const view = new Inspection(registry)
  const known = registry.projects[path]?.skills ?? Object.create(null)
  const rows: Row[] = []
  for (const name of Object.keys(known).sort()) {
    if (!only || name === only) rows.push([name, 'Linked', view.describe(path, name, known[name], servers)])
  }
  const folder = checked(join(path, '.agents/skills'))
  if (isDirectory(folder)) {
    for (const name of readdirSync(folder).sort()) {
      if (known[name] || (only && only !== name)) continue
      const file = checked(join(folder, name))
      if (present(file)?.isSymbolicLink()) rows.push([name, 'Unregistered link', readlinkSync(file)])
      else if (statSync(join(file, 'SKILL.md'), { throwIfNoEntry: false })?.isFile())
        rows.push([name, 'Project-owned'])
    }
  }
  const { states } = view.inspect(path)
  for (const name of [...states.keys()].sort()) {
    if (!known[name] && (!only || name === only) && states.get(name) === 'Explicitly listed') {
      rows.push([name, 'Unregistered manual Antigravity manifest entry. This skill may still load.'])
    }
  }
  return rows
}

export function showLinks(data: Skills, only?: string, project?: string): void {
  const registry = registered()
  if (project !== undefined) {
    const path = projectRoot(project)
    console.log('Project', path)
    for (const row of projectRows(path, registry, only)) console.log(row.join('\t'))
    return
  }
  const servers = definitions()
  const view = new Inspection(registry)
  pending(view.catalog, registry)
  const names = new Set(Object.keys(data).filter((n) => data[n].scope === 'library'))
  for (const entry of Object.values(registry.projects))
    for (const name of Object.keys(entry.skills)) names.add(name)
  if (only) ensure(names.has(only), `No record for on-demand skill ${only}.`)
  if (!names.size) console.log('No on-demand skills or project links.')
  for (const name of only ? [only] : [...names].sort()) {
    const paths = users(registry, name)
    console.log(
      name + '\t' + (paths.length ? `${paths.length} project${paths.length === 1 ? '' : 's'}` : 'Unlinked'),
    )
    for (const path of paths)
      console.log(' ', path, view.describe(path, name, registry.projects[path].skills[name], servers))
  }
}
