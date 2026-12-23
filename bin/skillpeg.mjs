#!/usr/bin/env node
// This file is the entire npx/pnpx entry point. It runs without a build step in disposable caches.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, unlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const upstream = 'https://github.com/theEfrain08/skillpeg.git'
const branch = 'refs/heads/main'
const bundles = new Set(['skillpeg.cjs', 'toml.cjs', 'yaml.cjs'])
const home = realpathSync(homedir())
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
/** @param {string} path */
const info = (path) => lstatSync(path, { throwIfNoEntry: false })

/** @param {string} cwd @param {string[]} args */
function gitRaw(cwd, ...args) {
  return execFileSync(
    'git',
    ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    { cwd, env, encoding: 'utf8', timeout: 180_000 },
  )
}

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  return gitRaw(cwd, ...args).trim()
}

function canUseSmartHttp() {
  for (const key of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY']) {
    if (process.env[key]) return false
  }
  const configs = [
    join(home, '.gitconfig'),
    join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'git/config'),
  ]
  for (const file of configs) {
    if (!info(file)?.isFile()) continue
    try {
      const text = readFileSync(file, 'utf8')
      if (/\b(insteadOf|protocol|proxy|sslCAInfo|sslVerify|extraHeader|http\.)/i.test(text)) return false
    } catch {
      return false
    }
  }
  return true
}

/** @returns {Promise<string>} */
async function upstreamMain() {
  if (canUseSmartHttp()) {
    try {
      /** @param {string} line */
      const pkt = (line) => {
        const b = Buffer.from(line, 'utf8')
        return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, '0'), 'ascii'), b])
      }
      const body = Buffer.concat([
        pkt('command=ls-refs\n'),
        pkt('agent=skillpeg/0.1\n'),
        Buffer.from('0001', 'ascii'),
        pkt(`ref-prefix ${branch}\n`),
        Buffer.from('0000', 'ascii'),
      ])
      const res = await fetch(`${upstream}/git-upload-pack`, {
        method: 'POST',
        headers: {
          'Git-Protocol': 'version=2',
          'Content-Type': 'application/x-git-upload-pack-request',
          'User-Agent': 'git/2.54.0',
        },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(30_000),
      })
      if (res.status === 200) {
        const text = await res.text()
        const match = text.match(/([a-f0-9]{40}) refs\/heads\/main\b/)
        if (match) return match[1]
      }
    } catch {
      // Fall back to git ls-remote.
    }
  }
  return git(home, 'ls-remote', '--exit-code', upstream, branch).split(/\s/)[0]
}

// Reuse status to collect unstaged deletions of tracked bundles, even when
// the whole directory is gone. Legacy ignored files never appear here.
/** @param {string} repo @param {string[]} [missingDist] */
function check(repo, missingDist) {
  if (!existsSync(join(repo, '.git')) || git(repo, 'rev-parse', '--show-toplevel') !== repo) {
    throw new Error(`Expected a SkillPeg checkout at ${repo}`)
  }
  const origin = git(repo, 'config', '--get', 'remote.origin.url')
  if (
    !/^(https:\/\/github\.com\/|git@github\.com:)theefrain08\/(skillpeg|oh-my-skills)(\.git)?$/i.test(origin)
  ) {
    throw new Error(`Unexpected origin for ${repo}. Keeping the checkout unchanged.`)
  }
  if (git(repo, 'rev-parse', '--symbolic-full-name', 'HEAD') !== branch) {
    throw new Error('Switch the manager checkout to main before updating.')
  }
  const status = gitRaw(repo, 'status', '--porcelain', '-z', '--untracked-files=normal')
  for (const line of status.split('\0')) {
    if (!line) continue
    if (missingDist && line.startsWith(' D dist/') && bundles.has(line.slice(' D dist/'.length))) {
      missingDist.push(line.slice(3))
      continue
    }
    throw new Error(`Local changes in ${repo}. Commit or stash them before updating.`)
  }
  for (const dir of ['node_modules', 'dist']) {
    if (info(join(repo, dir))?.isSymbolicLink()) throw new Error(`${dir} cannot be a symlink.`)
  }
  return origin
}

// Only the old Node releases ignored /dist/. Keep index and tree probes
// off the ordinary prebuilt update path.
/** @param {string} repo @param {string} target */
function stageLegacyBuild(repo, target) {
  const dist = join(repo, 'dist')
  const ignore = join(repo, '.gitignore')
  if (!info(dist) || !info(ignore)?.isFile() || !/^\/dist\/$/m.test(readFileSync(ignore, 'utf8'))) return
  if (git(repo, 'ls-files', '--', 'dist') || !git(repo, 'ls-tree', target, '--', 'dist/skillpeg.cjs')) return

  if (
    !info(dist)?.isDirectory() ||
    readdirSync(dist).some((name) => !bundles.has(name) || !info(join(dist, name))?.isFile())
  ) {
    throw new Error('Legacy dist contains unexpected files. Move it outside the checkout to preserve it, then rerun the GitHub installer.')
  }
  const backup = mkdtempSync(join(dirname(repo), '.skillpeg-dist-backup-'))
  try {
    renameSync(dist, join(backup, 'dist'))
  } catch (error) {
    rmdirSync(backup)
    throw error
  }
  return join(backup, 'dist')
}

