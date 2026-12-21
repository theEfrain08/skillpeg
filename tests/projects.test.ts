import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { display, fixture, json, policy, snapshot, text, write } from './fixture.ts'

test('link, repair and unlink preserve desktop metadata and manual permissions', (t) => {
  const f = fixture(t, true)
  f.create({ gitFolder: f.folder })
  const original = text(f.desktop)
  chmodSync(f.desktop, 0o640)
  assert.match(f.cli('ln', 'demo'), /Add workspace folder/)
  assert.deepEqual(snapshot(f.records, f.manifest, f.desktop), [null, null, original])
  assert.ok(!existsSync(f.link))
  f.apply('ln', 'demo')
  assert.equal(statSync(f.desktop).mode & 0o777, 0o640)
  assert.equal(realpathSync(f.link), f.shared)
  assert.match(f.cli('lns'), /Library added \(managed\)/)
  assert.match(f.apply('ln', 'demo'), /No changes needed/)
  write(f.desktop, original)
  assert.match(f.cli('ls', '--project'), /Library not added/)
  f.apply('ln', 'demo')
  assert.match(f.cli('unln', 'demo'), /Remove managed workspace folder/)
  f.apply('unln', 'demo')
  assert.equal(text(f.desktop), original)
  assert.ok(existsSync(f.shared) && !existsSync(f.link) && !existsSync(f.manifest))
})

test('preconfigured library URIs and gitFolder resources stay external', (t) => {
  const f = fixture(t, true)
  for (const library of [f.resource, { folderUri: f.resource.folderUri + '/' }, { gitFolder: f.resource }]) {
    f.create({ folderUri: f.folder.folderUri + '/' }, library)
    const original = text(f.desktop)
    f.apply('ln', 'demo')
    assert.match(f.cli('lns'), /preconfigured/)
    f.apply('unln', 'demo')
    assert.equal(text(f.desktop), original)
  }
})

test('workspace match ignores environments, display names and remote file hosts', (t) => {
  const f = fixture(t, true)
  f.create({ folderUri: 'file://remote/data' }, { folderUri: pathToFileURL(f.other).href })
  const original = text(f.desktop)
  assert.match(f.apply('link', 'demo'), /No matching project.*Create a project in the Antigravity app/)
  assert.ok(existsSync(f.link) && !existsSync(f.manifest))
  assert.equal(text(f.desktop), original)
  f.create(f.folder)
  f.apply('link', 'demo')
  assert.deepEqual(json(f.manifest).entries[0].include_only, ['demo'])
})

test('ambiguous and malformed workspaces block desktop writes without blocking the Codex symlink', (t) => {
  const f = fixture(t, true)
  const other = join(dirname(f.desktop), 'other.json')
  const data = f.create(f.folder)
  write(other, { ...data, id: 'other' })
  const original = text(f.desktop)
  assert.match(f.apply('ln', 'demo'), /Multiple matching projects/)
  write(other, '{bad')
  assert.match(f.apply('ln', 'demo'), /Cannot verify project settings/)
  assert.equal(text(f.desktop), original)
  assert.ok(existsSync(f.link) && !existsSync(f.manifest))
})

test('edited workspace resources survive last unlink', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.apply('link', 'demo')
  const data = json(f.desktop)
  data.projectResources.resources[1].custom = true
  write(f.desktop, data)
  assert.match(f.apply('unlink', 'demo'), /Library entry changed/)
  assert.deepEqual(json(f.desktop), data)
  assert.deepEqual(json(f.records), {})
})

test('multiple roots share one workspace and remove its managed folder only once', (t) => {
  const f = fixture(t, true)
  f.create(f.folder, { folderUri: pathToFileURL(f.other).href })
  const before = text(f.desktop)
  f.apply('ln', 'demo')
  f.apply('ln', 'demo', '--project', f.other)
  assert.match(f.cli('ls'), /Linked: 2/)
  assert.match(f.apply('unln', 'demo'), /Links remain/)
  assert.notEqual(text(f.desktop), before)
  f.apply('unln', 'demo', '--project', f.other)
  assert.equal(text(f.desktop), before)
})

test('missing projects require explicit forget and leave pending desktop ownership intact', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.apply('link', 'demo')
  const before = text(f.desktop)
  f.fail('unln', 'demo', '--forget', '--project', f.project, '--apply')
  f.apply('ln', 'demo', '--project', f.other)
  rmSync(f.other, { recursive: true })
  assert.match(f.cli('lns'), /Invalid project path/)
  f.apply('unln', 'demo', '--forget', '--project', f.other)
  assert.equal(text(f.desktop), before)
  assert.deepEqual(json(f.records).antigravityWorkspaces, ['example'])
})

