import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { addTestPreload } from '../src/test-preload.mjs'
import { runCheck, runVibeCheck } from '../src/vibe-check.mjs'

const P = '--import ./p.mjs'
const scripts = { test: `node --test ${P}` }
const add = (command, of = scripts) => addTestPreload(command, of, '/repo')

test('every node --test call of a command gets the missing preload once, and nothing else changes', () => {
  // ^ marks where the options are inserted.
  const table = [
    'node^ --test a.mjs',
    'node^ --test a.mjs & node^ --test b.mjs && node^ --test c.mjs; node^ --test d.mjs || node^ --test e.mjs\nnode^ --test f.mjs',
    'node^ --test a.mjs & a=$!; node^ --test b.mjs & b=$!; wait $a $b',
    'env -u NAME node^ --test a.mjs',
    'timeout 60 node^ --test a.mjs',
    'timeout -s KILL -k 5 60s nice -n 10 command exec node^ --test',
    'A="x y" B=2 /usr/bin/node^ --test a.mjs',
    'node^ --test a.mjs 2>&1 | tail -5',
    '( node^ --test a.mjs ) && (node^ --test b.mjs) && { node^ --test c.mjs; } && ! node^ --test d.mjs',
    "node^ --test --test-name-pattern='node --test x && node --test y' a.mjs",
    'echo "node --test" && node^ --test a.mjs # node --test b.mjs',
    'node^ --test-only --test a.mjs \\\n  b.mjs',
    'cat <<EOF\nnode --test in.mjs\nEOF\nnode^ --test a.mjs',
    'x=$(node --test a.mjs) y=`node --test b.mjs` && node^ --test c.mjs',
    'node^ --test --import ./other.mjs a.mjs',
    'node^ --test --require ./p.mjs a.mjs',
    'node^ --test --import p.mjs a.mjs',
    'node^ -C dev --test',
  ]
  for (const marked of table) {
    assert.deepEqual(add(marked.replaceAll('^', '')), { command: marked.replaceAll('^', ` ${P}`), added: [P] }, marked)
  }
})

test('a call that names the preload, and a command this cannot place, stay as written', () => {
  for (const command of [
    `node --test ${P} a.mjs`, 'node --import=./p.mjs --test', 'node --test --import "/repo/p.mjs" a.mjs',
    'cd web && node --test', 'node --test a.mjs && pushd web', 'env -C web node --test', 'env -i --chdir=web node --test', "node --test a.mjs; sh -c 'cd web'",
    "sh -c 'node --test a.mjs'", 'bash -c "node --test"', 'npm test', 'node script.mjs --test', 'node -e "1" --test', 'sudo node --test', 'xargs node --test',
    'node script.mjs', 'echo node --test', '$(node --test)',
  ]) assert.deepEqual(add(command), { command, added: [] }, command)
})

test('the options come from the test script alone, and calls that differ give none', () => {
  const command = 'node --test a.mjs'
  for (const script of [undefined, 'vitest run', 'node --test', 'npm run test:unit', `node --test ${P} && node --test`, `node --test ${P} && node --test --import ./q.mjs`, `cd web && node --test ${P}`, `node build.mjs ${P}`]) {
    assert.deepEqual(add(command, script === undefined ? {} : { test: script }), { command, added: [] }, String(script))
  }
  assert.deepEqual(addTestPreload(command, undefined), { command, added: [] })
  assert.deepEqual(add(command, { test: 'node --test --import=./p.mjs -r "./my dir/r.cjs" --test-concurrency=2 test/*.mjs && node --test -r "./my dir/r.cjs" --import ./p.mjs b.mjs' }),
    { command: 'node --import=./p.mjs -r "./my dir/r.cjs" --test a.mjs', added: ['--import=./p.mjs', '-r "./my dir/r.cjs"'] })
  assert.deepEqual(add('node --test --require=dotenv', { test: 'node --test --require dotenv --import tsx' }),
    { command: 'node --import tsx --test --require=dotenv', added: ['--import tsx'] })
})

// A test file that passes only with the preload of the test script.
async function project(t) {
  const { root, temporary } = await fixture(t, 1)
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test --import ./preload.mjs' } }))
  await writeFile(path.join(root, 'preload.mjs'), 'globalThis.preloaded = true\n')
  await writeFile(path.join(root, 'a.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('needs the preload', () => assert.equal(globalThis.preloaded, true))\n")
  await writeFile(path.join(root, 'plan.json'), JSON.stringify({ schemaVersion: 1, checks: [{ id: 'unit', tier: 'task', command: 'node --test a.test.mjs' }, { id: 'all', tier: 'batch', command: 'node --test a.test.mjs' }] }))
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project')
  // Without this a test runner started by a test runs no file.
  return { root, temporary, options: { targetRoot: root, env: { NODE_TEST_CONTEXT: undefined } } }
}

test('a task check runs its tests with the preload and records the command as written', async (t) => {
  const p = await project(t)
  const seen = path.join(p.temporary, 'base'), log = path.join(p.temporary, 'checks.jsonl')
  const command = `node --test a.test.mjs && printf %s "$GUSTA_DIFF_BASE" > ${seen}`
  const before = process.env.GUSTA_CHECK_LOG
  process.env.GUSTA_CHECK_LOG = log
  t.after(() => { if (before === undefined) delete process.env.GUSTA_CHECK_LOG; else process.env.GUSTA_CHECK_LOG = before })
  const options = { ...p.options, tier: 'task', diffBase: await git(p.root, 'rev-parse', 'HEAD~1') }
  const first = await runVibeCheck(options, command)
  assert.equal(first.ok, true, first.tail.join('\n'))
  assert.deepEqual(first.addedOptions, ['--import ./preload.mjs'])
  assert.equal(await readFile(seen, 'utf8'), options.diffBase)
  assert.equal(JSON.parse(await readFile(log, 'utf8')).command, command)
  const again = await runVibeCheck(options, command)
  assert.deepEqual([again.cached, again.addedOptions], [true, first.addedOptions])
  const bare = await runVibeCheck(options, 'true')
  assert.equal(Object.hasOwn(bare, 'addedOptions'), false)
})

test('a plan names the options on its check, and a batch check runs as written', async (t) => {
  const p = await project(t)
  const task = await runCheck({ ...p.options, plan: 'plan.json', tier: 'task' })
  assert.equal(task.result.ok, true)
  assert.deepEqual([task.result.checks[0].command, task.result.checks[0].addedOptions, task.result.addedOptions], ['node --test a.test.mjs', ['--import ./preload.mjs'], undefined])
  const cached = await runCheck({ ...p.options, plan: 'plan.json', tier: 'task' })
  assert.deepEqual([cached.result.checks[0].status, cached.result.checks[0].addedOptions], ['cached', ['--import ./preload.mjs']])
  for (const [options, command] of [[{}, 'node --test a.test.mjs'], [{ plan: 'plan.json' }]]) {
    const { result, failedNames } = await runCheck({ ...p.options, ...options, tier: 'batch', allowFinal: true }, command)
    assert.deepEqual([result.ok, failedNames], [false, ['needs the preload']])
    assert.equal(JSON.stringify(result).includes('addedOptions'), false)
  }
})
