import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'
import { publishSessionBranch } from '../src/session-publish.mjs'
import { publishLoopCopy, portable } from '../src/loop-remote.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox, vibeLog } from '../src/vibe-inbox.mjs'
import { vibePlanPush } from '../src/vibe-plan.mjs'
import { vibeCheckpoint } from '../src/vibe.mjs'
import { leakedCommits, leakedFiles, openSecretGuard } from '../src/secret-guard.mjs'
import { secretForms } from '../src/toolkit-secrets.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'

const BASE64 = Buffer.from(SECRET).toString('base64')
// A project that publishes (land `delivery` on a bare remote, push true) with the sample kit installed:
// T001 is the project's own task, T002 → T003 → T004 are the kit's. The secret's value is on this device only.
async function project(t, { settings = '' } = {}) {
  const value = await fixture(t, 1), { root, temporary } = value, remote = path.join(temporary, 'origin.git')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n${settings}`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  // Every guard reads this device's values through the environment, like a real host.
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  const added = await toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  return { ...value, remote, kit: Object.fromEntries(added.tasks.map((task) => [task.key, task.id])) }
}
const base = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, ci: async (options) => ({ ok: true, outcome: 'success', commit: options.commit, ms: 1 }) }
const taskFile = async (root, id) => path.join(root, 'spec/tasks', (await readdir(path.join(root, 'spec/tasks'))).find((name) => name.startsWith(`${id}.`)))
// A unit that finishes its task the way gusta-implement-task leaves it; write adds what the task produced.
const complete = async (options, job, write = async () => {}) => {
  const id = job.brief.taskId, source = options.targetRoot
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
  const file = await taskFile(source, id)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: affected check\n- limits: -\n'))
  await writeFile(path.join(source, `${id}.txt`), 'done')
  await write(source)
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'done' })
  await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} complete`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
// Everything any ref of a repository holds, as text: messages and patches of every commit.
const everything = (root) => git(root, 'log', '--all', '-p', '--text', '--format=%H %B')
const inboxOf = async (root) => (await vibeInbox({ targetRoot: root, step: 'list' })).inbox
const carries = (text) => secretForms(SECRET).some((form) => text.includes(form))

test('a value is found in blobs of any size and encoding, in commit messages and in uncommitted files — never in ignored ones', async (t) => {
  const { root } = await fixture(t, 1), secrets = [{ id: 'api', value: SECRET }, { id: 'pem', value: '-----BEGIN KEY-----\nAAAAbbbbCCCCdddd0000\n1111eeeeFFFFgggg2222\n-----END KEY-----' }, { id: 'short', value: 'abc' }]
  const from = await git(root, 'rev-parse', 'HEAD')
  const commit = async (file, content, message = `add ${file}`) => { await mkdir(path.dirname(path.join(root, file)), { recursive: true }); await writeFile(path.join(root, file), content); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', message); return git(root, 'rev-parse', 'HEAD') }
  const plain = await commit('src/config.js', `export const key = '${SECRET}'\n`)
  await commit('src/clean.js', 'export const answer = 42 // abc\n')
  const encoded = await commit('src/auth.txt', `Authorization: Basic ${BASE64}\n`)
  // A multi-line value: as a file of its own and inside a JSON string.
  const pem = await commit('keys/dev.pem', `${secrets[1].value}\n`), json = await commit('keys/dev.json', JSON.stringify({ key: secrets[1].value }))
  // A large binary file: the value sits across the stream's chunk boundary.
  const big = Buffer.alloc(200000, 0x41); big.write(SECRET, 65536 - 10)
  const binary = await commit('assets/blob.bin', Buffer.concat([Buffer.from([0, 255, 0]), big]))
  const removed = await commit('src/config.js', 'export const key = process.env.KEY\n', 'read the key from the environment')
  const message = await commit('src/note.txt', 'note\n', `use ${SECRET} for the test`)
  const found = await leakedCommits(root, from, await git(root, 'rev-parse', 'HEAD'), secrets)
  // The commit that removed the value is clean; the one that added it stays in history and is reported.
  assert.deepEqual(found.map((entry) => [entry.commit, entry.ids, entry.files]), [[plain, ['api'], ['src/config.js']], [encoded, ['api'], ['src/auth.txt']], [pem, ['pem'], ['keys/dev.pem']], [json, ['pem'], ['keys/dev.json']], [binary, ['api'], ['assets/blob.bin']], [message, ['api'], []]])
  assert.ok(!found.some((entry) => entry.commit === removed))
  assert.deepEqual(await leakedCommits(root, from, from, secrets), [])

  await writeFile(path.join(root, '.gitignore'), '.env\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'ignore')
  await writeFile(path.join(root, '.env'), `KEY=${SECRET}\n`); await writeFile(path.join(root, 'scratch.txt'), `KEY=${SECRET}\n`); await writeFile(path.join(root, 'src/clean.js'), `// ${encodeURIComponent(secrets[1].value)}\n`)
  assert.deepEqual((await leakedFiles(root, secrets)).sort((a, b) => a.file.localeCompare(b.file)), [{ file: 'scratch.txt', ids: ['api'] }, { file: 'src/clean.js', ids: ['pem'] }])
  assert.deepEqual(await leakedFiles(root, []), [])
})

test('units get the kit secret in their environment only; a unit that commits its value is set aside and parked while the rest lands clean', async (t) => {
  const { root, remote, kit } = await project(t)
  const seen = [], logs = []
  const result = await vibeLoop({ targetRoot: root, tag: 'leak0001', provider: 'codex', maxUnits: 4, pushEachUnit: true, integrationWait: false }, { ...base,
    execute: async (options, job, directory) => {
      const id = job.brief.taskId
      seen.push({ id, env: options.env?.SAMPLE_KIT_API_KEY, names: job.secrets, job: JSON.stringify(job) })
      // What a session prints lands in the log the host keeps and in the words it returns.
      const log = path.join(directory, `${id}.log`); logs.push(log)
      await writeFile(log, `calling the service with ${SECRET}\n`)
      if (id !== kit.prepare) return { ...(await complete(options, job)), log }
      const done = await complete(options, job, async (source) => { await mkdir(path.join(source, 'out'), { recursive: true }); await writeFile(path.join(source, 'out/request.json'), JSON.stringify({ key: SECRET })) })
      return { ...done, result: { ...done.result, next: `checked with ${SECRET}` }, log }
    } })
  // Every unit had the value in its environment and its name in the assignment — the value itself is in no prompt.
  assert.deepEqual(seen.map((entry) => entry.id).sort(), ['T001', kit.prepare].sort())
  for (const entry of seen) { assert.equal(entry.env, SECRET); assert.deepEqual(entry.names, ['SAMPLE_KIT_API_KEY']); assert.ok(!carries(entry.job)) }
  // The unit's prompt names the variable and the rule once; a project without kit secrets pays nothing for it.
  const prompt = await agentPrompt({ role: 'unit', workspace: '/tmp/w', tag: 't1', brief: { taskId: 'T001' }, secrets: ['SAMPLE_KIT_API_KEY'] })
  assert.match(prompt, /Toolkit secrets are in this session's environment \(SAMPLE_KIT_API_KEY\): use them only through those variables/)
  assert.doesNotMatch(await agentPrompt({ role: 'unit', workspace: '/tmp/w', tag: 't1', brief: { taskId: 'T001' } }), /Toolkit secrets/)

  // The leaking unit's work is off the branch, kept under one local ref; its task waits for the owner.
  assert.equal(result.secretLeaks.length, 1)
  const [leak] = result.secretLeaks
  assert.deepEqual({ task: leak.task, secrets: leak.secrets, files: leak.files, parked: leak.parked }, { task: kit.prepare, secrets: ['api'], files: ['out/request.json'], parked: true })
  const session = result.sessionWorkspace.root, branch = await git(session, 'symbolic-ref', '--short', 'HEAD')
  assert.ok(!carries(await git(session, 'log', '-p', '--text', '--format=%B', branch)))
  assert.ok(carries(await git(session, 'log', '-p', '--text', '--format=%B', '-3', leak.ref)))
  assert.match(await readFile(await taskFile(session, kit.prepare), 'utf8'), /^> st:todo \|/m)
  const parked = (await inboxOf(session)).filter((entry) => entry.kind === 'parked')
  assert.equal(parked.length, 1); assert.deepEqual(parked[0].refs, [kit.prepare])
  assert.match(parked[0].line, new RegExp(`wrote the value of secret api into the repository \\(out/request\\.json\\); its work was set aside on this device at ${leak.ref}`))

  // The other task landed and was pushed; the kit tasks behind the parked one did not start.
  assert.equal(result.integration.ok, true, JSON.stringify(result.integration))
  assert.match(await git(root, 'ls-tree', '-r', '--name-only', `origin/delivery`).catch(async () => git(remote, 'ls-tree', '-r', '--name-only', 'delivery')), /T001\.txt/)
  assert.doesNotMatch(await git(remote, 'ls-tree', '-r', '--name-only', 'delivery'), /request\.json/)
  // Nothing any remote ref holds carries the value in any form: land, the session branch, the coordination branches.
  const published = await everything(remote)
  assert.ok(published.includes('T001 complete')); assert.ok(!carries(published))
  // Beside the branch the remote gets the session's record only: the leak ref never leaves the device.
  assert.deepEqual((await git(remote, 'for-each-ref', '--format=%(refname)')).split('\n').filter((ref) => ref.startsWith('refs/gusta/')), ['refs/gusta/loops/leak0001'])
  // What the host keeps and reports is redacted: unit logs, events, the manifest, the report.
  for (const log of logs) assert.equal(await readFile(log, 'utf8'), 'calling the service with [secret:api]\n')
  const report = await readFile(path.join(session, result.report), 'utf8')
  assert.match(report, new RegExp(`- secret leak set aside: unit \\d+ \\(${kit.prepare}, parked\\) wrote api into out/request\\.json; kept on this device at ${leak.ref}, nothing published`))
  for (const text of [report, JSON.stringify(result), JSON.stringify(await events(result)), await readFile(result.manifest, 'utf8')]) assert.ok(!carries(text))
  assert.ok((await events(result)).some((entry) => entry.type === 'secret-leak' && entry.task === kit.prepare))
})

test('a value left in an uncommitted file is set aside the same way: the tree is clean and no snapshot hands it on', async (t) => {
  const { root, remote, kit } = await project(t)
  const result = await vibeLoop({ targetRoot: root, tag: 'leak0002', provider: 'codex', maxUnits: 3, tasks: [kit.prepare, 'T001'], integrationWait: false }, { ...base,
    execute: async (options, job) => {
      if (job.brief.taskId !== kit.prepare) return complete(options, job)
      await vibeTask({ targetRoot: options.targetRoot, tag: options.tag, task: kit.prepare, step: 'start' })
      await writeFile(path.join(options.targetRoot, 'debug.txt'), `Authorization: Basic ${BASE64}\n`)
      return { exitCode: 0, result: { kind: 'task', id: kit.prepare, outcome: 'continue', pushed: false, next: 'finish the request' } }
    } })
  const session = result.sessionWorkspace.root
  assert.deepEqual(result.secretLeaks.map((entry) => [entry.task, entry.files, entry.parked]), [[kit.prepare, ['debug.txt'], true]])
  assert.equal(await git(session, 'status', '--porcelain'), '')
  // The task was not handed to a continuation with that snapshot: it ran once.
  assert.equal(JSON.parse(await readFile(result.manifest, 'utf8')).dispatches.filter((entry) => entry.task === kit.prepare).length, 1)
  assert.ok(!carries(await everything(remote)))
  assert.ok(carries(await git(session, 'show', '--text', result.secretLeaks[0].ref)))
})

test('a kit that reached a secret\'s spend cap starts no more of its tasks; the others go on', async (t) => {
  const { root, kit } = await project(t)
  const ran = []
  const result = await vibeLoop({ targetRoot: root, tag: 'cap00001', provider: 'codex', maxUnits: 5, integrationWait: false }, { ...base,
    execute: async (options, job) => {
      ran.push(job.brief.taskId)
      // The kit's own script records what the call cost (cap: 5 USD).
      return complete(options, job, async (source) => { if (job.brief.taskId === kit.prepare) { await mkdir(path.join(source, 'out'), { recursive: true }); await writeFile(path.join(source, 'out/meter.json'), JSON.stringify({ spent: 5.25 })) } })
    } })
  assert.deepEqual([...ran].sort(), ['T001', kit.prepare].sort())
  const session = result.sessionWorkspace.root, parked = (await inboxOf(session)).filter((entry) => entry.kind === 'parked')
  assert.equal(parked.length, 1); assert.deepEqual(parked[0].refs, [kit.build, kit.tune])
  assert.match(parked[0].line, /toolkit sample-kit reached the spend cap of secret api \(5\.25 of 5 USD, out\/meter\.json\)/)
  assert.deepEqual((await events(result)).filter((entry) => entry.type === 'spend-cap').map((entry) => [entry.kit, entry.secret, entry.spent, entry.tasks]), [['sample-kit', 'api', 5.25, [kit.build, kit.tune]]])
  assert.equal(result.integration.ok, true, JSON.stringify(result.integration))
})

test('without a planning branch, a spec/ that carries a value is not copied to the remote', async (t) => {
  const { root, remote } = await project(t, { settings: '- plan: -\n' })
  const copies = () => git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/gusta-plan-*')
  await writeFile(path.join(root, 'spec/STATE.md'), `${await readFile(path.join(root, 'spec/STATE.md'), 'utf8')}\n<!-- next -->\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan: note')
  const kept = await vibePlanPush({ targetRoot: root }), before = await copies()
  assert.deepEqual([kept.reason, kept.planBackup.pushed, before], ['plan-disabled', true, `${kept.planBackup.branch} ${kept.planBackup.head}`])
  await writeFile(path.join(root, 'spec/STATE.md'), `${await readFile(path.join(root, 'spec/STATE.md'), 'utf8')}\n<!-- ${SECRET} -->\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan: key')
  const refused = await vibePlanPush({ targetRoot: root })
  assert.deepEqual([refused.ok, refused.reason, refused.planBackup.pushed, refused.planBackup.reason], [false, 'plan-backup-failed', false, 'secret-leak'])
  assert.match(refused.nextAction, /secret 값이 있어 기획 사본을 올리지 않았습니다/)
  assert.equal(await copies(), before); assert.ok(!carries(JSON.stringify(refused)))
})

test('plan-push refuses secrets in renamed paths without echoing the path or updating any remote ref', async t => {
  const { root, remote } = await project(t)
  const refs = () => git(remote, 'for-each-ref', '--format=%(refname) %(objectname)')
  const before = await refs()
  const from = await git(root, 'rev-parse', 'HEAD')
  await git(root, 'mv', 'spec/FORMAT.md', `spec/${SECRET}.md`)
  const guard = await openSecretGuard(root)
  const pending = await guard.files()
  assert.deepEqual(pending.map(item => item.ids), [['api']])
  assert.ok(!carries(JSON.stringify(pending)))
  await git(root, 'commit', '-qm', 'move document')
  const leaks = await guard.commits(from, await git(root, 'rev-parse', 'HEAD'))
  assert.deepEqual(leaks.map(item => item.ids), [['api']])
  assert.ok(!carries(JSON.stringify(leaks)))
  await assert.rejects(vibePlanPush({ targetRoot: root }), error => {
    assert.deepEqual(error.details, ['secret api'])
    assert.ok(!carries(error.message + JSON.stringify(error.details)))
    return true
  })
  assert.equal(await refs(), before)
})

test('a value is refused wherever a session could send it out: inbox and log lines, a planning commit, a working-tree snapshot', async (t) => {
  const { root, remote } = await project(t)
  const refused = (what) => (error) => { assert.match(error.message, new RegExp(`${what}에 secret 값이 들어 있어 내보내지 않았습니다`)); assert.deepEqual(error.details, ['secret api']); assert.ok(!carries(JSON.stringify([error.message, error.details]))); return true }
  await assert.rejects(vibeInbox({ targetRoot: root, step: 'add', tag: 'coord001', kind: 'suggest', text: `the service answers 401 with ${SECRET}` }), refused('inbox 줄'))
  await assert.rejects(vibeLog({ targetRoot: root, tag: 'coord001', text: `tried ${BASE64}` }), refused('log 줄'))
  assert.deepEqual(await inboxOf(root), [])
  // The same words with the variable's name go through.
  await vibeInbox({ targetRoot: root, step: 'add', tag: 'coord001', kind: 'suggest', text: 'the service answers 401 with SAMPLE_KIT_API_KEY' })
  assert.equal((await inboxOf(root)).length, 1)

  await writeFile(path.join(root, 'spec/STATE.md'), `${await readFile(path.join(root, 'spec/STATE.md'), 'utf8')}\n<!-- ${SECRET} -->\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan: note')
  await assert.rejects(vibePlanPush({ targetRoot: root }), refused('기획 커밋 [0-9a-f]{12}'))
  // A refused value leaves no copy behind either.
  assert.equal(await git(remote, 'for-each-ref', 'refs/heads/gusta-plan-*'), '')
  await git(root, 'reset', '-q', '--hard', 'HEAD~1')

  await writeFile(path.join(root, 'scratch.txt'), `KEY=${SECRET}\n`)
  await assert.rejects(vibeCheckpoint({ targetRoot: root, tag: 'coord001' }), (error) => { assert.match(error.message, /커밋하지 않은 파일에 secret 값이 있어 스냅샷을 만들지 않았습니다/); assert.deepEqual(error.details, ['scratch.txt (secret api)']); return true })
  assert.equal(await git(root, 'for-each-ref', 'refs/heads/wip/'), '')
})

test('a work branch cannot publish a kit secret removed from the tip but still present in local history', async (t) => {
  const { root } = await project(t)
  const file = path.join(root, 'sample.txt')
  await writeFile(file, SECRET)
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'older work')
  await writeFile(file, 'removed')
  await git(root, 'commit', '-qam', 'clean tip')
  const context = await vibeSession({ targetRoot: root })
  const receipt = await publishSessionBranch(context)
  assert.equal(receipt.reason, 'secret-leak')
  assert.equal(carries(JSON.stringify(receipt)), false)
  assert.equal(await git(root, 'ls-remote', '--heads', 'origin', context.branch), '')
})

test('an unreadable kit directory stops the guard, spend checks and session publication', async (t) => {
  const { root } = await fixture(t, 1)
  const guard = await openSecretGuard(root)
  assert.deepEqual(await guard.exceeded(), [])
  await writeFile(path.join(root, 'spec/kits'), 'invalid directory')
  await assert.rejects(openSecretGuard(root), { code: 'ENOTDIR' })
  await assert.rejects(guard.exceeded(), { code: 'ENOTDIR' })
  const result = await publishSessionBranch({ root, remote: 'origin', branch: 'work', branches: { sessionPush: true } },
    { remote: async ([step]) => { assert.equal(step, 'ls-remote'); return '' } })
  assert.equal(result.pushed, false)
  assert.match(result.error, /ENOTDIR/)
})

for (const check of ['secrets', 'spending']) test(`a failed ${check} check stops the loop before dispatch`, async (t) => {
  const { root } = await fixture(t, 1)
  await git(root, 'switch', '-qc', 'feature')
  let started = false
  const stop = async () => { throw new Error('guard unavailable') }
  const result = await vibeLoop({ targetRoot: root, tag: 'guard01', provider: 'codex', maxUnits: 1 }, {
    ...base, secrets: check === 'secrets' ? stop : async () => ({ ...await openSecretGuard(root), exceeded: stop }),
    execute: async () => { started = true },
  })
  assert.equal(started, false)
  assert.equal(result.ok, false)
  assert.equal(result.error, 'guard unavailable')
  assert.equal(result.units, 0)
})

test('a kept snapshot that holds a secret value stays on the device; the clean ones and the record reach the remote', async (t) => {
  const { root, remote } = await project(t)
  await git(root, 'push', '-q', 'origin', 'feature-work')
  const tag = 'copy0001'
  // Snapshots the way a cut unit leaves them: a commit on HEAD under refs/gusta/units/<tag>/, the tree back at HEAD.
  const keep = async (name, file, text) => {
    await writeFile(path.join(root, file), text); await git(root, 'add', file)
    const commit = await git(root, 'commit-tree', await git(root, 'write-tree'), '-p', 'HEAD', '-m', `snapshot ${name}`)
    await git(root, 'update-ref', `refs/gusta/units/${tag}/${name}`, commit); await git(root, 'reset', '-q', '--hard')
    return { ref: `refs/gusta/units/${tag}/${name}`, commit }
  }
  // A unit cut by a usage limit is snapshotted before anything reads what it wrote.
  const clean = await keep('aaaa0000-1', 'half.txt', 'half\n'), dirty = await keep('aaaa0000-2-usage-limit1', 'out.json', `{"key":"${BASE64}"}\n`)
  const context = await vibeSession({ targetRoot: root })
  const ladder = (extra = {}) => portable({ tag, recovery: { reason: 'interrupted', taskId: 'T001', cuts: 1, snapshot: { ...dirty, files: ['out.json'], fileCount: 1 }, ...extra } }, 'feature-work')
  const sent = await publishLoopCopy(context, { tag, record: ladder() })
  assert.deepEqual([sent.pushed, sent.withheld, sent.refs], [true, [dirty.ref], { [clean.ref]: clean.commit }])
  assert.deepEqual((await git(remote, 'for-each-ref', '--format=%(refname)', 'refs/gusta/loops/', 'refs/gusta/units/')).split('\n'), [`refs/gusta/loops/${tag}`, clean.ref])
  // The record names no snapshot the remote did not get; the rest of the ladder is there.
  const record = JSON.parse(await git(remote, 'show', `refs/gusta/loops/${tag}:record.json`))
  assert.deepEqual([record.recovery.taskId, record.recovery.cuts, record.recovery.snapshot], ['T001', 1, undefined])
  assert.ok(!carries(await everything(remote)))
  // A record that would carry a value itself is not sent, and the one on the remote stays.
  const refused = await publishLoopCopy(context, { tag, record: ladder({ next: `retry with ${SECRET}` }), last: sent })
  assert.deepEqual([refused.pushed, refused.reason], [false, 'secret-leak'])
  assert.equal(await git(remote, 'rev-parse', `refs/gusta/loops/${tag}`), sent.state)
})
