import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import width from 'string-width'
import { fetchMany, remoteTree } from './git.ts'
import { Inspection, projectRows } from './inspection.ts'
import { type Preferences, settingsHash, trigger } from './overrides.ts'
import { projectRoot, registered, users } from './projects.ts'
import { type Skills, labels, location, status } from './skills.ts'
import { type Scope, ensure, message, scopes } from './store.ts'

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
  if (width(text) <= limit) return text ? [text] : []
  const lines: string[] = []
  let line = ''
  const separator = [' · ', ' '].find((s) => text.includes(s))
  const parts = separator ? text.split(separator) : [...text]
  for (const part of parts) {
    const candidate = line ? line + (separator ?? '') + part : part
    if (line && width(candidate) > limit) {
      lines.push(...wrap(line.trimEnd(), limit))
      line = part
    } else line = candidate
  }
  if (line && separator && width(line) > limit && line !== text) lines.push(...wrap(line, limit))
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
    if (width(parts.join('  ·  ')) <= this.columns) {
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
    const sizes = rows[0].map((_, i) => Math.max(...rows.map((row) => width(row[i]))))
    const start = sizes.reduce((total, size) => total + (size ? size + 2 : 0), 0)
    const inline = start + 2 + Math.max(...items.map((item) => width(item.source ?? ''))) <= this.columns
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
          if (sizes[i]) line += this.style(text, colors[i]) + ' '.repeat(sizes[i] - width(text) + 2)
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
  const inspection = new Inspection(registry)
  let names = check?.length ? check : Object.keys(data).sort()
  const missing = names.filter((n) => !data[n])
  ensure(!missing.length, 'Unregistered skills: ' + missing.sort().join(', '))
  if (project !== undefined) names = names.filter((n) => data[n].scope !== 'library')
  const source =
    check &&
    (await fetchMany(
      work,
      names.map((n) => ({ repo: data[n].repository, ref: 'HEAD' })),
    ))
  const sections: Record<Scope, Item[]> = { global: [], library: [] }
  let failed = 0,
    errors = 0,
    available = 0
  for (const name of names) {
    const skill = data[name]
    const local = status(name, skill)
    const warnings: string[] = []
    if (local !== 'Verified') {
      failed++
      warnings.push(local)
    }
    const item: Item = {
      name,
      label: local === 'Verified' ? trigger(location(name, skill)) : 'Unknown policy',
      warnings,
      source: `${skill.repository} @${skill.commit.slice(0, 12)}`,
    }
    if (settingsHash(prefs[name]) !== skill.overrideHash) warnings.push('Overrides pending')
    else if (skill.overrideHash) item.notes = 'Overrides'
    if (skill.scope === 'library') {
      const paths = users(registry, name)
      item.links = paths.length ? `Linked: ${paths.length}` : 'Unlinked'
      const issues = inspection.issues(paths, name)
      if (issues.length) warnings.push(`Client sync issues: ${issues.length}`, ...issues)
    }
    if (source) {
      try {
        const upstream = source(skill.repository, 'HEAD')
        if ((await remoteTree(upstream, skill.path)) === skill.tree) item.update = 'Up to date'
        else {
          item.update = 'Available'
          item.target = upstream.commit
          available++
        }
      } catch (error) {
        item.update = 'Unverified'
        warnings.push(message(error).replace(/\s+/g, ' '))
        errors++
      }
    }
    sections[skill.scope ?? 'global'].push(item)
  }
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
