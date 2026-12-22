import { chmodSync } from 'node:fs'
import { buildSync } from 'esbuild'

const common = {
  bundle: true,
  platform: 'node',
  mainFields: ['module', 'main'],
  target: 'node22',
  format: 'cjs',
  minify: true,
  define: { 'import.meta.url': '""' },
}

buildSync({
  ...common,
  entryPoints: ['src/cli.ts'],
  external: ['./yaml.cjs', './toml.cjs', 'yaml', 'toml-eslint-parser'],
  outfile: 'dist/skillpeg.cjs',
})
chmodSync('dist/skillpeg.cjs', 0o755)

buildSync({
  ...common,
  stdin: {
    contents: "module.exports = require('yaml')",
    resolveDir: process.cwd(),
  },
  outfile: 'dist/yaml.cjs',
})

buildSync({
  ...common,
  stdin: {
    contents: "module.exports = require('toml-eslint-parser')",
    resolveDir: process.cwd(),
  },
  outfile: 'dist/toml.cjs',
})
