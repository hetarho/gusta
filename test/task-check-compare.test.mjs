import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { compareRuns, compareTaskChecks } from '../src/task-check-compare.mjs'
import { lastTaskRuns, recordedCheck, runCheck } from '../src/vibe-check.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'

// check.mjs prints one failed test per name in failing.txt, or only fails when the file says so.
const SCRIPT = `import { readFileSync, appendFileSync } from 'node:fs'
appendFileSync(process.argv[2], process.cwd() + ' ' + process.env.GUSTA_DIFF_BASE + '\\n')
const names = readFileSync('failing.txt', 'utf8').split('\\n').filter(Boolean)
for (const name of names) if (name !== 'silent') console.log('✖ ' + name + ' (' + Math.random() + 'ms)')
process.exitCode = names.length ? 1 : 0\n`

async function project(t, earlier, later, prepare) {
  const { root, temporary } = await fixture(t, 1)
  const ledger = path.join(temporary, 'ran.txt'), command = `node check.mjs ${ledger}`
  await writeFile(ledger, '')
  await writeFile(path.join(root, 'check.mjs'), SCRIPT)
  await writeFile(path.join(root, 'failing.txt'), earlier.join('\n'))
  if (prepare) {
    const arch = path.join(root, 'spec/ssot/ARCH.md')
    await writeFile(arch, (await readFile(arch, 'utf8')).replace('  - task, before done', `  - prepare: \`${prepare}\`\n  - task, before done`))
  }
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'before')
  const before = await git(root, 'rev-parse', 'HEAD')
  await writeFile(path.join(root, 'failing.txt'), later.join('\n'))
  await git(root, 'commit', '-qam', 'task', '--allow-empty')
  const run = { command, ok: false, exitCode: 1, commit: before, failedNames: later.filter((name) => name !== 'silent'), diffBase: before }
  const ran = async () => (await readFile(ledger, 'utf8')).split('\n').filter(Boolean).map((line) => line.split(' '))
  const places = async () => readdir(worktreeHome(await inspectWorkspace({ targetRoot: root }))).catch(() => [])
  return { root, before, run, command, ran, places, head: await git(root, 'rev-parse', 'HEAD') }
}

test('a failure is added or older by the names of both runs, in a prepared workspace that is removed; a second question runs nothing', async (t) => {
  const p = await project(t, ['old one', 'repaired'], ['old one', 'new one'], 'node -e "fs.writeFileSync(\'prepared\',\'\')"')
  await writeFile(path.join(p.root, 'open.txt'), 'uncommitted')
  const prepared = []
  const check = async (options, command) => { prepared.push(existsSync(path.join(options.targetRoot, 'prepared'))); return runCheck(options, command) }
  const question = { targetRoot: p.root, runs: [p.run, { command: 'lint', ok: true, failedNames: [] }], before: p.before }
  const answer = await compareTaskChecks(question, { check })
  assert.deepEqual(answer, { before: p.before, added: [{ command: p.command, test: 'new one' }], older: [{ command: p.command, test: 'old one', commit: p.before }], notCompared: [] })
  assert.deepEqual(prepared, [true])
  const [[place, base]] = await p.ran()
  assert.notEqual(place, p.root); assert.equal(existsSync(place), false)
  assert.equal(base, p.head, 'the earlier commit as its own diff base would select no test')
  assert.deepEqual(await p.places(), [])
  assert.equal((await git(p.root, 'worktree', 'list')).split('\n').length, 1)
  assert.equal(await git(p.root, 'status', '--porcelain'), '?? open.txt')
  assert.deepEqual(await compareTaskChecks(question, { prepare: () => assert.fail('no workspace is made') }), answer)
  assert.equal((await p.ran()).length, 1)
})

test('without a named test the exit of the earlier run decides', async (t) => {
  const old = await project(t, ['silent'], ['silent'])
  assert.deepEqual((await compareTaskChecks({ targetRoot: old.root, runs: [old.run], before: old.before })).older, [{ command: old.command, test: null, commit: old.before }])
  const added = await project(t, [], ['silent'])
  assert.deepEqual((await compareTaskChecks({ targetRoot: added.root, runs: [added.run], before: added.before })).added, [{ command: added.command, test: null }])
})

test('a run that names no test is added where the earlier run named some', async (t) => {
  const p = await project(t, ['old one'], ['silent'])
  const answer = await compareTaskChecks({ targetRoot: p.root, runs: [p.run], before: p.before })
  assert.deepEqual([answer.added, answer.older], [[{ command: p.command, test: null }], []])
})

test('an earlier answer is used again only for the same diff base, whatever the command says', async (t) => {
  const p = await project(t, [], ['chosen'])
  // The script selects by the base it reads itself: from the first commit it runs a test that fails.
  const first = await git(p.root, 'rev-parse', `${p.before}~1`)
  const names = (base) => base === first ? ['chosen'] : []
  const asked = []
  const check = async ({ diffBase }) => { asked.push(diffBase); return { result: { ok: !names(diffBase).length, exitCode: names(diffBase).length }, failedNames: names(diffBase) } }
  const ask = (diffBase) => compareTaskChecks({ targetRoot: p.root, runs: [{ ...p.run, command: 'npm test', diffBase }], before: p.before }, { check })
  assert.equal((await ask(first)).older.length, 1)
  assert.equal((await ask(p.before)).added.length, 1)
  assert.equal((await ask(first)).older.length, 1)
  assert.deepEqual(asked, [first, p.head])
})

