import { existsSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ensure, present, root, scopes } from './store.ts'

// An exclusive symlink publishes the PID atomically and works on both macOS and Linux.
export async function withWork(action: (work: string) => void | Promise<unknown>): Promise<void> {
  for (const folder of Object.values(scopes)) {
    ensure(!present(folder)?.isSymbolicLink(), `Unsafe directory path: ${folder}`)
  }
  ensure(existsSync(root), 'Run the SkillPeg installer first.')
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
    const work = mkdtempSync(join(root, '.skill-work-'))
    try {
      await action(work)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  } finally {
    if (present(lock)?.isSymbolicLink() && readlinkSync(lock) === owner) unlinkSync(lock)
  }
}
