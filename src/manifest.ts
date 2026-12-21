import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type Plan } from './plan.ts'
import { type Project } from './projects.ts'
import {
  canonical,
  ensure,
  expand,
  home,
  isObject,
  objectFile,
  pretty,
  read,
  scopes,
  strings,
} from './store.ts'

export const relativeManifest = '.agents/skills.json'
const source = scopes.library.startsWith(home + '/')
  ? '~' + scopes.library.slice(home.length)
  : scopes.library
type LibraryRow = { path: string; include_only: string[]; exclude?: string[] }
type Manifest = { entries?: unknown[]; exclude?: string[] }

export function manifest(path: string, raw: string | null): { data: Manifest; library?: LibraryRow } {
  const data = objectFile(join(path, relativeManifest), raw)
  const error = `Check the format of ${join(path, relativeManifest)}`
  ensure(!('exclude' in data) || strings(data.exclude), error)
  const rows = 'entries' in data ? data.entries : []
  ensure(Array.isArray(rows), error)
  let library: LibraryRow | undefined
  for (const row of rows) {
    ensure(isObject(row) && typeof row.path === 'string' && row.path, error)
    const location = row.path.startsWith('~/') ? expand(row.path) : resolve(path, row.path)
    if (canonical(location) !== scopes.library) continue
    ensure(!library, `Multiple library entries in ${relativeManifest}. Review them first.`)
    ensure(
      strings(row.include_only) && row.include_only.length && (!('exclude' in row) || strings(row.exclude)),
      `The library entry in ${relativeManifest} needs an explicit, valid include_only list. Keeping the original settings.`,
    )
    library = row as LibraryRow
  }
  return { data, library }
}

export function inspectManifest(path: string) {
  const states = new Map<string, string>()
  try {
    const { data, library } = manifest(path, read(join(path, relativeManifest)))
    if (!library) return { states, missing: 'Missing manifest' }
    for (const name of library.include_only) states.set(name, 'Explicitly listed')
    for (const name of [...(data.exclude ?? []), ...(library.exclude ?? [])])
      states.set(name, 'Excluded by manifest')
    return { states, missing: 'Missing from manifest' }
  } catch {
    return { states, missing: 'Invalid manifest' }
  }
}

export function syncManifest(plan: Plan, path: string, entry: Project): void {
  const file = join(path, relativeManifest)
  const raw = read(file)
  const parsed = manifest(path, raw)
  const { data } = parsed
  let row = parsed.library
  const wanted = new Set(Object.keys(entry.skills))
  let state = entry.antigravityManifest
  if (!row) {
    if (!wanted.size) return
    state = { created: raw === null ? 'file' : data.entries ? 'entry' : 'entries', added: [] }
    row = { path: source, include_only: [] }
    data.entries ??= []
    data.entries.push(row)
  }
  state ??= { created: 'existing', added: [] }
  const excluded = [...(data.exclude ?? []), ...(row.exclude ?? [])].filter((n) => wanted.has(n))
  ensure(
    !excluded.length,
    `${file} excludes linked skills ${excluded.join(', ')}. Keeping the original settings.`,
  )
  const current = row.include_only
  const owned = new Set(state.added)
  const manual = current.filter((n) => !owned.has(n))
  const remaining = [...new Set(manual)].filter((n) => !wanted.has(n)).sort()
  if (remaining.length) {
    console.log(
      '  Antigravity: Keeping manual manifest entries. These skills may still load:',
      remaining.join(', '),
    )
  }
  const added = [...wanted].filter((n) => !manual.includes(n)).sort()
  if (wanted.size) entry.antigravityManifest = { created: state.created, added }
  const next = [...manual, ...added]
  if (isDeepStrictEqual(new Set(current), new Set(next))) return
  if (next.length) {
    row.include_only = next
    console.log('  Antigravity include_only', next.join(', '))
  } else {
    ensure(
      state.created !== 'existing' && isDeepStrictEqual(row, { path: source, include_only: current }),
      `Library entry in ${file} was modified. Keeping the original settings.`,
    )
    console.log('  Remove managed Antigravity library entry from the manifest')
    data.entries = data.entries!.filter((r) => r !== row)
    if (!data.entries.length && ['file', 'entries'].includes(state.created)) delete data.entries
  }
  plan.change(file, raw, Object.keys(data).length || state.created !== 'file' ? pretty(data) : null)
}