test('partial forget prunes stale MCP and manifest names only', (t) => {
  const f = fixture(t, true)
  f.extra()
  f.define()
  f.create({ folderUri: pathToFileURL(f.other).href })
  f.apply('ln', 'demo', '--mcp', '--project', f.other)
  f.apply('ln', 'extra', '--project', f.other)
  const before = text(f.desktop)
  rmSync(f.other, { recursive: true })
  f.apply('unln', 'demo', '--project', f.other, '--forget')
  const state = json(f.records)[f.other]
  assert.deepEqual(state.skills, { extra: {} })
  assert.deepEqual(state.antigravityManifest.added, ['extra'])
  assert.equal(state.created, undefined)
  assert.equal(text(f.desktop), before)
})

test('unreadable catalogs retain ownership until a later repair', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.apply('ln', 'demo')
  const original = text(f.desktop)
  write(f.desktop, '{')
  f.apply('unln', 'demo')
  assert.match(f.cli('links'), /Verify managed folder/)
  write(f.desktop, original)
  f.apply('ln', 'demo')
  f.apply('unln', 'demo')
  assert.deepEqual(json(f.records), {})
})

test('all skills stay explicitly listed and link repairs drift for unselected names', (t) => {
  const f = fixture(t, true)
  f.extra()
  f.create(f.folder)
  f.apply('ln', 'demo', 'extra')
  assert.deepEqual(json(f.manifest).entries, [{ path: '~/.agents/library', include_only: ['demo', 'extra'] }])
  const data = json(f.manifest)
  data.entries[0].include_only = ['extra']
  write(f.manifest, data)
  unlinkSync(f.link)
  assert.match(f.cli('links', 'demo'), /Missing link.*Missing from manifest/)
  assert.doesNotMatch(f.cli('links', 'extra'), /Missing from manifest/)
  f.apply('ln', 'extra')
  assert.ok(existsSync(f.link))
  assert.deepEqual(json(f.manifest).entries[0].include_only, ['demo', 'extra'])
  unlinkSync(f.manifest)
  f.apply('ln', 'demo')
  assert.deepEqual(json(f.manifest).entries[0].include_only, ['demo', 'extra'])
})

test('unlink reports remaining issues without restoring links or granting folder access', (t) => {
  const f = fixture(t, true)
  f.extra()
  f.create(f.folder)
  f.apply('ln', 'demo', 'extra')
  unlinkSync(f.link)
  f.create(f.folder)
  const before = text(f.desktop)
  const output = f.apply('unln', 'extra')
  assert.match(output, /Remaining link demo Missing link/)
  assert.match(output, /Library not added/)
  assert.equal(text(f.desktop), before)
  assert.ok(!existsSync(f.link))
})

test('updates report affected projects and settings shared across scopes', (t) => {
  const f = fixture(t, true)
  f.apply('ln', 'demo')
  f.apply('ln', 'demo', '--project', f.other)
  assert.match(f.cli('ov', 'demo', '--set', display, 'Shared'), /All linked projects share/)
  f.apply('ov', 'demo', '--set', policy, 'false')
  assert.match(f.cli('up', 'demo', '--apply', f.second), /Linked projects: 2/)
  assert.match(f.cli('up', 'demo'), /Up to date[^]*Client sync issues: 2/)
  for (const path of [f.project, f.other]) {
    assert.match(text(join(path, '.agents/skills/demo/agents/openai.yaml')), /invocation: false/)
    assert.ok(f.fail('rm', 'demo', '--apply').includes(path))
  }
  f.fail('scope', 'demo', 'global', '--apply')
})

test('manual names and unrelated manifest fields are retained', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  const original = {
    entries: [{ path: 'other' }, { path: '~/.agents/library', include_only: ['manual'], note: 1 }],
    user: true,
  }
  write(f.manifest, original)
  f.apply('ln', 'demo')
  assert.deepEqual(json(f.manifest).entries[1].include_only, ['manual', 'demo'])
  assert.match(f.apply('unln', 'demo'), /Manual manifest remains/)
  assert.deepEqual(json(f.manifest), original)
  assert.match(f.cli('links', '--project'), /Unregistered manual/)
})

test('a manually added skill survives the last unlink', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.apply('ln', 'demo')
  const data = json(f.manifest)
  data.entries[0].include_only.push('manual')
  write(f.manifest, data)
  f.apply('unln', 'demo')
  assert.deepEqual(json(f.manifest).entries[0].include_only, ['manual'])
  assert.match(f.cli('links'), /Verify managed folder/)
})

