import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { INSTALL, UPDATE } from '../src/hyper-prepare.mjs'
import { fileRecord, projectSignIn, readTools, serverDeps, TOOLS_UPDATE, toolsRecordFile, toolVersion, updateTools } from '../src/hyper-tools.mjs'

const HOUR = 3600000, NOW = Date.parse('2026-01-10T00:00:00.000Z')
const ago = hours => new Date(NOW - hours * HOUR).toISOString()
const PRINTS = { claude: v => `${v} (Claude Code)\n`, codex: v => `codex-cli ${v}\n`, agy: v => `${v}\n` }

// A server whose tools exist only here. `installed[copy][tool]` is a version, `published[tool]` {version, time}.
// `update(copy, tool, version)` may change what an update does; by default it installs the asked version.
function world({ installed, published = {}, signIns = {}, update, record = null, now = NOW }) {
  const scripts = [], requests = [], writes = []
  const shell = copy => async script => {
    scripts.push(`${copy}: ${script}`)
    const probe = /^command -v (\w+) .* \1 --version$/.exec(script)
    if (probe) {
      const version = installed[copy][probe[1]]
      if (version === undefined) return { code: 127, stdout: '', stderr: '' }
      return version === null ? { code: 1, stdout: '', stderr: 'broken' } : { code: 0, stdout: PRINTS[probe[1]](version), stderr: '' }
    }
    const tool = Object.keys(UPDATE).find(name => script === UPDATE[name].command(published[name]?.version))
    if (!tool) throw new Error(`unexpected script: ${script}`)
    const answer = update?.(copy, tool, published[tool].version)
    if (answer) return answer
    installed[copy][tool] = published[tool].version
    return { code: 0, stdout: '', stderr: '' }
  }
  const reply = body => ({ ok: body !== undefined, json: async () => body })
  const request = async (url, options) => {
    requests.push(url)
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    if (url === UPDATE.agy.manifest('linux_amd64')) return reply(published.agy && { version: published.agy.version, url: 'x', sha512: 'y' })
    for (const tool of ['claude', 'codex']) {
      const base = `https://registry.npmjs.org/${UPDATE[tool].package.replace('/', '%2f')}`, entry = published[tool]
      if (url === `${base}/latest`) return reply(entry && { name: UPDATE[tool].package, version: entry.version })
      if (url === base) return reply(entry?.time && { time: { [entry.version]: entry.time } })
    }
    throw new Error(`unexpected request: ${url}`)
  }
  const deps = {
    shell: { service: shell('service'), project: shell('project') }, request, now: () => now, platform: 'linux_amd64',
    record: { read: async () => record, write: async value => { record = structuredClone(value); writes.push(record) } },
    signIns: async tool => (typeof signIns === 'function' ? signIns(tool) : signIns[tool] ?? []).map(entry => ({ ...entry })),
  }
  return { deps, scripts, requests, writes, updates: () => scripts.filter(script => !script.includes('--version')), record: () => record }
}
const both = versions => ({ service: { ...versions }, project: { ...versions } })
const of = (list, tool) => list.find(entry => entry.tool === tool)

test('the version of a tool is read from what it prints, and a prerelease registry answer is no version', () => {
  assert.equal(toolVersion('2.1.358 (Claude Code)'), '2.1.358')
  assert.equal(toolVersion('codex-cli 0.180.0\n'), '0.180.0')
  assert.equal(toolVersion('no version'), null)
})

test('reading returns both copies, the newest version and its publish time', async () => {
  const w = world({
    installed: { service: { claude: '2.1.0', codex: '0.180.0' }, project: { claude: '2.0.9', codex: '0.180.0' } },
    published: { claude: { version: '2.1.0', time: ago(30) }, codex: { version: '0.180.0', time: ago(100) }, agy: { version: '1.6.4' } },
  })
  const tools = await readTools(w.deps)
  assert.deepEqual(of(tools, 'claude'), { tool: 'claude', installed: true, present: { service: true, project: true }, service: '2.1.0', project: '2.0.9',
    newest: '2.1.0', published: ago(30), seen: ago(0), behind: true, behindSince: ago(30), last: null })
  assert.equal(of(tools, 'codex').behind, false)
  assert.equal(of(tools, 'codex').behindSince, null)
  // Not installed: reported as such and nothing is asked about it.
  assert.deepEqual(of(tools, 'agy'), { tool: 'agy', installed: false, present: { service: false, project: false }, service: null, project: null,
    newest: null, published: null, seen: null, behind: false, behindSince: null, last: null })
  assert.ok(!w.requests.includes(UPDATE.agy.manifest('linux_amd64')))
  assert.deepEqual(w.updates(), [])
})

