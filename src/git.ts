import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  getTreeMapping,
  indexLocalBlobs,
  ingestDirectoryToCache,
  materializeFromCache,
  putTreeMapping,
} from './cache.ts'
import { renderDiff } from './diff.ts'
import { HttpFallbackError, canUseSmartHttp, checkoutTreeHttp, lsRefsHttp, resolveTreeHttp } from './git-http.ts'
import { skillName, treeId } from './skills.ts'
import { ensure, message, sha } from './store.ts'

const exec = promisify(execFile)
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_TERMINAL_PROMPT: '0',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_LFS_SKIP_SMUDGE: '1',
}
const flags = [
  '--no-optional-locks',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.autocrlf=false',
]

export function projectGit(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', [...flags, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  ensure(result.status === 0, `Could not verify Git worktree: ${cwd}`)
  return result.stdout.replace(/\n$/, '')
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    const result = await exec('git', [...flags, ...args], {
      cwd,
      env,
      timeout: 180_000,
      maxBuffer: 64 * 1024 * 1024,
    })
    return result.stdout.trim()
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim()
    throw new Error(`Git command ${args[0]} failed. ${detail || message(error)}`)
  }
}

export type Source = {
  repo: string
  commit: string
  ref: string
  transport: 'http' | 'git' | 'cache'
  db?: string
}

export type FetchRequest = {
  repo: string
  ref: string
  paths?: string[]
  knownCommit?: string
}

async function fetchSourceGit(work: string, repo: string, ref: string): Promise<Source> {
  const db = mkdtempSync(join(work, 'source-'))
  await git(db, 'init', '--bare', '--quiet')
  await git(db, 'remote', 'add', 'origin', `https://github.com/${repo}.git`)
  for (let attempt = 0; ; attempt++) {
    try {
      await git(db, 'fetch', '--quiet', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', ref)
      break
    } catch (error) {
      if (attempt || !/SSL_ERROR_SYSCALL|connection reset|timed out|HTTP 50[234]/i.test(message(error)))
        throw error
    }
  }
  const commit = await git(db, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}')
  ensure(sha.test(commit), 'Invalid commit from Git.')
  return { repo, commit, ref, transport: 'git', db }
}

async function ensureGitDb(work: string, source: Source): Promise<string> {
  if (source.db) return source.db
  const fetched = await fetchSourceGit(work, source.repo, source.commit)
  source.db = fetched.db
  source.transport = 'git'
  return source.db!
}

export async function fetchSource(
  work: string,
  repo: string,
  ref: string,
  options?: { paths?: string[]; knownCommit?: string },
): Promise<Source> {
  ensure(/^[a-zA-Z0-9_][\w./-]*$/.test(ref) && !ref.includes('..'), 'Invalid Git branch, tag, or commit.')

  // Direct 40-char commit hash (e.g. --apply COMMIT): skip remote fetch if all requested paths are already in CAS.
  if (sha.test(ref)) {
    const paths = options?.paths
    if (paths?.length && paths.every((p) => getTreeMapping(repo, ref, p))) {
      return { repo, commit: ref, ref, transport: 'cache' }
    }
    if (canUseSmartHttp()) {
      return { repo, commit: ref, ref, transport: 'http' }
    }
    return fetchSourceGit(work, repo, ref)
  }

  // Fast path: Direct Git Smart HTTP v2 ls-refs (1 tiny POST, zero git subprocesses, zero API rate limit).
  if (canUseSmartHttp()) {
    try {
      const commit = await lsRefsHttp(repo, ref)
      ensure(sha.test(commit), 'Invalid commit from Git.')
      return { repo, commit, ref, transport: 'http' }
    } catch (error) {
      if (!(error instanceof HttpFallbackError)) throw error
      // Private repo (401/403/404) or non-v2 upstream: fall back to git CLI transparently.
    }
  }

  // Git CLI fast check: if we already know every requested path at knownCommit, try cheap ls-remote HEAD first.
  if (ref === 'HEAD' && options?.knownCommit && options.paths?.length) {
    if (options.paths.every((p) => getTreeMapping(repo, options.knownCommit!, p))) {
      try {
        const line = await git(work, 'ls-remote', '--exit-code', `https://github.com/${repo}.git`, 'HEAD')
        const remoteHead = line.split(/\s+/)[0]
        if (remoteHead === options.knownCommit) {
          return { repo, commit: remoteHead, ref, transport: 'cache' }
        }
      } catch {
        // Fall through to full git fetch which reports exact error.
      }
    }
  }

  return fetchSourceGit(work, repo, ref)
}

export async function fetchMany(work: string, requests: FetchRequest[]) {
  const sources = new Map<string, Source | Error>()
  const key = (repo: string, ref: string) => repo + '\0' + ref
  const grouped = new Map<string, { repo: string; ref: string; paths: Set<string>; commits: Set<string> }>()
  for (const r of requests) {
    const id = key(r.repo, r.ref)
    let entry = grouped.get(id)
    if (!entry) {
      entry = { repo: r.repo, ref: r.ref, paths: new Set(), commits: new Set() }
      grouped.set(id, entry)
    }
    for (const p of r.paths ?? []) entry.paths.add(p)
    if (r.knownCommit) entry.commits.add(r.knownCommit)
  }
  const pending = [...grouped.entries()]
  async function worker() {
    for (let item; (item = pending.pop()); ) {
      const [id, { repo, ref, paths, commits }] = item
      try {
        sources.set(
          id,
          await fetchSource(work, repo, ref, {
            paths: [...paths],
            knownCommit: commits.size === 1 ? [...commits][0] : undefined,
          }),
        )
      } catch (error) {
        sources.set(id, new Error(message(error)))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, pending.length) }, worker))
  return (repo: string, ref: string) => {
    const result = sources.get(key(repo, ref))
    if (result instanceof Error) throw result
    ensure(result, `No upstream result for ${repo}.`)
    return result
  }
}

