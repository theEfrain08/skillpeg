import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ensure, present, root, scopes, tempBase } from './store.ts'

export function ensureRoot(): void {
  for (const folder of Object.values(scopes)) {
    ensure(!present(folder)?.isSymbolicLink(), `Unsafe directory path: ${folder}`)
  }
  ensure(existsSync(root), 'Run the SkillPeg installer first.')
}

// Acquire an exclusive symlink lock ONLY for mutating commits. Read-only commands never lock.
export async function withLock<T>(action: () => T | Promise<T>): Promise<T> {
  ensureRoot()
  const lock = join(root, '.skillpeg.lock')
  const owner = 'pid-' + process.pid
  const busy = 'Another SkillPeg operation is running. Retry when it finishes.'
  if (present(lock)) {
    ensure(present(lock)?.isSymbolicLink(), `Unexpected lock file. Check ${lock}`)
    const prior = readlinkSync(lock)
    ensure(/^pid-[1-9]\d*$/.test(prior), `Unexpected lock owner. Check ${lock}`)
    let stale = false
    try {
      process.kill(Number(prior.slice(4)), 0)
    } catch (error) {
      stale = (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
    ensure(stale && readlinkSync(lock) === prior, busy)
    unlinkSync(lock)
  }
  symlinkSync(owner, lock)
  try {
    return await action()
  } finally {
    if (present(lock)?.isSymbolicLink() && readlinkSync(lock) === owner) unlinkSync(lock)
  }
}

export async function withTempDir<T>(
  action: (work: string) => T | Promise<T>,
  parent = tempBase,
): Promise<T> {
  mkdirSync(parent, { recursive: true })
  const work = mkdtempSync(join(parent, '.skill-work-'))
  try {
    return await action(work)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// Lock + same-filesystem temp directory under ~/.agents for atomic skill swaps.
export async function withWork<T>(action: (work: string) => T | Promise<T>): Promise<T> {
  return withLock(() => withTempDir(action, root))
}

// Lock-free temporary workspace outside ~/.agents for read-only previews and remote staging.
export async function withReadWork<T>(action: (work: string) => T | Promise<T>): Promise<T> {
  ensureRoot()
  return withTempDir(action, tempBase)
}