test('a tool whose newest version cannot be read shows its installed versions and is never behind', async () => {
  const w = world({ installed: both({ claude: '2.1.0', codex: '0.1.0', agy: '1.0.0' }), published: { codex: { version: '0.2.0-alpha.1', time: ago(90) } } })
  for (const tool of await updateTools({ mode: 'hand' }, w.deps)) {
    assert.deepEqual([tool.service, tool.project, tool.newest, tool.published, tool.behind, tool.result], [tool.service, tool.service, null, null, false, 'current'])
    assert.ok(tool.service)
  }
  assert.deepEqual(w.updates(), [])
})

test('the publish time of a version is asked once: the whole registry document is large', async () => {
  const w = world({ installed: both({ codex: '0.180.0' }), published: { codex: { version: '0.181.0', time: ago(2) } } })
  await readTools(w.deps)
  await readTools(w.deps)
  assert.equal(w.requests.filter(url => url.endsWith('codex')).length, 1)
  assert.equal(w.requests.filter(url => url.endsWith('codex/latest')).length, 2)
  assert.equal(w.writes.length, 1)
})

test('the scheduled mode waits for the tool\'s own update, a run by hand does not', async () => {
  const start = () => world({
    installed: { service: { claude: '2.1.0', codex: '0.180.0', agy: '1.6.4' }, project: { claude: '2.0.0', codex: '0.180.0', agy: '1.6.4' } },
    published: { claude: { version: '2.1.0', time: ago(TOOLS_UPDATE.behindHours - 1) }, codex: { version: '0.181.0', time: ago(TOOLS_UPDATE.behindHours + 1) }, agy: { version: '1.6.4' } },
  })
  const scheduled = start(), results = await updateTools({ mode: 'scheduled' }, scheduled.deps)
  assert.deepEqual(results.map(({ tool, result }) => [tool, result]), [['claude', null], ['codex', 'updated'], ['agy', 'current']])
  assert.deepEqual(scheduled.updates(), [`service: ${UPDATE.codex.command('0.181.0')}`, `project: ${UPDATE.codex.command('0.181.0')}`])
  assert.deepEqual([of(results, 'codex').service, of(results, 'codex').project, of(results, 'codex').behind], ['0.181.0', '0.181.0', false])
  assert.equal(of(results, 'claude').behind, true)

  // By hand every tool that is behind, and only the copy that is: the other one already has the newest version.
  const hand = start(), byHand = await updateTools({ mode: 'hand' }, hand.deps)
  assert.deepEqual(byHand.map(({ result }) => result), ['updated', 'updated', 'current'])
  assert.deepEqual(hand.updates().filter(script => script.includes('claude')), [`project: ${UPDATE.claude.command('2.1.0')}`])
})

test('a vendor that tells no publish time counts from when the server first saw the version', async () => {
  const installed = both({ agy: '1.6.3' }), published = { agy: { version: '1.6.4' } }
  const first = world({ installed, published })
  assert.equal(of(await updateTools({}, first.deps), 'agy').behindSince, ago(0))
  assert.deepEqual(first.updates(), [])
  const later = world({ installed, published, record: first.record(), now: NOW + (TOOLS_UPDATE.behindHours + 1) * HOUR })
  assert.equal(of(await updateTools({}, later.deps), 'agy').result, 'updated')
  assert.deepEqual(later.updates(), ['service: agy update', 'project: agy update'])
})

test('first install and update use the same command, and an update names the version that was read', () => {
  for (const tool of ['claude', 'codex']) assert.equal(UPDATE[tool].command('1.2.3'), `${INSTALL[tool]}@1.2.3`)
  assert.equal(UPDATE.agy.command('1.2.3'), 'agy update')
})

