import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, symlink, unlink, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import path from 'node:path'
import { fixture } from './helpers/vibe-fixture.mjs'
import { parseVerificationPlan } from '../src/verification-plan.mjs'
import { runCheck } from '../src/vibe-check.mjs'

const traced = { skip: typeof Module.registerHooks !== 'function' }
const check = { id: 'unit', tier: 'task', command: 'node --test {files}', env: ['NODE_OPTIONS'],
  inputs: ['common'], files: ['*.test.mjs'], trace: 'node' }
const plan = overrides => ({ schemaVersion: 1, checks: [{ ...check, ...overrides }] })
test('tracing requires file pathspecs, a single placeholder and declared environment', () => {
  for (const bad of [{ files: [] }, { trace: 'other' }, { files: ['../escape'] }, { files: undefined },
    { trace: undefined }, { env: undefined }, { command: 'node --test' }, { command: '{files} {files}' }]) {
    assert.throws(() => parseVerificationPlan(plan(bad)), /invalid verification plan/)
  }
})

async function project(t, sources) {
  const { root } = await fixture(t, 0)
  const put = (file, value = '') => writeFile(path.join(root, file), value)
  await mkdir(path.join(root, 'items'))
  await put('plan.json', JSON.stringify(plan()))
  for (const [file, content] of Object.entries(sources)) await put(file, content)
  const run = async (options = {}) => {
    const { result } = await runCheck({ targetRoot: root, tier: 'task', plan: 'plan.json', env: { NODE_OPTIONS: '--no-warnings' }, ...options })
    return result.checks[0]
  }
  return { root, run, put }
}

function counts(result, total, ran, untraceable = 0) {
  assert.equal(result.ok, true, result.tail.join('\n'))
  assert.deepEqual(result.testFiles, { total, ran, reused: total - ran, untraceable }, result.tail.join('\n'))
}

test('only direct and child module readers rerun, including new tests and quoted paths', traced, async t => {
  const { run, put } = await project(t, {
    'one.test.mjs': "import './shared.mjs'",
    'two.test.mjs': "import {execFileSync} from 'node:child_process'; execFileSync(process.execPath, ['child.mjs'])",
    'child.mjs': "import './shared.mjs'",
    'other space.test.mjs': "if (!process.env.NODE_OPTIONS.includes('--no-warnings')) throw Error()",
    'shared.mjs': '',
  })
  const preload = new URL('./helpers/hermetic-env.mjs', import.meta.url).href
  await put('plan.json', JSON.stringify(plan({ command: `node --test --import ${preload} {files}` })))
  counts(await run(), 3, 3)
  await put('unrelated')
  counts(await run(), 3, 0)
  await put('shared.mjs', 'export const value = 1')
  const partial = await run()
  counts(partial, 3, 2)
  assert.equal(partial.provenCommits.length, 1)
  await put('new.test.mjs')
  counts(await run(), 4, 1)
  counts(await run({ noCache: true }), 4, 4)
})

test('ignored contents, listings, missing paths and common inputs invalidate their readers', traced, async t => {
  const { run, put } = await project(t, {
    '.gitignore': 'data\n', data: 'a',
    'read.test.mjs': "import {readFile} from 'node:fs/promises'; await readFile('data')",
    'list.test.mjs': "import {readdirSync} from 'node:fs'; readdirSync('items')",
    'missing.test.mjs': "import {existsSync} from 'node:fs'; existsSync('missing')",
  })
  counts(await run(), 3, 3)
  for (const file of ['data', 'items/new', 'missing', 'common']) {
    await put(file, 'b')
    counts(await run(), 3, file === 'common' ? 3 : 1)
  }
})

test('external Git is reusable, project programs and unrecorded children are not', traced, async t => {
  const spawn = "import {spawnSync} from 'node:child_process'; "
  const { run } = await project(t, {
    'project.test.mjs': spawn + "spawnSync('git', ['status'])",
    'child.test.mjs': spawn + "spawnSync(process.execPath, ['-e', '0'], {env:{}})",
    'outside.test.mjs': spawn + "spawnSync('git', ['--version'], {cwd:'..'})",
    'worker.test.mjs': "import {Worker} from 'node:worker_threads'; new Worker('0', {eval:true, execArgv:[]})",
  })
  counts(await run(), 4, 4, 3)
  counts(await run(), 4, 3, 3)
})

