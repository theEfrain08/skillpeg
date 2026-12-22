import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { treeId } from '../src/skills.ts'
import { legacyJSON, parseJSON } from '../src/store.ts'
import {
  display,
  executable,
  fixture,
  json,
  policy,
  sandbox,
  skillText,
  snapshot,
  text,
  upstream,
  write,
} from './fixture.ts'

test('aliases preserve previews and reserved names', (t) => {
  const f = fixture(t)
  assert.match(f.cli('--help'), /sp /)
  assert.match(f.cli('mcp', 'link', '--help'), /sp mcp link/)
  assert.equal(f.cli('ls'), f.cli('list'))
  assert.equal(f.cli('chk'), f.cli('check'))
  for (const name of ['skillpeg', 'oh-my-skills', '../escape', 'a--b'])
    assert.match(f.fail('rm', name), /reserved/)
  const before = text(f.registry)
  assert.match(f.cli('rm', 'demo'), /Would uninstall/)
  assert.equal(text(f.registry), before)
  f.apply('rm', 'demo')
  assert.deepEqual(json(f.registry), {})
  assert.equal(existsSync(f.skill), false)
  f.cli('i', 'example/demo', '.', '--apply', f.first)
  assert.ok(existsSync(f.skill))
})

test('Git tree hash respects raw path bytes, nested directories and executable bits', (t) => {
  const f = sandbox(t)
  const path = join(f.source, 'a', 'run')
  write(path, 'fixture')
  write(join(f.source, 'a.b'), 'before a/')
  write(join(f.source, '📚'), 'books')
  chmodSync(path, 0o755)
  f.commit()
  const tree = f.git(f.source, 'rev-parse', 'HEAD^{tree}')
  const files = join(f.base, 'export')
  mkdirSync(files)
  f.git(f.source, 'checkout-index', '--all', '--prefix=' + files + '/')
  assert.equal(treeId(files), tree)
  chmodSync(join(files, 'a/run'), 0o644)
  assert.notEqual(treeId(files), tree)
  symlinkSync(path, join(files, 'symlink'))
  assert.throws(() => treeId(files), /Unsafe/)
})

test('upstream symlinks, invalid paths, invalid refs and short commits never install', (t) => {
  const f = fixture(t)
  symlinkSync('SKILL.md', join(f.source, 'unsafe'))
  const next = f.commit()
  assert.match(f.fail('up', 'demo', '--apply', next), /regular files/)
  for (const path of ['../secrets', 'a/.git', '/tmp', './bad', 'x//x']) {
    assert.match(f.fail('i', 'example/demo', path), /relative/)
  }
  assert.match(f.fail('i', 'example/demo', '.', '--ref', '..'), /Invalid Git/)
  assert.match(f.fail('up', 'demo', '--apply', '1234'), /40-character/)
  assert.equal(json(f.registry).demo.commit, f.first)
})

test('duplicate skill sources, renamed upstream skills and existing destinations are protected', (t) => {
  const f = fixture(t)
  write(join(f.source, 'SKILL.md'), skillText('renamed'))
  const next = f.commit()
  assert.match(f.fail('up', 'demo', '--apply', next), /name changed/)
  assert.match(f.fail('i', 'example/demo', '.', '--apply', next), /source is already registered/)
  write(join(f.shared, 'manual'), 'unchanged')
  assert.match(f.fail('sc', 'demo', 'library', '--apply'), /Target already exists/)
  assert.equal(text(join(f.shared, 'manual')), 'unchanged')
})

test('override preview is read-only and update restores the exact upstream file on clear', (t) => {
  const f = fixture(t)
  const before = snapshot(f.registry, f.prefs, f.yaml)
  f.cli('override', 'demo', '--set', policy, 'false')
  assert.deepEqual(snapshot(f.registry, f.prefs, f.yaml), before)
  f.apply('ov', 'demo', '--set', policy, 'false', '--set', display, 'Preference A')
  assert.match(f.cli('ls'), /Manual  Overrides/)
  assert.match(f.cli('up', 'demo'), /keep this/)
  f.cli('up', 'demo', '--apply', f.second)
  for (const value of [
    'Preference A',
    '# upstream',
    'keep this',
    'fixture',
    'allow_implicit_invocation: false',
  ]) {
    assert.ok(text(f.yaml).includes(value))
  }
  f.apply('ov', 'demo', '--unset', display)
  assert.match(text(f.yaml), /Second/)
  f.apply('ov', 'demo', '--set', display, 'Preference B', '--unset', policy)
  assert.match(text(f.yaml), /allow_implicit_invocation: true/)
  f.apply('ov', 'demo', '--clear')
  assert.equal(text(f.yaml), upstream)
  assert.deepEqual(json(f.prefs), {})
  const { demo } = json(f.registry)
  assert.equal(demo.tree, demo.hash)
  assert.ok(!('overrideBase' in demo))
})

