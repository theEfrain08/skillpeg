#!/usr/bin/env node
// This file is the entire npx/pnpx entry point. It runs without a build step in disposable caches.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const upstream = 'https://github.com/theEfrain08/skillpeg.git'
const branch = 'refs/heads/main'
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

/** @param {string} repo @param {boolean} allowMissingDist */
function check(repo, allowMissingDist = false) {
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
  const dirty = gitRaw(repo, 'status', '--porcelain', '--untracked-files=normal')
    .replace(/\r?\n$/, '')
    .split('\n')
    .filter(Boolean)
    .filter((line) => !(allowMissingDist && /^ D dist\/.+\.cjs$/.test(line)))
  if (dirty.length) {
    throw new Error(`Local changes in ${repo}. Commit or stash them before updating.`)
  }
  for (const dir of ['node_modules', 'dist']) {
    if (info(join(repo, dir))?.isSymbolicLink()) throw new Error(`${dir} cannot be a symlink.`)
  }
  return origin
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
  const origin = info(repo) && check(repo, true)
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
    // An older checkout generated ignored dist files, rather than tracking them.
    // Restore only missing files that actually exist in the current revision.
    const trackedDist = git(repo, 'ls-files', '--', 'dist').split('\n').filter(Boolean)
    for (const path of trackedDist) {
      if (!existsSync(join(repo, path))) git(repo, 'checkout', 'HEAD', '--', path)
    }
    if (current !== target) {
      git(repo, 'fetch', '--no-tags', upstream, branch + ':refs/remotes/origin/main')
      if (git(repo, 'rev-parse', 'FETCH_HEAD') !== target)
        throw new Error('Upstream changed. Retry the update.')
      if (git(repo, 'merge-base', 'HEAD', target) !== current) {
        throw new Error('Local commits prevent a fast-forward. Reconcile main manually.')
      }
      check(repo)
      // Moving from a generated build to a prebuilt distribution is a one-time
      // migration. Preserve the old artifacts outside the checkout, and never
      // overwrite an unknown file or relax Git's protection for ignored files.
      const dist = join(repo, 'dist')
      if (!trackedDist.length && git(repo, 'ls-tree', '-r', '--name-only', target, '--', 'dist') && info(dist)) {
        const generated = new Set(['skillpeg.cjs', 'toml.cjs', 'yaml.cjs'])
        if (!info(dist)?.isDirectory() || readdirSync(dist).some((name) =>
          !generated.has(name) || !info(join(dist, name))?.isFile() || info(join(dist, name))?.isSymbolicLink()
        )) {
          throw new Error('Legacy dist contains unexpected files. Move it outside the checkout to preserve it, then rerun the GitHub installer.')
        }
        const backup = mkdtempSync(join(dirname(repo), '.skillpeg-dist-backup-'))
        renameSync(dist, join(backup, 'dist'))
        console.log('Preserved legacy build:', join(backup, 'dist'))
        try {
          git(repo, 'merge', '--ff-only', '--no-overwrite-ignore', target)
        } catch (error) {
          if (!info(dist)) renameSync(join(backup, 'dist'), dist)
          throw error
        }
      } else {
        git(repo, 'merge', '--ff-only', '--no-overwrite-ignore', target)
      }
    }
  }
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
    ['dist/skillpeg.cjs', 'setup', '--apply', ...(values.zsh ? ['--zsh'] : [])],
    options,
  )
}

run().catch((error) => {
  console.error('Setup failed:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
