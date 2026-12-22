import { createHash, randomUUID } from 'node:crypto'
import {
  type BigIntStats,
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { canonical, digest, ensure, home, present, sha } from './store.ts'

export type GitKind = 'commit' | 'tree' | 'blob' | 'tag'
export type TreeEntry = { mode: string; name: string; oid: string }
export type StatFile = {
  rel: string
  mode: number
  size: number
  ino: string
  dev: string
  mtimeNs: string
  ctimeNs: string
  oid: string
}
export type SkillStatRecord = {
  hash: string
  name: string
  trigger: string
  cachedAtNs: string
  entries: StatFile[]
}

function currentCacheDir(): string {
  return canonical(
    process.env.XDG_CACHE_HOME ? join(process.env.XDG_CACHE_HOME, 'skillpeg') : join(home, '.cache/skillpeg'),
  )
}

const objectsDir = () => join(currentCacheDir(), 'objects')
const treesDir = () => join(currentCacheDir(), 'trees')
const statCachePath = () => join(currentCacheDir(), 'stat-cache.json')

export function gitObjectId(kind: string, data: Buffer): string {
  return createHash('sha1').update(`${kind} ${data.length}\0`).update(data).digest('hex')
}

function objectPath(oid: string): string {
  return join(objectsDir(), oid.slice(0, 2), oid.slice(2))
}

function writeCacheAtomic(path: string, data: Buffer | string): void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, '.tmp-' + randomUUID())
  try {
    writeFileSync(tmp, data)
    renameSync(tmp, path)
  } catch {
    rmSync(tmp, { force: true })
  }
}

export function hasObject(oid: string): boolean {
  return sha.test(oid) && !!present(objectPath(oid))?.isFile()
}

export function putObject(kind: GitKind, data: Buffer): string {
  const header = Buffer.from(`${kind} ${data.length}\0`)
  const oid = createHash('sha1').update(header).update(data).digest('hex')
  if (!hasObject(oid)) {
    const raw = Buffer.concat([header, data])
    writeCacheAtomic(objectPath(oid), deflateSync(raw))
  }
  return oid
}

export function getObject(oid: string): { kind: GitKind; data: Buffer } | null {
  if (!sha.test(oid)) return null
  const file = objectPath(oid)
  if (!present(file)?.isFile()) return null
  try {
    const raw = inflateSync(readFileSync(file))
    const actual = createHash('sha1').update(raw).digest('hex')
    if (actual !== oid) {
      rmSync(file, { force: true })
      return null
    }
    const nul = raw.indexOf(0)
    if (nul < 0) return null
    const [kind, lenText] = raw.subarray(0, nul).toString('ascii').split(' ')
    const data = raw.subarray(nul + 1)
    if (
      !['commit', 'tree', 'blob', 'tag'].includes(kind) ||
      Number(lenText) !== data.length
    ) {
      rmSync(file, { force: true })
      return null
    }
    return { kind: kind as GitKind, data }
  } catch {
    rmSync(file, { force: true })
    return null
  }
}

function treeMapFile(repo: string, commit: string, relPath: string): string {
  const key = digest(repo.toLowerCase() + '\0' + relPath).slice(0, 16)
  return join(treesDir(), `${commit}-${key}.json`)
}

export function getTreeMapping(repo: string, commit: string, relPath: string): string | null {
  if (!sha.test(commit)) return null
  const file = treeMapFile(repo, commit, relPath)
  if (!present(file)?.isFile()) return null
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      repo?: string
      commit?: string
      path?: string
      tree?: string
    }
    if (
      data.repo === repo.toLowerCase() &&
      data.commit === commit &&
      data.path === relPath &&
      typeof data.tree === 'string' &&
      sha.test(data.tree)
    ) {
      return data.tree
    }
  } catch {
    rmSync(file, { force: true })
  }
  return null
}

export function putTreeMapping(repo: string, commit: string, relPath: string, tree: string): void {
  if (!sha.test(commit) || !sha.test(tree)) return
  writeCacheAtomic(
    treeMapFile(repo, commit, relPath),
    JSON.stringify({ repo: repo.toLowerCase(), commit, path: relPath, tree }),
  )
}