test('a failing tool does not stop the next, and its reason is kept without what the command printed', async () => {
  const w = world({
    installed: both({ claude: '2.0.0', codex: '0.180.0' }),
    published: { claude: { version: '2.1.0', time: ago(40) }, codex: { version: '0.181.0', time: ago(40) } },
    update: (copy, tool) => tool === 'claude' ? { code: 1, stdout: '', stderr: 'npm error 401 owner@example.test token=sk-secret-1\n' } : null,
  })
  const results = await updateTools({}, w.deps)
  assert.equal(of(results, 'claude').result, 'failed')
  assert.equal(of(results, 'claude').reason, 'service: the update command ended with exit code 1; project: the update command ended with exit code 1')
  assert.equal(of(results, 'claude').behind, true)
  assert.equal(of(results, 'codex').result, 'updated')
  assert.equal(w.record().claude.last.reason, of(results, 'claude').reason)
  assert.doesNotMatch(JSON.stringify([results, w.record()]), /example\.test|sk-secret|401/)

  // The same for a command that could not be run and for a check that threw.
  const thrown = world({ installed: both({ claude: '2.0.0' }), published: { claude: { version: '2.1.0', time: ago(40) } },
    update: () => { throw new Error('spawn failed for owner@example.test') } })
  assert.equal(of(await updateTools({}, thrown.deps), 'claude').reason, 'service: the update command could not be run; project: the update command could not be run')
  const unchecked = world({ installed: both({ claude: '2.0.0' }), published: { claude: { version: '2.1.0', time: ago(40) } },
    signIns: () => { throw new Error('no sign-in of owner@example.test') } })
  assert.deepEqual((({ result, reason }) => [result, reason])(of(await updateTools({}, unchecked.deps), 'claude')), ['failed', 'the update could not be checked'])
  assert.doesNotMatch(JSON.stringify([thrown.record(), unchecked.record()]), /example\.test/)
})

test('a copy the project user never had is not installed, not checked and not reported, with two users and with one', async () => {
  const published = { claude: { version: '2.1.0', time: ago(40) } }
  const two = world({ installed: { service: { claude: '2.0.0' }, project: {} }, published })
  const claude = of(await updateTools({}, two.deps), 'claude')
  assert.deepEqual([claude.result, claude.notWorking, claude.service, claude.project, claude.behind], ['updated', undefined, '2.1.0', null, false])
  assert.deepEqual(two.updates(), [`service: ${UPDATE.claude.command('2.1.0')}`])
  assert.equal(two.record().claude.last.notWorking, undefined)
  // One user: there is no second copy.
  const one = world({ installed: { service: { claude: '2.0.0' }, project: {} }, published })
  one.deps.shell.project = null
  const alone = of(await updateTools({}, one.deps), 'claude')
  assert.deepEqual([alone.result, alone.notWorking, alone.service], ['updated', undefined, '2.1.0'])
  assert.deepEqual(one.updates(), [`service: ${UPDATE.claude.command('2.1.0')}`])
  // "Never had" is what this update read at its start, not the record of an earlier one.
  const recorded = world({ installed: { service: { claude: '2.0.0' }, project: {} }, published,
    record: { claude: { present: { service: true, project: true }, service: '2.0.0', project: '2.0.0' } } })
  assert.equal(of(await updateTools({}, recorded.deps), 'claude').result, 'updated')
  // A copy that was there before the update and is gone or does not start after it is still not-working.
  const installed = both({ claude: '2.0.0' })
  const gone = world({ installed, published, update(copy) { if (copy === 'project') delete installed.project.claude; else installed.service.claude = '2.1.0'; return { code: 0, stdout: '', stderr: '' } } })
  const lost = of(await updateTools({}, gone.deps), 'claude')
  assert.deepEqual([lost.result, lost.notWorking], ['not-working', [{ copy: 'project' }]])
})

