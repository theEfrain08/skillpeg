import { createRequire } from 'node:module'
import type * as YamlModule from 'yaml'

let cached: typeof YamlModule | undefined

export function loadYaml(): typeof YamlModule {
  if (cached) return cached
  const req = typeof require === 'function' ? require : createRequire(import.meta.url)
  try {
    cached = req('./yaml.cjs') as typeof YamlModule
  } catch {
    cached = req('yaml') as typeof YamlModule
  }
  return cached
}