test('a failure in a test file the earlier commit does not hold is added', async (t) => {
  const p = await project(t, [], [])
  await writeFile(path.join(p.root, 'new.test.mjs'), "import test from 'node:test'\ntest('fresh', () => { throw new Error('no') })\n")
  const command = 'node --test new.test.mjs'
  const ask = (failedNames) => compareTaskChecks({ targetRoot: p.root, runs: [{ ...p.run, command, failedNames }], before: p.before })
  assert.deepEqual((await ask(['fresh'])).added, [{ command, test: 'fresh' }])
  assert.deepEqual((await ask([])).added, [{ command, test: null }], 'both runs fail without a name, but the file is new')
  const newFile = (words) => words.includes('new.test.ts')
  assert.deepEqual(compareRuns({ command: 'unit', failedNames: ['new.test.ts > total', 'old.test.ts > total'] }, { ok: false, failedNames: ['new.test.ts > total', 'old.test.ts > total'] }, newFile).map(({ added }) => added), [true, false])
})

test('a workspace that cannot be made or prepared, and a run without an end, name no failure as older', async (t) => {
  const p = await project(t, ['old one'], ['old one'], 'node -e "console.error(\'no registry\');process.exit(4)"')
  const ask = (injected, before = p.before) => compareTaskChecks({ targetRoot: p.root, runs: [p.run], before }, injected)
  const none = async (answer, reason) => {
    assert.deepEqual([answer.added, answer.older], [[], []])
    assert.equal(answer.notCompared.length, 1); assert.equal(answer.notCompared[0].command, p.command)
    assert.match(answer.notCompared[0].reason, reason)
    assert.deepEqual(await p.places(), [])
  }
  await none(await ask(), /not prepared[^]*no registry/)
  assert.equal((await p.ran()).length, 0)
  const refused = (cwd, args, codes) => args[1] === 'add' ? Promise.reject(new Error('disk full')) : import('../src/workspace.mjs').then(({ git }) => git(cwd, args, codes))
  await none(await ask({ git: refused }), /disk full/)
  await none(await ask({}, 'f'.repeat(40)), /./)
  const prepare = async () => ({ ok: true, steps: [] }), ended = (result) => async () => ({ result: { ok: false, exitCode: 1, ...result }, failedNames: ['old one'] })
  await none(await ask({ prepare, check: ended({ timedOut: true }) }), /out of time/)
  await none(await ask({ prepare, check: ended({ exitCode: 127 }) }), /does not have the command/)
  await none(await ask({ prepare, check: async () => { throw new Error('check broke') } }), /check broke/)
  assert.equal((await ask({ prepare })).older.length, 1, 'an answer that was not given is not kept')
})

test('a recorded run keeps what a comparison needs: the command as written, its diff base, the plan of a label', () => {
  const [last] = lastTaskRuns([{ tier: 'task', command: 'a\nb', ok: false, diffBase: 'x' }])
  assert.equal(last.command, 'a\nb'); assert.equal(last.diffBase, 'x')
  assert.deepEqual(recordedCheck('verification-plan:spec/checks.json#task'), { plan: 'spec/checks.json' })
  assert.deepEqual(recordedCheck('npm test'), { command: 'npm test' })
})

test('the earlier commit runs with the preload of its own test script, and an answer stored without it is not used', async (t) => {
  const p = await project(t, [], [])
  const runner = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  t.after(() => { if (runner !== undefined) process.env.NODE_TEST_CONTEXT = runner })
  const script = (preload) => writeFile(path.join(p.root, 'package.json'), JSON.stringify({ scripts: { test: `node --test --import ./${preload}` } }))
  await script('earlier.mjs')
  await writeFile(path.join(p.root, 'earlier.mjs'), 'globalThis.preloaded = true\n')
  await writeFile(path.join(p.root, 'a.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('needs the preload', () => assert.equal(globalThis.preloaded, true))\n")
  await git(p.root, 'add', '-A'); await git(p.root, 'commit', '-qm', 'earlier')
  const before = await git(p.root, 'rev-parse', 'HEAD')
  await script('later.mjs')
  const command = 'node --test a.test.mjs'
  const file = path.join(runtimeRoot(await inspectWorkspace({ targetRoot: p.root })), 'task-check-answers.json')
  await mkdir(path.dirname(file), { recursive: true })
  const stale = [before, command, before].join('\u0000')
  await writeFile(file, JSON.stringify({ schemaVersion: 1, entries: { [stale]: { ok: false, failedNames: ['needs the preload'] } } }))
  const run = { ...p.run, command, failedNames: ['needs the preload'], diffBase: before }
  const answer = await compareTaskChecks({ targetRoot: p.root, runs: [run], before })
  assert.deepEqual([answer.added, answer.older, answer.notCompared], [[{ command, test: 'needs the preload' }], [], []])
})
