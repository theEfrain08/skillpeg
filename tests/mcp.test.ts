import assert from 'node:assert/strict'
import { existsSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { clientStatus, editClient, validateUrl } from '../src/mcp.ts'
import type { Project } from '../src/projects.ts'
import { fixture, json, snapshot, text, url, write } from './fixture.ts'

test('URLs exclude credentials, queries, fragments and public HTTP', () => {
  for (const address of [
    'https://a:b@test',
    'https://@host',
    'https://example.org?token=x',
    'ftp://a',
    'http://public',
    'https://a:0',
    'https://host/#x',
    'http://localhost:65536',
    'invalid',
  ]) {
    assert.throws(() => validateUrl(address), /HTTPS/)
  }
  for (const address of ['http://localhost:3000', 'http://[::1]', 'http://127.0.0.1/path', url]) {
    assert.equal(validateUrl(address), address)
  }
})

test('existing Codex digests remain compatible with the previous serializer', () => {
  const project: Project = { skills: { motion: {} } }
  const motion = { url: 'https://mcp.motion.dev' }
  const raw = editClient('codex', null, project, ['motion'], { motion }, 'link')
  const hash = project.skills.motion.mcp!.codex
  assert.equal(hash, '41189e463e7bd570297044d9f4206aa0c75f6e90f1204e746b7ff1289d235aac')
  assert.equal(raw, '[mcp_servers.motion]\nurl = "https://mcp.motion.dev"\n')
  assert.equal(clientStatus(null, 'codex', 'motion', hash), 'Invalid configuration')
})

test('MCP is opt-in, previewable and independent of skill membership', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo')
  const files = [f.codex, f.ag, f.records, f.exclude]
  const before = snapshot(...files)
  assert.match(f.cli('mcp', 'ln', 'demo'), /Preview only/)
  assert.deepEqual(snapshot(...files), before)
  f.apply('mcp', 'ln', 'demo')
  assert.match(f.cli('mcp', 'ls'), /Codex OK · Antigravity OK/)
  assert.match(f.apply('mcp', 'link', 'demo'), /No changes needed/)
  const linked = snapshot(...files)
  f.cli('mcp', 'unlink', 'demo')
  assert.deepEqual(snapshot(...files), linked)
  f.apply('mcp', 'unln', 'demo')
  assert.equal(realpathSync(f.link), f.shared)
  assert.match(f.apply('mcp', 'sync'), /No changes needed/)
  assert.deepEqual(snapshot(...files), before)
  f.apply('mcp', 'rm', 'demo')
  assert.match(f.cli('mcp', 'ls'), /No MCP servers/)
})

test('MCP link requires registered, verified skills and matching definitions', (t) => {
  const f = fixture(t, true)
  assert.match(f.fail('mcp', 'link', 'demo'), /not linked/)
  f.apply('ln', 'demo')
  assert.match(f.fail('mcp', 'ln', 'demo', '--apply'), /Undefined MCP/)
  f.define()
  unlinkSync(f.link)
  assert.match(f.fail('mcp', 'ln', 'demo', '--apply'), /Missing link/)
  assert.ok(!existsSync(f.ag) && !existsSync(f.codex))
})

test('conflicts abort a multi-client plan before writing anything', (t) => {
  const f = fixture(t, true)
  f.define()
  write(f.ag, { mcpServers: { demo: { serverUrl: url + '/different' } } })
  const before = text(f.ag)
  f.fail('ln', 'demo', '--mcp', '--apply')
  assert.ok(!existsSync(f.codex) && !existsSync(f.link) && !existsSync(f.records))
  assert.equal(text(f.ag), before)
})

test('matching external entries and unrelated comments are preserved without copying credentials', (t) => {
  const f = fixture(t, true)
  f.define()
  const toml = '# keep\n[other]\na = 1 # same\n[mcp_servers.local]\ncommand = "cli"\n'
  write(f.codex, toml)
  write(f.ag, { mcpServers: { demo: { url, headers: { X: 'PRIVATE_TEST_HEADER' } } }, test: 1 })
  const before = text(f.ag)
  f.git(f.project, 'add', '-f', '.codex/config.toml')
  assert.match(f.apply('ln', 'demo', '--mcp'), /Git tracks/)
  const listing = f.cli('mcp', 'ls')
  assert.match(listing, /Codex OK · Antigravity Preconfigured/)
  assert.doesNotMatch(listing + text(f.records), /PRIVATE_TEST_HEADER/)
  f.apply('unln', 'demo')
  assert.equal(text(f.ag), before)
  assert.equal(text(f.codex), toml)
  assert.ok(!text(f.exclude).includes('config.toml'))
})

test('edited services and custom comments are left in place', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  write(f.codex, text(f.codex) + '# Keep my comment\n[other]\na=3\n')
  write(f.ag, { mcpServers: { demo: { serverUrl: url, disabled: true } } })
  const before = snapshot(f.codex, f.ag)
  assert.match(f.cli('lns'), /Modified/)
  f.fail('mcp', 'sync', '--apply')
  f.apply('mcp', 'unln', 'demo')
  assert.deepEqual(snapshot(f.codex, f.ag), before)
  assert.ok(existsSync(f.link))
})

