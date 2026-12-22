import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import {
  type GitKind,
  getObject,
  getTreeMapping,
  hasObject,
  indexLocalBlobs,
  inspectCachedTree,
  materializeFromCache,
  parseTreeEntries,
  putObject,
  putTreeMapping,
} from './cache.ts'
import { ensure, home, present, sha } from './store.ts'

export class HttpFallbackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HttpFallbackError'
  }
}

const DEFAULT_BASE = 'https://github.com'
const HEADERS = {
  'Git-Protocol': 'version=2',
  'Content-Type': 'application/x-git-upload-pack-request',
  'User-Agent': 'git/2.54.0',
}

let smartHttpEligible: boolean | null = null

// Fall back to the git CLI when proxy env vars or custom git URL/protocol/SSL rules are configured.
export function canUseSmartHttp(): boolean {
  if (smartHttpEligible !== null) return smartHttpEligible
  for (const key of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY']) {
    if (process.env[key]) return (smartHttpEligible = false)
  }
  const configs = [
    join(home, '.gitconfig'),
    join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'git/config'),
  ]
  for (const file of configs) {
    if (!present(file)?.isFile()) continue
    try {
      const text = readFileSync(file, 'utf8')
      if (/\b(insteadOf|protocol|proxy|sslCAInfo|sslVerify|extraHeader|http\.)/i.test(text)) {
        return (smartHttpEligible = false)
      }
    } catch {
      return (smartHttpEligible = false)
    }
  }
  return (smartHttpEligible = true)
}

export function pkt(line: string): Buffer {
  const bytes = Buffer.from(line, 'utf8')
  return Buffer.concat([Buffer.from((bytes.length + 4).toString(16).padStart(4, '0'), 'ascii'), bytes])
}

const FLUSH = Buffer.from('0000', 'ascii')
const DELIM = Buffer.from('0001', 'ascii')

type PktItem = { kind: 'flush' | 'delim' | 'end' | 'data'; data?: Buffer }

function parsePktLines(buf: Buffer): PktItem[] {
  const out: PktItem[] = []
  let i = 0
  while (i + 4 <= buf.length) {
    const hex = buf.subarray(i, i + 4).toString('ascii')
    const len = parseInt(hex, 16)
    ensure(!Number.isNaN(len), 'Malformed Git pkt-line length.')
    if (len === 0) {
      out.push({ kind: 'flush' })
      i += 4
    } else if (len === 1) {
      out.push({ kind: 'delim' })
      i += 4
    } else if (len === 2) {
      out.push({ kind: 'end' })
      i += 4
    } else {
      ensure(len >= 4 && i + len <= buf.length, 'Truncated Git pkt-line frame.')
      out.push({ kind: 'data', data: buf.subarray(i + 4, i + len) })
      i += len
    }
  }
  return out
}

function applyGitDelta(base: Buffer, delta: Buffer): Buffer {
  let pos = 0
  const readSize = (): number => {
    let size = 0
    let shift = 0
    while (true) {
      ensure(pos < delta.length, 'Truncated Git delta header.')
      const b = delta[pos++]
      size |= (b & 0x7f) << shift
      if (!(b & 0x80)) return size
      shift += 7
    }
  }
  const baseSize = readSize()
  const targetSize = readSize()
  ensure(baseSize === base.length, 'Git delta base size mismatch.')
  const out = Buffer.allocUnsafe(targetSize)
  let outPos = 0
  while (pos < delta.length) {
    const cmd = delta[pos++]
    if (cmd & 0x80) {
      let cpOff = 0
      let cpSize = 0
      if (cmd & 0x01) cpOff |= delta[pos++]
      if (cmd & 0x02) cpOff |= delta[pos++] << 8
      if (cmd & 0x04) cpOff |= delta[pos++] << 16
      if (cmd & 0x08) cpOff |= delta[pos++] << 24
      if (cmd & 0x10) cpSize |= delta[pos++]
      if (cmd & 0x20) cpSize |= delta[pos++] << 8
      if (cmd & 0x40) cpSize |= delta[pos++] << 16
      if (cpSize === 0) cpSize = 0x10000
      ensure(cpOff + cpSize <= base.length && outPos + cpSize <= targetSize, 'Git delta copy out of bounds.')
      base.copy(out, outPos, cpOff, cpOff + cpSize)
      outPos += cpSize
    } else if (cmd > 0) {
      ensure(pos + cmd <= delta.length && outPos + cmd <= targetSize, 'Git delta insert out of bounds.')
      delta.copy(out, outPos, pos, pos + cmd)
      pos += cmd
      outPos += cmd
    } else {
      throw new Error('Invalid Git delta opcode 0.')
    }
  }
  ensure(outPos === targetSize, 'Git delta output size mismatch.')
  return out
}

const PACK_TYPES: Record<number, GitKind> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' }

