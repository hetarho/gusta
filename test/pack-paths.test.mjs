import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = file => readFileSync(path.join(ROOT, file), 'utf8')

// These read the texts alone. The packed package is checked by `npm run pack:check`, which needs the built client.
test('the package ships the built web client, and every path it ships starts in a folder or file of this repository', () => {
  const { files } = JSON.parse(read('package.json'))
  assert.deepEqual(files.filter(file => file.split('/')[0] === 'web'), ['web/dist'])
  // npm leaves out a path that is not there, and says nothing.
  const tracked = name => execFileSync('git', ['ls-files', '--', name], { cwd: ROOT, encoding: 'utf8' }) !== ''
  assert.deepEqual(files.filter(file => !tracked(file.split('/')[0])), [])
})

test('the check of the packed package looks for the built web client and refuses its sources and its dependencies', () => {
  const script = read('scripts/assert-pack.mjs')
  const required = script.match(/^const requiredCoreFiles = \[[^\]]*\]/m)[0], forbidden = script.match(/^const forbidden = .*$/m)[0]
  for (const file of ['web/dist/index.html', 'web/dist/build.json']) assert.ok(required.includes(`'${file}'`), file)
  for (const folder of ['web/src/', 'web/node_modules/']) assert.ok(forbidden.includes(`file.startsWith('${folder}')`), folder)
})
