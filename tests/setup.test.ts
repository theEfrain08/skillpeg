import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { executable, json, repo, sandbox, snapshot, text, write } from './fixture.ts'

function installation(t: TestContext) {
  const f = sandbox(t)
  const skill = join(f.root, 'skills/skillpeg')
  const bin = join(f.home, '.local/bin/sp')
  const fullBin = join(dirname(bin), 'skillpeg')
  const completion = join(f.home, '.oh-my-zsh/custom/completions/_sp')
  const fullCompletion = join(dirname(completion), '_skillpeg')
  const oldBin = join(dirname(bin), 'oms')
  const oldCompletion = join(dirname(completion), '_oms')
  const checkout = join(f.home, '.local/share/skillpeg')
  const setup = (...args: string[]) => f.run(f.home, 0, executable, 'setup', ...args)
  const fail = (...args: string[]) => f.run(f.home, 1, executable, 'setup', ...args, '--apply')
  return { ...f, skill, bin, fullBin, completion, fullCompletion, oldBin, oldCompletion, checkout, setup, fail }
}

// A dangling shortcut still occupies its name and must count as present.
const missing = (path: string) => !lstatSync(path, { throwIfNoEntry: false })

function offline(t: TestContext) {
  const f = installation(t)
  for (const name of [
    '.gitignore',
    'bin',
    'package.json',
    'package-lock.json',
    'src',
    'agents',
    'completions',
    'SKILL.md',
  ]) {
    cpSync(join(repo, name), join(f.source, name), { recursive: true })
  }
  f.commit()
  // Reuse the cache populated by npm ci. Neither registry nor GitHub access is required here.
  f.env.npm_config_cache = execFileSync('npm', ['config', 'get', 'cache'], { encoding: 'utf8' }).trim()
  f.env.npm_config_offline = 'true'
  const bootstrap = (code: number, ...args: string[]) =>
    f.run(f.home, code, process.execPath, join(f.source, 'bin/skillpeg.mjs'), ...args)
  return { ...f, bootstrap }
}

test('local setup preview, repeat setup, and optional completions never rewrite settings', (t) => {
  const f = installation(t)
  assert.match(f.setup('--zsh'), /Preview only/)
  assert.ok(!existsSync(f.root) && !existsSync(f.bin))
  f.setup('--apply')
  assert.equal(realpathSync(f.skill), repo)
  assert.equal(realpathSync(f.bin), executable)
  assert.equal(realpathSync(f.fullBin), executable)
  assert.ok(missing(f.completion) && missing(f.fullCompletion))
  assert.match(f.run(f.home, 0, f.bin, 'ls'), /skillpeg  Manager/)
  assert.equal(f.run(f.home, 0, f.bin, 'ls'), f.run(f.home, 0, f.fullBin, 'list'))
  assert.match(f.run(f.home, 0, f.bin, '--help'), /^Usage: sp /)
  const files = ['skills.json', 'overrides.json', 'projects.json', 'mcp.json'].map((file) =>
    join(f.root, file),
  )
  write(files[1], '{"example": {}}\n')
  write(files[2], '{}')
  write(files[3], '{ }')
  const before = snapshot(...files)
  f.setup('--apply', '--zsh')
  assert.equal(realpathSync(f.completion), join(repo, 'completions/_sp'))
  assert.equal(realpathSync(f.fullCompletion), join(repo, 'completions/_skillpeg'))
  assert.deepEqual(snapshot(...files), before)
  assert.ok(missing(f.oldBin) && missing(f.oldCompletion))
})

test('conflicts and foreign registries abort before creating links', (t) => {
  const f = installation(t)
  mkdirSync(dirname(f.bin), { recursive: true })
  symlinkSync('missing', f.bin)
  assert.match(f.fail(), /Target already exists/)
  assert.equal(readlinkSync(f.bin), 'missing')
  assert.ok(!existsSync(f.root))
  unlinkSync(f.bin)
  const registry = join(f.root, 'skills.json')
  write(registry, '{"entries":[]}')
  f.fail()
  assert.equal(text(registry), '{"entries":[]}')
  assert.ok(!existsSync(f.bin) && !existsSync(f.skill))
})

