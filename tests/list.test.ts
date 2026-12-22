import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { stringWidth as width } from '../src/list.ts'
import { fixture, json, policy, text, write } from './fixture.ts'

function fits(output: string, columns: number): void {
  assert.doesNotMatch(output, /[\t\x1b]/)
  for (const line of output.split('\n')) assert.ok(width(line) <= columns, line)
}

test('inventory groups the manager, managed and unmanaged skills and wraps wide characters', (t) => {
  const f = fixture(t)
  f.apply('ov', 'demo', '--set', policy, 'false')
  write(join(f.root, 'skills/skillpeg/SKILL.md'), '# SkillPeg')
  write(join(f.root, 'library/Local tools 📚/SKILL.md'), 'local')
  f.env.COLUMNS = '128'
  const wide = f.cli('ls')
  fits(wide, 128)
  assert.match(wide, /Global  2[^]*skillpeg  Manager[^]*On-demand  1[^]*Local tools 📚  Unmanaged/)
  assert.match(wide, /Manual   Overrides/)
  f.env.COLUMNS = '42'
  const narrow = f.cli('list')
  fits(narrow, 42)
  assert.ok(narrow.includes('\n    example/demo @' + f.first.slice(0, 12)))
})

test('library rows show invocation policy, link count, overrides, update state and source', (t) => {
  const f = fixture(t, true)
  f.env.COLUMNS = '128'
  assert.match(f.cli('list'), /1 managed skill  ·  All checks passed[^]*demo  Auto  Unlinked/)
  f.apply('ln', 'demo')
  f.apply('ov', 'demo', '--set', policy, 'false')
  const row = '  demo  Manual  Linked: 1  Overrides'
  const source = 'example/demo @' + f.first.slice(0, 12)
  assert.ok(f.cli('ls').includes(row + '  ' + source))
  assert.ok(f.cli('chk').includes(row + '  Available  ' + source))
  f.env.COLUMNS = '48'
  assert.ok(f.cli('ls').includes(row + '\n    ' + source))
  f.env.COLUMNS = '36'
  fits(f.cli('ls'), 36)
})

test('online checks report individual errors, support filtering and ignore the manager', (t) => {
  const f = fixture(t)
  f.extra()
  const data = json(f.registry)
  data.extra.path = 'missing'
  write(f.registry, data)
  write(join(f.root, 'skills/skillpeg/SKILL.md'), 'manager')
  const output = f.fail('chk', 'extra', 'demo')
  assert.match(output, /1 unverified/)
  assert.match(output, /extra  Auto  Unlinked  Unverified/)
  assert.match(output, /! Git/)
  assert.doesNotMatch(output, /Manager/)
  const single = f.cli('chk', 'demo')
  assert.match(single, /Global  1/)
  assert.doesNotMatch(single, /On-demand/)
})

test('library overrides can be synchronized and cleared without downloads', (t) => {
  const f = fixture(t, true)
  write(f.prefs, { demo: { interface: { display_name: 'Local' } } })
  assert.match(f.cli('list'), /Overrides pending/)
  assert.match(f.cli('chk'), /! Overrides pending/)
  f.apply('override', 'demo')
  assert.match(text(f.yaml), /Local/)
  assert.match(f.cli('override', 'demo', '--clear'), /Local/)
  f.apply('override', 'demo', '--clear')
  assert.deepEqual(json(f.prefs), {})
})

test('project-only rows include client status and project-owned skills', (t) => {
  const f = fixture(t, true)
  assert.match(f.cli('ls', '--project'), /No linked or project-owned skills/)
  f.apply('ln', 'demo')
  f.env.COLUMNS = '48'
  const output = f.cli('ls', '--project', f.project)
  fits(output, 48)
  assert.match(output, /demo  Linked/)
  assert.match(output, /Antigravity/)
  assert.match(f.cli('lns', '--project'), /demo\tLinked\t/)
})
