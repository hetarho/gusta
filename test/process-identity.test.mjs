import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ownProcess, processWatch } from '../src/process-identity.mjs'

// A process folder of Linux: `numbers` are its IDs from the outer namespace to the inner one.
async function processes(t) {
  const proc = await mkdtemp(path.join(tmpdir(), 'gusta-proc-'))
  t.after(() => rm(proc, { recursive: true, force: true }))
  const add = async (numbers, born, state = 'S') => {
    const folder = path.join(proc, String(numbers[0]))
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'status'), `Name:\tnode\nNSpid:\t${numbers.join('\t')}\nThreads:\t1\n`)
    await writeFile(path.join(folder, 'stat'), `${numbers[0]} (a) b) ${state} ${Array(18).fill(0).join(' ')} ${born} 0\n`)
  }
  await add([1], 5)
  return { add, remove: number => rm(path.join(proc, String(number)), { recursive: true }), ended: processWatch({ proc, space: 'pid:[1]' }) }
}

test('a process of an inner namespace is found by its number there and its start time', async t => {
  const { add, remove, ended } = await processes(t)
  const record = { pid: 7, space: 'pid:[2]', born: '900' }
  // The same number in this namespace, and in another sandbox.
  await add([7], 900)
  await add([40, 7], 800)
  assert.equal(await ended(record), true)
  const other = { ...record, born: '901' }
  await add([41, 7], 901)
  assert.equal(await ended(other), false)
  assert.equal(await ended(other), false)
  await remove(41)
  assert.equal(await ended(other), true)
  // It has exited, and its parent has not asked for its result.
  await add([42, 8], 902, 'Z')
  assert.equal(await ended({ pid: 8, space: 'pid:[2]', born: '902' }), true)
  // A sandbox without /proc tells no start time: its number alone counts.
  assert.equal(await ended({ pid: 7 }), false)
  await remove(40)
  assert.equal(await ended({ pid: 7 }), true)
})

test('a process that this machine cannot answer for has not ended', async t => {
  const { remove, ended } = await processes(t)
  assert.equal(await ended(undefined), false)
  assert.equal(await ended({ space: 'pid:[2]' }), false)
  await remove(1)
  assert.equal(await ended({ pid: 7, space: 'pid:[2]', born: '900' }), false, 'the processes of others are hidden')
  assert.equal(await processWatch({ space: undefined, proc: '/nowhere' })({ pid: 7, space: 'pid:[2]' }), false)
  assert.equal(await processWatch()({ ...ownProcess }), false)
})