test('legacy migration retires recognized command and completion links', (t) => {
  const f = installation(t)
  const legacy = join(f.root, 'skills/oh-my-skills')
  for (const path of [legacy, f.oldBin, f.oldCompletion]) mkdirSync(dirname(path), { recursive: true })
  symlinkSync(repo, legacy)
  symlinkSync(join(repo, '.venv/bin/oms'), f.oldBin)
  symlinkSync(join(legacy, 'completions/_oms'), f.oldCompletion)
  const original = readlinkSync(f.oldBin)
  assert.match(f.setup(), /Remove obsolete symlink/)
  assert.equal(readlinkSync(f.oldBin), original)
  f.setup('--apply')
  assert.ok(missing(legacy) && missing(f.oldBin) && missing(f.oldCompletion))
  assert.equal(realpathSync(f.completion), join(repo, 'completions/_sp'))
  f.setup('--apply')
  assert.match(f.run(f.home, 0, f.bin, 'ls'), /Manager/)
})

test('a Node installation without a legacy skill link upgrades both shortcuts on repeat setup', (t) => {
  const f = installation(t)
  f.setup('--apply', '--zsh')
  unlinkSync(f.bin)
  unlinkSync(f.completion)
  symlinkSync(executable, f.oldBin)
  symlinkSync(join(repo, 'completions/_oms'), f.oldCompletion)
  const preview = f.setup()
  for (const path of [f.oldBin, f.oldCompletion, f.bin, f.completion]) assert.ok(preview.includes(path))
  assert.ok(missing(f.bin) && missing(f.completion))
  assert.equal(readlinkSync(f.oldBin), executable)
  assert.equal(readlinkSync(f.oldCompletion), join(repo, 'completions/_oms'))
  f.setup('--apply')
  assert.equal(realpathSync(f.bin), executable)
  assert.equal(realpathSync(f.completion), join(repo, 'completions/_sp'))
  assert.ok(missing(f.oldBin) && missing(f.oldCompletion))
  assert.doesNotMatch(f.setup(), /Create symlink|Remove obsolete symlink/)
})

test('a completion conflict stops the entire migration before removing shortcuts', (t) => {
  const f = installation(t)
  mkdirSync(dirname(f.oldBin), { recursive: true })
  symlinkSync(executable, f.oldBin)
  write(f.completion, 'custom completion')
  symlinkSync(join(repo, 'completions/_oms'), f.oldCompletion)
  assert.match(f.fail(), /Target already exists/)
  assert.equal(text(f.completion), 'custom completion')
  assert.equal(readlinkSync(f.oldBin), executable)
  assert.equal(readlinkSync(f.oldCompletion), join(repo, 'completions/_oms'))
  assert.ok(missing(f.bin) && missing(f.skill))
})

test('legacy scripts are retired but unrelated files and symlinks are preserved', (t) => {
  const f = installation(t)
  const legacy = join(f.root, 'skills/oh-my-skills')
  mkdirSync(dirname(legacy), { recursive: true })
  mkdirSync(dirname(f.oldBin), { recursive: true })
  symlinkSync(repo, legacy)
  symlinkSync(join(legacy, 'scripts/manage.py'), f.oldBin)
  f.setup('--apply')
  assert.ok(missing(f.oldBin))
  write(f.oldBin, 'unrelated')
  mkdirSync(dirname(f.oldCompletion), { recursive: true })
  symlinkSync('other-completion', f.oldCompletion)
  f.setup('--apply')
  assert.equal(text(f.oldBin), 'unrelated')
  assert.equal(readlinkSync(f.oldCompletion), 'other-completion')
  assert.ok(missing(f.completion))
  unlinkSync(f.oldBin)
  symlinkSync('other-tool', f.oldBin)
  f.setup('--apply', '--zsh')
  assert.equal(readlinkSync(f.oldBin), 'other-tool')
  assert.equal(readlinkSync(f.oldCompletion), 'other-completion')
})

