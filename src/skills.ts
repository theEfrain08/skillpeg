import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type SkillStatRecord, type StatFile, verifyStatSnapshot } from './cache.ts'
import {
  type Scope,
  digestPattern,
  ensure,
  files,
  isObject,
  objectFile,
  present,
  read,
  scopes,
  sha,
  utf8,
  validName,
} from './store.ts'

export type Skill = {
  scope?: Scope
  repository: string
  path: string
  commit: string
  tree: string
  hash: string
  installedAt?: string
  updatedAt?: string
  overrideBase?: { agentsDir: boolean; yaml: string | null }
  overrideHash?: string
}
export type Skills = Record<string, Skill>
export const labels = { global: 'Global', library: 'On-demand' }
export const location = (name: string, skill: Skill) => join(scopes[skill.scope ?? 'global'], name)

export function validateSource(repo: string, path: string): void {
  ensure(
    typeof repo === 'string' && /^[a-zA-Z0-9][\w.-]*\/[\w][\w.-]*$/.test(repo),
    'Specify a GitHub repository as OWNER/REPO.',
  )
  ensure(
    typeof path === 'string' &&
      (path === '.' ||
        path
          .split('/')
          .every(
            (part) =>
              /^[\p{L}\p{N}_. +@-]+$/u.test(part) && !['.', '..', '.git'].includes(part.toLowerCase()),
          )),
    'Use a repository-relative path, or . for the root.',
  )
}

export function validateSkill(name: string, value: unknown): asserts value is Skill {
  validName(name)
  ensure(
    isObject(value) && (!('scope' in value) || value.scope === 'global' || value.scope === 'library'),
    `Invalid scope for ${name}.`,
  )
  ensure(
    typeof value.repository === 'string' && typeof value.path === 'string',
    `Invalid source for ${name}.`,
  )
  validateSource(value.repository, value.path)
  for (const field of ['commit', 'hash', 'tree']) {
    const hash = value[field]
    ensure(typeof hash === 'string' && sha.test(hash), `Invalid ${field} for skill ${name}.`)
  }
  ensure('overrideBase' in value === 'overrideHash' in value, `Incomplete override record for ${name}.`)
  if ('overrideBase' in value) {
    const base = value.overrideBase
    ensure(
      isObject(base) &&
        typeof base.agentsDir === 'boolean' &&
        (base.yaml === null || typeof base.yaml === 'string') &&
        typeof value.overrideHash === 'string' &&
        digestPattern.test(value.overrideHash),
      `Invalid override record for ${name}.`,
    )
  }
}

export function loadSkills(): Skills {
  const raw = read(files.skills)
  ensure(raw !== null, 'Missing skills.json. Run the SkillPeg installer first.')
  const data = objectFile(files.skills, raw)
  for (const [name, skill] of Object.entries(data)) validateSkill(name, skill)
  return Object.assign(Object.create(null), data)
}

function objectId(kind: string, data: Buffer): Buffer {
  return createHash('sha1').update(`${kind} ${data.length}\0`).update(data).digest()
}

// Reproduce Git's byte order and executable bits without touching an index or running filters.
export function treeId(folder: string): string {
  return treeAndStats(folder).tree
}

