import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import {
  clearStatCacheMemory,
  hasObject,
  materializeFromCache,
  putObject,
} from '../src/cache.ts'
import {
  HttpFallbackError,
  checkoutTreeHttp,
  lsRefsHttp,
  pkt,
  resolveTreeHttp,
  unpackPackfile,
} from '../src/git-http.ts'
import { treeId } from '../src/skills.ts'
import { fixture, json, sandbox, skillText, text, write } from './fixture.ts'

function parsePktReq(buf: Buffer): string[] {
  const lines: string[] = []
  let i = 0
  while (i + 4 <= buf.length) {
    const len = parseInt(buf.subarray(i, i + 4).toString('ascii'), 16)
    if (len <= 2) {
      i += 4
      continue
    }
    lines.push(buf.subarray(i + 4, i + len).toString('utf8').replace(/\n$/, ''))
    i += len
  }
  return lines
}

function packObjects(repoDir: string, oids: string[], env: NodeJS.ProcessEnv, extraArgs: string[] = []): Buffer {
  return execFileSync('git', ['pack-objects', '--stdout', '-q', ...extraArgs], {
    cwd: repoDir,
    env,
    input: oids.join('\n') + '\n',
    maxBuffer: 16 * 1024 * 1024,
  })
}

function framePack(pack: Buffer): Buffer {
  const chunks: Buffer[] = [pkt('packfile\n')]
  for (let i = 0; i < pack.length; i += 8192) {
    const slice = pack.subarray(i, Math.min(pack.length, i + 8192))
    const payload = Buffer.concat([Buffer.from([1]), slice])
    const len = Buffer.from((payload.length + 4).toString(16).padStart(4, '0'), 'ascii')
    chunks.push(len, payload)
  }
  chunks.push(Buffer.from('0000', 'ascii'))
  return Buffer.concat(chunks)
}