test('a tool that only the service user has is behind or current by that copy alone', async () => {
  const published = { claude: { version: '2.1.0', time: ago(40) } }
  const behind = of(await readTools(world({ installed: { service: { claude: '2.0.0' }, project: {} }, published }).deps), 'claude')
  assert.deepEqual([behind.behind, behind.behindSince, behind.present], [true, ago(40), { service: true, project: false }])
  const current = of(await readTools(world({ installed: { service: { claude: '2.1.0' }, project: {} }, published }).deps), 'claude')
  assert.deepEqual([current.behind, current.behindSince], [false, null])
  const w = world({ installed: { service: { claude: '2.1.0' }, project: {} }, published })
  assert.equal(of(await updateTools({ mode: 'hand' }, w.deps), 'claude').result, 'current')
  assert.deepEqual(w.updates(), [])
})

test('the project user\'s sign-in is asked with that user\'s PATH, and a sign-in lost there is not-working', async () => {
  // The tool is only in the project user's own folder: without that PATH it is not found.
  let signedIn = true
  const call = async (command, args, { env }) => env.PATH === '/project/bin'
    ? { code: 0, stdout: JSON.stringify({ loggedIn: signedIn }), stderr: '' }
    : { code: 1, missing: true, stdout: '', stderr: '' }
  const invoked = []
  const users = {
    path: async () => '/project/bin', as: async () => ({ code: 0, stdout: '', stderr: '' }),
    invoke: async (module, name, ...args) => { invoked.push([module, name, ...args]); return { projectSignIn }[name](...args, { env: { PATH: '/usr/bin', HOME: '/home/project' }, call, entries: [] }) },
  }
  const server = serverDeps({ users, launcher: {}, env: { XDG_STATE_HOME: '/state', PATH: '/bin', HOME: '/home/service' }, call: async () => ({ code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' }) })
  // The accounts the machine itself holds are not this test's.
  const project = async () => (await server.signIns('claude')).filter(entry => entry.copy === 'project' && entry.account === 'default')
  assert.deepEqual(await project(), [{ copy: 'project', account: 'default', signedIn: true }])
  assert.deepEqual(invoked[0], ['./hyper-tools.mjs', 'projectSignIn', 'claude', 'default', '/project/bin'])

  const w = world({ installed: both({ claude: '2.0.0' }), published: { claude: { version: '2.1.0', time: ago(40) } }, update: () => { signedIn = false } })
  w.deps.signIns = server.signIns
  const claude = of(await updateTools({}, w.deps), 'claude')
  assert.deepEqual([claude.result, claude.notWorking], ['not-working', [{ copy: 'project', account: 'default' }]])
})

test('an update that leaves the tool behind or brings an earlier version is failed', async () => {
  const published = { claude: { version: '2.1.0', time: ago(40) } }
  const idle = world({ installed: both({ claude: '2.0.0' }), published, update: () => ({ code: 0, stdout: '', stderr: '' }) })
  assert.deepEqual((({ result, reason }) => [result, reason])(of(await updateTools({}, idle.deps), 'claude')), ['failed', 'the tool is still behind after its update'])
  const installed = both({ claude: '2.0.0' })
  const back = world({ installed, published, update: copy => { installed[copy].claude = '1.9.0'; return { code: 0, stdout: '', stderr: '' } } })
  assert.match(of(await updateTools({}, back.deps), 'claude').reason, /service: an earlier version was installed/)
})

test('after an update a copy that does not answer or an account that is signed out is not-working', async () => {
  const published = { claude: { version: '2.1.0', time: ago(40) }, codex: { version: '0.181.0', time: ago(40) } }
  const installed = both({ claude: '2.0.0', codex: '0.180.0' })
  const updated = new Set()
  const signIns = tool => tool === 'claude'
    ? [{ copy: 'service', account: 'default', signedIn: true }, { copy: 'project', account: 'default', signedIn: true }]
    : [{ copy: 'service', account: 'default', signedIn: true }, { copy: 'service', account: 'second', signedIn: false },
      { copy: 'project', account: 'second', signedIn: updated.has('codex') ? null : true }, { copy: 'project', account: 'default', signedIn: true }]
  const w = world({ installed, published, signIns, update(copy, tool, version) {
    updated.add(tool)
    installed[copy][tool] = tool === 'claude' && copy === 'project' ? null : version
    return { code: 0, stdout: '', stderr: '' }
  } })
  const results = await updateTools({}, w.deps)
  assert.deepEqual([of(results, 'claude').result, of(results, 'claude').notWorking], ['not-working', [{ copy: 'project' }]])
  // An account that was signed out before is not asked for. One whose sign-in cannot be told after is not working.
  assert.deepEqual([of(results, 'codex').result, of(results, 'codex').notWorking], ['not-working', [{ copy: 'project', account: 'second' }]])
  assert.deepEqual(w.record().codex.last.notWorking, [{ copy: 'project', what: 'account' }])
  assert.deepEqual(w.record().claude.last.notWorking, [{ copy: 'project', what: 'copy' }])
  assert.ok(!JSON.stringify(w.record()).includes('second'))
})

test('the record keeps the versions before and after, the time, the result and since when a tool is behind', async () => {
  const env = { XDG_STATE_HOME: await mkdtemp(path.join(tmpdir(), 'gusta-tools-')) }
  const w = world({ installed: both({ claude: '2.0.0', codex: '0.180.0' }), published: { claude: { version: '2.1.0', time: ago(40) }, codex: { version: '0.181.0', time: ago(3) } } })
  w.deps.record = fileRecord(env)
  assert.equal(await w.deps.record.read(), null)
  await updateTools({}, w.deps)
  // A new process reads the file again.
  const kept = await fileRecord(env).read()
  assert.deepEqual(kept.claude.last, { at: ago(0), result: 'updated', newest: '2.1.0', before: { service: '2.0.0', project: '2.0.0' }, after: { service: '2.1.0', project: '2.1.0' } })
  assert.deepEqual([kept.claude.behind, kept.claude.behindSince, kept.codex.behind, kept.codex.behindSince, kept.codex.last], [false, null, true, ago(3), undefined])
  assert.equal((await readFile(toolsRecordFile(env), 'utf8')).endsWith('\n'), true)
  // What another module keeps for a tool stays, and the last update stays when nothing is updated.
  await fileRecord(env).write({ ...kept, claude: { ...kept.claude, notified: '2.1.0' } })
  const tools = await readTools(w.deps), again = await fileRecord(env).read()
  assert.equal(again.claude.notified, '2.1.0')
  assert.deepEqual(of(tools, 'claude').last, kept.claude.last)
})

test('nothing but the version question and the update command is run: a tool\'s own automatic update is not changed', async () => {
  const w = world({ installed: both({ claude: '2.0.0', codex: '0.180.0', agy: '1.6.3' }), signIns: () => [{ copy: 'service', account: 'default', signedIn: true }],
    published: { claude: { version: '2.1.0', time: ago(40) }, codex: { version: '0.181.0', time: ago(40) }, agy: { version: '1.6.4' } } })
  await updateTools({ mode: 'hand' }, w.deps)
  const allowed = new Set(['claude', 'codex', 'agy'].flatMap(tool => [`command -v ${tool} >/dev/null 2>&1 || exit 127; ${tool} --version`, UPDATE[tool].command(w.record()[tool].newest)]))
  for (const script of w.scripts) assert.ok(allowed.has(script.replace(/^\w+: /, '')), script)
  for (const tool of ['claude', 'codex', 'agy']) assert.doesNotMatch(UPDATE[tool].command('1.2.3'), /auto|config|settings|DISABLE/i)
})

test('the server\'s own deps run each copy as its user', async () => {
  const calls = [], env = { XDG_STATE_HOME: '/state', PATH: '/bin' }
  const users = {
    path: async () => '/project/bin',
    as: async (argv, options) => { calls.push(['project', argv, options]); return { code: 0, stdout: 'codex-cli 0.1.0\n', stderr: '' } },
  }
  const call = async (command, args, options) => { calls.push(['service', command, args, options]); return { code: 0, stdout: '', stderr: '' } }
  const deps = serverDeps({ users, env, call })
  await deps.shell.service('codex --version', { timeout: 5 })
  await deps.shell.project('codex --version', { timeout: 5 })
  assert.deepEqual(calls, [['service', 'sh', ['-c', 'codex --version'], { env, timeout: 5 }], ['project', ['env', 'PATH=/project/bin', 'sh', '-c', 'codex --version'], { timeout: 5 }]])
  assert.equal(serverDeps({ users: null, env, call }).shell.project, null)
})
