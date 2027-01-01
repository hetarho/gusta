import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { BRANCH_SERVE, SHOWCASE_STEPS, freePort, renderShowcase, watchBranch } from '../src/branch-serve.mjs'
import { processAlive } from '../src/loop-control.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { readInOrder } from '../src/read-in-order.mjs'
import { execute, git } from './helpers/vibe-fixture.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url)), LINUX = { skip: process.platform !== 'linux' }
// The messages are compared in English, whatever language this machine's owner chose.
const settings = process.env.XDG_CONFIG_HOME = await mkdtemp(path.join(os.tmpdir(), 'gusta-showcase-'))
after(() => rm(settings, { recursive: true, force: true }))

const { serve, list, stop } = SHOWCASE_STEPS, branch = 'feature/cart'
// What the entry hands on for an account that may run project code. No watcher starts where a test has no use for it.
const allowed = { check: { refused: null } }, unwatched = { ...allowed, limitMs: null }
const FILES = 'it holds changed or untracked files', SETTING = 'SETTINGS prune-branches: false'
const there = file => access(file).then(() => true, () => false)
const page = async url => (await fetch(url)).text()
async function until(what) {
  for (const end = Date.now() + 20_000; !await what(); await sleep(20)) assert.ok(Date.now() < end, 'it took too long')
}

async function temporary(t) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-showcase-')))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

// A project on trunk with a branch beside it. What a command of `script` starts ends with this test process at the latest.
async function project(t) {
  const folder = await temporary(t), root = path.join(folder, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await git(root, 'init', '-q', '-b', 'trunk')
  await appendFile(path.join(root, '.git/config'), '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\thooksPath = /dev/null\n')
  const commit = async text => {
    await writeFile(path.join(root, 'page.txt'), text)
    await git(root, 'add', '-A')
    await git(root, 'commit', '-q', '-m', text)
    return git(root, 'rev-parse', 'HEAD')
  }
  await commit('trunk 1')
  await git(root, 'checkout', '-q', '-b', branch)
  const tip = await commit('cart 1')
  await git(root, 'checkout', '-q', 'trunk')
  const script = async (name, text) => {
    const file = path.join(folder, name)
    await writeFile(file, `setInterval(() => { try { process.kill(${process.pid}, 0) } catch { process.exit() } }, 200)\n${text}`)
    return `"${process.execPath}" "${file}"`
  }
  const command = await script('serve.cjs', "require('node:http').createServer((_, answer) => answer.end(require('node:fs').readFileSync('page.txt'))).listen(process.env.PORT, '127.0.0.1')")
  const store = path.join(root, '.git/gusta/v1/showcases')
  // The records by name. The log of a run stands beside its record.
  const records = async () => {
    const names = (await readdir(store).catch(() => [])).filter(name => name.endsWith('.json'))
    // A watcher may remove a record after the folder was listed: it is gone, as if it had not been listed.
    const read = name => readFile(path.join(store, name), 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error })
    const texts = await Promise.all(names.map(async name => [name, await read(name)]))
    return Object.fromEntries(texts.filter(([, text]) => text !== undefined).map(([name, text]) => [name, JSON.parse(text)]))
  }
  t.after(async () => { for (const { pid } of Object.values(await records())) try { process.kill(-pid, 'SIGKILL') } catch { /* It ended. */ } })
  return {
    folder, root, tip, commit, script, command, store, records, options: { targetRoot: root, branch, command },
    recordOf: async tree => (await records())[`${path.basename(tree).replace(/^showcase-/, '')}.json`],
    trees: async () => (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length)).slice(1),
    // Every branch with its commit, and the branch and the files of the caller's own checkout.
    branches: async () => [await git(root, 'for-each-ref'), await git(root, 'symbolic-ref', 'HEAD'), await git(root, 'status', '--porcelain')],
    keepAll: () => writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- prune-branches: false\n'),
  }
}

// ---- The entry, on a machine whose programs answer as given ----

