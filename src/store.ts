import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const home = realpathSync(homedir())
export const root = canonical(join(home, '.agents'))
export const tempBase = canonical(tmpdir())
export const scopes = { global: join(root, 'skills'), library: join(root, 'library') }
export type Scope = keyof typeof scopes
export const files = {
  skills: join(root, 'skills.json'),
  overrides: join(root, 'overrides.json'),
  projects: join(root, 'projects.json'),
  mcp: join(root, 'mcp.json'),
}
export const sha = /^[0-9a-f]{40}$/
export const digestPattern = /^[0-9a-f]{64}$/
export const present = (path: string) => lstatSync(path, { throwIfNoEntry: false })
export const isObject = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)
export const strings = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string' && s.length > 0)
export const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export const pretty = (data: unknown) => JSON.stringify(data, null, 2) + '\n'
export const utf8 = (raw: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)

export function ensure(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}

export function validName(name: string): string {
  ensure(
    typeof name === 'string' &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) &&
      name.length <= 64 &&
      name !== 'skillpeg' &&
      name !== 'oh-my-skills',
    `Skill name '${name}' is invalid or reserved.`,
  )
  return name
}

export function expand(path: string): string {
  return resolve(path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path)
}

// realpath also for paths whose final components have yet to be created.
export function canonical(path: string): string {
  let existing = resolve(path)
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing)
  return realpathSync(existing) + resolve(path).slice(existing.length)
}

export function checked(path: string): string {
  ensure(
    canonical(dirname(path)) === dirname(path),
    `A parent directory is a symlink. Refusing to access ${path}`,
  )
  return path
}

export function read(path: string): string | null {
  const info = present(checked(path))
  if (!info) return null
  ensure(info.isFile(), `Refusing to access a symlink or non-regular file: ${path}`)
  return utf8(readFileSync(path))
}

export function parseJSON(text: string): unknown {
  // JSON.parse alone silently accepts duplicate keys, including escaped equivalents, and unsafe integers.
  const value = JSON.parse(text)
  const stack: { kind: 'obj' | 'arr'; expectKey: boolean; keys?: Set<string> }[] = []
  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text.charCodeAt(i)
    if (ch <= 32) {
      i++
      continue
    }
    if (ch === 123) {
      // '{'
      stack.push({ kind: 'obj', expectKey: true, keys: new Set() })
      i++
    } else if (ch === 125) {
      // '}'
      stack.pop()
      const top = stack.at(-1)
      if (top?.kind === 'obj') top.expectKey = false
      i++
    } else if (ch === 91) {
      // '['
      stack.push({ kind: 'arr', expectKey: false })
      i++
    } else if (ch === 93) {
      // ']'
      stack.pop()
      const top = stack.at(-1)
      if (top?.kind === 'obj') top.expectKey = false
      i++
    } else if (ch === 44) {
      // ','
      const top = stack.at(-1)
      if (top?.kind === 'obj') top.expectKey = true
      i++
    } else if (ch === 58) {
      // ':'
      const top = stack.at(-1)
      if (top?.kind === 'obj') top.expectKey = false
      i++
    } else if (ch === 34) {
      // '"'
      const start = i++
      let escaped = false
      while (i < n) {
        const c = text.charCodeAt(i++)
        if (c === 92) {
          escaped = true
          i++
        } else if (c === 34) break
      }
      const top = stack.at(-1)
      if (top?.kind === 'obj' && top.expectKey) {
        const key = escaped ? (JSON.parse(text.slice(start, i)) as string) : text.slice(start + 1, i - 1)
        ensure(!top.keys!.has(key), 'Duplicate keys in a JSON object.')
        top.keys!.add(key)
      }
    } else if (ch === 45 || (ch >= 48 && ch <= 57)) {
      const start = i++
      while (i < n) {
        const c = text.charCodeAt(i)
        if ((c >= 48 && c <= 57) || c === 46 || c === 101 || c === 69 || c === 43 || c === 45) i++
        else break
      }
      const raw = text.slice(start, i)
      const num = Number(raw)
      ensure(
        Number.isFinite(num) &&
          (!Number.isInteger(num) ||
            (Number.isSafeInteger(num) &&
              (!/^-?\d+$/.test(raw) || raw === '-0' || String(num) === raw))),
        'A JSON number cannot be represented safely. Keeping the original file.',
      )
    } else {
      i++
    }
  }
  return value
}

export function objectFile(path: string, raw = read(path)): Record<string, unknown> {
  const data = raw === null ? {} : parseJSON(raw)
  ensure(isObject(data), `${path} must contain a JSON object.`)
  return data
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  )
}

export const registryText = (value: unknown) => pretty(sorted(value))

// Keep byte-compatible SHA-256 inputs for overrides and MCP records from legacy installations.
export function legacyJSON(data: unknown): string {
  if (isObject(data))
    return (
      '{' +
      Object.keys(data)
        .sort()
        .map((key) => legacyJSON(key) + ': ' + legacyJSON(data[key]))
        .join(', ') +
      '}'
    )
  if (Array.isArray(data)) return '[' + data.map(legacyJSON).join(', ') + ']'
  return JSON.stringify(data).replace(
    /[\x7f-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

export function writeAtomic(path: string, text: string, mode = 0o600): void {
  const temp = join(dirname(checked(path)), '.skillpeg-' + randomUUID())
  const fd = openSync(temp, 'wx', mode)
  try {
    try {
      fchmodSync(fd, mode)
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