export function parseTreeEntries(buf: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = []
  let i = 0
  while (i < buf.length) {
    const sp = buf.indexOf(0x20, i)
    ensure(sp > i, 'Malformed Git tree object.')
    const nul = buf.indexOf(0x00, sp + 1)
    ensure(nul > sp + 1 && nul + 21 <= buf.length, 'Malformed Git tree object.')
    const mode = buf.subarray(i, sp).toString('ascii')
    const name = buf.subarray(sp + 1, nul).toString('utf8')
    const oid = buf.subarray(nul + 1, nul + 21).toString('hex')
    entries.push({ mode, name, oid })
    i = nul + 21
  }
  return entries
}

export type PlannedFile = { rel: string; mode: '100644' | '100755'; oid: string }

// Walk a tree stored in CAS, validate all entries are regular files/directories,
// and report either missing subtree OIDs or the full file list.
export function inspectCachedTree(
  treeOid: string,
  prefix = '',
): { complete: true; files: PlannedFile[] } | { complete: false; missingTrees: string[] } {
  const obj = getObject(treeOid)
  if (!obj) return { complete: false, missingTrees: [treeOid] }
  ensure(obj.kind === 'tree', 'Upstream object is not a Git tree.')
  const entries = parseTreeEntries(obj.data)
  const files: PlannedFile[] = []
  const missingTrees: string[] = []
  for (const entry of entries) {
    ensure(
      entry.name.length > 0 &&
        !entry.name.includes('/') &&
        !entry.name.includes('\0') &&
        entry.name !== '.' &&
        entry.name !== '..' &&
        entry.name.toLowerCase() !== '.git',
      `Unsafe upstream file name: ${entry.name}`,
    )
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.mode === '40000' || entry.mode === '040000') {
      const sub = inspectCachedTree(entry.oid, rel)
      if (!sub.complete) missingTrees.push(...sub.missingTrees)
      else files.push(...sub.files)
    } else if (entry.mode === '100644' || entry.mode === '100755') {
      files.push({ rel, mode: entry.mode, oid: entry.oid })
    } else {
      throw new Error('Only regular files are supported. Symlinks and submodules are not allowed.')
    }
  }
  if (missingTrees.length) return { complete: false, missingTrees }
  return { complete: true, files }
}

// Materialize a tree from CAS + optional local blob sources into a fresh target directory.
export function materializeFromCache(
  treeOid: string,
  target: string,
  localBlobs?: Map<string, string>,
): boolean {
  const plan = inspectCachedTree(treeOid)
  if (!plan.complete) return false
  for (const file of plan.files) {
    if (!hasObject(file.oid) && !localBlobs?.has(file.oid)) return false
  }
  mkdirSync(target, { recursive: true })
  for (const file of plan.files) {
    const dest = join(target, file.rel)
    mkdirSync(dirname(dest), { recursive: true })
    const cached = getObject(file.oid)
    if (cached && cached.kind === 'blob') {
      writeFileSync(dest, cached.data)
    } else {
      const src = localBlobs?.get(file.oid)
      if (!src) return false
      const bytes = readFileSync(src)
      if (gitObjectId('blob', bytes) !== file.oid) return false
      putObject('blob', bytes)
      copyFileSync(src, dest)
    }
    chmodSync(dest, file.mode === '100755' ? 0o755 : 0o644)
  }
  return true
}

// Store a verified directory's trees and blobs into CAS so subsequent --apply runs require zero fetches.
export function ingestDirectoryToCache(folder: string): string {
  ensure(present(folder)?.isDirectory(), `Missing or unsafe directory: ${folder}`)
  const entries = readdirSync(folder, { encoding: 'buffer' }).map((nameBuf) => {
    const name = nameBuf.toString('utf8')
    const file = join(folder, name)
    const info = lstatSync(file)
    ensure(!info.isSymbolicLink() && name.toLowerCase() !== '.git', `Unsafe file path: ${file}`)
    const dir = info.isDirectory()
    ensure(dir || info.isFile(), `Unsupported special file: ${file}`)
    const key = dir ? Buffer.concat([nameBuf, Buffer.from('/')]) : nameBuf
    const mode = dir ? '40000' : info.mode & 0o111 ? '100755' : '100644'
    const oidHex = dir ? ingestDirectoryToCache(file) : putObject('blob', readFileSync(file))
    return {
      key,
      data: Buffer.concat([Buffer.from(mode + ' '), nameBuf, Buffer.from([0]), Buffer.from(oidHex, 'hex')]),
    }
  })
  entries.sort((a, b) => a.key.compare(b.key))
  return putObject('tree', Buffer.concat(entries.map((e) => e.data)))
}