const RECORDS = '/etc/gusta-hyper', FOLDER = '0 41ed', FILE = '0 81a4'
const passwd = (name, id) => `${name}:x:${id}:${id}::/home/${name}:/bin/bash`
// What getent says of an account, id of its groups, cat of a file and stat of a path. A number is the exit code of a failure.
const NO_HOST = { getent: {}, id: {}, cat: {}, stat: { '/': FOLDER, '/etc': FOLDER } }
const HOST = {
  getent: { gusta: passwd('gusta', 990), 'gusta-work': passwd('gusta-work', 991) }, id: { 'gusta-work': 'gusta-work' },
  cat: { [`${RECORDS}/gusta`]: '990', [`${RECORDS}/gusta-work`]: '991' },
  stat: { ...NO_HOST.stat, [RECORDS]: FOLDER, [`${RECORDS}/gusta`]: FILE, [`${RECORDS}/gusta-work`]: FILE },
}
const differing = (machine, program, answers) => ({ ...machine, [program]: { ...machine[program], ...answers } })
// The words before the names a program is asked for, and its exit code for a name it does not know.
const PROGRAMS = { getent: [1, 2], id: [1, 1], cat: [0, 1], stat: [2, 1] }
const answering = ([skip, unknown], answers) => `#!/bin/sh
shift ${skip}
for name; do case "$name" in
${Object.entries(answers).map(([name, answer]) => typeof answer === 'number' ? `'${name}') echo "$name: Permission denied" >&2; exit ${answer};;` : `'${name}') echo '${answer}';;`).join('\n')}
*) echo "$name: No such file or directory" >&2; exit ${unknown};;
esac; done
`

// Runs `gusta vibe showcase`, or `workfolder` when that is the first word, as the account `uid`. `fails`: Git writes down where and how it was called, and fails.
async function entry(t, { machine = {}, uid = 1000, platform, fails = true, cwd, cli = path.join(pkg, 'bin/gusta.mjs') }) {
  const folder = await temporary(t), programs = path.join(folder, 'programs'), log = path.join(folder, 'git.log')
  await mkdir(programs)
  const program = (name, text) => writeFile(path.join(programs, name), text, { mode: 0o755 })
  for (const [name, answers] of Object.entries(machine)) if (answers) await program(name, answering(PROGRAMS[name], answers))
  if (fails) await program('git', `#!/bin/sh\necho "$(pwd -P) $*" >> '${log}'\nexit 1\n`)
  const caller = `process.getuid=()=>${uid}${platform ? `;Object.defineProperty(process,'platform',{value:'${platform}'})` : ''}`
  const env = { ...process.env, PATH: fails ? programs : `${programs}${path.delimiter}${process.env.PATH}` }
  return async (...args) => {
    const { code = 0, stdout, stderr } = await execute(process.execPath, ['--import', `data:text/javascript,${caller}`, cli, 'vibe', ...(args[0] === 'workfolder' ? [] : ['showcase']), ...args], { cwd: cwd ?? folder, env }).catch(error => error)
    return { code, stdout, stderr, git: await readFile(log, 'utf8').catch(() => '') }
  }
}
const STEPS = [['serve', '--branch', branch, '--command', 'exit 0'], ['list'], ['stop', branch]], WORK_FOLDER = ['workfolder', '--name', 'cart']