test('batch links update shared config files only once and preserve remaining entries', (t) => {
  const f = fixture(t, true)
  f.extra()
  f.define()
  f.define('extra', url + '/extra')
  f.apply('ln', 'demo', 'extra', '--mcp')
  assert.match(text(f.codex), /mcp_servers.extra/)
  assert.equal(json(f.ag).mcpServers.demo.serverUrl, url)
  f.apply('unln', 'demo')
  assert.doesNotMatch(text(f.codex), /demo/)
  assert.equal(json(f.ag).mcpServers.extra.serverUrl, url + '/extra')
  assert.match(f.cli('mcp', 'ls'), /Codex OK · Antigravity OK/)
  f.apply('unln', 'extra')
  assert.ok(!existsSync(f.codex) && !existsSync(f.ag))
})

test('server listing groups enabled projects, skips skill-only links and reports unused definitions', (t) => {
  const f = fixture(t, true)
  f.define()
  f.define('unused', url + '/unused')
  f.apply('ln', 'demo', '--mcp')
  f.apply('ln', 'demo', '--project', f.other)
  const listing = f.cli('mcp', 'ls')
  assert.ok(listing.includes(`demo\t${url}\tEnabled projects: 1`))
  assert.ok(listing.includes(`unused\t${url}/unused\tEnabled projects: 0`))
  assert.ok(!listing.includes(f.other))
  f.apply('mcp', 'ln', 'demo', '--project', f.other)
  assert.match(f.cli('mcp', 'list'), /Enabled projects: 2/)
})

test('invalid configurations and orphaned records remain visible without writes', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  f.apply('ln', 'demo', '--project', f.other, '--mcp')
  rmSync(f.other, { recursive: true })
  write(f.codex, '[invalid')
  unlinkSync(f.ag)
  const files = [f.codex, f.ag, f.records, f.servers, f.exclude]
  const before = snapshot(...files)
  const listing = f.cli('mcp', 'ls')
  assert.match(listing, /Codex Invalid configuration · Antigravity Missing/)
  assert.match(listing, /Invalid project path/)
  assert.match(listing, /Enabled projects: 0/)
  assert.deepEqual(snapshot(...files), before)
  f.apply('mcp', 'rm', 'demo')
  assert.match(f.cli('mcp', 'ls'), /Missing definition/)
})

test('sync repairs missing managed services and respects the project filter', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  f.apply('ln', 'demo', '--mcp', '--project', f.other)
  const before = text(f.exclude)
  unlinkSync(f.codex)
  f.define('demo', url + '/v2')
  assert.match(f.cli('links'), /URL or status mismatch/)
  f.apply('mcp', 'sync', 'demo', '--project', f.project)
  assert.match(text(f.codex), /v2/)
  assert.doesNotMatch(text(join(f.other, '.codex/config.toml')), /v2/)
  f.apply('mcp', 'sync')
  assert.match(text(join(f.other, '.codex/config.toml')), /v2/)
  assert.match(f.cli('mcp', 'sync'), /No changes needed/)
  assert.equal(text(f.exclude), before)
})

test('one conflict stops synchronization across all projects', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  f.apply('ln', 'demo', '--mcp', '--project', f.other)
  f.define('demo', url + '/new')
  const other = join(f.other, '.codex/config.toml')
  write(other, text(other) + 'enabled = false\n')
  const before = snapshot(f.records, f.ag, f.codex, other)
  f.fail('mcp', 'sync', '--apply')
  assert.deepEqual(snapshot(f.records, f.ag, f.codex, other), before)
})

test('sync refuses to take ownership of missing external entries', (t) => {
  const f = fixture(t, true)
  f.define()
  write(f.ag, { mcpServers: { demo: { url } } })
  f.apply('ln', 'demo', '--mcp')
  unlinkSync(f.ag)
  assert.match(f.fail('mcp', 'sync', '--apply'), /Refusing to take ownership/)
  f.apply('mcp', 'rm', 'demo')
  assert.match(f.fail('mcp', 'sync', '--apply'), /Undefined MCP/)
  f.apply('unln', 'demo')
  assert.ok(!existsSync(f.codex))
})

test('tracked MCP files warn and preserve unrelated settings and Git ignore rules', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  const before = text(f.exclude)
  write(f.codex, '# user\nmodel = "custom"\n' + text(f.codex))
  f.git(f.project, 'add', '-f', '.codex/config.toml')
  f.define('demo', url + '/new')
  assert.match(f.apply('mcp', 'sync'), /Git tracks/)
  f.apply('unln', 'demo')
  assert.equal(text(f.codex), '# user\nmodel = "custom"\n')
  assert.equal(text(f.exclude), before)
})