export async function remoteTree(source: Source, path: string, work: string): Promise<string> {
  const cached = getTreeMapping(source.repo, source.commit, path)
  if (cached) return cached

  if (source.transport === 'http' || (source.transport === 'cache' && canUseSmartHttp())) {
    try {
      return await resolveTreeHttp(source.repo, source.commit, path)
    } catch (error) {
      if (!(error instanceof HttpFallbackError)) {
        throw new Error(`Git tree lookup failed: ${message(error)}`)
      }
      // Fall back to git CLI for private repos or unexpected HTTP responses.
    }
  }

  const db = await ensureGitDb(work, source)
  const tree = await git(db, 'rev-parse', '--verify', source.commit + ':' + (path === '.' ? '' : path))
  ensure(sha.test(tree) && (await git(db, 'cat-file', '-t', tree)) === 'tree', `${path} is not a directory.`)
  putTreeMapping(source.repo, source.commit, path, tree)
  return tree
}

export async function checkout(
  source: Source,
  tree: string,
  target: string,
  work: string,
  localKnownDir?: string,
): Promise<string> {
  const localBlobs = localKnownDir ? indexLocalBlobs(localKnownDir) : undefined

  // Fast path: materialize directly from local CAS + unchanged local blobs (zero network calls, zero git processes).
  if (materializeFromCache(tree, target, localBlobs)) {
    ensure(treeId(target) === tree, 'The checked-out files do not match the upstream Git tree hash.')
    return skillName(target)
  }

  // Smart HTTP v2 path: fetch ONLY this skill's subtree + missing blobs not present in CAS or local dir.
  if (source.transport !== 'git' && canUseSmartHttp()) {
    try {
      rmSync(target, { recursive: true, force: true })
      await checkoutTreeHttp(source.repo, tree, target, localKnownDir)
      ensure(treeId(target) === tree, 'The checked-out files do not match the upstream Git tree hash.')
      return skillName(target)
    } catch (error) {
      if (!(error instanceof HttpFallbackError)) throw error
      rmSync(target, { recursive: true, force: true })
    }
  }

  // Git CLI fallback (private repos, proxies, local file:// tests).
  rmSync(target, { recursive: true, force: true })
  const db = await ensureGitDb(work, source)
  const rows = (await git(db, 'ls-tree', '-rz', tree)).replace(/\0$/, '').split('\0')
  ensure(
    rows.every((item) => /^100(644|755) blob /.test(item)),
    'Only regular files are supported. Symlinks and submodules are not allowed.',
  )
  const objects = await git(db, 'rev-list', '--objects', '--missing=print', '--no-object-names', tree)
  const missing = objects
    .split('\n')
    .filter((line) => line.startsWith('?'))
    .map((line) => line.slice(1))
  ensure(
    missing.every((id) => sha.test(id)),
    'Invalid hash for a missing upstream object.',
  )
  for (let i = 0; i < missing.length; i += 256) {
    await git(
      db,
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      '--filter=blob:none',
      'origin',
      ...missing.slice(i, i + 256),
    )
  }
  mkdirSync(join(db, 'info'), { recursive: true })
  writeFileSync(join(db, 'info/attributes'), '* -filter -text -ident -working-tree-encoding\n')
  mkdirSync(target, { recursive: true })
  await git(db, 'read-tree', tree)
  await git(db, '--work-tree=' + target, 'checkout-index', '--all')
  ensure(treeId(target) === tree, 'The checked-out files do not match the upstream Git tree hash.')
  // Populate CAS so subsequent --apply runs materialize locally with zero git/network overhead.
  ingestDirectoryToCache(target)
  return skillName(target)
}

export function diff(work: string, current: string, candidate: string, fullDiff = false): void {
  renderDiff(work, current, candidate, flags, env, fullDiff)
}