test('one command serves a branch with no server running, and no branch moves', async t => {
  const { root, tip, command, options, records, store, trees, branches } = await project(t), before = await branches()
  const run = await entry(t, { machine: NO_HOST, fails: false, cwd: root })
  const served = await run('serve', '--branch', branch, '--command', command)
  assert.match(served.stdout, /^http:\/\/127\.0\.0\.1:\d+\n$/)
  assert.match(served.stderr, /^It runs until .+ gusta vibe showcase stop <branch>\.\n$/)
  const url = served.stdout.trim()
  assert.equal(await page(url), 'cart 1')

  const { showcases: [entered, ...more] } = JSON.parse((await run('list', '--json')).stdout)
  assert.deepEqual([entered.branch, entered.url, entered.commit, more], [branch, url, tip, []])
  assert.equal(Date.parse(entered.endsAt) - Date.parse(entered.startedAt), 12 * 60 * 60 * 1000)
  assert.equal((await run('list')).stdout.split('  ').slice(0, 2).join(' '), `${branch} ${url}`)
  // Its worktree is detached at the tip and marked, neither in the caller's checkout nor in .git.
  assert.deepEqual(await trees(), [entered.path])
  assert.ok(!entered.path.startsWith(root + path.sep))
  assert.equal(await git(entered.path, 'rev-parse', 'HEAD'), tip)
  await assert.rejects(git(entered.path, 'symbolic-ref', '-q', 'HEAD'))
  assert.ok(await there(path.join(await git(entered.path, 'rev-parse', '--absolute-git-dir'), 'gusta-showcase')))

  assert.deepEqual(await run('stop', branch), { code: 0, stdout: `Stopped: ${branch}\n`, stderr: '', git: '' })
  await assert.rejects(page(url))
  assert.deepEqual([await trees(), await records(), await readdir(store)], [[], {}, []])
  assert.equal((await run('list')).stdout, 'No showcase runs.\n')
  assert.deepEqual(await branches(), before)

  // A branch that only a remote has, and a branch that the caller's own checkout is on.
  await git(root, 'update-ref', 'refs/remotes/origin/away', tip)
  for (const [name, text] of [['away', 'cart 1'], ['trunk', 'trunk 1']]) {
    assert.equal(await page((await serve({ ...options, branch: name }, unwatched)).url), text)
    await stop({ ...options, branch: name }, allowed)
  }
  // The ports of the caller are left alone: the first two on offer are taken, and one after them can be another program's.
  const offered = [], { port } = await serve(options, { ...unwatched, takenPorts: { includes: free => offered.push(free) < 3 } })
  assert.deepEqual([offered.length > 2, port], [true, offered.at(-1)])
  await stop(options, allowed)
  await assert.rejects(serve({ ...options, branch: 'none' }, unwatched), /There is no branch none\./)
  await assert.rejects(stop(options, allowed), /No showcase of feature\/cart is recorded here\./)
})

test('a serve command gets a port that no system gives to a program that asks for any', async t => {
  // It binds the port only once it runs, and another program could have it by then. Linux gives out those from 32768 on,
  // macOS and Windows those from 49152. Searches start apart, or two starts at once would find the same.
  const found = []
  let draw
  t.mock.method(Math, 'random', () => draw)
  for (draw of [0, 0.5, 1 - Number.EPSILON]) found.push(await freePort([]))
  const [low, middle, high] = found
  assert.ok(low >= 1024 && low < middle && middle < high && high < 32_768, String(found))
})