export function treeAndStats(folder: string): { tree: string; entries: StatFile[] } {
  const stats: StatFile[] = []
  function walk(dir: string, prefix: string): string {
    ensure(present(dir)?.isDirectory(), `Missing or unsafe directory: ${dir}`)
    const entries = readdirSync(dir, { encoding: 'buffer' }).map((nameBuf) => {
      const nameStr = utf8(nameBuf)
      const file = join(dir, nameStr)
      const info = lstatSync(file, { bigint: true })
      ensure(!info.isSymbolicLink() && nameBuf.toString().toLowerCase() !== '.git', `Unsafe file path: ${file}`)
      const isDir = info.isDirectory()
      ensure(isDir || info.isFile(), `Unsupported special file: ${file}`)
      const rel = prefix ? `${prefix}/${nameStr}` : nameStr
      const key = isDir ? Buffer.concat([nameBuf, Buffer.from('/')]) : nameBuf
      const exec = Number(info.mode) & 0o111 ? true : false
      const mode = isDir ? '40000' : exec ? '100755' : '100644'
      let oid: Buffer
      if (isDir) {
        oid = Buffer.from(walk(file, rel), 'hex')
      } else {
        const raw = readFileSync(file)
        oid = objectId('blob', raw)
        stats.push({
          rel,
          mode: exec ? 0o755 : 0o644,
          size: Number(info.size),
          ino: info.ino.toString(),
          dev: info.dev.toString(),
          mtimeNs: info.mtimeNs.toString(),
          ctimeNs: info.ctimeNs.toString(),
          oid: oid.toString('hex'),
        })
      }
      return { key, data: Buffer.concat([Buffer.from(mode + ' '), nameBuf, Buffer.from([0]), oid]) }
    })
    entries.sort((a, b) => a.key.compare(b.key))
    return objectId('tree', Buffer.concat(entries.map((e) => e.data))).toString('hex')
  }
  const tree = walk(folder, '')
  stats.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return { tree, entries: stats }
}

// Fast read-only inspection backed by Git-index-style stat-cache (dev, ino, mode, size, mtimeNs, ctimeNs + 1s racy window).
export function inspectLocalSkill(
  name: string,
  skill: Skill,
  statCache: Record<string, SkillStatRecord>,
  resolveTrigger: (folder: string) => string,
): { local: string; policy: string; dirty: boolean } {
  const path = location(name, skill)
  if (!present(path)) return { local: 'Missing directory', policy: 'Unknown policy', dirty: false }
  const cached = statCache[path]
  if (cached && verifyStatSnapshot(path, cached)) {
    const ok = cached.hash === skill.hash && cached.name === name
    return {
      local: ok ? 'Verified' : 'Modified locally',
      policy: ok ? cached.trigger : 'Unknown policy',
      dirty: false,
    }
  }
  try {
    const { tree, entries } = treeAndStats(path)
    const foundName = skillName(path)
    const ok = tree === skill.hash && foundName === name
    const policy = ok ? resolveTrigger(path) : 'Unknown policy'
    if (ok) {
      statCache[path] = {
        hash: tree,
        name: foundName,
        trigger: policy,
        cachedAtNs: (BigInt(Date.now()) * 1_000_000n).toString(),
        entries,
      }
      return { local: 'Verified', policy, dirty: true }
    }
    return { local: 'Modified locally', policy: 'Unknown policy', dirty: false }
  } catch {
    return { local: 'Unsafe to read', policy: 'Unknown policy', dirty: false }
  }
}

export function skillName(folder: string): string {
  const text = utf8(readFileSync(join(folder, 'SKILL.md')))
    .replace(/^\uFEFF/, '')
    .replaceAll('\r\n', '\n')
  const header = text.match(/^---\n(.*?)\n---(?:\n|$)/s)
  ensure(header, 'Missing YAML front matter in SKILL.md.')
  const names = [...header[1].matchAll(/^name:[ \t]*['"]?([a-z0-9-]+)['"]?[ \t]*$/gm)]
  ensure(
    names.length === 1 && /^description:[ \t]*\S/m.test(header[1]),
    'SKILL.md front matter must contain exactly one name and a nonempty description.',
  )
  return validName(names[0][1])
}

export function status(name: string, skill: Skill) {
  const path = location(name, skill)
  if (!present(path)) return 'Missing directory'
  try {
    return treeId(path) === skill.hash && skillName(path) === name ? 'Verified' : 'Modified locally'
  } catch {
    return 'Unsafe to read'
  }
}

export function verify(skills: Skills, name: string): void {
  ensure(
    isDeepStrictEqual(loadSkills(), skills),
    'The registry changed during this operation. Check it again.',
  )
  if (skills[name]) {
    ensure(
      status(name, skills[name]) === 'Verified',
      `Local verification failed for ${name}. Stopped to protect local files.`,
    )
  } else {
    for (const folder of Object.values(scopes)) {
      const path = join(folder, name)
      ensure(!present(path), `Target already exists: ${path}`)
    }
  }
}
