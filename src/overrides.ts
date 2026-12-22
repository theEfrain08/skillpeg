import { mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadYaml } from './lazy-yaml.ts'
import { digest, ensure, files, isObject, legacyJSON, objectFile, present, read, validName } from './store.ts'
import { type Skill, treeId } from './skills.ts'

const policy = 'policy.allow_implicit_invocation'
export const fields = [
  policy,
  'interface.display_name',
  'interface.short_description',
  'interface.default_prompt',
  'interface.brand_color',
]
export type Settings = Record<string, Record<string, string | boolean>>
export type Preferences = Record<string, Settings>
export type Edits = { clear?: boolean; set?: [string, string][]; unset?: string[] }

export function validateSettings(settings: unknown): asserts settings is Settings {
  ensure(isObject(settings), 'Overrides for each skill must be a JSON object.')
  for (const [section, values] of Object.entries(settings)) {
    ensure(
      ['interface', 'policy'].includes(section) && isObject(values) && Object.keys(values).length,
      `Invalid or empty override section: ${section}`,
    )
    for (const [key, value] of Object.entries(values)) {
      const field = section + '.' + key
      ensure(fields.includes(field), `Unsupported override field: ${field}`)
      if (field === policy) ensure(typeof value === 'boolean', `${field} accepts only true or false.`)
      else {
        ensure(
          typeof value === 'string' && value.trim() && !value.includes('\0'),
          `${field} requires a nonempty string.`,
        )
        if (field === 'interface.brand_color')
          ensure(/^#[0-9a-fA-F]{6}$/.test(value), 'Use #RRGGBB for the brand color.')
      }
    }
  }
}

export function preferences(): Preferences {
  const raw = read(files.overrides)
  ensure(raw !== null, 'Missing overrides.json. Run the SkillPeg installer first.')
  const data = objectFile(files.overrides, raw)
  for (const [name, settings] of Object.entries(data)) {
    validName(name)
    validateSettings(settings)
  }
  return Object.assign(Object.create(null), data)
}

export function edit(settings: Settings, { clear, set = [], unset = [] }: Edits): Settings {
  if (clear) {
    ensure(!set.length && !unset.length, 'Cannot combine --clear with --set or --unset.')
    return {}
  }
  const result = structuredClone(settings)
  const seen = new Set<string>()
  for (const [field, value] of [...set, ...unset.map((f) => [f] as const)]) {
    ensure(fields.includes(field) && !seen.has(field), `Unsupported or duplicate field: ${field}`)
    seen.add(field)
    const [section, key] = field.split('.')
    if (value === undefined) {
      delete result[section]?.[key]
      if (!Object.keys(result[section] ?? {}).length) delete result[section]
    } else {
      result[section] ??= {}
      result[section][key] = field === policy && ['true', 'false'].includes(value) ? value === 'true' : value
    }
  }
  validateSettings(result)
  return result
}

export function settingsHash(settings?: Settings): string | undefined {
  return settings && Object.keys(settings).length ? digest(legacyJSON(settings)) : undefined
}

export function trigger(folder: string): string {
  try {
    const raw = read(join(folder, 'agents/openai.yaml'))
    if (raw === null) return 'Auto'
    const { parse } = loadYaml()
    const doc = parse(raw, { maxAliasCount: 50 }) ?? {}
    if (!isObject(doc) || ('policy' in doc && !isObject(doc.policy))) return 'Unknown policy'
    return isObject(doc.policy) && doc.policy.allow_implicit_invocation === false ? 'Manual' : 'Auto'
  } catch {
    return 'Unknown policy'
  }
}

export function merge(text: string, settings: Settings): string {
  const { Document, Scalar, isAlias, isMap, isNode, parseDocument, visit } = loadYaml()
  const empty = text.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('#'))
  const doc = empty ? new Document({}) : parseDocument(text)
  ensure(!doc.errors.length, 'Could not merge openai.yaml. No changes applied.')
  visit(doc, (_, item) => {
    ensure(
      !isAlias(item) && !(isNode(item) && item.tag),
      'Review aliases or explicit tags in openai.yaml manually before continuing.',
    )
  })
  ensure(isMap(doc.contents), 'openai.yaml must contain a mapping.')
  for (const section of ['interface', 'policy', 'dependencies']) {
    ensure(!doc.has(section) || isMap(doc.get(section, true)), `${section} in openai.yaml must be a mapping.`)
  }
  for (const [section, values] of Object.entries(settings)) {
    if (!doc.has(section)) doc.set(section, doc.createNode({}))
    for (const [key, value] of Object.entries(values)) {
      const node = new Scalar(value)
      if (typeof value === 'string') node.type = Scalar.QUOTE_DOUBLE
      const previous = doc.getIn([section, key], true)
      if (isNode(previous)) {
        node.comment = previous.comment
        node.commentBefore = previous.commentBefore
      }
      doc.setIn([section, key], node)
    }
  }
  const prefix = empty && text.trim() ? text.trimEnd() + '\n' : ''
  return prefix + doc.toString({ lineWidth: 0 })
}

// Only edit a staged copy. Recover the exact upstream bytes and verify the tree before each merge.
export function render(folder: string, skill: Skill, settings: Settings, verifiedTree?: string): Skill {
  validateSettings(settings)
  const { overrideBase: base, overrideHash: previous, ...rest } = skill
  const hash = settingsHash(settings)
  if (!hash && !base) return skill
  const currentHash = verifiedTree ?? treeId(folder)
  ensure(currentHash === skill.hash, 'Directory contents differ from the registry. Merge stopped.')
  const agents = join(folder, 'agents')
  const path = join(agents, 'openai.yaml')
  if (base) {
    if (base.yaml === null) {
      unlinkSync(path)
      if (!base.agentsDir) rmdirSync(agents)
    } else writeFileSync(path, base.yaml)
    ensure(
      treeId(folder) === skill.tree,
      'The original settings do not match the upstream tree hash. Merge stopped.',
    )
  } else {
    ensure(
      currentHash === skill.tree,
      'The original settings do not match the upstream tree hash. Merge stopped.',
    )
  }
  const result: Skill = rest
  if (hash) {
    const original = read(path)
    result.overrideBase = { agentsDir: !!present(agents), yaml: original }
    result.overrideHash = hash
    const updated = merge(original ?? '', settings)
    mkdirSync(agents, { recursive: true })
    writeFileSync(path, updated)
  }
  result.hash = treeId(folder)
  return result
}
