import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { repo, sandbox, write } from './fixture.ts'

// Exercise Tab through ZLE in a fresh pseudo-terminal, without executing the completed commands.
const script = `
zmodload zsh/zpty
script='
  fpath=("$PWD/completions" $fpath)
  autoload -Uz compinit
  compinit -i -D
  bindkey "^I" complete-word
  zle-line-init() { zle -U "$(printf "\\t\\r")" }
  zle -N zle-line-init
  for input; do
    compcontext=\${input%% *}
    vared input
    print -r -- "RESULT=$input"
  done
'
zpty tab zsh -f -c \${(q)script} zsh \${(q)@}
zpty -r tab
`

const cases = {
  'skillpeg sel': 'skillpeg self-update',
  'skillpeg self-update --ap': 'skillpeg self-update --apply',
  'skillpeg upd': 'skillpeg update',
  'skillpeg ls --pr': 'skillpeg ls --project',
  'skillpeg i --lib': 'skillpeg i --library',
  'skillpeg up --al': 'skillpeg up --all',
  'skillpeg chk de': 'skillpeg chk demo',
  'skillpeg rm de': 'skillpeg rm demo',
  'skillpeg sc demo gl': 'skillpeg sc demo global',
  'skillpeg lns ed': 'skillpeg lns editor',
  'skillpeg ln ed': 'skillpeg ln editor',
  'skillpeg unln editor --for': 'skillpeg unln editor --forget',
  'skillpeg ov demo --un': 'skillpeg ov demo --unset',
  'skillpeg ovs de': 'skillpeg ovs demo',
  'skillpeg mcp r': 'skillpeg mcp r',
  'skillpeg mcp ln ed': 'skillpeg mcp ln editor',
  'skillpeg mcp unln ed': 'skillpeg mcp unln editor',
  'skillpeg mcp rm se': 'skillpeg mcp rm service',
  'skillpeg mcp sy': 'skillpeg mcp sync',
  'skillpeg install --lib': 'skillpeg install --library',
  'skillpeg link editor --mc': 'skillpeg link editor --mcp',
  'skillpeg unlink editor --for': 'skillpeg unlink editor --forget',
  'skillpeg scope demo gl': 'skillpeg scope demo global',
  'skillpeg scope demo li': 'skillpeg scope demo library',
  'skillpeg override de': 'skillpeg override demo',
  'skillpeg override ed': 'skillpeg override editor',
  'skillpeg overrides ed': 'skillpeg overrides editor',
  'skillpeg ov ed': 'skillpeg ov editor',
  'skillpeg ovs ed': 'skillpeg ovs editor',
  'skillpeg overrides ol': 'skillpeg overrides old',
  'skillpeg override demo --unset interface.br': 'skillpeg override demo --unset interface.brand_color',
  'skillpeg override demo --set policy.allow_implicit_invocation t':
    'skillpeg override demo --set policy.allow_implicit_invocation true',
  'skillpeg update de': 'skillpeg update demo',
  'skillpeg update --al': 'skillpeg update --all',
  'skillpeg update --all de': 'skillpeg update --all de',
  'skillpeg update --all --ap': 'skillpeg update --all --apply',
  'skillpeg check demo ed': 'skillpeg check demo editor',
  'skillpeg check editor ed': 'skillpeg check editor ed',
  'skillpeg link de': 'skillpeg link de',
  'skillpeg link --project /tmp ed': 'skillpeg link --project /tmp editor',
  'skillpeg mcp link ed': 'skillpeg mcp link editor',
  'skillpeg mcp remove se': 'skillpeg mcp remove service',
  'skillpeg list --project ~/my-pro': 'skillpeg list --project ~/my-project',
  'skillpeg setup --zs': 'skillpeg setup --zsh',
  'oms upd': 'oms update',
}

const available = spawnSync('sh', ['-c', 'command -v zsh && command -v jq']).status === 0

test(
  'Zsh completes full commands, aliases, flags, skills, fields, servers and project paths',
  { skip: !available },
  (t) => {
    const f = sandbox(t)
    mkdirSync(join(f.home, 'my-project'))
    write(join(f.root, 'skills.json'), { demo: {}, editor: { scope: 'library' } })
    write(join(f.root, 'overrides.json'), { demo: {}, old: {} })
    write(join(f.root, 'mcp.json'), { service: {} })
    const output = execFileSync('zsh', ['-f', '-c', script, 'zsh', ...Object.keys(cases)], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...f.env, ZDOTDIR: f.home, TERM: 'xterm' },
    })
    const results = output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('RESULT='))
      .map((line) => line.slice(7))
    assert.deepEqual(results, Object.values(cases))
  },
)