test('a signal alone leaves the successful sibling reusable', traced, async t => {
  const { run, put } = await project(t, {
    'pass.test.mjs': '',
    'signal.test.mjs': "process.kill(process.pid, 'SIGKILL')",
  })
  assert.equal((await run()).ok, false)
  const again = await run()
  assert.equal(again.ok, false)
  assert.deepEqual(again.testFiles, { total: 2, ran: 1, reused: 1, untraceable: 1 })
  await put('signal.test.mjs', "import test from 'node:test'; test('fails', () => {throw Error()})")
  const failed = await run()
  assert.equal(failed.ok, false)
  assert.equal(failed.testFiles.ran, 1)
  await put('signal.test.mjs')
  counts(await run(), 2, 1)
})

test('a changed file and missing or broken records cannot supply a pass', traced, async t => {
  const { run, put } = await project(t, {
    'writer.test.mjs': "import {writeFileSync} from 'node:fs'; writeFileSync('input','changed')",
    'missing.test.mjs': "process.removeAllListeners('exit')",
    'broken.test.mjs': `import fs from 'node:fs'
      process.on('exit', () => fs.writeFileSync(process.env.NODE_GUSTA_TRACE_DIR + '/' + process.env.NODE_GUSTA_TRACE_FILE + '.' + process.pid + '.0', '{'))`,
  })
  for (let i = 0; i < 2; i++) {
    await put('input', 'original')
    counts(await run(), 3, 3, 3)
  }
})

test('concurrent runs keep independent environments isolated', traced, async t => {
  const { run } = await project(t, { 'pass.test.mjs': '' })
  const both = () => Promise.all([run(), run({ env: { NODE_OPTIONS: '--no-deprecation' } })])
  for (const result of await both()) counts(result, 1, 1)
  for (const result of await both()) counts(result, 1, 0)
})

test('embedded project paths disqualify external programs even outside the checkout', traced, async t => {
  const spawn = "import {spawnSync} from 'node:child_process'; const root = process.cwd(); "
  const { run } = await project(t, {
    'flag.test.mjs': spawn + "spawnSync('git', ['--git-dir=' + root + '/.git', 'status'], {cwd:'..'})",
    'shell.test.mjs': spawn + "spawnSync('sh', ['-c', 'cat ' + root + '/plan.json'], {cwd:'..'})",
    'env.test.mjs': spawn + "spawnSync('git', ['--version'], {cwd:'..', env:{...process.env, SAMPLE:'prefix=' + root + '/file'}})",
    'inherited.test.mjs': spawn + "process.env.SAMPLE = root; spawnSync('git', ['--version'], {cwd:'..', env:{...process.env}})",
  })
  counts(await run(), 4, 4, 3)
  counts(await run(), 4, 3, 3)
})

test('stat and lstat track file bytes and modes and readlink tracks a changed target with identical bytes', traced, async t => {
  const { root, run, put } = await project(t, {
    'stat.test.mjs': "import {statSync} from 'node:fs'; statSync('data')",
    'lstat.test.mjs': "import {lstat} from 'node:fs/promises'; await lstat('data')",
    'link.test.mjs': "import {readlinkSync} from 'node:fs'; readlinkSync('link')",
    data: 'a', first: 'same', second: 'same',
  })
  const link = path.join(root, 'link')
  await symlink('first', link)
  counts(await run(), 3, 3)
  await put('data', 'b')
  counts(await run(), 3, 2)
  if (process.platform !== 'win32') {
    await chmod(path.join(root, 'data'), 0o755)
    counts(await run(), 3, 2)
  }
  await unlink(link)
  await symlink('second', link)
  counts(await run(), 3, 1)
})

test('a failing command after successful files must run again', traced, async t => {
  const { run, put } = await project(t, { 'pass.test.mjs': '' })
  await put('plan.json', JSON.stringify(plan({ command: 'node --test {files} && node -e "process.exit(1)"' })))
  for (let i = 0; i < 2; i++) {
    const result = await run()
    assert.equal(result.ok, false)
    assert.equal(result.testFiles.ran, 1)
  }
})

