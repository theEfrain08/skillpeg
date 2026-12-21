import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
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
  const bin = join(f.home, '.local/bin/skillpeg')
  const completion = join(f.home, '.oh-my-zsh/custom/completions/_skillpeg')
  const checkout = join(f.home, '.local/share/skillpeg')
  const setup = (...args: string[]) => f.run(f.home, 0, executable, 'setup', ...args)
  const fail = (...args: string[]) => f.run(f.home, 1, executable, 'setup', ...args, '--apply')
  return { ...f, skill, bin, completion, checkout, setup, fail }
}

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
  assert.ok(!existsSync(f.completion))
  assert.match(f.run(f.home, 0, f.bin, 'ls'), /skillpeg  Manager/)
  const files = ['skills.json', 'overrides.json', 'projects.json', 'mcp.json'].map((file) =>
    join(f.root, file),
  )
  write(files[1], '{"example": {}}\n')
  write(files[2], '{}')
  write(files[3], '{ }')
  const before = snapshot(...files)
  f.setup('--apply', '--zsh')
  assert.equal(realpathSync(f.completion), join(repo, 'completions/_skillpeg'))
  assert.deepEqual(snapshot(...files), before)
  assert.ok(!existsSync(join(f.home, '.local/bin/oms')))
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

test('legacy migration recognizes only known command and completion targets', (t) => {
  const f = installation(t)
  const legacy = join(f.root, 'skills/oh-my-skills')
  const command = join(dirname(f.bin), 'oms')
  const tab = join(dirname(f.completion), '_oms')
  for (const path of [legacy, command, tab]) mkdirSync(dirname(path), { recursive: true })
  symlinkSync(repo, legacy)
  symlinkSync(join(repo, '.venv/bin/oms'), command)
  symlinkSync(join(legacy, 'completions/_oms'), tab)
  const original = readlinkSync(command)
  assert.match(f.setup(), /Upgrade command symlink/)
  assert.equal(readlinkSync(command), original)
  f.setup('--apply')
  assert.equal(realpathSync(command), executable)
  assert.equal(realpathSync(tab), join(repo, 'completions/_oms'))
  assert.ok(!existsSync(legacy) && existsSync(f.completion))
  f.setup('--apply')
  assert.match(f.run(f.home, 0, command, 'ls'), /Manager/)
})

test('legacy scripts are migrated but unrelated commands are never taken over', (t) => {
  const f = installation(t)
  const legacy = join(f.root, 'skills/oh-my-skills')
  const command = join(dirname(f.bin), 'oms')
  mkdirSync(dirname(legacy), { recursive: true })
  mkdirSync(dirname(command), { recursive: true })
  symlinkSync(repo, legacy)
  symlinkSync(join(legacy, 'scripts/manage.py'), command)
  f.setup('--apply')
  assert.equal(realpathSync(command), executable)
  unlinkSync(command)
  write(command, 'unrelated')
  f.setup('--apply')
  assert.equal(text(command), 'unrelated')
})

test('offline one-command install, self-update, repair and fast-forward', (t) => {
  const f = offline(t)
  assert.match(f.bootstrap(0, '--preview'), /Preview only/)
  assert.ok(!existsSync(f.checkout))
  f.bootstrap(0, '--zsh')
  assert.equal(realpathSync(f.skill), f.checkout)
  assert.equal(realpathSync(f.bin), join(f.checkout, 'dist/skillpeg.cjs'))
  assert.equal(realpathSync(f.completion), join(f.checkout, 'completions/_skillpeg'))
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
  rmSync(join(f.checkout, 'dist'), { recursive: true })
  f.bootstrap(0)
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
  assert.equal(realpathSync(alias), realpathSync(f.bin))
  assert.equal(text(prefs), before)
  assert.equal(f.run(f.home, 0, alias, '--version').trim(), json(join(repo, 'package.json')).version)
})
