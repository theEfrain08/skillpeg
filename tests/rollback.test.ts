import assert from 'node:assert/strict'
import { existsSync, lstatSync, realpathSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Plan } from '../src/plan.ts'
import { finish } from '../src/projects.ts'
import { display, executable, fixture, sandbox, snapshot, text, url, write } from './fixture.ts'

// Fail at the final rename in a disposable CLI process. The production CLI has no test switches.
function inject(f: ReturnType<typeof fixture>, file: string, ...args: string[]) {
  const fault = join(f.base, 'fail.cjs')
  write(
    fault,
    `const fs = require('node:fs')
const rename = fs.renameSync
fs.renameSync = (from, to) => {
  if (to === ${JSON.stringify(file)}) throw Error('injected registry failure')
  return rename(from, to)
}`,
  )
  const result = f.run(f.project, 1, process.execPath, '--require', fault, executable, ...args)
  assert.match(result, /injected registry failure/)
}

test('registry write failure restores overrides, files and scope byte-for-byte', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', display, 'Original')
  const files = [f.registry, f.prefs, f.yaml]
  const original = snapshot(...files)
  for (const args of [
    ['ov', 'demo', '--set', display, 'Updated', '--apply'],
    ['sc', 'demo', 'library', '--apply'],
    ['up', 'demo', '--apply', f.second],
    ['rm', 'demo', '--apply'],
  ]) {
    inject(f, f.registry, ...args)
    assert.deepEqual(snapshot(...files), original)
    assert.match(f.cli('list'), /checks passed/)
  }
})

test('a final project write failure restores links, desktop settings, manifests and MCP', (t) => {
  const f = fixture(t, true)
  f.create(f.folder)
  f.define()
  const files = [f.desktop, f.records, f.codex, f.ag, f.manifest, f.exclude]
  const before = snapshot(...files)
  inject(f, f.records, 'link', 'demo', '--mcp', '--apply')
  assert.deepEqual(snapshot(...files), before)
  assert.ok(!existsSync(join(f.project, '.agents')) && !existsSync(join(f.project, '.codex')))
})

test('an MCP-only failure leaves the existing skill link intact', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo')
  const before = snapshot(f.records, f.codex, f.ag)
  inject(f, f.records, 'mcp', 'ln', 'demo', '--apply')
  assert.equal(realpathSync(f.link), f.shared)
  assert.deepEqual(snapshot(f.records, f.codex, f.ag), before)
})

test('failed batch MCP sync restores both projects', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  f.apply('ln', 'demo', '--project', f.other, '--mcp')
  f.define('demo', url + '/new')
  const files = [
    f.records,
    f.codex,
    f.ag,
    f.exclude,
    join(f.other, '.codex/config.toml'),
    join(f.other, '.agents/mcp_config.json'),
  ]
  const before = snapshot(...files)
  inject(f, f.records, 'mcp', 'sync', '--apply')
  assert.deepEqual(snapshot(...files), before)
})

test('invalid final registry aborts before any project writes', (t) => {
  const f = sandbox(t)
  const plan = new Plan()
  const path = join(f.base, 'link')
  plan.link(path, f.source)
  assert.throws(
    () =>
      finish(
        plan,
        null,
        {
          projects: {
            [f.base]: { skills: { demo: {} }, antigravityManifest: { created: 'file', added: ['stale'] } },
          },
          workspaces: new Set(),
        },
        true,
      ),
    /Invalid Antigravity manifest record/,
  )
  assert.ok(!existsSync(path))
})

test('replaced symlinks are left alone, including replacements with the same target', (t) => {
  const f = sandbox(t)
  const link = join(f.base, 'demo')
  symlinkSync(f.source, link)
  const plan = new Plan()
  plan.unlink(link)
  renameSync(link, link + '.original')
  symlinkSync(f.source, link)
  assert.throws(() => plan.apply(), /was replaced/)
  assert.ok(lstatSync(link).isSymbolicLink())
})

test('rollback keeps a concurrent replacement of a link it just created', (t) => {
  const f = sandbox(t)
  const link = join(f.base, 'demo')
  const registry = join(f.base, 'records')
  for (const symlink of [true, false]) {
    const plan = new Plan()
    plan.link(link, f.source)
    plan.change(registry, null, 'after')
    // Simulate a client replacing the new link just before the registry write.
    const changes = plan.files.entries.bind(plan.files)
    plan.files[Symbol.iterator] = function () {
      renameSync(link, link + '.original')
      if (symlink) symlinkSync(f.source, link)
      else write(link, 'changed')
      write(registry, 'conflict')
      return changes()
    }
    assert.throws(() => plan.apply(), /was replaced/)
    if (symlink) assert.ok(lstatSync(link).isSymbolicLink())
    else assert.equal(text(link), 'changed')
    unlinkSync(link)
    unlinkSync(link + '.original')
    unlinkSync(registry)
  }
})

test('concurrent client edits survive both apply and rollback', (t) => {
  const f = sandbox(t)
  const desktop = join(f.base, 'desktop.json')
  const link = join(f.base, 'link')
  for (const phase of ['before', 'after']) {
    const plan = new Plan()
    write(desktop, 'initial')
    plan.link(link, f.source)
    plan.change(desktop, 'initial', 'written')
    if (phase === 'before') write(desktop, phase)
    else {
      const conflict = join(f.base, 'conflict')
      write(conflict, 'conflict')
      plan.files.set(conflict, {
        get before() {
          write(desktop, phase)
          return null
        },
        after: 'other',
      })
    }
    assert.throws(() => plan.apply(), /desktop.json/)
    assert.equal(text(desktop), phase)
    assert.ok(!existsSync(link))
  }
})
