import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { heldReason, installedVersion, isHeld, kitState, readKit } from '../src/hyper-kit.mjs'
import { lockKit } from './helpers/kit.mjs'

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('a project is current, missing, older or newer than the server, and only missing and older hold it', () => {
  const cases = [['1.2.3', 'current'], [null, 'missing'], ['1.2.2', 'older'], ['1.2.3-beta.1', 'older'], ['1.10.0', 'newer']]
  for (const [installed, state] of cases) {
    const kit = kitState(installed, '1.2.3')
    assert.deepEqual(kit, { state, installed, server: '1.2.3' })
    assert.equal(isHeld(kit), ['missing', 'older'].includes(state), state)
  }
  assert.equal(kitState('1.9.0', '1.10.0').state, 'older', 'versions are numbers, not text')
  assert.deepEqual([...new Set(cases.map(([, state]) => state))].sort(), [...CONTRACT.kitStates].sort())
  assert.equal(isHeld(null), false)
})

test('the version is read from the lock, also when a file was changed locally', async t => {
  const root = await project(t)
  assert.deepEqual(await readKit({ root, server: '1.2.3' }), { state: 'missing', installed: null, server: '1.2.3' })
  // The lock names a file that is not there.
  lockKit(root, '1.2.3')
  assert.deepEqual(await readKit({ root, server: '1.2.3' }), { state: 'current', installed: '1.2.3', server: '1.2.3' })
  for (const text of ['<<<<<<<', JSON.stringify({ schemaVersion: 1, packageName: '@haeram/gusta', files: { a: { sha256: '0'.repeat(64) } } })]) {
    await writeFile(path.join(root, '.gusta-lock.json'), text)
    await assert.rejects(installedVersion(root))
  }
})

test('on a server with the two users the project user reads the version', async () => {
  const calls = []
  const users = { invoke: async (...args) => { calls.push(args); return '1.2.2' } }
  assert.deepEqual(await readKit({ root: '/closed', users, server: '1.2.3' }), { state: 'older', installed: '1.2.2', server: '1.2.3' })
  assert.deepEqual(calls, [['./hyper-kit.mjs', 'installedVersion', '/closed']])
})

test('the reason names what to do, and both versions when the project is older', () => {
  const english = text => text, korean = (_, text) => text
  assert.match(heldReason(english, kitState(null, '1.2.3')), /not installed.*Install it first/)
  for (const t of [english, korean]) for (const version of ['1.2.2', '1.2.3']) assert.ok(heldReason(t, kitState('1.2.2', '1.2.3')).includes(version))
})
