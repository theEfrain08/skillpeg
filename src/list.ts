import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { loadStatCache, saveStatCache } from './cache.ts'
import { fetchMany, remoteTree } from './git.ts'
import { Inspection, projectRows } from './inspection.ts'
import { type Preferences, settingsHash, trigger } from './overrides.ts'
import { projectRoot, registered, users } from './projects.ts'
import { type Skills, inspectLocalSkill, labels } from './skills.ts'
import { type Scope, ensure, message, scopes } from './store.ts'

const ANSI = /\x1b\[[0-9;]*m/g
const ASCII_PRINTABLE = /^[\x20-\x7e]*$/
const EMOJI = /\p{Extended_Pictographic}/u
const COMBINING_ONLY = /^(?:\p{Mark}|\u200d|\ufe0e|\ufe0f)+$/u
let cachedSegmenter: Intl.Segmenter | undefined
const getSegmenter = () => (cachedSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' }))

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3040 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  )
}

export function stringWidth(text: string): number {
  const plain = text.includes('\x1b') ? text.replace(ANSI, '') : text
  if (!plain) return 0
  if (ASCII_PRINTABLE.test(plain)) return plain.length
  let total = 0
  for (const { segment } of getSegmenter().segment(plain)) {
    const cp = segment.codePointAt(0)!
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || COMBINING_ONLY.test(segment)) continue
    if ((EMOJI.test(segment) && !segment.includes('\ufe0e')) || isWideCodePoint(cp)) total += 2
    else total += 1
  }
  return total
}

type Item = {
  name: string
  label: string
  links?: string
  notes?: string
  source?: string
  warnings?: string[]
  update?: string
  target?: string
}

export function wrap(text: string, limit: number): string[] {
  if (stringWidth(text) <= limit) return text ? [text] : []
  const lines: string[] = []
  let line = ''
  const separator = [' · ', ' '].find((s) => text.includes(s))
  const parts = separator ? text.split(separator) : [...getSegmenter().segment(text)].map((s) => s.segment)
  for (const part of parts) {
    const candidate = line ? line + (separator ?? '') + part : part
    if (line && stringWidth(candidate) > limit) {
      lines.push(...wrap(line.trimEnd(), limit))
      line = part
    } else line = candidate
  }
  if (line && separator && stringWidth(line) > limit && line !== text) lines.push(...wrap(line, limit))
  else if (line) lines.push(line)
  return lines
}

class Listing {
  readonly columns = Math.max(12, Number(process.env.COLUMNS) || process.stdout.columns || 80)
  readonly color = process.stdout.isTTY && process.env.TERM !== 'dumb' && !process.env.NO_COLOR

  style(text: string, code: string): string {
    return this.color && code && text ? `\x1b[${code}m${text}\x1b[0m` : text
  }

  detail(text: string, code = '', indent = '    '): void {
    for (const line of wrap(text, this.columns - indent.length)) console.log(indent + this.style(line, code))
  }

  summary(total: number, failed: number, available: number | undefined, errors: number): void {
    if (!total) return
    const parts = [
      `${total} managed skill${total === 1 ? '' : 's'}`,
      failed ? `${failed} failed local checks` : errors ? 'Local checks passed' : 'All checks passed',
    ]
    if (available !== undefined) {
      parts.push(`${available} available`, `${total - available - errors} up to date`)
      if (errors) parts.push(`${errors} unverified`)
    }
    if (stringWidth(parts.join('  ·  ')) <= this.columns) {
      parts[1] = this.style(parts[1], failed ? '33' : '32')
      console.log(parts.join('  ·  '))
    } else for (const part of parts) this.detail(part, '', '')
  }

  group(title: string, items: Item[], path?: string): void {
    if (!items.length && !path) return
    console.log()
    this.detail(`${title}  ${items.length}`, '1;36', '')
    if (path) this.detail(path, '2', '  ')
    if (!items.length) return this.detail('No linked or project-owned skills', '2')
    const rows = items.map((item) => [
      item.name,
      item.label,
      item.links ?? '',
      item.notes ?? '',
      item.update ?? '',
    ])
    const sizes = rows[0].map((_, i) => Math.max(...rows.map((row) => stringWidth(row[i]))))
    const start = sizes.reduce((total, size) => total + (size ? size + 2 : 0), 0)
    const inline = start + 2 + Math.max(...items.map((item) => stringWidth(item.source ?? ''))) <= this.columns
    for (const [index, row] of rows.entries()) {
      const item = items[index]
      if (start > this.columns) {
        this.detail(item.name, '1', '  ')
        this.detail(row.slice(1).filter(Boolean).join(' · '))
      } else {
        const statusCode = item.update === 'Available' ? '1;32' : item.update === 'Unverified' ? '33' : '2'
        const colors = ['1', item.label === 'Manual' ? '33' : '', '', '36', statusCode]
        let line = '  '
        for (const [i, text] of row.entries()) {
          if (sizes[i]) line += this.style(text, colors[i]) + ' '.repeat(sizes[i] - stringWidth(text) + 2)
        }
        if (inline && item.source) line += this.style(item.source, '2')
        console.log(line.trimEnd())
      }
      if (!inline && item.source) this.detail(item.source, '2')
      if (item.target) this.detail('Target commit: ' + item.target, '32')
      for (const warning of item.warnings ?? []) this.detail('! ' + warning, '33')
    }
  }
}

