import { createRequire } from 'node:module'
import type * as TomlModule from 'toml-eslint-parser'

let cached: typeof TomlModule | undefined

export function loadToml(): typeof TomlModule {
  if (cached) return cached
  const req = typeof require === 'function' ? require : createRequire(import.meta.url)
  try {
    cached = req('./toml.cjs') as typeof TomlModule
  } catch {
    cached = req('toml-eslint-parser') as typeof TomlModule
  }
  return cached
}