// Build a blob-SHA → local file path map for an existing installed skill to skip re-downloading unchanged files.
export function indexLocalBlobs(folder: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!present(folder)?.isDirectory()) return map
  const cached = loadStatCache()[folder]
  if (cached && verifyStatSnapshot(folder, cached)) {
    for (const entry of cached.entries) map.set(entry.oid, join(folder, entry.rel))
    return map
  }
  function walk(dir: string): void {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name)
      if (ent.isSymbolicLink() || ent.name.toLowerCase() === '.git') continue
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile()) {
        try {
          const oid = gitObjectId('blob', readFileSync(full))
          map.set(oid, full)
        } catch {
          // Ignore unreadable files; caller still verifies final tree hash.
        }
      }
    }
  }
  walk(folder)
  return map
}

// --- Stat-cache (Git index style) for fast read-only verification ---

let statCacheMem: Record<string, SkillStatRecord> | null = null

export function loadStatCache(): Record<string, SkillStatRecord> {
  if (statCacheMem) return statCacheMem
  const file = statCachePath()
  if (!present(file)?.isFile()) return (statCacheMem = Object.create(null))
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return (statCacheMem = Object.assign(Object.create(null), parsed))
    }
  } catch {
    rmSync(file, { force: true })
  }
  return (statCacheMem = Object.create(null))
}

export function saveStatCache(cache: Record<string, SkillStatRecord>): void {
  statCacheMem = cache
  writeCacheAtomic(statCachePath(), JSON.stringify(cache))
}

export function clearStatCacheMemory(): void {
  statCacheMem = null
}

// Returns true ONLY if every file/dir matches (count, relPath, mode, size, ino, dev, mtimeNs, ctimeNs)
// and no file falls inside the 1-second racy-git timestamp window.
export function verifyStatSnapshot(folder: string, record: SkillStatRecord): boolean {
  const rootInfo = present(folder)
  if (!rootInfo?.isDirectory()) return false
  const cutoff = BigInt(record.cachedAtNs) - 1_000_000_000n
  const found: { rel: string; st: BigIntStats }[] = []
  function walk(dir: string, prefix: string): boolean {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return false
    }
    names.sort()
    for (const name of names) {
      if (name.toLowerCase() === '.git') return false
      const full = join(dir, name)
      const st = lstatSync(full, { bigint: true, throwIfNoEntry: false })
      if (!st || st.isSymbolicLink()) return false
      const rel = prefix ? `${prefix}/${name}` : name
      if (st.isDirectory()) {
        if (!walk(full, rel)) return false
      } else if (st.isFile()) {
        found.push({ rel, st })
      } else {
        return false
      }
    }
    return true
  }
  if (!walk(folder, '')) return false
  if (found.length !== record.entries.length) return false
  found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  for (let i = 0; i < found.length; i++) {
    const { rel, st } = found[i]
    const exp = record.entries[i]
    const mode = Number(st.mode) & 0o111 ? 0o755 : 0o644
    if (
      rel !== exp.rel ||
      mode !== exp.mode ||
      Number(st.size) !== exp.size ||
      st.ino.toString() !== exp.ino ||
      st.dev.toString() !== exp.dev ||
      st.mtimeNs.toString() !== exp.mtimeNs ||
      st.ctimeNs.toString() !== exp.ctimeNs ||
      st.mtimeNs >= cutoff ||
      st.ctimeNs >= cutoff
    ) {
      return false
    }
  }
  return true
}

// Opportunistically bound object cache size (~64 MB) without blocking hot paths.
export function pruneCacheIfLarge(maxBytes = 64 * 1024 * 1024): void {
  const dir = objectsDir()
  if (!present(dir)?.isDirectory()) return
  try {
    const items: { path: string; size: number; mtimeMs: number }[] = []
    let total = 0
    for (const bucket of readdirSync(dir)) {
      const sub = join(dir, bucket)
      if (!present(sub)?.isDirectory()) continue
      for (const file of readdirSync(sub)) {
        const full = join(sub, file)
        const st = statSync(full, { throwIfNoEntry: false })
        if (!st?.isFile()) continue
        total += st.size
        items.push({ path: full, size: st.size, mtimeMs: st.mtimeMs })
      }
    }
    if (total <= maxBytes) return
    items.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const target = Math.floor(maxBytes * 0.7)
    for (const item of items) {
      if (total <= target) break
      rmSync(item.path, { force: true })
      total -= item.size
    }
  } catch {
    // Cache pruning is best-effort.
  }
}