export async function inventory(
  data: Skills,
  prefs: Preferences,
  work: string,
  check?: string[],
  project?: string,
): Promise<void> {
  const registry = registered()
  let names = check?.length ? check : Object.keys(data).sort()
  const missing = names.filter((n) => !data[n])
  ensure(!missing.length, 'Unregistered skills: ' + missing.sort().join(', '))
  if (project !== undefined) names = names.filter((n) => data[n].scope !== 'library')
  const needsInspection = names.some((n) => data[n].scope === 'library')
  const inspection = needsInspection ? new Inspection(registry) : undefined
  const source =
    check &&
    (await fetchMany(
      work,
      names.map((n) => ({
        repo: data[n].repository,
        ref: 'HEAD',
        paths: [data[n].path],
        knownCommit: data[n].commit,
      })),
    ))

  // Resolve upstream trees in parallel while computing local stat-cached statuses.
  const remoteResults = source
    ? await Promise.all(
        names.map(async (name) => {
          const skill = data[name]
          try {
            const upstream = source(skill.repository, 'HEAD')
            const tree = await remoteTree(upstream, skill.path, work)
            return { ok: true as const, commit: upstream.commit, tree }
          } catch (error) {
            return { ok: false as const, error: message(error).replace(/\s+/g, ' ') }
          }
        }),
      )
    : undefined

  const statCache = loadStatCache()
  let statDirty = false
  const sections: Record<Scope, Item[]> = { global: [], library: [] }
  let failed = 0,
    errors = 0,
    available = 0

  for (let idx = 0; idx < names.length; idx++) {
    const name = names[idx]
    const skill = data[name]
    const { local, policy, dirty } = inspectLocalSkill(name, skill, statCache, trigger)
    if (dirty) statDirty = true
    const warnings: string[] = []
    if (local !== 'Verified') {
      failed++
      warnings.push(local)
    }
    const item: Item = {
      name,
      label: local === 'Verified' ? policy : 'Unknown policy',
      warnings,
      source: `${skill.repository} @${skill.commit.slice(0, 12)}`,
    }
    if (settingsHash(prefs[name]) !== skill.overrideHash) warnings.push('Overrides pending')
    else if (skill.overrideHash) item.notes = 'Overrides'
    if (skill.scope === 'library') {
      const paths = users(registry, name)
      item.links = paths.length ? `Linked: ${paths.length}` : 'Unlinked'
      const issues = inspection!.issues(paths, name)
      if (issues.length) warnings.push(`Client sync issues: ${issues.length}`, ...issues)
    }
    if (remoteResults) {
      const res = remoteResults[idx]
      if (res.ok) {
        if (res.tree === skill.tree) item.update = 'Up to date'
        else {
          item.update = 'Available'
          item.target = res.commit
          available++
        }
      } else {
        item.update = 'Unverified'
        warnings.push(res.error)
        errors++
      }
    }
    sections[skill.scope ?? 'global'].push(item)
  }
  if (statDirty) saveStatCache(statCache)

  const view = new Listing()
  view.summary(names.length, failed, check ? available : undefined, errors)
  for (const scope of ['global', 'library'] as const) {
    if (project !== undefined && scope === 'library') continue
    const base = scopes[scope]
    if (!check && existsSync(base)) {
      for (const name of readdirSync(base).sort()) {
        if (data[name] && (data[name].scope ?? 'global') === scope) continue
        if (statSync(join(base, name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) {
          sections[scope].push({
            name,
            label: scope === 'global' && name === 'skillpeg' ? 'Manager' : 'Unmanaged',
          })
        }
      }
    }
    view.group(labels[scope], sections[scope])
  }
  if (project !== undefined) {
    const path = projectRoot(project)
    view.group(
      'Project',
      projectRows(path, registry).map(([name, label, source]) => ({ name, label, source })),
      path,
    )
  } else if (!sections.global.length && !sections.library.length)
    console.log(check ? 'No managed skills.' : 'No skills installed.')
  if (failed || errors) process.exitCode = 1
}
