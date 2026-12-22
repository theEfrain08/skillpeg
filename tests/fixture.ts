import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

export const repo = dirname(import.meta.dirname)
export const executable = join(repo, 'dist/skillpeg.cjs')
export const remote = 'https://github.com/theEfrain08/skillpeg.git'
export const url = 'https://example.org/mcp'
export const policy = 'policy.allow_implicit_invocation'
export const display = 'interface.display_name'
export const upstream = `# upstream
interface:
  display_name: "Second"
  short_description: "keep this"
policy:
  allow_implicit_invocation: true
dependencies:
  tools:
    - type: "mcp"
      value: "fixture"
`
export const skillText = (name: string) => `---\nname: ${name}\ndescription: Fixture\n---\n`
export const text = (file: string) => readFileSync(file, 'utf8')
export const json = (file: string) => JSON.parse(text(file))
export const snapshot = (...files: string[]) => files.map((f) => (existsSync(f) ? text(f) : null))
export function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}

export function sandbox(t: TestContext, initSource = true) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'skillpeg-test-')))
  t.after(() => {
    try {
      const directory = join(base, 'home/.agents')
      if (existsSync(directory))
        assert.deepEqual(
          readdirSync(directory).filter(
            (p) => p.startsWith('.skill-work-') || p === '.skillpeg.lock' || p === 'backups',
          ),
          [],
        )
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
  const home = join(base, 'home')
  mkdirSync(home)
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: join(home, '.cache'),
    NO_COLOR: '1',
    COLUMNS: '100',
    GIT_TERMINAL_PROMPT: '0',
  }
  const root = join(home, '.agents')
  const source = join(base, 'remote')
  mkdirSync(source)
  write(
    join(home, '.gitconfig'),
    `[url "${pathToFileURL(source).href}"]
  insteadOf = https://github.com/example/demo.git
  insteadOf = ${remote}
[protocol]
  allow = never
[protocol "file"]
  allow = always
[user]
  name = Test
  email = test@example.invalid
`,
  )
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  const run = (cwd: string, code: number, file: string, ...args: string[]) => {
    const result = spawnSync(file, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.error) throw result.error
    assert.equal(result.status, code, [file, ...args].join(' ') + '\n' + result.stderr + result.stdout)
    return result.stdout + result.stderr
  }
  const commit = (label = 'revision') => {
    git(source, 'add', '.')
    git(source, 'commit', '-qm', label)
    return git(source, 'rev-parse', 'HEAD')
  }
  if (initSource) git(source, 'init', '-qb', 'main')
  return { base, home, env, root, source, git, run, commit }
}

type Template = { base: string; first: string; second: string }
const templates = new Map<boolean, Template>()

function getTemplate(library: boolean): Template {
  const cached = templates.get(library)
  if (cached) return cached
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'skillpeg-tpl-')))
  process.once('exit', () => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home')
  const root = join(home, '.agents')
  const source = join(base, 'remote')
  const project = join(base, 'project')
  mkdirSync(home)
  mkdirSync(source)
  mkdirSync(project)
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: join(home, '.cache'),
    NO_COLOR: '1',
    COLUMNS: '100',
    GIT_TERMINAL_PROMPT: '0',
  }
  write(
    join(home, '.gitconfig'),
    `[url "${pathToFileURL(source).href}"]
  insteadOf = https://github.com/example/demo.git
  insteadOf = ${remote}
[protocol]
  allow = never
[protocol "file"]
  allow = always
[user]
  name = Test
  email = test@example.invalid
`,
  )
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  git(source, 'init', '-qb', 'main')
  git(project, 'init', '-qb', 'main')
  write(join(root, 'skills.json'), '{}')
  write(join(root, 'overrides.json'), '{}')
  write(join(source, 'SKILL.md'), skillText('demo'))
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'first')
  const first = git(source, 'rev-parse', 'HEAD')
  write(join(source, 'agents/openai.yaml'), upstream)
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'second')
  const second = git(source, 'rev-parse', 'HEAD')
  const installed = spawnSync(
    executable,
    ['install', 'example/demo', '.', ...(library ? ['--library'] : []), '--apply', first],
    { cwd: project, env, encoding: 'utf8', timeout: 60_000 },
  )
  assert.equal(installed.status, 0, installed.stderr + installed.stdout)
  const tpl = { base, first, second }
  templates.set(library, tpl)
  return tpl
}

export function fixture(t: TestContext, library = false) {
  const tpl = getTemplate(library)
  const base = sandbox(t, false)
  const { root, home, source, run, commit } = base
  const registry = join(root, 'skills.json')
  const prefs = join(root, 'overrides.json')
  const records = join(root, 'projects.json')
  const servers = join(root, 'mcp.json')
  const project = join(base.base, 'Web Project 🚀 #1')
  const other = join(base.base, 'other')
  const link = join(project, '.agents/skills/demo')
  const manifest = join(project, '.agents/skills.json')
  const desktop = join(home, '.gemini/config/projects/example.json')
  const codex = join(project, '.codex/config.toml')
  const ag = join(project, '.agents/mcp_config.json')
  const exclude = join(project, '.git/info/exclude')
  const skill = join(root, 'skills/demo')
  const shared = join(root, 'library/demo')
  const yaml = join(library ? shared : skill, 'agents/openai.yaml')
  const folder = { folderUri: pathToFileURL(project).href }
  const resource = { folderUri: pathToFileURL(join(root, 'library')).href }
  const create = (...resources: unknown[]) => {
    const data = {
      id: 'example',
      name: 'Web Project 🚀',
      projectResources: { resources },
      environments: { environments: [{ resources: { resources: [{ gitFolder: folder }] } }] },
      permissionGrants: { v2Migrated: true },
      settings: { unrelated: true },
    }
    write(desktop, data)
    return data
  }
  cpSync(join(tpl.base, 'remote'), source, { recursive: true })
  cpSync(join(tpl.base, 'project'), project, { recursive: true })
  cpSync(join(tpl.base, 'home/.agents'), root, { recursive: true })
  mkdirSync(other)
  const { first, second } = tpl
  const cli = (...args: string[]) => run(project, 0, executable, ...args)
  const fail = (...args: string[]) => run(project, 1, executable, ...args)
  const apply = (...args: string[]) => cli(...args, '--apply')
  const define = (name = 'demo', address = url) => apply('mcp', 'set', name, address)
  const extra = () => {
    write(join(source, 'extra/SKILL.md'), skillText('extra'))
    cli('i', 'example/demo', 'extra', '--library', '--apply', commit('extra'))
  }
  return {
    ...base,
    registry,
    prefs,
    records,
    servers,
    project,
    other,
    link,
    manifest,
    desktop,
    codex,
    ag,
    exclude,
    skill,
    shared,
    yaml,
    folder,
    resource,
    create,
    first,
    second,
    cli,
    fail,
    apply,
    define,
    extra,
  }
}