// npm ci --ignore-scripts && npm run build at ccc49fd and febe906 respectively.
// Never discard an unknown build just because its filename matches.
/** @param {string} backup */
function cleanLegacyBuild(backup) {
  const files = readdirSync(backup)
  if (files.length) {
    const cli = join(backup, 'skillpeg.cjs')
    const stat = info(cli)
    if (files.length !== 1 || !stat?.isFile()) return
    const knownBuilds = new Map([
      [573890, '31b8fb175994a8b853967493c51efc80dbd858d9f58ccc28a3fbaff164491b02'],
      [574209, '3472070bb2874b16fd9aeaad73f48d6be9b46ef81bb2bfd36c70972bc6e1fdbb'],
    ])
    const expected = knownBuilds.get(stat.size)
    if (!expected || createHash('sha256').update(readFileSync(cli)).digest('hex') !== expected) return
    unlinkSync(cli)
  }
  rmdirSync(backup)
  rmdirSync(dirname(backup))
}

/** @param {string | undefined} directory */
function destination(directory) {
  const base = join(home, '.agents/skills')
  if (info(base)?.isSymbolicLink()) throw new Error(`Conflicting skill path: ${base}`)
  const requested = directory && resolve(directory.replace(/^~(?=\/|$)/, () => home))
  for (const name of ['skillpeg', 'oh-my-skills']) {
    const link = join(base, name)
    const stat = info(link)
    if (!stat) continue
    if (!stat.isSymbolicLink()) throw new Error(`Conflicting skill path: ${link}`)
    const installed = realpathSync(link)
    if (requested && (!existsSync(requested) || realpathSync(requested) !== installed)) {
      throw new Error(`An existing installation already points to ${installed}`)
    }
    return installed
  }
  const path = requested || join(home, '.local/share/skillpeg')
  return info(path) ? realpathSync(path) : path
}

async function run() {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      zsh: { type: 'boolean' },
      preview: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log('Install or update SkillPeg from GitHub.\nOptions: --preview  --dir PATH  --zsh')
    return
  }
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw new Error('Use Node.js 22.18 or newer.')
  let repo = destination(values.dir)
  /** @type {string[]} */
  const missingDist = []
  const origin = info(repo) && check(repo, missingDist)
  const current = origin && git(repo, 'rev-parse', 'HEAD')
  const target = await upstreamMain()
  if (!/^[a-f0-9]{40}$/.test(target)) throw new Error('Could not verify upstream main.')
  console.log('Checkout:', repo)
  console.log('Current:', current || 'not installed')
  console.log('Upstream main:', target)
  console.log('Install prebuilt CLI and links' + (values.zsh ? ' including Oh My Zsh' : ''))
  if (values.preview) {
    console.log('Preview only. The checkout and installed links are unchanged.')
    return
  }
  if (!origin) {
    mkdirSync(dirname(repo), { recursive: true })
    git(home, 'clone', '--depth=1', '--branch', 'main', '--single-branch', upstream, repo)
    repo = realpathSync(repo)
  } else {
    // Upstream discovery may have taken time. Never overwrite a file that reappeared.
    const missing = missingDist.filter((path) => !info(join(repo, path)))
    if (missing.length) git(repo, 'checkout', 'HEAD', '--', ...missing)
  }

  let backup
  try {
    if (current && current !== target) {
      backup = prepareFastForward(repo, current, target)
      try {
        git(repo, 'merge', '--ff-only', '--no-overwrite-ignore', target)
      } catch (error) {
        if (backup && !info(join(repo, 'dist'))) {
          renameSync(backup, join(repo, 'dist'))
          rmdirSync(dirname(backup))
        }
        throw error
      }
    }
    finishSetup(repo, target, origin, values.zsh)
    if (backup) cleanLegacyBuild(backup)
  } finally {
    if (backup && info(backup)) console.log('Preserved legacy build:', backup)
  }
}

/** @param {string} repo @param {string} current @param {string} target */
function prepareFastForward(repo, current, target) {
  git(repo, 'fetch', '--no-tags', upstream, branch + ':refs/remotes/origin/main')
  if (git(repo, 'rev-parse', 'FETCH_HEAD') !== target)
    throw new Error('Upstream changed. Retry the update.')
  if (git(repo, 'merge-base', 'HEAD', target) !== current) {
    throw new Error('Local commits prevent a fast-forward. Reconcile main manually.')
  }
  check(repo)
  return stageLegacyBuild(repo, target)
}

/** @param {string} repo @param {string} target @param {string | undefined} origin @param {boolean | undefined} zsh */
function finishSetup(repo, target, origin, zsh) {
  if (git(repo, 'rev-parse', 'HEAD') !== target) throw new Error('Checkout changed. Retry the update.')
  check(repo)
  if (origin && /\/oh-my-skills(\.git)?$/i.test(origin)) {
    git(repo, 'remote', 'set-url', 'origin', origin.replace(/oh-my-skills/i, 'skillpeg'))
  }
  /** @type {import('node:child_process').ExecFileSyncOptions} */
  const options = { cwd: repo, env, stdio: 'inherit' }
  if (!existsSync(join(repo, 'dist/skillpeg.cjs'))) {
    // Legacy checkouts without tracked prebuilt artifacts still fall back safely.
    execFileSync(
      'npm',
      ['ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline'],
      options,
    )
    execFileSync('npm', ['run', 'build'], options)
  }
  execFileSync(
    process.execPath,
    ['dist/skillpeg.cjs', 'setup', '--apply', ...(zsh ? ['--zsh'] : [])],
    options,
  )
}

run().catch((error) => {
  console.error('Setup failed:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