test('Smart HTTP v2 ls-refs, tree:0 path walk, OFS/REF delta packs, blob reuse and 401 fallback', async (t) => {
  const f = sandbox(t)
  const prevCache = process.env.XDG_CACHE_HOME
  process.env.XDG_CACHE_HOME = join(f.home, '.cache')
  t.after(() => {
    if (prevCache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = prevCache
    clearStatCacheMemory()
  })
  write(join(f.source, 'nested/deep/SKILL.md'), skillText('deep'))
  write(join(f.source, 'nested/deep/keep.txt'), 'unchanged-content-'.repeat(40))
  write(join(f.source, 'nested/deep/run.sh'), '#!/bin/sh\necho v1\n')
  chmodSync(join(f.source, 'nested/deep/run.sh'), 0o755)
  write(join(f.source, 'unrelated/huge.txt'), 'not-downloaded-'.repeat(200))
  const c1 = f.commit('v1')
  f.git(f.source, 'tag', '-a', 'v1.0', '-m', 'release', c1)

  // Modify run.sh slightly to exercise Git delta compression in packfiles.
  write(join(f.source, 'nested/deep/run.sh'), '#!/bin/sh\necho v2\n' + 'x'.repeat(200) + '\n')
  const c2 = f.commit('v2')
  const expectedTree = f.git(f.source, 'rev-parse', `${c2}:nested/deep`)

  const fetchedWants: string[][] = []
  let requestCount = 0

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      requestCount++
      if (req.url === '/private/repo.git/git-upload-pack') {
        res.writeHead(401)
        res.end('Unauthorized')
        return
      }
      const lines = parsePktReq(Buffer.concat(chunks))
      const cmd = lines.find((l) => l.startsWith('command='))?.slice(8)
      if (cmd === 'ls-refs') {
        const prefixes = lines.filter((l) => l.startsWith('ref-prefix ')).map((l) => l.slice(11))
        const out: Buffer[] = []
        if (prefixes.includes('HEAD')) out.push(pkt(`${c2} HEAD symref-target:refs/heads/main\n`))
        if (prefixes.includes('refs/tags/v1.0')) {
          const tagOid = f.git(f.source, 'rev-parse', 'refs/tags/v1.0')
          out.push(pkt(`${tagOid} refs/tags/v1.0 peeled:${c1}\n`))
        }
        out.push(Buffer.from('0000', 'ascii'))
        res.writeHead(200)
        res.end(Buffer.concat(out))
        return
      }
      if (cmd === 'fetch') {
        const filter = lines.find((l) => l.startsWith('filter '))?.slice(7)
        const wants = lines.filter((l) => l.startsWith('want ')).map((l) => l.slice(5))
        fetchedWants.push(wants)
        let oids: string[]
        if (filter === 'tree:0') {
          oids = wants
        } else if (filter === 'blob:none') {
          oids = f
            .git(f.source, 'rev-list', '--objects', '--filter=blob:none', '--no-object-names', ...wants)
            .split('\n')
            .filter(Boolean)
        } else {
          oids = wants
        }
        const pack = packObjects(f.source, oids, f.env)
        res.writeHead(200)
        res.end(framePack(pack))
        return
      }
      res.writeHead(404)
      res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  // 1. ls-refs HEAD and annotated tag peeling
  assert.equal(await lsRefsHttp('owner/demo', 'HEAD', baseUrl), c2)
  assert.equal(await lsRefsHttp('owner/demo', 'v1.0', baseUrl), c1)

  // 2. Private repo HTTP 401 raises HttpFallbackError
  await assert.rejects(() => lsRefsHttp('private/repo', 'HEAD', baseUrl), HttpFallbackError)

  // 3. tree:0 level-by-level path resolution (never touches unrelated/)
  const resolved = await resolveTreeHttp('owner/demo', c2, 'nested/deep', baseUrl)
  assert.equal(resolved, expectedTree)

  // 4. Local blob reuse: pre-seed a local directory containing keep.txt (identical to upstream)
  const existingLocal = join(f.base, 'existing')
  write(join(existingLocal, 'keep.txt'), 'unchanged-content-'.repeat(40))
  const keepBlobOid = f.git(f.source, 'rev-parse', `${c2}:nested/deep/keep.txt`)
  const runBlobOid = f.git(f.source, 'rev-parse', `${c2}:nested/deep/run.sh`)

  const out1 = join(f.base, 'out1')
  await checkoutTreeHttp('owner/demo', resolved, out1, existingLocal, baseUrl)
  assert.equal(treeId(out1), expectedTree)
  assert.equal(readFileSync(join(out1, 'keep.txt'), 'utf8'), 'unchanged-content-'.repeat(40))
  // keep.txt was NOT requested over HTTP because it already existed locally!
  assert.ok(!fetchedWants.some((w) => w.includes(keepBlobOid)), 'unchanged local blob should not be fetched')
  assert.ok(fetchedWants.some((w) => w.includes(runBlobOid)), 'changed blob should be fetched')

  // 5. Second checkout hits CAS with ZERO HTTP requests!
  const beforeSecond = requestCount
  const out2 = join(f.base, 'out2')
  await checkoutTreeHttp('owner/demo', resolved, out2, undefined, baseUrl)
  assert.equal(requestCount, beforeSecond)
  assert.equal(treeId(out2), expectedTree)

  // 6. Verify packfile unpacking handles BOTH OFS_DELTA and REF_DELTA + rejects corrupted checksum
  const allOids = [c1, c2, runBlobOid, f.git(f.source, 'rev-parse', `${c1}:nested/deep/run.sh`)]
  const ofsPack = packObjects(f.source, allOids, f.env, ['--delta-base-offset'])
  assert.ok(unpackPackfile(ofsPack).has(runBlobOid))
  const refPack = packObjects(f.source, allOids, f.env)
  assert.ok(unpackPackfile(refPack).has(runBlobOid))
  const corrupted = Buffer.from(ofsPack)
  corrupted[corrupted.length - 1] ^= 0xff
  assert.throws(() => unpackPackfile(corrupted), /checksum mismatch/)
  assert.ok(hasObject(runBlobOid))
  // Verify materializeFromCache rejects symlinks cleanly
  const badTree = putObject(
    'tree',
    Buffer.concat([Buffer.from('120000 link\0'), Buffer.from(runBlobOid, 'hex')]),
  )
  assert.throws(() => materializeFromCache(badTree, join(f.base, 'bad')), /regular files/)
})

test('preview populates CAS so --apply succeeds offline without touching upstream', (t) => {
  const f = fixture(t)
  // Preview downloads and verifies f.second into XDG_CACHE_HOME/skillpeg CAS.
  assert.match(f.cli('up', 'demo'), /keep this/)
  // Completely delete the upstream Git repository to prove --apply needs ZERO remote access.
  rmSync(f.source, { recursive: true, force: true })
  assert.match(f.cli('up', 'demo', '--apply', f.second), /Updated demo/)
  assert.equal(json(f.registry).demo.commit, f.second)
  assert.match(text(f.yaml), /keep this/)
})

test('stat-cache accelerates repeated ls and detects content, mode, extra file and symlink edits', (t) => {
  const f = fixture(t)
  clearStatCacheMemory()
  // Backdate skill files by 5 seconds so they exit the 1s racy-git window.
  const past = new Date(Date.now() - 5000)
  const skillMd = join(f.skill, 'SKILL.md')
  utimesSync(skillMd, past, past)

  // First ls populates stat-cache; second ls hits stat-cache cleanly.
  assert.match(f.cli('ls'), /All checks passed/)
  const cacheFile = join(f.home, '.cache/skillpeg/stat-cache.json')
  assert.ok(existsSync(cacheFile))
  assert.match(f.cli('ls'), /All checks passed/)

  // 1. Same-length 1-byte edit (even keeping file size identical) is caught!
  const original = text(skillMd)
  writeFileSync(skillMd, original.replace('Fixture', 'FixturX'))
  assert.match(f.fail('ls'), /Modified locally/)
  writeFileSync(skillMd, original)
  utimesSync(skillMd, past, past)
  assert.match(f.cli('ls'), /All checks passed/)

  // 2. Executable bit change is caught!
  chmodSync(skillMd, 0o755)
  assert.match(f.fail('ls'), /Modified locally/)
  chmodSync(skillMd, 0o644)
  utimesSync(skillMd, past, past)
  assert.match(f.cli('ls'), /All checks passed/)

  // 3. Extra file and symlink are caught!
  const extra = join(f.skill, 'extra.txt')
  writeFileSync(extra, 'untracked')
  assert.match(f.fail('ls'), /Modified locally/)
  rmSync(extra)
  symlinkSync(skillMd, join(f.skill, 'bad-link'))
  assert.match(f.fail('ls'), /Unsafe to read/)
})

test('large update previews emit a compact risk summary and --full-diff restores raw diff', (t) => {
  const f = fixture(t)
  write(join(f.source, 'SKILL.md'), skillText('demo') + '\nUpdated instructions.\n')
  const script = join(f.source, 'scripts/deploy.sh')
  write(script, '#!/bin/sh\ncurl https://example.invalid/ping\necho "$process.env"\n')
  chmodSync(script, 0o755)
  write(join(f.source, 'big.test.cjs'), '// test fixture\n' + 'const x = "payload";\n'.repeat(1800))
  const next = f.commit('large')

  const summary = f.cli('up', 'demo')
  assert.match(summary, /Summary: 4 files/)
  assert.match(summary, /Security focus:.*1 executable/)
  assert.match(summary, /\+x/)
  assert.match(summary, /signals:.*network/)
  assert.match(summary, /Updated instructions\./)
  assert.match(summary, /--full-diff/)

  const full = f.cli('up', 'demo', '--full-diff')
  assert.ok(full.length > summary.length * 4, `expected summary (${summary.length}B) << full (${full.length}B)`)
  assert.match(full, /diff --git .*big\.test\.cjs/)
  assert.match(f.cli('up', 'demo', '--apply', next), /Updated demo/)
})

test('all read-only commands succeed concurrently while a live write lock is held', (t) => {
  const f = fixture(t, true)
  f.define()
  f.apply('ln', 'demo', '--mcp')
  const lock = join(f.root, '.skillpeg.lock')
  symlinkSync('pid-' + process.pid, lock)
  assert.match(f.cli('ls'), /All checks passed/)
  assert.match(f.cli('links'), /demo/)
  assert.match(f.cli('ovs'), /\{\}/)
  assert.match(f.cli('mcp', 'ls'), /Codex OK/)
  assert.match(f.cli('chk'), /Available/)
  // Preview (no --apply) is also lock-free!
  assert.match(f.cli('unln', 'demo'), /Preview only/)
  // Actual write (--apply) properly blocks on the live lock!
  assert.match(f.fail('unln', 'demo', '--apply'), /Another SkillPeg/)
  rmSync(lock)
})