test('manual settings survive removal and reinstall, including prompts and quoted values', (t) => {
  const f = fixture(t)
  write(f.prefs, { demo: { interface: { brand_color: '#ABCDEF' } } })
  assert.match(f.cli('list'), /Overrides pending/)
  f.apply('ov', 'demo')
  f.apply(
    'ov',
    'demo',
    '--set',
    'interface.default_prompt',
    'Use $demo',
    '--set',
    'interface.short_description',
    'Short: description',
  )
  f.apply('rm', 'demo')
  assert.match(f.cli('ovs', 'demo'), /#ABCDEF/)
  f.cli('i', 'example/demo', '.', '--apply', f.first)
  for (const value of ['#ABCDEF', '$demo', 'Short: description']) assert.ok(text(f.yaml).includes(value))
  f.apply('ov', 'demo', '--clear')
  assert.equal(existsSync(join(f.skill, 'agents')), false)
})

test('uninstalled skills allow only clearing existing overrides', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', display, 'Remember me')
  f.apply('rm', 'demo')
  f.fail('ov', 'demo', '--set', display, 'new', '--apply')
  f.apply('ov', 'demo', '--clear')
  assert.deepEqual(json(f.prefs), {})
})

test('comments, CRLF, and an existing agents directory round-trip', (t) => {
  const f = fixture(t)
  const yaml = join(f.source, 'agents/openai.yaml')
  write(yaml, '# upstream only\r\n')
  write(join(f.source, 'agents/icon.txt'), 'keep')
  f.cli('up', 'demo', '--apply', f.commit())
  f.apply('ov', 'demo', '--set', display, 'on')
  assert.match(text(f.yaml), /# upstream only/)
  f.apply('ov', 'demo', '--clear')
  assert.equal(text(f.yaml), '# upstream only\r\n')
  f.apply('ov', 'demo', '--set', display, 'on')
  unlinkSync(yaml)
  f.cli('up', 'demo', '--apply', f.commit())
  f.apply('ov', 'demo', '--clear')
  assert.equal(existsSync(f.yaml), false)
  assert.equal(text(join(f.skill, 'agents/icon.txt')), 'keep')
})

test('legacy fingerprints preserve non-ASCII escapes, key order and spaces', () => {
  assert.equal(
    legacyJSON({ z: '📚', a: { s: 'café', on: false } }),
    '{"a": {"on": false, "s": "caf\\u00e9"}, "z": "\\ud83d\\udcda"}',
  )
  assert.throws(() => parseJSON('{"key":{"a":1,"\\u0061":2}}'), /Duplicate keys/)
})

test('invalid settings, unsupported sections, empty strings and repeated fields fail before writes', (t) => {
  const f = fixture(t)
  for (const args of [
    ['--set', policy, 'no'],
    ['--set', 'policy.invalid', 'true'],
    ['--set', 'interface.brand_color', 'bad'],
    ['--set', display, ''],
    ['--set', display, 'A', '--unset', display],
    ['--clear', '--set', display, 'A'],
  ])
    f.fail('ov', 'demo', ...args, '--apply')
  assert.ok(!existsSync(f.yaml))
  write(f.prefs, { demo: { unsupported: {} } })
  f.fail('ls')
})

test('malformed YAML, explicit tags, aliases, duplicate keys and damaged originals are rejected', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', policy, 'false')
  const before = text(f.registry)
  for (const value of [
    'policy: [broken',
    'interface: 1',
    'a: &a {}\npolicy: *a',
    'a: !!str hi',
    'policy: {}\npolicy: {}',
  ]) {
    write(join(f.source, 'agents/openai.yaml'), value)
    f.fail('up', 'demo', '--apply', f.commit())
    assert.equal(text(f.registry), before)
  }
  f.cli('up', 'demo', '--apply', f.second)
  const data = json(f.registry)
  data.demo.overrideBase.yaml = 'invalid'
  write(f.registry, data)
  f.fail('ov', 'demo', '--clear', '--apply')
  assert.match(text(f.yaml), /allow_implicit_invocation: false/)
})

test('local edits block update, removal, override changes and scope changes', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', policy, 'false')
  write(f.yaml, 'local changes')
  const before = snapshot(f.registry, f.prefs, f.yaml)
  for (const args of [
    ['ov', 'demo', '--clear'],
    ['rm', 'demo'],
    ['sc', 'demo', 'library'],
  ])
    f.fail(...args, '--apply')
  f.fail('up', 'demo', '--apply', f.second)
  assert.deepEqual(snapshot(f.registry, f.prefs, f.yaml), before)
  assert.match(f.fail('list'), /Modified locally/)
})

