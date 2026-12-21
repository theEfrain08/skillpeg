import {
  type BigIntStats,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { checked, ensure, message, present, read, writeAtomic } from './store.ts'

type Change = { before: string | null; after: string | null }
type Link = { path: string; target: string; identity?: BigIntStats }
type Undo = (() => void)[]

function parent(path: string, undo: Undo): void {
  const directory = dirname(checked(path))
  if (present(directory)) return
  parent(directory, undo)
  mkdirSync(directory, { mode: 0o700 })
  undo.push(() => {
    try {
      rmdirSync(checked(directory))
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  })
}

function remove(link: Link): void {
  const { path, target, identity } = link
  const now = lstatSync(checked(path), { bigint: true })
  ensure(
    now.isSymbolicLink() &&
      identity &&
      now.ino === identity.ino &&
      now.dev === identity.dev &&
      now.ctimeNs === identity.ctimeNs &&
      readlinkSync(path) === target,
    `The link was replaced. Leaving it unchanged. Check ${path}`,
  )
  unlinkSync(path)
}

export function transaction(execute: (undo: Undo) => void): void {
  const undo: Undo = []
  try {
    execute(undo)
  } catch (error) {
    const issues: string[] = []
    for (const rollback of undo.reverse()) {
      try {
        rollback()
      } catch (failure) {
        issues.push(message(failure))
      }
    }
    if (issues.length) throw new Error([message(error), ...issues].join('\n'))
    throw error
  }
}

// Collect changes before touching any client. Recheck each file and link on apply and rollback.
export class Plan {
  readonly links: Link[] = []
  readonly files = new Map<string, Change>()

  link(path: string, target: string): void {
    this.links.push({ path, target })
  }

  unlink(path: string): void {
    const identity = lstatSync(checked(path), { bigint: true })
    this.links.push({ path, target: readlinkSync(path), identity })
  }

  change(path: string, before: string | null, after: string | null, quiet = false): void {
    const pending = this.files.get(path)
    if (pending) {
      ensure(pending.after === before, `Conflicting changes in this batch for ${path}`)
      before = pending.before
    }
    if (before === after) {
      this.files.delete(path)
      return
    }
    this.files.set(path, { before, after })
    if (!quiet) console.log(after === null ? '  Delete' : '  Write', path)
  }

  apply(): void {
    transaction((undo) => {
      for (const link of this.links) {
        const { path, target } = link
        if (link.identity) {
          remove(link)
          undo.push(() => symlinkSync(target, checked(path)))
        } else {
          parent(path, undo)
          symlinkSync(target, path)
          const identity = lstatSync(path, { bigint: true })
          undo.push(() => remove({ path, target, identity }))
        }
      }
      for (const [path, { before, after }] of this.files) {
        ensure(read(path) === before, `File changed. Preview again: ${path}`)
        const mode = before === null ? 0o600 : lstatSync(path).mode & 0o777
        if (after === null) unlinkSync(path)
        else {
          parent(path, undo)
          writeAtomic(path, after, mode)
        }
        undo.push(() => {
          ensure(
            read(path) === after,
            `Another process modified this file. Leaving it unchanged. Check ${path}`,
          )
          if (before === null) unlinkSync(path)
          else writeAtomic(path, before, mode)
        })
        ensure(read(path) === after, `File changed after writing. Check ${path}`)
      }
    })
  }
}