test('manual symlinks in other roots prevent automatic folder removal', (t) => {
  const f = fixture(t, true)
  f.create(f.folder, { folderUri: pathToFileURL(f.other).href })
  f.apply('ln', 'demo')
  const before = text(f.desktop)
  mkdirSync(join(f.other, '.agents/skills'), { recursive: true })
  symlinkSync(f.shared, join(f.other, '.agents/skills/manual'))
  assert.match(f.apply('unln', 'demo'), /Manual symlink/)
  assert.equal(text(f.desktop), before)
})

test('malformed, broad, excluded and symlinked manifests stop before any writes', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  const original = text(f.desktop)
  const row = { path: '~/.agents/library', include_only: ['demo'] }
  for (const data of [
    '{',
    { entries: [{ path: row.path }] },
    { entries: [row, row] },
    { entries: [{ ...row, include_only: [] }] },
    { entries: [row], exclude: ['demo'] },
    { entries: [{ ...row, exclude: ['demo'] }] },
  ]) {
    write(f.manifest, data)
    const before = text(f.manifest)
    f.fail('ln', 'demo', '--apply')
    assert.equal(text(f.manifest), before)
    assert.equal(text(f.desktop), original)
    assert.ok(!existsSync(f.link))
  }
  unlinkSync(f.manifest)
  symlinkSync(f.desktop, f.manifest)
  f.fail('ln', 'demo', '--apply')
  assert.equal(text(f.desktop), original)
})

test('tracked symlinks, implicit repairs and tracked manifests are protected', (t) => {
  const f = fixture(t, true)
  f.extra()
  f.create(f.folder)
  f.apply('ln', 'demo')
  f.git(f.project, 'add', '-f', '.agents/skills/demo')
  unlinkSync(f.link)
  assert.match(f.fail('ln', 'extra', '--apply'), /Git tracks/)
  assert.ok(!existsSync(f.link))
  f.git(f.project, 'rm', '--cached', '-f', '.agents/skills/demo')
  f.git(f.project, 'add', '-f', '.agents/skills.json')
  assert.match(f.fail('ln', 'extra', '--apply'), /Git tracks/)
  assert.deepEqual(json(f.manifest).entries[0].include_only, ['demo'])
})

test('unmanaged files, unregistered symlinks and mismatched targets are never taken over', (t) => {
  const f = fixture(t, true)
  write(join(f.link, 'SKILL.md'), 'manual')
  assert.match(f.cli('list', '--project'), /Project-owned/)
  f.fail('ln', 'demo', '--apply')
  rmSync(f.link, { recursive: true })
  symlinkSync(f.shared, f.link)
  assert.match(f.cli('links', '--project'), /Unregistered link/)
  f.fail('ln', 'demo', '--apply')
  unlinkSync(f.link)
  f.apply('ln', 'demo')
  unlinkSync(f.link)
  symlinkSync(f.other, f.link)
  assert.match(f.cli('lns'), /Target mismatch/)
  f.fail('unln', 'demo', '--apply')
  assert.equal(realpathSync(f.link), f.other)
})

test('home, manager paths and symlink parents are rejected', (t) => {
  const f = fixture(t, true)
  for (const path of [f.root, f.home, f.shared, '/']) f.fail('ln', 'demo', '--project', path, '--apply')
  symlinkSync(f.other, join(f.project, '.agents'))
  f.fail('ln', 'demo', '--apply')
  assert.ok(!existsSync(join(f.other, 'skills')))
})

test('a worktree and its main checkout have independent project records and untouched Git excludes', (t) => {
  const f = fixture(t, true)
  const before = text(f.exclude)
  f.git(f.project, 'commit', '--allow-empty', '-qm', 'first')
  f.git(f.project, 'worktree', 'add', '-q', '-b', 'other', f.other)
  f.apply('ln', 'demo', '--project', f.other)
  f.apply('ln', 'demo')
  f.apply('unln', 'demo')
  assert.equal(realpathSync(join(f.other, '.agents/skills/demo')), f.shared)
  assert.equal(text(f.exclude), before)
  assert.deepEqual(Object.keys(json(f.records)), [f.other])
})

test('legacy workspace IDs migrate only after the next change', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.apply('ln', 'demo')
  const data = json(f.records)
  delete data.antigravityWorkspaces
  data[f.project].antigravityLibrary = 'example'
  write(f.records, data)
  const before = text(f.records)
  assert.match(f.cli('lns'), /managed/)
  assert.equal(text(f.records), before)
  f.extra()
  f.apply('ln', 'extra')
  assert.deepEqual(json(f.records).antigravityWorkspaces, ['example'])
  assert.equal(json(f.records)[f.project].antigravityLibrary, undefined)
})