test('initial tag and legacy pin do not suppress later updates', (t) => {
  const f = fixture(t)
  f.apply('rm', 'demo')
  f.git(f.source, 'tag', 'v1', f.first)
  const args = ['i', 'example/demo', '.', '--ref', 'v1']
  assert.ok(f.cli(...args).includes(f.first))
  f.cli(...args, '--apply', f.first)
  const data = json(f.registry)
  data.demo.pinned = true
  write(f.registry, data)
  assert.match(f.cli('chk'), /Available/)
  f.cli('up', 'demo', '--apply', f.second)
  assert.ok(!('pinned' in json(f.registry).demo))
  assert.equal(text(f.yaml), upstream)
})

test('scope changes preserve legacy records, hashes, timestamps and shared preferences', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', display, 'Shared')
  const data = json(f.registry)
  delete data.demo.scope
  write(f.registry, data)
  assert.match(f.cli('sc', 'demo', 'library'), /Global → On-demand/)
  f.apply('sc', 'demo', 'library')
  assert.deepEqual(json(f.registry).demo, { ...data.demo, scope: 'library' })
  assert.match(text(join(f.shared, 'agents/openai.yaml')), /Shared/)
  f.apply('sc', 'demo', 'global')
  assert.match(text(f.yaml), /Shared/)
})

test('missing and unsafe skill directories fail checks and are never overwritten', (t) => {
  const f = fixture(t)
  rmSync(f.skill, { recursive: true })
  assert.match(f.fail('ls'), /Missing directory/)
  symlinkSync(f.source, f.skill)
  assert.match(f.fail('ls'), /Unsafe to read/)
  f.fail('rm', 'demo', '--apply')
  assert.ok(existsSync(join(f.source, 'SKILL.md')))
})

test('a live lock allows concurrent reads, blocks writes, and a stale lock is recovered', (t) => {
  const f = fixture(t)
  const lock = join(f.root, '.skillpeg.lock')
  symlinkSync('pid-' + process.pid, lock)
  // Read-only commands never acquire or block on the write lock.
  assert.match(f.cli('ls'), /checks passed/)
  assert.match(f.cli('ovs'), /\{\}/)
  assert.match(f.fail('rm', 'demo', '--apply'), /Another SkillPeg/)
  unlinkSync(lock)
  symlinkSync('pid-2147483647', lock)
  assert.match(f.apply('ov', 'demo', '--set', display, 'Recovered'), /Applied overrides/)
})

test('update requires exactly one target and validates the complete batch before changing files', (t) => {
  const f = fixture(t)
  const original = text(f.registry)
  for (const args of [[], ['demo', '--all'], ['--all', 'demo']]) {
    assert.match(f.run(f.project, 2, executable, 'up', ...args), /--all/)
  }
  const valid = 'demo=' + f.second
  for (const list of [f.second, valid + ',bad', valid + ',' + valid, valid + ',other=' + f.first]) {
    f.fail('up', '--all', '--apply', list)
  }
  assert.equal(text(f.registry), original)
})

test('batch preview pins exact versions across scopes even after upstream moves', (t) => {
  const f = fixture(t)
  f.git(f.source, 'config', 'uploadpack.allowFilter', 'true')
  f.git(f.source, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  f.extra()
  const version = join(f.source, 'extra/version')
  write(version, 'reviewed')
  const target = f.commit()
  f.apply('ov', 'demo', '--set', display, 'Local')
  f.apply('ov', 'extra', '--set', display, 'Shared')
  const shared = join(f.root, 'library/extra/agents/openai.yaml')
  const files = [f.registry, f.prefs, f.yaml, shared]
  const before = snapshot(...files)
  const check = f.cli('chk')
  assert.match(check, /2 available/)
  assert.equal(check.split('Target commit: ' + target).length, 3)
  assert.doesNotMatch(check, /diff --git/)
  const preview = f.cli('up', '--all')
  assert.match(preview, /diff --git/)
  const command = preview.trim().split('\n').at(-1)!.split(' ')
  assert.deepEqual(command, ['sp', 'update', '--all', '--apply', `demo=${target},extra=${target}`])
  assert.deepEqual(snapshot(...files), before)
  write(version, 'newer')
  f.commit()
  assert.match(f.cli(...command.slice(1)), /Updated: 2/)
  assert.equal(text(join(f.root, 'library/extra/version')), 'reviewed')
  assert.match(text(shared), /Shared/)
  assert.match(text(f.yaml), /Local/)
  assert.match(f.cli(...command.slice(1)), /Up to date: 2/)
})

test('one modified skill does not prevent a reviewed update for another', (t) => {
  const f = fixture(t)
  f.extra()
  write(join(f.source, 'extra/version'), 'reviewed')
  const target = f.commit()
  write(join(f.skill, 'local'), 'keep')
  const preview = f.fail('update', '--all')
  assert.match(preview, /Skipping demo/)
  assert.ok(preview.includes('sp update --all --apply extra=' + target))
  assert.match(f.fail('up', '--all', '--apply', `demo=${target},extra=${target}`), /Updated: 1/)
  assert.equal(text(join(f.skill, 'local')), 'keep')
})