test('offline one-command install, self-update, repair and fast-forward', (t) => {
  const f = offline(t)
  assert.match(f.bootstrap(0, '--preview'), /Preview only/)
  assert.ok(!existsSync(f.checkout))
  f.bootstrap(0, '--zsh')
  assert.equal(realpathSync(f.skill), f.checkout)
  assert.equal(realpathSync(f.bin), join(f.checkout, 'dist/skillpeg.cjs'))
  assert.equal(realpathSync(f.completion), join(f.checkout, 'completions/_sp'))
  assert.equal(realpathSync(f.fullCompletion), join(f.checkout, 'completions/_skillpeg'))
  const first = f.git(f.checkout, 'rev-parse', 'HEAD')
  const prefs = join(f.root, 'overrides.json')
  write(prefs, '{"example": {}}')
  write(join(f.source, 'README.md'), 'another revision')
  const target = f.commit()
  assert.ok(f.run(f.home, 0, f.bin, 'self-update').includes(target))
  assert.equal(f.git(f.checkout, 'rev-parse', 'HEAD'), first)
  f.run(f.home, 0, f.bin, 'self-update', '--apply')
  assert.equal(f.git(f.checkout, 'rev-parse', 'HEAD'), target)
  unlinkSync(f.bin)
  unlinkSync(f.completion)
  rmSync(join(f.checkout, 'dist'), { recursive: true })
  f.bootstrap(0)
  assert.equal(realpathSync(f.completion), join(f.checkout, 'completions/_sp'))
  assert.match(f.run(f.home, 0, f.bin, 'list'), /Manager/)
  assert.equal(text(prefs), '{"example": {}}')
})

test('custom checkout, dirty worktrees, divergent commits and other branches are protected', (t) => {
  const f = offline(t)
  const path = join(f.home, 'custom checkout')
  f.bootstrap(0, '--dir', path)
  assert.equal(realpathSync(f.skill), path)
  assert.match(f.bootstrap(1, '--dir', f.checkout), /already points/)
  write(join(path, 'local'), 'keep')
  assert.match(f.bootstrap(1), /Local changes/)
  f.git(path, 'add', 'local')
  assert.match(f.bootstrap(1), /Local changes/)
  f.git(path, 'commit', '-qm', 'local')
  assert.match(f.bootstrap(1), /fast-forward/)
  f.git(path, 'checkout', '-qb', 'feature')
  assert.match(f.bootstrap(1), /main/)
  assert.equal(text(join(path, 'local')), 'keep')
  assert.ok(!existsSync(f.checkout))
})

test('bootstrap refuses unrelated directories and unexpected origins', (t) => {
  const f = offline(t)
  mkdirSync(f.checkout, { recursive: true })
  assert.match(f.bootstrap(1), /Expected a SkillPeg checkout/)
  f.git(f.checkout, 'init', '-qb', 'main')
  f.git(f.checkout, 'remote', 'add', 'origin', 'https://example.invalid/other.git')
  assert.match(f.bootstrap(1), /Unexpected origin/)
  assert.ok(!existsSync(f.skill) && !existsSync(f.bin))
})

test('migrating a checkout from the old GitHub URL preserves the installed checkout and preferences', (t) => {
  const f = offline(t)
  const oldRepo = join(f.home, 'old checkout')
  const legacy = join(f.root, 'skills/oh-my-skills')
  const alias = join(dirname(f.bin), 'oms')
  f.git(f.home, 'clone', '--quiet', f.source, oldRepo)
  f.git(oldRepo, 'remote', 'set-url', 'origin', 'https://github.com/theEfrain08/oh-my-skills.git')
  mkdirSync(dirname(legacy), { recursive: true })
  mkdirSync(dirname(alias), { recursive: true })
  symlinkSync(oldRepo, legacy)
  symlinkSync(join(oldRepo, '.venv/bin/oms'), alias)
  const prefs = join(f.root, 'overrides.json')
  write(prefs, '{"demo":{"policy":{"allow_implicit_invocation":false}}}\n')
  const before = text(prefs)
  write(join(f.source, 'README.md'), 'current main')
  const target = f.commit()
  f.bootstrap(0)
  assert.equal(
    f.git(oldRepo, 'config', '--get', 'remote.origin.url'),
    'https://github.com/theEfrain08/skillpeg.git',
  )
  assert.equal(f.git(oldRepo, 'rev-parse', 'origin/main'), target)
  assert.equal(realpathSync(f.skill), oldRepo)
  assert.ok(missing(alias))
  assert.equal(text(prefs), before)
  assert.equal(f.run(f.home, 0, f.bin, '--version').trim(), json(join(repo, 'package.json')).version)
})
