#!/usr/bin/env node
// This file is the entire npx/pnpx entry point. It runs without a build step in disposable caches.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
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
function git(cwd, ...args) {
  return execFileSync(
    'git',
    ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    { cwd, env, encoding: 'utf8', timeout: 180_000 },
  ).trim()
}

/** @param {string} repo */
function check(repo) {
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
  if (git(repo, 'status', '--porcelain', '--untracked-files=normal')) {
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

function run() {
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
  const origin = info(repo) && check(repo)
  const current = origin && git(repo, 'rev-parse', 'HEAD')
  const target = git(home, 'ls-remote', '--exit-code', upstream, branch).split(/\s/)[0]
  if (!/^[a-f0-9]{40}$/.test(target)) throw new Error('Could not verify upstream main.')
  console.log('Checkout:', repo)
  console.log('Current:', current || 'not installed')
  console.log('Upstream main:', target)
  console.log(
    'Build the CLI with locked dependencies and install links' + (values.zsh ? ' including Oh My Zsh' : ''),
  )
  if (values.preview) {
    console.log('Preview only. The checkout and installed links are unchanged.')
    return
  }
  if (!origin) {
    mkdirSync(dirname(repo), { recursive: true })
    git(home, 'clone', '--branch', 'main', '--single-branch', upstream, repo)
    repo = realpathSync(repo)
  } else if (current !== target) {
    git(repo, 'fetch', '--no-tags', upstream, branch + ':refs/remotes/origin/main')
    if (git(repo, 'rev-parse', 'FETCH_HEAD') !== target)
      throw new Error('Upstream changed. Retry the update.')
    if (git(repo, 'merge-base', 'HEAD', target) !== current) {
      throw new Error('Local commits prevent a fast-forward. Reconcile main manually.')
    }
    check(repo)
    git(repo, 'merge', '--ff-only', '--no-overwrite-ignore', target)
  }
  if (git(repo, 'rev-parse', 'HEAD') !== target) throw new Error('Checkout changed. Retry the update.')
  check(repo)
  if (origin && /\/oh-my-skills(\.git)?$/i.test(origin)) {
    git(repo, 'remote', 'set-url', 'origin', origin.replace(/oh-my-skills/i, 'skillpeg'))
  }
  // Prefer the system npm even when the launcher itself was run with pnpx.
  /** @type {import('node:child_process').ExecFileSyncOptions} */
  const options = { cwd: repo, env, stdio: 'inherit' }
  execFileSync(
    'npm',
    ['ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline'],
    options,
  )
  execFileSync('npm', ['run', 'build'], options)
  execFileSync(
    process.execPath,
    ['dist/skillpeg.cjs', 'setup', '--apply', ...(values.zsh ? ['--zsh'] : [])],
    options,
  )
}

try {
  run()
} catch (error) {
  console.error('Setup failed:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
