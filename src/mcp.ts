import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { loadToml } from './lazy-toml.ts'
import { type Plan } from './plan.ts'
import { type Client, type Project, clients } from './projects.ts'
import {
  digest,
  ensure,
  files,
  isObject,
  legacyJSON,
  objectFile,
  pretty,
  read,
  registryText,
  validName,
  writeAtomic,
} from './store.ts'

const formats = {
  codex: { file: '.codex/config.toml', key: 'mcp_servers', field: 'url' },
  antigravity: { file: '.agents/mcp_config.json', key: 'mcpServers', field: 'serverUrl' },
}
type Document = Record<string, unknown>
type Table = { start: number; end: number; hash: string }
type Config = { doc: Document; servers: Document; tables: Map<string, Table> }
export type Servers = Record<string, { url: string }>
export type Operation = 'link' | 'unlink' | 'sync'

export function validateUrl(url: unknown): string {
  const error = 'Use public HTTPS or local HTTP without credentials, query parameters, or fragments.'
  ensure(typeof url === 'string' && /^https?:\/\/[^/]+/i.test(url) && !/[\s\x00-\x1f\\?#]/.test(url), error)
  const parsed = URL.parse(url)
  ensure(
    parsed &&
      parsed.hostname &&
      !url.split('/')[2].includes('@') &&
      parsed.port !== '0' &&
      (parsed.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)),
    error,
  )
  return url
}

export function definitions(): Servers {
  const data = objectFile(files.mcp)
  for (const [name, spec] of Object.entries(data)) {
    validName(name)
    ensure(
      isObject(spec) && Object.keys(spec).length === 1 && 'url' in spec,
      `MCP server ${name} supports only the url field.`,
    )
    validateUrl(spec.url)
  }
  return Object.assign(Object.create(null), data)
}

export function configure(name: string, url?: string, apply?: boolean): void {
  const items = definitions()
  validName(name)
  if (url !== undefined) {
    items[name] = { url: validateUrl(url) }
    console.log('Set MCP server', name, url)
  } else {
    ensure(items[name], `Undefined MCP server: ${name}`)
    delete items[name]
    console.log('Remove MCP definition', name)
  }
  console.log('Only local definitions change. Project settings stay unchanged.')
  if (apply) writeAtomic(files.mcp, registryText(items))
}

// Use syntax ranges for edits and semantic values for verification. A comment in a
// managed table changes its legacy fingerprint, so unlink leaves that table alone.
function parseClient(client: Client, raw: string | null): Config {
  const { key, file } = formats[client]
  const tables = new Map<string, Table>()
  let doc: unknown
  if (client === 'codex') {
    const text = raw ?? ''
    if (!text.trim()) {
      doc = {}
    } else {
      try {
        const { getStaticTOMLValue, parseTOML } = loadToml()
        const ast = parseTOML(text)
        doc = getStaticTOMLValue(ast)
        const sections = ast.body[0].body.filter((node) => node.type === 'TOMLTable')
        for (const [i, table] of sections.entries()) {
          const [section, name] = table.resolvedKey
          if (section !== key || table.resolvedKey.length !== 2 || typeof name !== 'string') continue
          const start = table.range[0]
          const end = sections[i + 1]?.range[0] ?? text.length
          const block = text.slice(start, end)
          const [header, ...lines] = block.split('\n')
          const comment = header.indexOf('#')
          const body = (comment < 0 ? '' : header.slice(comment)) + '\n' + lines.join('\n').trimEnd()
          tables.set(name, { start, end, hash: digest(body) })
        }
      } catch {
        throw new Error('Could not parse Codex TOML.')
      }
    }
  } else doc = objectFile(file, raw)
  ensure(isObject(doc), `${file} must be a mapping.`)
  const servers = Object.hasOwn(doc, key) ? doc[key] : {}
  ensure(isObject(servers), `${key} in ${client} must be a mapping.`)
  return { doc, servers, tables }
}

function fingerprint(config: Config, name: string, client: Client): string | undefined {
  if (client === 'antigravity') return digest(legacyJSON(config.servers[name]))
  const record = config.servers[name]
  // SkillPeg only creates a plain URL table. Nested settings must never be removed.
  if (isObject(record) && Object.keys(record).length === 1 && typeof record.url === 'string') {
    return config.tables.get(name)?.hash
  }
}

function matches(record: unknown, url: string, client: Client): boolean {
  if (!isObject(record) || 'command' in record || (client === 'codex' && 'serverUrl' in record)) return false
  const addresses = ['url', 'serverUrl'].filter((key) => key in record)
  return (
    addresses.length === 1 &&
    record[addresses[0]] === url &&
    !record.disabled &&
    (!('enabled' in record) || !!record.enabled)
  )
}

export function clientRecords(path: string, client: Client): Config | null {
  try {
    return parseClient(client, read(join(path, formats[client].file)))
  } catch {
    return null
  }
}

export function clientStatus(
  config: Config | null,
  client: Client,
  name: string,
  owner?: string,
  url?: string,
): string {
  if (!owner) return 'Unregistered'
  if (!config) return 'Invalid configuration'
  if (!Object.hasOwn(config.servers, name)) return 'Missing'
  if (owner !== 'external' && fingerprint(config, name, client) !== owner) return 'Modified'
  if (!url) return 'Missing definition'
  if (!matches(config.servers[name], url, client)) return 'URL or status mismatch'
  return owner === 'external' ? 'Preconfigured' : 'OK'
}

function patchToml(raw: string, config: Config, changes: Map<string, string | null>): string {
  const patches: { start: number; end: number; value: string }[] = []
  const append: string[] = []
  for (const [name, url] of changes) {
    const table = config.tables.get(name)
    const value = url === null ? '' : `[mcp_servers.${name}]\nurl = ${JSON.stringify(url)}\n`
    if (table) patches.push({ ...table, value })
    else append.push(value)
  }
  for (const { start, end, value } of patches.sort((a, b) => b.start - a.start)) {
    raw = raw.slice(0, start) + value + raw.slice(end)
  }
  if (append.length && raw && !raw.endsWith('\n')) raw += '\n'
  return raw + append.join('')
}

export function editClient(
  client: Client,
  raw: string | null,
  project: Project,
  names: string[],
  servers: Servers,
  operation: Operation,
): string | null {
  const { key, field } = formats[client]
  const config = parseClient(client, raw)
  const { doc, servers: records } = config
  const changes = new Map<string, string | null>()
  if (operation !== 'unlink' && !(key in doc)) {
    project.created ??= {}
    project.created[client] = raw === null ? 'file' : 'section'
    doc[key] = records
  }
  for (const name of names) {
    const owners = (project.skills[name].mcp ??= {})
    const owner = owners[client]
    const owned = owner && owner !== 'external'
    const record = Object.hasOwn(records, name) ? records[name] : undefined
    ensure(record === undefined || isObject(record), `Conflicting format for ${client} MCP server ${name}.`)
    const intact = owned && record && fingerprint(config, name, client) === owner
    if (operation === 'unlink') {
      if (intact) {
        console.log(`  ${client}: Remove managed MCP server ${name}`)
        delete records[name]
        changes.set(name, null)
      } else if (record) console.log(`  ${client}: Keep preconfigured or modified MCP server ${name}`)
      continue
    }
    const { url } = servers[name]
    ensure(
      !(operation === 'sync' && owner === 'external' && !record),
      `The preconfigured ${client} MCP server ${name} is missing. Refusing to take ownership.`,
    )
    if (record && !intact) {
      ensure(
        !owned && matches(record, url, client),
        `${client} MCP server ${name} changed or conflicts with the definition. Keeping it unchanged.`,
      )
      owners[client] = 'external'
      console.log(`  ${client}: Reuse existing MCP server ${name}`)
    } else if (!intact || record?.[field] !== url) {
      console.log(`  ${client}: ${intact ? 'Update' : 'Add'} MCP server ${name} → ${url}`)
      records[name] = { [field]: url }
      changes.set(name, url)
    } else console.log(`  ${client}: MCP server ${name} is in sync`)
  }
  if (!changes.size) return raw
  const toml = client === 'codex' ? patchToml(raw ?? '', config, changes) : ''
  if (!Object.keys(records).length && project.created?.[client]) {
    const created = project.created[client]
    delete project.created[client]
    delete doc[key]
    if (created === 'file' && !Object.keys(doc).length && !toml.trim()) return null
  }
  const output = client === 'codex' ? toml : pretty(doc)
  const check = parseClient(client, output)
  ensure(isDeepStrictEqual(check.doc, doc), `Cannot save the ${client} configuration without data loss.`)
  for (const [name, url] of changes) {
    if (url === null) continue
    const hash = fingerprint(check, name, client)
    ensure(hash, `Cannot verify the new ${client} record for ${name}.`)
    project.skills[name].mcp![client] = hash
  }
  return output
}

export function prune(project: Project): void {
  if (!project.created) return
  for (const client of clients) {
    if (!Object.values(project.skills).some((info) => info.mcp?.[client])) delete project.created[client]
  }
  if (!Object.keys(project.created).length) delete project.created
}

export function planMcp(
  plan: Plan,
  path: string,
  project: Project,
  names: string[],
  operation: Operation,
  servers: Servers,
): string[] {
  if (operation !== 'unlink') {
    for (const name of names)
      ensure(servers[name], `Undefined MCP server: ${name}. Add a URL with sp mcp set first.`)
  }
  const configs: string[] = []
  for (const client of clients) {
    const selected = names.filter((n) => operation === 'link' || project.skills[n].mcp?.[client])
    if (!selected.length) continue
    const file = join(path, formats[client].file)
    const raw = read(file)
    plan.change(file, raw, editClient(client, raw, project, selected, servers, operation))
    if (operation === 'unlink') {
      for (const name of selected) {
        const info = project.skills[name]
        delete info.mcp![client]
        if (!Object.keys(info.mcp!).length) delete info.mcp
      }
    }
    configs.push(file)
  }
  if (operation === 'unlink' && configs.length) prune(project)
  return configs
}