test('a caller that may not run project code is refused each step before any Git', LINUX, async t => {
  const noUser = "This runs the project's code, and this server has no user of its own for that yet. Run gusta vps first."
  const notIts = "This runs the project's code, so only the project's own session starts it. Ask for it in the project's room."
  const refused = [
    ['the service user of a host', HOST, 990, notIts],
    ["an owner's account on a host", HOST, 1000, notIts],
    ['root on a host', HOST, 0, notIts],
    ['root where there is no host', NO_HOST, 0, noUser],
    ['the service account alone', differing(HOST, 'getent', { 'gusta-work': 2 }), 991, notIts],
    ['the project account alone', differing(HOST, 'getent', { gusta: 2 }), 991, noUser],
    ['accounts that GUSTA did not create', { ...HOST, stat: NO_HOST.stat }, 991, noUser, /gusta-work exists and GUSTA did not create it/],
    ['a records folder that others than root can change', differing(HOST, 'stat', { [RECORDS]: '0 41ff' }), 991, noUser, /Others than root can change \/etc\/gusta-hyper/],
    ["a host whose project account's groups cannot be read", { ...HOST, id: {} }, 991, 'gusta-work must be in no group but its own, and its groups could not be read.'],
    ['getent is missing', { ...NO_HOST, getent: null }, 1000, noUser, /the lookup of the account gusta failed/],
    ['an account lookup that ended with another code', differing(NO_HOST, 'getent', { 'gusta-work': 3 }), 1000, noUser, /the lookup of the account gusta-work failed/],
    ['an account lookup answered with another account', differing(NO_HOST, 'getent', { gusta: passwd('someone', 990) }), 1000, noUser, /but not with that account/],
    ['an account lookup answered without a numeric id', differing(NO_HOST, 'getent', { gusta: passwd('gusta', '') }), 1000, noUser, /but not with that account/],
    ['/ cannot be read', differing(NO_HOST, 'stat', { '/': 1 }), 1000, noUser, /\/ or \/etc could not be read/],
    ['/etc cannot be read', differing(NO_HOST, 'stat', { '/etc': 1 }), 1000, noUser, /\/ or \/etc could not be read/],
    ['the records folder cannot be read', differing(NO_HOST, 'stat', { [RECORDS]: 1 }), 1000, noUser, /\/etc\/gusta-hyper could not be read/],
    ['a records folder while neither account exists', differing(NO_HOST, 'stat', { [RECORDS]: FOLDER }), 1000, noUser, /\/etc\/gusta-hyper exists, but neither/],
    ['a record that does not hold the id of its account', differing(HOST, 'cat', { [`${RECORDS}/gusta`]: '12' }), 991, noUser, /gusta exists and GUSTA did not create it/],
    ['a record that cannot be read', differing(HOST, 'cat', { [`${RECORDS}/gusta-work`]: 1 }), 991, notIts, /gusta-work exists and GUSTA did not create it/],
  ]
  await readInOrder(refused.flatMap(row => [...STEPS, WORK_FOLDER].map(step => [row, step])), async ([[name, machine, uid, first, below = /^$/], step]) => {
    const { code, stdout, stderr, git } = await (await entry(t, { machine, uid }))(...step), text = `${name}, ${step[0]}`
    const [reason, ...more] = JSON.parse(stdout).error.split('\n')
    assert.deepEqual([code, reason, stderr, git], [1, first, '', ''], text)
    assert.match(more.join('\n'), below, text)
  }, 8)
  // The same Git fails the run of every caller that may. On macOS and Windows no program is there to inspect an account.
  const permitted = [['the project user of a host', { machine: HOST, uid: 991 }], ['an account where there is no host', { machine: NO_HOST }], ['macOS', { platform: 'darwin' }], ['Windows', { platform: 'win32', uid: 0 }]]
  await readInOrder(permitted.flatMap(row => [...STEPS, WORK_FOLDER].map(step => [row, step])), async ([[name, caller], step]) => {
    const { code, stdout, git } = await (await entry(t, caller))(...step), text = `${name}, ${step[0]}`
    if (step !== WORK_FOLDER) assert.deepEqual([code, stdout], [1, ''], text)
    assert.match(git, /rev-parse/, text)
  }, 8)
})

test('a refused caller of a new global install runs no Git in the registered projects either', LINUX, async t => {
  const folder = await temporary(t), installed = path.join(folder, 'lib/node_modules/@haeram/gusta'), cli = path.join(installed, 'bin/gusta.mjs')
  for (const name of ['bin', 'src', 'package.json']) await cp(path.join(pkg, name), path.join(installed, name), { recursive: true })
  await mkdir(path.join(folder, 'bin'))
  await symlink(cli, path.join(folder, 'bin/gusta'))
  const { root } = await project(t)
  await registerProject({ targetRoot: root, kitless: true })
  assert.equal((await (await entry(t, { machine: HOST, uid: 1000, cli }))('list')).git, '')
  // The install catches up in that project at the first command of a caller that may run its code.
  assert.ok((await (await entry(t, { machine: HOST, uid: 991, cli }))('list')).git.startsWith(`${root} `))
})

test('without the answer of the entry the core starts, lists and stops nothing', async t => {
  const { root, options, records, trees } = await project(t)
  const steps = { ...SHOWCASE_STEPS, watch: (_, injected) => watchBranch({ targetRoot: root, run: { endsAt: new Date(0).toISOString() } }, injected) }
  const refuse = async () => {
    for (const [name, step] of Object.entries(steps)) {
      for (const injected of [undefined, {}, { check: {} }, { check: true }, { check: { refused: '' } }]) await assert.rejects(step(options, injected), /Nobody asked who may run project code/, name)
      await assert.rejects(step(options, { check: { refused: 'Not you.' } }), { message: 'Not you.' }, name)
      // Nothing is read first: a folder that is not there would be the reason otherwise.
      await assert.rejects(step({ ...options, targetRoot: path.join(root, 'none') }), /Nobody asked/, name)
    }
  }
  await refuse()
  assert.deepEqual([await records(), await trees()], [{}, []])
  const { url } = await serve(options, unwatched)
  await refuse()
  assert.equal(await page(url), 'cart 1')
  await stop(options, allowed)
})

