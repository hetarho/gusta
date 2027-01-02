import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { beginLook, failLook, judgement, reshape } from '../src/omakase-looks.mjs'
import { LOOK_SERVE, tryLanded } from '../src/omakase-serve.mjs'
import { createLooks } from '../src/web-omakase-look.mjs'
import { orchestratorPrompt } from '../src/yammy-planner.mjs'
import { questions } from './helpers/omakase-record.mjs'

const served = { commit: 'abc', path: '/checkout', pid: 123, startedAt: new Date(0).toISOString() }
const trial = { questions, searchPath: '/tools' }
const results = [{ value: 2, met: true }, { value: 'Blind comparison', met: null }]
const output = JSON.stringify({ results })
const passed = { commit: 'abc', results: results.map((item, question) => ({ ...item, question })), reason: null }

function command({ line = output, code = 0, error, missing = false, wait = false, architecture = '  - try: `node measure`' } = {}) {
  const stopped = [], calls = []
  const deps = {
    read: async (cwd, args) => {
      assert.deepEqual([cwd, args], [served.path, ['show', 'abc:spec/ssot/ARCH.md']])
      return architecture
    },
    env: { PATH: '/old', PORT: '42', DATA_DIR: '/private' },
    start: (name, options) => {
      calls.push({ name, options })
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), pid: error ? undefined : 456 })
      if (!wait) queueMicrotask(() => {
        if (error) return child.emit('error', Object.assign(new Error(), { code: error }))
        child.stdout.write('discarded\n' + line.slice(0, 4))
        child.stdout.end(line.slice(4) + '\n')
        child.emit('close', code)
      })
      return child
    },
    stop: async pid => { stopped.push(pid) },
    alive: async () => false,
    missing: async () => missing,
  }
  return { run: () => tryLanded(served, trial, deps), calls, stopped }
}

test('the foundation specifies the trial contract and the feature preserves the marks', () => {
  const record = { plan: { questions }, features: [{ id: 'f1' }], advice: [], decisions: [], product: {}, hours: 24 }
  const prompt = omakase => orchestratorPrompt({ record, run: { omakase }, at: 0 })
  assert.match(prompt('foundation'), /- look:[^]*- try:.*without a browser.*GUSTA_TRIAL_QUESTIONS.*Under ten seconds.*"results"/)
  assert.match(prompt('f1'), /try:.*unchanged marks/)
})

test('the served checkout runs the trials in its own group with frozen marks and keeps only the last line', async () => {
  const { run, calls, stopped } = command()
  assert.deepEqual(await run(), passed)
  const [{ name, options }] = calls
  assert.equal(name, 'node measure')
  assert.deepEqual(options.env, { PATH: '/tools', GUSTA_TRIAL_QUESTIONS: JSON.stringify(questions) })
  assert.deepEqual([options.cwd, options.detached, stopped], [served.path, true, [456]])
})

test('only a machine failure to start defers to votes, never a command failure or its output', async () => {
  for (const [options, reason] of [
    [{ architecture: '' }, 'no-command'], [{ code: 1 }, 'failed'], [{ error: 'ENOENT' }, 'machine'],
    [{ code: 127 }, 'failed'], [{ code: 127, missing: true }, 'machine'], [{ code: 126, missing: true }, 'machine'],
    [{ error: 'EACCES' }, 'machine'], [{ line: output + '\nnoise' }, 'bad-output'],
    [{ line: '{"reason":"machine"}' }, 'bad-output'], [{ line: '{"results":[]}' }, 'bad-output'],
    [{ line: output.replace('true', 'null') }, 'bad-output'],
  ]) assert.deepEqual(await command(options).run(), { commit: 'abc', reason, results: [] })
})

for (const [program, reason] of [
  ['./missing', 'failed'], ['./non-executable', 'failed'], ['missing-runtime', 'machine'],
]) test(`trial launcher ${program} is classified as ${reason}`, { skip: process.platform === 'win32' }, async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'gusta-trial-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(path.join(cwd, 'non-executable'), '#!/bin/sh\nexit 0\n')
  const result = await tryLanded({ ...served, path: cwd }, { questions, searchPath: cwd }, {
    read: async () => '  - try: `' + program + '`',
    stop: async () => {},
    alive: async () => true,
  })
  assert.deepEqual(result, { commit: served.commit, reason, results: [] })
})

test('timeout and loss of the served process both stop the trial group', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  for (const [duration, reason] of [[LOOK_SERVE.tryMs, 'time'], [LOOK_SERVE.tryMs - 1, 'failed']]) {
    const { run, stopped } = command({ wait: true })
    const answer = run()
    await Promise.resolve()
    t.mock.timers.tick(duration)
    assert.equal((await answer).reason, reason)
    assert.deepEqual(stopped, [456])
  }
})

test('without a browser the same project user serves, measures and ends, only for plans with questions', async () => {
  const calls = []
  const users = { path: async () => '/tools', invoke: async (_, name, ...args) => {
    calls.push([name, ...args])
    return { serveLanded: served, tryLanded: passed }[name]
  } }
  const host = createLooks({ env: {}, access: async () => users, deps: { findBrowser: async () => null } })
  const take = questions => host.take({ root: '/project' }, { questions, signal: new AbortController().signal })
  assert.equal((await take()).tried, undefined)
  assert.equal(calls.length, 0)
  assert.deepEqual(await take(questions), { pictures: [], missed: [], browserless: true, tried: passed })
  assert.deepEqual(calls.map(([name]) => name), ['serveLanded', 'tryLanded', 'endLanded'])
  assert.deepEqual(calls[1].slice(1), [served, trial])
})

test('a missed or absent result prevents ending even with unanimous or silent participants', () => {
  for (const words of [[], [{ ready: true }]]) {
    for (const [tried, blocked] of [
      [passed, false], [{ reason: 'machine' }, false], [undefined, true],
      ...['no-command', 'no-serve', 'time', 'failed', 'bad-output'].map(reason => [{ reason }, true]),
      [{ ...passed, results: [{ value: 'slow', met: false }, results[1]] }, true],
      [{ ...passed, results: [results[0]] }, true],
    ]) {
      const record = { plan: { questions }, looks: [], features: [] }
      assert.equal(beginLook(record, { id: 'l1', feature: 'f1' }, { tried }, 0), null)
      const [look] = record.looks
      look.words = words
      assert.equal(look.failures, 0)
      assert.equal(judgement(words, look.tried, questions).reached, !blocked && words.length > 0)
      assert.equal(reshape(record, look, { features: [] }, { most: { ahead: 5 } }), blocked ? 'bar' : null)
      if (blocked) {
        failLook(look, 2)
        failLook(look, 2)
        assert.equal(look.state, 'skipped')
      }
    }
  }
  const legacy = { plan: {}, looks: [] }
  beginLook(legacy, { id: 'l1' }, {}, 0)
  assert.equal('tried' in legacy.looks[0], false)
})