export function unpackPackfile(pack: Buffer): Map<string, { kind: GitKind; data: Buffer }> {
  ensure(pack.length >= 32, 'Truncated Git packfile.')
  ensure(pack.subarray(0, 4).toString('ascii') === 'PACK', 'Invalid Git packfile signature.')
  const version = pack.readUInt32BE(4)
  ensure(version === 2, `Unsupported Git packfile version: ${version}`)
  const count = pack.readUInt32BE(8)
  const expectedTail = pack.subarray(pack.length - 20)
  const actualTail = createHash('sha1').update(pack.subarray(0, pack.length - 20)).digest()
  ensure(actualTail.equals(expectedTail), 'Git packfile checksum mismatch.')

  const byOffset = new Map<number, { kind: GitKind; data: Buffer }>()
  const byOid = new Map<string, { kind: GitKind; data: Buffer }>()
  const limit = pack.length - 20
  let pos = 12

  for (let n = 0; n < count; n++) {
    const start = pos
    ensure(pos < limit, 'Unexpected end of Git packfile.')
    let b = pack[pos++]
    const type = (b >> 4) & 7
    let size = b & 0x0f
    let shift = 4
    while (b & 0x80) {
      b = pack[pos++]
      size += (b & 0x7f) * 2 ** shift
      shift += 7
    }
    let ofsBase: number | undefined
    let refBase: string | undefined
    if (type === 6) {
      let c = pack[pos++]
      let neg = c & 0x7f
      while (c & 0x80) {
        c = pack[pos++]
        neg = ((neg + 1) << 7) | (c & 0x7f)
      }
      ofsBase = start - neg
    } else if (type === 7) {
      refBase = pack.subarray(pos, pos + 20).toString('hex')
      pos += 20
    } else {
      ensure(PACK_TYPES[type], `Unsupported Git pack object type: ${type}`)
    }
    const inflated = inflateSync(pack.subarray(pos, limit), { info: true }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    pos += inflated.engine.bytesWritten
    ensure(inflated.buffer.length === size, 'Git pack object size mismatch.')

    let kind: GitKind
    let data: Buffer
    if (type === 6) {
      const base = byOffset.get(ofsBase!)
      ensure(base, 'Missing OFS_DELTA base object in packfile.')
      kind = base.kind
      data = applyGitDelta(base.data, inflated.buffer)
    } else if (type === 7) {
      const base = byOid.get(refBase!) ?? getObject(refBase!)
      ensure(base, `Missing REF_DELTA base object ${refBase}.`)
      kind = base.kind
      data = applyGitDelta(base.data, inflated.buffer)
    } else {
      kind = PACK_TYPES[type]
      data = inflated.buffer
    }
    const oid = putObject(kind, data)
    const entry = { kind, data }
    byOffset.set(start, entry)
    byOid.set(oid, entry)
  }
  return byOid
}

async function uploadPack(repo: string, body: Buffer, baseUrl = DEFAULT_BASE): Promise<Buffer> {
  const url = `${baseUrl}/${repo}.git/git-upload-pack`
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: HEADERS,
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(60_000),
      })
    } catch (error) {
      if (attempt === 0) continue
      throw new HttpFallbackError(error instanceof Error ? error.message : String(error))
    }
    if (res.status === 200) return Buffer.from(await res.arrayBuffer())
    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) continue
    // 401/403/404 may indicate a private repo requiring git credentials or a non-v2 server.
    throw new HttpFallbackError(`HTTP ${res.status} for ${repo}`)
  }
}

export async function lsRefsHttp(repo: string, ref: string, baseUrl = DEFAULT_BASE): Promise<string> {
  if (sha.test(ref)) return ref
  const prefixes =
    ref === 'HEAD'
      ? ['HEAD']
      : ref.startsWith('refs/')
        ? [ref]
        : [`refs/heads/${ref}`, `refs/tags/${ref}`, ref]
  const body = Buffer.concat([
    pkt('command=ls-refs\n'),
    pkt('agent=skillpeg/0.1\n'),
    DELIM,
    pkt('symrefs\n'),
    pkt('peel\n'),
    ...prefixes.map((p) => pkt(`ref-prefix ${p}\n`)),
    FLUSH,
  ])
  const raw = await uploadPack(repo, body, baseUrl)
  const items = parsePktLines(raw)
  const candidates = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'data' || !item.data) continue
    const line = item.data.toString('utf8').trim()
    if (line.startsWith('ERR ')) throw new HttpFallbackError(line.slice(4))
    const parts = line.split(' ')
    if (parts.length < 2 || !sha.test(parts[0])) continue
    const peeled = parts.slice(2).find((p) => p.startsWith('peeled:'))
    const oid = peeled && sha.test(peeled.slice(7)) ? peeled.slice(7) : parts[0]
    candidates.set(parts[1], oid)
  }
  for (const prefix of prefixes) {
    const found = candidates.get(prefix)
    if (found) return found
  }
  throw new HttpFallbackError(`Ref ${ref} not found via Smart HTTP for ${repo}`)
}