test('the core knows no account and imports no module of the screen, the host or the publishing', async () => {
  const text = await readFile(path.join(pkg, 'src/branch-serve.mjs'), 'utf8')
  const imported = [...text.matchAll(/(?:from |import\()'\.\/([^']+)'/g)].map(([, file]) => file)
  assert.ok(imported.includes('workspace.mjs') && imported.includes('vibe-ab.mjs'))
  for (const file of imported) assert.doesNotMatch(file, /^(?:hyper|web|host|publish)-|accounts/)
  assert.doesNotMatch(text, /gusta-work|getuid|userInfo/)
})

test('a worktree with a changed or untracked file stays with its record, and the next serve stands beside it', async t => {
  const { root, commit, options, records, recordOf, trees, branches } = await project(t)
  const first = await serve(options, unwatched), kept = tree => ({ path: tree, why: FILES })
  await writeFile(path.join(first.path, 'page.txt'), 'edited')
  const stopped = await stop(options, allowed)
  assert.deepEqual(stopped, { schemaVersion: 1, ok: true, branch, stopped: true, kept: [kept(first.path)] })
  assert.deepEqual(await renderShowcase('stop', stopped), { out: `Stopped: ${branch}\nThe worktree ${first.path} stays: ${FILES}.\n`, note: '' })
  assert.equal(processAlive(first.pid), false)
  // Nothing runs, so nothing is listed. The record stays and names no process.
  assert.deepEqual((await list(options, allowed)).showcases, [])
  assert.equal((await recordOf(first.path)).pid, null)

  await git(root, 'checkout', '-q', branch)
  const tip = await commit('cart 2'), before = await branches()
  const second = await serve(options, unwatched)
  assert.deepEqual([second.path, second.commit, second.kept, await page(second.url)], [`${first.path}.2`, tip, [kept(first.path)], 'cart 2'])
  // A serve over a running one ends that first, and here leaves its worktree for the file that was added there.
  await writeFile(path.join(second.path, 'note.txt'), 'added')
  const third = await serve(options, unwatched)
  assert.deepEqual([third.path, third.kept, processAlive(second.pid)], [`${first.path}.3`, [kept(first.path), kept(second.path)], false])
  assert.deepEqual((await list(options, allowed)).showcases.map(({ path }) => path), [third.path])
  assert.equal(new Set(Object.values(await records()).map(({ id }) => id)).size, 3)
  assert.deepEqual([await readFile(path.join(first.path, 'page.txt'), 'utf8'), await git(first.path, 'log', '-1', '--format=%s')], ['edited', 'cart 1'])

  // The third holds nothing, so it goes with its record. The others stay until their files are gone.
  assert.deepEqual((await stop(options, allowed)).kept, [kept(first.path), kept(second.path)])
  assert.deepEqual(await trees(), [first.path, second.path])
  await git(first.path, 'checkout', '-q', '--', 'page.txt')
  await rm(path.join(second.path, 'note.txt'))
  assert.deepEqual(await stop(options, allowed), { schemaVersion: 1, ok: true, branch, stopped: false })
  assert.deepEqual([await trees(), await records(), await branches()], [[], {}, before])
})

test('with prune-branches false a stop keeps every worktree and says so, and the next serve uses a clean one again', async t => {
  const { root, commit, options, records, recordOf, trees, keepAll } = await project(t)
  await keepAll()
  const first = await serve(options, unwatched), { id } = await recordOf(first.path)
  assert.deepEqual(await stop(options, allowed), { schemaVersion: 1, ok: true, branch, stopped: true, kept: [{ path: first.path, why: SETTING }] })
  assert.deepEqual([processAlive(first.pid), await trees(), (await recordOf(first.path)).id, (await list(options, allowed)).showcases], [false, [first.path], id, []])
  await git(root, 'checkout', '-q', branch)
  const tip = await commit('cart 2'), second = await serve(options, unwatched)
  assert.deepEqual([second.path, second.commit, second.kept, await page(second.url), await trees()], [first.path, tip, undefined, 'cart 2', [first.path]])
  // The record of the kept worktree is the new run's.
  assert.deepEqual(Object.keys(await records()).length, 1)
  assert.notEqual((await recordOf(first.path)).id, id)
  await stop(options, allowed)
})

test('a command that ends or does not answer in time is stopped and leaves nothing but its files', async t => {
  const { folder, options, script, records, recordOf, trees } = await project(t)
  const failure = (command, probe, more) => serve({ ...options, command, ...more }, { ...unwatched, probe }).then(() => assert.fail('it serves'), ({ message, details }) => [message, details])
  const ended = `${branch} is not served: the serve command ended before the screen answered.`
  assert.deepEqual(await failure(await script('ends.cjs', "console.log('no such port'); process.exit(3)")), [ended, ['no such port']])
  assert.deepEqual([await records(), await trees()], [{}, []])

  // This one still runs when its time is over, and answered with an error until then.
  const written = path.join(folder, 'pid'), silent = await script('silent.cjs', `require('node:fs').writeFileSync(${JSON.stringify(written)}, String(process.pid))`)
  const probe = async () => { await until(async () => await readFile(written, 'utf8').catch(() => '')); return { ok: false, status: 503 } }
  assert.deepEqual(await failure(silent, probe, { readyTimeoutMs: '300' }), [`${branch} is not served: the screen did not answer on 127.0.0.1:$PORT within 300 ms (last status 503).`, []])
  assert.equal(processAlive(Number(await readFile(written, 'utf8'))), false)
  assert.deepEqual([await records(), await trees()], [{}, []])

  // The last probe runs out of time without an answer: the status given before it is still the one named.
  let probes = 0
  const cutOff = async (_url, left) => {
    if (!probes++) return { ok: false, status: 503 }
    await new Promise(resolve => setTimeout(resolve, left))
    return { ok: false, error: 'timeout' }
  }
  assert.deepEqual(await failure(silent, cutOff, { readyTimeoutMs: '300' }), [`${branch} is not served: the screen did not answer on 127.0.0.1:$PORT within 300 ms (last status 503).`, []])

  const [message, details] = await failure(await script('writes.cjs', "require('node:fs').writeFileSync('made.txt', 'made'); process.exit(1)")), [tree] = await trees()
  assert.deepEqual([message, details], [ended, [`The worktree ${tree} stays: ${FILES}.`]])
  assert.deepEqual([await readFile(path.join(tree, 'made.txt'), 'utf8'), (await recordOf(tree)).pid], ['made', null])
})

test('a stop ends a serve that still waits for its screen', async t => {
  const { options, script, records, trees } = await project(t)
  const waiting = assert.rejects(serve({ ...options, command: await script('silent.cjs', '') }, unwatched), /the serve command ended before the screen answered/)
  await until(async () => Object.values(await records()).some(({ pid }) => pid))
  assert.equal((await stop(options, allowed)).stopped, true)
  await waiting
  assert.deepEqual([await records(), await trees()], [{}, []])
})

test('at the time limit the watcher stops the process, and then removes what need not stay', async t => {
  const { root, options, recordOf, store, trees, keepAll } = await project(t)
  for (const [leave, stays] of [[() => {}, false], [run => writeFile(path.join(run.path, 'note.txt'), 'added'), true], [keepAll, true]]) {
    const { url, path: tree, pid, startedAt } = await serve(options, unwatched), endsAt = new Date(Date.parse(startedAt) + BRANCH_SERVE.limitMs).toISOString()
    const run = { ...await recordOf(tree), endsAt, file: path.join(store, `${path.basename(tree).replace(/^showcase-/, '')}.json`) }
    await leave(run)
    let clock = Date.parse(startedAt), looks = 0
    const wait = async ms => {
      assert.ok(ms > 0 && ms <= BRANCH_SERVE.watchMs)
      assert.equal(await page(url), 'cart 1')
      clock += 60 * 60 * 1000
      looks++
    }
    await watchBranch({ targetRoot: root, run }, { ...allowed, now: () => clock, wait })
    assert.deepEqual([looks, processAlive(pid), (await trees()).includes(tree), (await recordOf(tree))?.pid], [12, false, stays, stays ? null : undefined])
  }
})

test('the process is over before anything looks at its files, at a stop and at the limit', async t => {
  const { root, options, script, recordOf, store, trees } = await project(t)
  // It writes a file when it is told to end. Whoever looked before that would find nothing to keep.
  const command = await script('late.cjs', "process.on('SIGTERM', () => { require('node:fs').writeFileSync('last.txt', 'last'); process.exit() }); require('node:http').createServer((_, answer) => answer.end('up')).listen(process.env.PORT, '127.0.0.1')")
  const first = await serve({ ...options, command }, unwatched)
  assert.deepEqual((await stop(options, allowed)).kept, [{ path: first.path, why: FILES }])
  const { path: tree, startedAt } = await serve({ ...options, command }, unwatched)
  const run = { ...await recordOf(tree), endsAt: startedAt, file: path.join(store, `${path.basename(tree).replace(/^showcase-/, '')}.json`) }
  await watchBranch({ targetRoot: root, run }, allowed)
  for (const kept of [first.path, tree]) assert.equal(await readFile(path.join(kept, 'last.txt'), 'utf8'), 'last')
  assert.deepEqual(await trees(), [first.path, tree])
})

test('the watcher leaves when the run is over before its limit', async t => {
  const { root, options, recordOf, trees } = await project(t), { path: tree, pid } = await serve(options, unwatched)
  const run = { ...await recordOf(tree), endsAt: new Date(Date.now() + BRANCH_SERVE.limitMs).toISOString() }
  // The shell that leads the group can be gone before the server it started, and the run is over only with both.
  const groupGone = () => { try { process.kill(-pid, 0); return false } catch (error) { return error.code === 'ESRCH' } }
  await watchBranch({ targetRoot: root, run }, { ...allowed, wait: async () => { process.kill(-pid, 'SIGKILL'); await until(groupGone) } })
  assert.deepEqual(await trees(), [tree])
})

test('a serve starts its watcher, and nobody types a command at the limit', async t => {
  const { options, records, trees } = await project(t)
  // The screen counts as answered at once, so that a slow start cannot meet the short limit first.
  const { pid, startedAt, endsAt } = await serve(options, { ...allowed, limitMs: 300, probe: async () => ({ ok: true }) })
  assert.equal(Date.parse(endsAt) - Date.parse(startedAt), 300)
  // The record goes after the worktree. Git fails to list the worktrees while the last one is being removed, so it is asked then.
  await until(async () => !Object.keys(await records()).length)
  assert.deepEqual(await trees(), [])
  assert.equal(processAlive(pid), false)
})

test('only a worktree that carries the mark and has a record is taken', async t => {
  const { root, options, store, recordOf, trees } = await project(t)
  const { path: place } = await serve(options, unwatched), record = await recordOf(place)
  await stop(options, allowed)
  // A person's own worktree at the very place, clean: it is neither checked out nor removed.
  await git(root, 'worktree', 'add', '-q', '-b', 'mine', place, 'trunk')
  const { path: beside } = await serve(options, unwatched)
  assert.equal(beside, `${place}.2`)
  assert.equal((await stop(options, allowed)).kept, undefined)
  await writeFile(path.join(store, 'mine.json'), JSON.stringify({ ...record, path: place, pid: null }))
  assert.deepEqual((await stop(options, allowed)).kept, [{ path: place, why: 'it is not the worktree of a served branch' }])
  assert.deepEqual([await trees(), await git(place, 'symbolic-ref', '--short', 'HEAD')], [[place], 'mine'])
  await rm(path.join(store, 'mine.json'))
  // One that carries the mark, and whose record is gone.
  const { path: unrecorded, pid } = await serve(options, unwatched)
  process.kill(-pid, 'SIGKILL')
  await rm(path.join(store, `${path.basename(unrecorded).replace(/^showcase-/, '')}.json`))
  await assert.rejects(stop(options, allowed), /is recorded here/)
  assert.deepEqual(await trees(), [place, unrecorded])
})

test('the number of an ended process may be another process by now', LINUX, async t => {
  const { options, recordOf, store } = await project(t)
  const { path: tree, pid } = await serve(options, unwatched), record = await recordOf(tree)
  process.kill(-pid, 'SIGKILL')
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  t.after(() => other.kill('SIGKILL'))
  await writeFile(path.join(store, `${path.basename(tree).replace(/^showcase-/, '')}.json`), JSON.stringify({ ...record, pid: other.pid }))
  assert.deepEqual((await list(options, allowed)).showcases, [])
  assert.equal((await stop(options, allowed)).stopped, false)
  assert.equal(processAlive(other.pid), true)
})
