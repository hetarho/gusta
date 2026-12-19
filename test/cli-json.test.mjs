import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { printJSON } from '../src/cli-json.mjs'
import { execute, fixture } from './helpers/vibe-fixture.mjs'

test('CLI JSON preserves values and log filtering, with indentation only for terminals', () => {
  const message = '  spaces\n한국어 "quote"\t'
  const original = { ok: false, details: [message, null], logs: ['private'] }
  const expected = { ok: false, details: [message, null] }
  for (const isTTY of [undefined, false, true]) {
    let text = ''
    printJSON(original, (key, value) => key === 'logs' ? undefined : value, { isTTY, write(chunk) { text += chunk } })
    assert.deepEqual(JSON.parse(text), expected)
    assert.equal(text, JSON.stringify(expected, null, isTTY ? 2 : 0) + '\n')
  }
})

test('piped status, work, board, brief and failed FORMAT lookups retain machine-readable responses', async t => {
  const { root } = await fixture(t)
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const call = async (args, status = 0) => {
    const result = await execute(process.execPath, [cli, ...args, '--target', root, '--json']).catch(error => error)
    assert.equal(result.code ?? 0, status, result.stderr)
    const value = JSON.parse(result.stdout)
    assert.equal(result.stdout, JSON.stringify(value) + '\n')
    return value
  }
  assert.equal((await call(['vibe', 'status', '--section', 'summary', '--no-fetch'])).counts.remaining, 3)
  assert.equal((await call(['work', 'status'])).schemaVersion, 1)
  assert.equal((await call(['board'])).tasks.length, 3)
  assert.equal((await call(['vibe', 'brief', 'T001'])).taskId, 'T001')
  const failure = await call(['vibe', 'format', '--section', 'missing'], 1)
  assert.equal(failure.ok, false)
  assert.match(failure.error, /missing/)
})
