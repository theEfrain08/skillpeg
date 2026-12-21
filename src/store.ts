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
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { visit } from 'jsonc-parser'

export const home = realpathSync(homedir())
export const root = canonical(join(home, '.agents'))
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
  // JSON.parse alone silently accepts duplicate keys, including escaped equivalents.
  const keys: Set<string>[] = []
  visit(text, {
    onObjectBegin() {
      keys.push(new Set())
    },
    onObjectProperty(key) {
      const current = keys.at(-1)!
      ensure(!current.has(key), 'Duplicate keys in a JSON object.')
      current.add(key)
    },
    onObjectEnd() {
      keys.pop()
    },
    onLiteralValue(value) {
      if (typeof value === 'number') {
        ensure(
          Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
          'A JSON number cannot be represented safely. Keeping the original file.',
        )
      }
    },
  })
  return JSON.parse(text)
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