test('a missing CommonJS extension candidate cannot supply a pass', traced, async t => {
  const { run, put } = await project(t, {
    'optional.test.mjs': `import { createRequire } from 'node:module'
      try { createRequire(import.meta.url)('./optional-plugin') }
      catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error }`,
  })
  counts(await run(), 1, 1, 1)
  await put('optional-plugin.js', 'module.exports = 1')
  counts(await run(), 1, 1)
})

test('a higher priority CommonJS file invalidates a JSON lookup', traced, async t => {
  const { run, put } = await project(t, {
    'reader.test.mjs': "import {createRequire} from 'node:module'; createRequire(import.meta.url)('./package')",
    'package.json': '{}',
  })
  counts(await run(), 1, 1)
  counts(await run(), 1, 0)
  await put('package.js', 'module.exports = 1')
  counts(await run(), 1, 1)
})

test('an untraceable test failure preserves a traceable sibling', traced, async t => {
  const { run } = await project(t, {
    'pass.test.mjs': '',
    'fail.test.mjs': "import {spawnSync} from 'node:child_process'; spawnSync('git', ['--version']); process.exitCode = 1",
  })
  for (const ran of [2, 1]) {
    const result = await run()
    assert.equal(result.ok, false)
    assert.deepEqual(result.testFiles, { total: 2, ran, reused: 2 - ran, untraceable: 1 })
  }
})

test('changing a nested ESM package mapping invalidates only its reader', traced, async t => {
  const manifest = target => JSON.stringify({ name: 'sample', exports: './' + target })
  const { run, put } = await project(t, {
    'items/package.json': manifest('first.mjs'),
    'items/reader.test.mjs': "import 'sample'",
    'items/first.mjs': '',
    'items/second.mjs': '',
    'other.test.mjs': '',
  })
  counts(await run(), 2, 2)
  counts(await run(), 2, 0)
  await put('items/package.json', manifest('second.mjs'))
  counts(await run(), 2, 1)
})

test('a require preload can read settings before the recorder starts', traced, async t => {
  const { run, put } = await project(t, {
    'setup.cjs': "global.settings = JSON.parse(require('node:fs').readFileSync('settings.json'))",
    'settings.json': 'true',
    'settings.test.mjs': 'if (!globalThis.settings) throw Error("changed settings")',
  })
  await put('plan.json', JSON.stringify(plan({ command: 'node --require ./setup.cjs --test {files}' })))
  const first = await run()
  await put('settings.json', 'false')
  const changed = await run()
  assert.equal(changed.ok, false)
  counts(first, 1, 1, 1)
  assert.equal(changed.testFiles.ran, 1)
})

test('recursive copies can read a changed descendant without public fs calls', traced, async t => {
  const { run, put } = await project(t, {
    'items/data': 'first',
    'other.test.mjs': '',
    'copy.test.mjs': `import fs from 'node:fs'
      import { tmpdir } from 'node:os'
      import { join } from 'node:path'
      const dest = fs.mkdtempSync(join(tmpdir(), 'copy-'))
      try {
        fs.cpSync('items', dest, { recursive: true })
        if (fs.readFileSync(join(dest, 'data'), 'utf8') !== 'first') throw Error('changed copy')
      } finally { fs.rmSync(dest, { recursive: true }) }`,
  })
  const first = await run()
  await put('items/data', 'second')
  const changed = await run()
  assert.equal(changed.ok, false)
  counts(first, 2, 2, 1)
  assert.deepEqual(changed.testFiles, { total: 2, ran: 1, reused: 1, untraceable: 1 })
})

test('startup and runtime environment files invalidate their readers', traced, async t => {
  const { run, put } = await project(t, {
    'startup.env': 'STARTUP_VALUE=one',
    '.env': 'RUNTIME_VALUE=one',
    'startup.test.mjs': 'if (!process.env.STARTUP_VALUE) throw Error()',
    'runtime.test.mjs': `import { loadEnvFile } from 'node:process'
      loadEnvFile()
      if (!process.env.RUNTIME_VALUE) throw Error()`,
  })
  await put('plan.json', JSON.stringify(plan({ command: 'node --env-file startup.env --test {files}' })))
  counts(await run(), 2, 2)
  counts(await run(), 2, 0)
  await put('.env', 'RUNTIME_VALUE=two')
  const runtime = await run()
  await put('startup.env', 'STARTUP_VALUE=two')
  const startup = await run()
  counts(runtime, 2, 1)
  counts(startup, 2, 2)
})
