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
  'sp sel': 'sp self-update',
  'sp self-update --ap': 'sp self-update --apply',
  'sp upd': 'sp update',
  'sp ls --pr': 'sp ls --project',
  'sp i --lib': 'sp i --library',
  'sp up --al': 'sp up --all',
  'sp chk de': 'sp chk demo',
  'sp rm de': 'sp rm demo',
  'sp sc demo gl': 'sp sc demo global',
  'sp lns ed': 'sp lns editor',
  'sp ln ed': 'sp ln editor',
  'sp unln editor --for': 'sp unln editor --forget',
  'sp ov demo --un': 'sp ov demo --unset',
  'sp ovs de': 'sp ovs demo',
  'sp mcp r': 'sp mcp r',
  'sp mcp ln ed': 'sp mcp ln editor',
  'sp mcp unln ed': 'sp mcp unln editor',
  'sp mcp rm se': 'sp mcp rm service',
  'sp mcp sy': 'sp mcp sync',
  'sp install --lib': 'sp install --library',
  'sp link editor --mc': 'sp link editor --mcp',
  'sp unlink editor --for': 'sp unlink editor --forget',
  'sp scope demo gl': 'sp scope demo global',
  'sp scope demo li': 'sp scope demo library',
  'sp override de': 'sp override demo',
  'sp override ed': 'sp override editor',
  'sp overrides ed': 'sp overrides editor',
  'sp ov ed': 'sp ov editor',
  'sp ovs ed': 'sp ovs editor',
  'sp overrides ol': 'sp overrides old',
  'sp override demo --unset interface.br': 'sp override demo --unset interface.brand_color',
  'sp override demo --set policy.allow_implicit_invocation t':
    'sp override demo --set policy.allow_implicit_invocation true',
  'sp update de': 'sp update demo',
  'sp update --al': 'sp update --all',
  'sp update --all de': 'sp update --all de',
  'sp update --all --ap': 'sp update --all --apply',
  'sp check demo ed': 'sp check demo editor',
  'sp check editor ed': 'sp check editor ed',
  'sp link de': 'sp link de',
  'sp link --project /tmp ed': 'sp link --project /tmp editor',
  'sp mcp link ed': 'sp mcp link editor',
  'sp mcp remove se': 'sp mcp remove service',
  'sp list --project ~/my-pro': 'sp list --project ~/my-project',
  'sp setup --zs': 'sp setup --zsh',
  'sp --ver': 'sp --version',
  'skillpeg upd': 'skillpeg update',
  'skillpeg mcp ln ed': 'skillpeg mcp ln editor',
}

const available = spawnSync('sh', ['-c', 'command -v zsh && command -v jq']).status === 0

test(
  'Zsh completes full commands, aliases, flags, skills, fields, servers and project paths',
  { skip: !available },
  (t) => {
    const f = sandbox(t)
    // Ignore completions installed in the developer's interactive shell.
    delete f.env.FPATH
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
