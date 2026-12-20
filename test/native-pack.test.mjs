import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEngines, releaseEngines } from '../scripts/native-pack.mjs'

test('a release must pack the tested binaries with executable permissions restored', () => {
  const files = releaseEngines.map(path => ({ path, mode: path.endsWith('.exe') ? 0o644 : 0o755, size: 1000 }))
  checkEngines(files, releaseEngines)
  for (const engine of files) {
    const others = files.filter(file => file !== engine)
    assert.throws(() => checkEngines(others, releaseEngines), /Missing/)
    assert.throws(() => checkEngines([...others, { ...engine, size: 0 }], releaseEngines), /empty/)
    if (!engine.path.endsWith('.exe')) {
      assert.throws(() => checkEngines([...others, { ...engine, mode: 0o644 }], releaseEngines), /executable bit/)
    }
  }
  assert.throws(() => checkEngines([...files, { path: 'bin/native/extra' }], releaseEngines, { release: true }), /Unexpected/)
})
