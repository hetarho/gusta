import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const read = file => readFile(new URL(file, root), 'utf8')

test('the VSIX bundles every CLI module the extension loads and every module those import', async () => {
  const script = await read('scripts/package-vscode.mjs')
  const list = script.match(/const readers = \[([^\]]*)\]/)
  assert.ok(list, 'scripts/package-vscode.mjs names its readers')
  const readers = new Set([...list[1].matchAll(/'([^']+)'/g)].map(match => match[1]))
  const extension = await read('vscode/extension.cjs')
  const loaded = [...extension.matchAll(/\bload\('([^']+)'\)/g)].map(match => match[1])
  assert.ok(loaded.length > 0)
  const missing = loaded.filter(name => !readers.has(name)).map(name => `vscode/extension.cjs loads ${name}`)
  for (const name of readers) {
    const source = await read(`src/${name}.mjs`)
    for (const [, imported] of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*)'\.\/([^']+)\.mjs'/g)) {
      if (!readers.has(imported)) missing.push(`src/${name}.mjs imports ${imported}`)
    }
  }
  assert.deepEqual(missing, [])
})