async function fetchPackHttp(
  repo: string,
  args: string[],
  baseUrl = DEFAULT_BASE,
): Promise<Map<string, { kind: GitKind; data: Buffer }>> {
  const body = Buffer.concat([
    pkt('command=fetch\n'),
    pkt('agent=skillpeg/0.1\n'),
    DELIM,
    pkt('ofs-delta\n'),
    ...args.map((line) => pkt(line + '\n')),
    pkt('done\n'),
    FLUSH,
  ])
  const raw = await uploadPack(repo, body, baseUrl)
  const items = parsePktLines(raw)
  const packChunks: Buffer[] = []
  let inPack = false
  for (const item of items) {
    if (item.kind !== 'data' || !item.data) continue
    if (!inPack) {
      const text = item.data.toString('utf8').trim()
      if (text.startsWith('ERR ')) throw new HttpFallbackError(text.slice(4))
      if (text === 'packfile') inPack = true
      continue
    }
    const band = item.data[0]
    if (band === 1) packChunks.push(item.data.subarray(1))
    else if (band === 3) throw new HttpFallbackError(item.data.subarray(1).toString('utf8').trim())
  }
  ensure(packChunks.length > 0, 'Empty packfile from upstream.')
  return unpackPackfile(Buffer.concat(packChunks))
}

function commitRootTree(commitData: Buffer): string {
  const match = commitData.toString('utf8').match(/^tree ([0-9a-f]{40})\n/m)
  ensure(match, 'Commit object missing root tree hash.')
  return match[1]
}

// Resolve commit:path -> tree OID using filter=tree:0 level-by-level (downloads ~1-4 KB even on huge monorepos).
export async function resolveTreeHttp(
  repo: string,
  commit: string,
  relPath: string,
  baseUrl = DEFAULT_BASE,
): Promise<string> {
  const cached = getTreeMapping(repo, commit, relPath)
  if (cached) return cached

  let commitObj = getObject(commit)
  if (!commitObj) {
    const objs = await fetchPackHttp(repo, ['filter tree:0', 'deepen 1', `want ${commit}`], baseUrl)
    commitObj = objs.get(commit) ?? getObject(commit)
  }
  ensure(commitObj && commitObj.kind === 'commit', `Could not fetch commit ${commit}.`)
  let currentTree = commitRootTree(commitObj.data)

  if (relPath !== '.') {
    const parts = relPath.split('/')
    for (const part of parts) {
      let treeObj = getObject(currentTree)
      if (!treeObj) {
        const objs = await fetchPackHttp(repo, ['filter tree:0', `want ${currentTree}`], baseUrl)
        treeObj = objs.get(currentTree) ?? getObject(currentTree)
      }
      ensure(treeObj && treeObj.kind === 'tree', `${relPath} is not a directory.`)
      const entry = parseTreeEntries(treeObj.data).find((e) => e.name === part)
      ensure(entry && (entry.mode === '40000' || entry.mode === '040000'), `${relPath} is not a directory.`)
      currentTree = entry.oid
    }
  }
  putTreeMapping(repo, commit, relPath, currentTree)
  return currentTree
}

// Checkout a skill tree using CAS + local installed blobs, fetching ONLY missing trees and blobs over Smart HTTP v2.
export async function checkoutTreeHttp(
  repo: string,
  treeOid: string,
  target: string,
  localKnownDir?: string,
  baseUrl = DEFAULT_BASE,
): Promise<void> {
  const localBlobs = localKnownDir ? indexLocalBlobs(localKnownDir) : undefined
  if (materializeFromCache(treeOid, target, localBlobs)) return

  // Ensure the skill's own subtree objects are in CAS (only this skill directory, never the parent monorepo).
  let plan = inspectCachedTree(treeOid)
  if (!plan.complete) {
    await fetchPackHttp(repo, ['filter blob:none', `want ${treeOid}`], baseUrl)
    plan = inspectCachedTree(treeOid)
    ensure(plan.complete, 'Incomplete upstream tree objects.')
  }

  // Fetch ONLY blobs missing from both local CAS and the currently installed skill directory.
  const missingSet = new Set<string>()
  for (const file of plan.files) {
    if (!hasObject(file.oid) && !localBlobs?.has(file.oid)) missingSet.add(file.oid)
  }
  const missing = [...missingSet]
  for (let i = 0; i < missing.length; i += 256) {
    const batch = missing.slice(i, i + 256)
    await fetchPackHttp(repo, batch.map((oid) => `want ${oid}`), baseUrl)
  }

  ensure(
    materializeFromCache(treeOid, target, localBlobs),
    'Could not materialize checked-out skill files from cache.',
  )
}
