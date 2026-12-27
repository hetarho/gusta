import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, access, mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { machines, git, signedIn } from './helpers/vibe-fixture.mjs'
import { abStart, abRun, abExec, abStatus, abPublish, abResume, abKeep, abStop, abClose } from '../src/vibe-ab.mjs'
import { hubMain } from '../src/vibe-ab-hub.mjs'
import { choices } from '../src/choices.mjs'
import { renderIntake } from '../src/toolkit-doc.mjs'
import { writeKitSecrets } from '../src/toolkit-secrets.mjs'

const exists = (file) => access(file).then(() => true, () => false)
const providers = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] })
const noFlags = async () => []
const session = (text) => async ({ job }) => {
  await writeFile(path.join(job.workspace, 'app.js'), `module.exports = ${JSON.stringify(text)}\n`)
  return { outcome: 'completed', summary: `${text} variant`, view: 'home', path: '', usage: { input_tokens: 1, output_tokens: 2 } }
}
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const heads = async (remote, slug) => (await git(remote, 'for-each-ref', '--format=%(refname:short)', `refs/heads/ab/${slug}/`)).split('\n').filter(Boolean)
// Two clones of one remote: the device a comparison starts on and the one it goes on from.
async function devices(t, ...slugs) {
  let made = null
  t.after(async () => { for (const root of made ? [made.a, made.b] : []) for (const slug of slugs) await abStop({ targetRoot: root, slug, remove: true }).catch(() => {}) })
  made = await machines(t)
  return made
}
const prompt = async (temporary, name, text) => { const file = path.join(temporary, name); await writeFile(file, text); return file }
const run = (root, slug, variant, files, execute) => abRun({ targetRoot: root, slug, variant, ...files }, { inspect: providers, catalog: signedIn, execute, flags: noFlags })

test('a comparison stopped on one device goes on from another: branches, runs, measurements and notes, until keep ends it everywhere', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'hero')
  const started = await abStart({ targetRoot: a, slug: 'hero', variants: 2, basePort: 4811, setup: 'node -e "require(\'fs\').writeFileSync(\'installed\',\'1\')"' })
  assert.deepEqual([started.ok, started.published.pushed, started.published.remote], [true, true, 'origin'])
  for (const [variant, text] of [['a', 'alpha'], ['b', 'beta']]) {
    const result = await run(a, 'hero', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${text}.`) }, session(text))
    assert.deepEqual([result.ok, result.published.pushed], [true, true])
    assert.equal(await git(remote, 'rev-parse', `refs/heads/ab/hero/${variant}`), await git(a, 'rev-parse', `ab/hero/${variant}`))
  }
  assert.equal((await abExec({ targetRoot: a, slug: 'hero', command: 'node -e 1' })).published.pushed, true)
  // The person's note, as the hub saves and publishes it.
  await writeFile(path.join(a, '.git/gusta/v1/ab/hero/feedback.json'), JSON.stringify({ notes: { a: { note: 'bigger', at: '2999-01-01T00:00:00.000Z' } }, chosen: null }))
  assert.deepEqual(await abPublish({ targetRoot: a, slug: 'hero', pending: false }).then((result) => [result.ok, result.committed]), [true, []])
  assert.deepEqual(await heads(remote, 'hero'), ['ab/hero/a', 'ab/hero/b', 'ab/hero/record'])
  // What only the first device can use stays on it: no path of that device is in the record.
  const shared = await git(remote, 'show', 'refs/heads/ab/hero/record:record.json')
  assert.ok(!shared.includes(temporary)); assert.match(shared, /"medianMs"/); assert.match(shared, /"setup"/)

  await assert.rejects(abStatus({ targetRoot: b, slug: 'hero' }), /원격 origin에 있습니다\. vibe ab resume hero/)
  await assert.rejects(abStart({ targetRoot: b, slug: 'hero' }), /vibe ab resume hero/)
  const resumed = await abResume({ targetRoot: b, slug: 'hero', basePort: 4821 })
  assert.deepEqual([resumed.ok, resumed.resumed, resumed.published.pushed], [true, ['a', 'b'], true], JSON.stringify(resumed))
  assert.equal(resumed.feedback.notes.a.note, 'bigger')
  for (const [index, text] of ['alpha', 'beta'].entries()) {
    const variant = resumed.variants[index]
    assert.ok(variant.path.startsWith(temporary) && !variant.path.includes('machine a'))
    assert.equal(await readFile(path.join(variant.path, 'app.js'), 'utf8'), `module.exports = "${text}"\n`)
    assert.ok(await exists(path.join(variant.path, 'installed')))
    assert.deepEqual([variant.commits, variant.last.summary, variant.serving], [1, `${text} variant`, false])
  }
  // A follow-up on the second device knows the approach, the last summary and the note.
  let job
  const followed = await run(b, 'hero', 'a', { followUpFile: await prompt(temporary, 'more.md', 'Make it bigger.') }, async (input) => { job = input.job; return session('alpha2')(input) })
  assert.deepEqual([followed.ok, followed.published.pushed], [true, true])
  for (const part of [/Make it alpha\./, /last run's summary: alpha variant/, /note on this variant: bigger/, /Make it bigger\./]) assert.match(job.prompt, part)

  // Back on the first device: its branch moves forward and the other device's run is in its record.
  const back = await abResume({ targetRoot: a, slug: 'hero' })
  assert.deepEqual([back.ok, back.resumed, back.variants[0].commits, back.variants[0].last.summary], [true, [], 2, 'alpha2 variant'])
  assert.equal(await readFile(path.join(started.variants[0].path, 'app.js'), 'utf8'), 'module.exports = "alpha2"\n')

  const kept = await abKeep({ targetRoot: b, slug: 'hero', variant: 'a' })
  assert.deepEqual([kept.pushed, kept.remoteCopy.removed], [true, ['ab/hero/a', 'ab/hero/b']])
  // The record stays on the remote as closed, and the choice reads as past on both devices after the keep.
  assert.deepEqual(await heads(remote, 'hero'), ['ab/hero/record']); assert.equal(await git(remote, 'rev-parse', 'refs/heads/sketch/hero'), kept.commit)
  const closed = JSON.parse(await git(remote, 'show', 'refs/heads/ab/hero/record:record.json'))
  assert.deepEqual([typeof closed.closed.state, Object.values(closed.variants).every((variant) => variant.tip)], ['string', true])
  for (const root of [b, a]) {
    assert.deepEqual((await choices({ targetRoot: root, archived: true })).groups.find((group) => group.id === 'showcase:hero')?.selected, ['a'], root)
    assert.equal((await choices({ targetRoot: root })).groups.some((group) => group.id === 'showcase:hero'), false)
  }
})

test('a variant session that dies leaves what it wrote committed and on the remote', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'part')
  await abStart({ targetRoot: a, slug: 'part', variants: 2, basePort: 4831 })
  const dying = async ({ job }) => { await writeFile(path.join(job.workspace, 'half.js'), 'half\n'); throw new Error('session died') }
  await assert.rejects(run(a, 'part', 'a', { promptFile: await prompt(temporary, 'a.md', 'Try.') }, dying), (error) => {
    assert.match(error.message, /session died/)
    assert.ok(error.details.some((detail) => /^partial work committed: /.test(detail))); assert.ok(error.details.includes('remote copy: pushed to origin'))
    return true
  })
  assert.equal(await git(remote, 'show', 'refs/heads/ab/part/a:half.js'), 'half')
  const resumed = await abResume({ targetRoot: b, slug: 'part', basePort: 4841 })
  assert.equal(await readFile(path.join(resumed.variants[0].path, 'half.js'), 'utf8'), 'half\n'); assert.equal(resumed.variants[0].last, null)
})

test('publish commits what a sub-session the host did not run left, and leaves a worktree a host session is editing', async (t) => {
  const { a, remote, temporary } = await devices(t, 'native')
  const started = await abStart({ targetRoot: a, slug: 'native', variants: 2, basePort: 4851 })
  await writeFile(path.join(started.variants[0].path, 'native.js'), 'by a sub-session\n')
  let during
  const result = await run(a, 'native', 'b', { promptFile: await prompt(temporary, 'b.md', 'Try.') }, async (input) => {
    await writeFile(path.join(input.job.workspace, 'app.js'), 'half written\n')
    during = await abPublish({ targetRoot: a, slug: 'native' })
    return session('beta')(input)
  })
  assert.deepEqual([during.ok, during.committed], [true, ['a']])
  assert.equal(await git(remote, 'show', 'refs/heads/ab/native/a:native.js'), 'by a sub-session')
  assert.equal(result.published.pushed, true); assert.equal(await git(remote, 'show', 'refs/heads/ab/native/b:app.js'), 'module.exports = "beta"')
  assert.equal(await git(a, 'rev-list', '--count', `${started.base}..ab/native/b`), '1')
})

test('a keep whose pushes fail records the choice on this machine: the published comparison no longer waits there, also once the remote answers again', async (t) => {
  const { a, remote, temporary } = await devices(t, 'cut')
  await abStart({ targetRoot: a, slug: 'cut', variants: 2, basePort: 4991 })
  assert.equal((await run(a, 'cut', 'a', { promptFile: await prompt(temporary, 'a.md', 'Make it a.') }, session('a'))).published.pushed, true)
  const state = (options) => choices({ targetRoot: a, ...options }).then(({ groups }) => groups.find((group) => group.id === 'showcase:cut'))
  assert.deepEqual((await state()).selected, [])
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  const kept = await abKeep({ targetRoot: a, slug: 'cut', variant: 'a' })
  assert.deepEqual([kept.ok, kept.pushed, kept.branches], [true, false, []], JSON.stringify(kept))
  assert.deepEqual([(await state({ localOnly: true, archived: true })).selected, await state({ localOnly: true })], [['a'], undefined])
  // The remote answers again with the record as it was published: the choice held here still decides it.
  await git(a, 'remote', 'set-url', 'origin', remote)
  assert.deepEqual([(await state({ archived: true })).selected, await state()], [['a'], undefined])
})

test('a keep whose pushes fail stands before the choice published earlier: the comparison no longer waits', async (t) => {
  const { a, remote, temporary } = await devices(t, 'prior')
  await abStart({ targetRoot: a, slug: 'prior', variants: 2, basePort: 4981 })
  for (const variant of ['a', 'b']) await run(a, 'prior', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  const state = (options) => choices({ targetRoot: a, ...options }).then(({ groups }) => groups.find((group) => group.id === 'showcase:prior'))
  const open = await state()
  await choices({ targetRoot: a, action: 'select', id: open.id, revision: open.revision, selected: ['b'] })
  assert.deepEqual([(await state()).selected, (await state()).archived], [['b'], undefined])
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  const kept = await abKeep({ targetRoot: a, slug: 'prior', variant: 'a' })
  assert.deepEqual([kept.ok, kept.pushed], [true, false], JSON.stringify(kept))
  assert.deepEqual([(await state({ localOnly: true, archived: true })).selected, await state({ localOnly: true })], [['a'], undefined])
  // The remote answers again and still has the earlier choice: the one held here was made over it.
  await git(a, 'remote', 'set-url', 'origin', remote)
  assert.deepEqual([(await state({ archived: true })).selected, await state()], [['a'], undefined])
})

test('stop --remove on a device that still holds a comparison kept elsewhere leaves that choice on both devices', async (t) => {
  const { a, b, temporary } = await devices(t, 'both')
  await abStart({ targetRoot: a, slug: 'both', variants: 2, basePort: 4985 })
  await run(a, 'both', 'a', { promptFile: await prompt(temporary, 'a.md', 'Make it a.') }, session('a'))
  assert.equal((await abResume({ targetRoot: b, slug: 'both', basePort: 4987 })).ok, true)
  assert.equal((await abKeep({ targetRoot: a, slug: 'both', variant: 'a' })).pushed, true)
  const state = (root) => choices({ targetRoot: root, archived: true }).then(({ groups }) => groups.find((group) => group.id === 'showcase:both'))
  assert.deepEqual([(await state(a)).selected, (await state(a)).discarded], [['a'], undefined])
  const stopped = await abStop({ targetRoot: b, slug: 'both', remove: true })
  assert.deepEqual([stopped.ok, stopped.removed, await local(b, 'both')], [true, true, []], JSON.stringify(stopped))
  for (const root of [b, a]) assert.deepEqual([(await state(root)).selected, (await state(root)).discarded, (await state(root)).archived], [['a'], undefined, true])
})

test('a keep after a run whose publish failed leaves the choice standing on the closed record that goes up with that run', async (t) => {
  const { a, remote, temporary } = await devices(t, 'late')
  await abStart({ targetRoot: a, slug: 'late', variants: 2, basePort: 4989 })
  assert.equal((await run(a, 'late', 'a', { promptFile: await prompt(temporary, 'a.md', 'Make it a.') }, session('a'))).published.pushed, true)
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  assert.equal((await run(a, 'late', 'a', { promptFile: await prompt(temporary, 'more.md', 'Make it more.') }, session('more'))).published.pushed, false)
  await git(a, 'remote', 'set-url', 'origin', remote)
  const kept = await abKeep({ targetRoot: a, slug: 'late', variant: 'a' })
  assert.deepEqual([kept.pushed, kept.remoteCopy?.reason], [true, undefined], JSON.stringify(kept))
  // The closed record on the remote holds the run that never went up before, and names the source the choice was made on.
  const closed = JSON.parse(await git(remote, 'show', 'refs/heads/ab/late/record:record.json'))
  assert.deepEqual([closed.variants.a.runs.length, typeof closed.closed.source], [2, 'string'])
  const state = (options) => choices({ targetRoot: a, ...options }).then(({ groups }) => groups.find((group) => group.id === 'showcase:late'))
  assert.deepEqual([(await state({ archived: true })).selected, await state()], [['a'], undefined])
})

test('SETTINGS session-push false keeps the comparison on this device and every step says so', async (t) => {
  const { a, remote } = await devices(t, 'local')
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- push: false\n- session-push: false\n'); await git(a, 'add', 'spec/SETTINGS.md'); await git(a, 'commit', '-q', '-m', 'local only')
  const started = await abStart({ targetRoot: a, slug: 'local', variants: 2, basePort: 4861 })
  assert.deepEqual(started.published, { pushed: false, reason: 'push-disabled', remote: 'origin' })
  assert.deepEqual((await abPublish({ targetRoot: a, slug: 'local' })).ok, false)
  assert.deepEqual(await heads(remote, 'local'), [])
  assert.equal((await abStop({ targetRoot: a, slug: 'local', remove: true })).remoteCopy, undefined)
})

test('a variant edited apart on two devices is not overwritten: the later publish is refused and resume names it', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'apart')
  await abStart({ targetRoot: a, slug: 'apart', variants: 2, basePort: 4871 })
  await run(a, 'apart', 'a', { promptFile: await prompt(temporary, 'a.md', 'Make it alpha.') }, session('alpha'))
  await abResume({ targetRoot: b, slug: 'apart', basePort: 4881 })
  const followUpFile = await prompt(temporary, 'more.md', 'More.')
  const there = await run(b, 'apart', 'a', { followUpFile }, session('from b'))
  const here = await run(a, 'apart', 'a', { followUpFile }, session('from a'))
  assert.equal(here.ok, true)
  assert.deepEqual(here.published, { pushed: false, reason: 'remote-ahead', remote: 'origin', refs: ['ab/apart/record', 'ab/apart/a'], next: 'vibe ab resume apart' })
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/apart/a'), there.commit)
  await assert.rejects(abResume({ targetRoot: a, slug: 'apart' }), /갈라진 변형: a/)
  // A comparison the other device has gone on with is not taken from the remote by this one's stop.
  assert.deepEqual((await abStop({ targetRoot: a, slug: 'apart', remove: true })).remoteCopy, { removed: [], reason: 'remote-ahead' })
  assert.equal((await heads(remote, 'apart')).length, 3)
})

test('the hub publishes once, a moment after the last note or choice', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-ab-hub-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const recordFile = path.join(directory, 'hero.json'), feedbackFile = path.join(directory, 'hero', 'feedback.json')
  await mkdir(path.dirname(feedbackFile), { recursive: true })
  await writeFile(recordFile, JSON.stringify({ slug: 'hero', variants: { a: { port: 4101, runs: [] }, b: { port: 4102, runs: [] } } }))
  const calls = []
  // The hub's wait runs on this clock: how long a request takes on a busy machine decides nothing.
  const waits = new Map()
  let set = 0
  const setTimer = (run, ms) => { waits.set(++set, { run, ms }); return set }, clearTimer = (id) => { waits.delete(id) }
  const hub = await hubMain([recordFile, feedbackFile, path.join(directory, 'hub.json'), '/checkout'], { exit: () => {}, publish: async (...call) => { calls.push(call) }, publishMs: 40, setTimer, clearTimer })
  t.after(() => hub.close())
  const url = `http://127.0.0.1:${hub.port}`
  for (const [action, body] of [['note', { variant: 'a', note: 'bigger' }], ['note', { variant: 'b', note: 'dense' }], ['choose', { variant: 'a' }]]) assert.equal((await post(`${url}/${action}`, body)).status, 200)
  // Each save starts the wait again: only the one after the last save is left, and nothing went out yet.
  assert.deepEqual([calls, set, [...waits.keys()], [...waits.values()].map(({ ms }) => ms)], [[], 3, [3], [40]])
  waits.get(3).run()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, [['/checkout', 'hero']])
})

test('a comparison resumed on another device keeps its combination', async (t) => {
  const { a, b, temporary } = await devices(t, 'kept')
  // Each device's checkout routes by difficulty.
  for (const root of [a, b]) { await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:difficulty\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'models') }
  const { buildCatalog } = await import('../src/agent-catalog.mjs')
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: true, models: ['sonnet', 'opus'].map((model) => ({ model, efforts: ['high'], context: null })) } }, ['claude'])
  const seen = []
  const go = async (root, variant, extra = {}) => abRun({ targetRoot: root, slug: 'kept', variant, promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`), ...extra },
    { inspect: providers, catalog, flags: noFlags, execute: async (input) => { seen.push([input.model, input.effort]); return session(variant)(input) } })
  await abStart({ targetRoot: a, slug: 'kept', variants: 2, basePort: 4891, difficulty: 'hard' })
  // Before any session the difficulty travels; after the first one the combination does.
  await abResume({ targetRoot: b, slug: 'kept', basePort: 4895 })
  await go(b, 'a')
  await abResume({ targetRoot: a, slug: 'kept' })
  await go(a, 'b')
  assert.deepEqual(seen, [['opus', 'high'], ['opus', 'high']])
  await assert.rejects(go(a, 'b', { difficulty: 'simple' }), /claude\/opus@high.*--difficulty를 받지 않습니다/)
})

test('a recorded choice removes the variants not chosen from the remote where they stand as last published, and still stands', async (t) => {
  const { a, b, remote } = await devices(t, 'pick')
  const started = await abStart({ targetRoot: a, slug: 'pick', variants: 3, basePort: 4871 })
  assert.equal(started.published.pushed, true)
  // Another device went on with variant c, and this one took that commit without publishing.
  await git(b, 'fetch', '-q', 'origin'); await git(b, 'checkout', '-q', '-b', 'ab/pick/c', 'origin/ab/pick/c')
  await git(b, 'commit', '-q', '--allow-empty', '-m', 'more'); await git(b, 'push', '-q', 'origin', 'ab/pick/c')
  await git(a, 'fetch', '-q', 'origin'); await git(started.variants[2].path, 'merge', '-q', '--ff-only', 'origin/ab/pick/c')
  assert.equal(await git(a, 'rev-parse', 'ab/pick/c'), await git(remote, 'rev-parse', 'refs/heads/ab/pick/c'))
  // Variant a went on here only: the remote still has it as published.
  await git(started.variants[0].path, 'commit', '-q', '--allow-empty', '-m', 'local only')
  const listed = async () => (await choices({ targetRoot: a })).groups.find((group) => group.id === 'showcase:pick')
  await choices({ targetRoot: a, action: 'select', id: 'showcase:pick', revision: (await listed()).revision, selected: ['b'] })
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'pick', chosen: ['b'] }), ['a', 'c'])
  assert.deepEqual(await heads(remote, 'pick'), ['ab/pick/b', 'ab/pick/c', 'ab/pick/record'])
  assert.deepEqual((await git(a, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/ab/pick/')).split('\n'), ['ab/pick/b'])
  assert.deepEqual((await listed()).selected, ['b'])
})

test('after a choice closed the other variants, another device resumes the chosen one and keeps it', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'left')
  await abStart({ targetRoot: a, slug: 'left', variants: 3, basePort: 4875 })
  for (const variant of ['a', 'b', 'c']) await run(a, 'left', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  const group = (await choices({ targetRoot: a })).groups.find((entry) => entry.id === 'showcase:left')
  await choices({ targetRoot: a, action: 'select', id: 'showcase:left', revision: group.revision, selected: ['b'] })
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'left', chosen: ['b'] }), ['a', 'c'])
  assert.deepEqual(await heads(remote, 'left'), ['ab/left/b', 'ab/left/record'])
  // A later step on the first device still publishes: the closed variants have no branch to push.
  assert.equal((await abPublish({ targetRoot: a, slug: 'left' })).ok, true)
  const standing = async (root) => (await choices({ targetRoot: root })).groups.find((entry) => entry.id === 'showcase:left').selected
  assert.deepEqual(await standing(a), ['b'])

  const resumed = await abResume({ targetRoot: b, slug: 'left', basePort: 4885 })
  assert.deepEqual([resumed.ok, resumed.resumed, resumed.published.pushed], [true, ['b'], true], JSON.stringify(resumed))
  assert.deepEqual(resumed.variants.map((variant) => [variant.variant, Boolean(variant.path)]), [['a', false], ['b', true], ['c', false]])
  assert.deepEqual((await git(b, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/ab/left/')).split('\n'), ['ab/left/b'])
  assert.deepEqual(await standing(b), ['b'])
  const kept = await abKeep({ targetRoot: b, slug: 'left', variant: 'b' })
  assert.deepEqual([kept.pushed, kept.remoteCopy.removed], [true, ['ab/left/b']])
  assert.equal(await git(remote, 'show', 'refs/heads/sketch/left:app.js'), 'module.exports = "b"')
})

const choose = async (root, slug, variant) => {
  const group = (await choices({ targetRoot: root })).groups.find((entry) => entry.id === `showcase:${slug}`)
  await choices({ targetRoot: root, action: 'select', id: group.id, revision: group.revision, selected: [variant] })
}
const chosenOn = async (root, slug) => (await choices({ targetRoot: root })).groups.find((entry) => entry.id === `showcase:${slug}`).selected
const local = async (root, slug) => (await git(root, 'for-each-ref', '--format=%(refname:short)', `refs/heads/ab/${slug}/`)).split('\n').filter(Boolean)

test('keep leaves a remote variant another device changed after the publish, and the record with it', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'moved')
  await abStart({ targetRoot: a, slug: 'moved', variants: 3, basePort: 4901 })
  for (const variant of ['a', 'b', 'c']) await run(a, 'moved', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  // Another device goes on with variant c after the publish.
  await git(b, 'fetch', '-q', 'origin'); await git(b, 'checkout', '-q', '-b', 'ab/moved/c', 'origin/ab/moved/c')
  await git(b, 'commit', '-q', '--allow-empty', '-m', 'more'); await git(b, 'push', '-q', 'origin', 'ab/moved/c')
  const changed = await git(b, 'rev-parse', 'ab/moved/c')
  await choose(a, 'moved', 'b')
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'moved', chosen: ['b'] }), ['a', 'c'])
  assert.equal((await abResume({ targetRoot: a, slug: 'moved' })).ok, true)
  const kept = await abKeep({ targetRoot: a, slug: 'moved', variant: 'b' })
  assert.deepEqual([kept.pushed, kept.remoteCopy], [true, { removed: ['ab/moved/b'], kept: ['ab/moved/c'] }])
  assert.deepEqual(await heads(remote, 'moved'), ['ab/moved/c', 'ab/moved/record'])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/moved/c'), changed)
  // The record left names what is left: c stands, the removed ones are closed. Another device goes on from it.
  const left = JSON.parse(await git(remote, 'show', 'refs/heads/ab/moved/record:record.json')).variants
  assert.deepEqual(Object.entries(left).map(([name, variant]) => [name, Boolean(variant.tip)]), [['a', true], ['b', true], ['c', false]])
  await git(b, 'checkout', '-q', '--detach')
  const resumed = await abResume({ targetRoot: b, slug: 'moved', basePort: 4905 })
  assert.deepEqual([resumed.ok, resumed.resumed, resumed.published.pushed], [true, ['c'], true], JSON.stringify(resumed))
  assert.equal(await git(resumed.variants[2].path, 'rev-parse', 'HEAD'), changed)
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/moved/c'), changed)
})

test('keep leaves a changed remote variant this device fast-forwarded to without publishing it', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'along')
  const started = await abStart({ targetRoot: a, slug: 'along', variants: 3, basePort: 4941 })
  for (const variant of ['a', 'b', 'c']) await run(a, 'along', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  await git(b, 'fetch', '-q', 'origin'); await git(b, 'checkout', '-q', '-b', 'ab/along/c', 'origin/ab/along/c')
  await git(b, 'commit', '-q', '--allow-empty', '-m', 'more'); await git(b, 'push', '-q', 'origin', 'ab/along/c')
  const changed = await git(b, 'rev-parse', 'ab/along/c')
  await choose(a, 'along', 'b')
  // This device's own branch follows the remote, but it never published that commit.
  await git(a, 'fetch', '-q', 'origin', 'ab/along/c'); await git(started.variants[2].path, 'merge', '-q', '--ff-only', changed)
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'along', chosen: ['b'] }), ['a', 'c'])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/along/c'), changed)
  const kept = await abKeep({ targetRoot: a, slug: 'along', variant: 'b' })
  assert.deepEqual([kept.pushed, kept.remoteCopy], [true, { removed: ['ab/along/b'], kept: ['ab/along/c'] }])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/along/c'), changed)
})

test('a choice stands across its closing and is asked again once the chosen variant is published at a new commit', async (t) => {
  const { a, temporary } = await devices(t, 'again')
  const started = await abStart({ targetRoot: a, slug: 'again', variants: 2, basePort: 4911 })
  for (const variant of ['a', 'b']) await run(a, 'again', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  await choose(a, 'again', 'b')
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'again', chosen: ['b'] }), ['a'])
  // The closing (the record with the closed variant, its branch removed) and a publish of nothing new leave the choice.
  assert.equal((await abPublish({ targetRoot: a, slug: 'again' })).ok, true)
  assert.deepEqual(await chosenOn(a, 'again'), ['b'])
  await writeFile(path.join(started.variants[1].path, 'app.js'), 'module.exports = "b, edited after the choice"\n')
  assert.deepEqual(await abPublish({ targetRoot: a, slug: 'again' }).then((result) => [result.ok, result.committed]), [true, ['b']])
  assert.deepEqual(await chosenOn(a, 'again'), [])
})

test('resume on a second device takes a closing over: unchanged variants close here, changed ones stay, nothing is published', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'both')
  await abStart({ targetRoot: a, slug: 'both', variants: 4, basePort: 4921 })
  for (const variant of ['a', 'b', 'c', 'd']) await run(a, 'both', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  const first = await abResume({ targetRoot: b, slug: 'both', basePort: 4931 })
  assert.deepEqual(first.resumed, ['a', 'b', 'c', 'd'])
  // The second device has a commit of its own on c and an uncommitted file in d: neither was published.
  await git(first.variants[2].path, 'commit', '-q', '--allow-empty', '-m', 'local work')
  await writeFile(path.join(first.variants[3].path, 'draft.js'), 'draft\n')
  await choose(a, 'both', 'b')
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'both', chosen: ['b'] }), ['a', 'c', 'd'])
  const closedState = JSON.parse(await git(remote, 'show', 'refs/heads/ab/both/record:record.json')).closed.state
  const before = await git(remote, 'rev-parse', 'refs/heads/ab/both/record')

  const taken = await abResume({ targetRoot: b, slug: 'both' })
  assert.deepEqual([taken.ok, taken.closed, taken.localWork, taken.published.pushed], [true, ['a'], ['c', 'd'], false], JSON.stringify(taken))
  assert.deepEqual(taken.variants.map((variant) => [variant.variant, Boolean(variant.path)]), [['a', false], ['b', true], ['c', true], ['d', true]])
  assert.deepEqual(await local(b, 'both'), ['ab/both/b', 'ab/both/c', 'ab/both/d'])
  assert.ok(await exists(path.join(first.variants[3].path, 'draft.js')))
  // The remote is as the closing left it, and the choice stands on both devices.
  assert.deepEqual(await heads(remote, 'both'), ['ab/both/b', 'ab/both/record'])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/both/record'), before)
  assert.equal(JSON.parse(await git(remote, 'show', 'refs/heads/ab/both/record:record.json')).closed.state, closedState)
  assert.deepEqual([await chosenOn(a, 'both'), await chosenOn(b, 'both')], [['b'], ['b']])
})

test('resume keeps a closed variant that stands here one commit behind the tip it was closed at', async (t) => {
  const { a, b, temporary } = await devices(t, 'behind')
  const started = await abStart({ targetRoot: a, slug: 'behind', variants: 2, basePort: 4951 })
  for (const variant of ['a', 'b']) await run(a, 'behind', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  const first = await abResume({ targetRoot: b, slug: 'behind', basePort: 4961 })
  const here = await git(b, 'rev-parse', 'ab/behind/a')
  // The first device goes one commit further on a, then closes it: the second fetched that commit but its branch stayed.
  await writeFile(path.join(started.variants[0].path, 'app.js'), 'module.exports = "a, one more"\n')
  assert.deepEqual(await abPublish({ targetRoot: a, slug: 'behind' }).then((result) => [result.ok, result.committed]), [true, ['a']])
  await git(b, 'fetch', '-q', 'origin', 'ab/behind/a')
  await choose(a, 'behind', 'b')
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'behind', chosen: ['b'] }), ['a'])
  const taken = await abResume({ targetRoot: b, slug: 'behind' })
  assert.deepEqual([taken.ok, taken.closed, taken.localWork, taken.published.pushed], [true, undefined, ['a'], false], JSON.stringify(taken))
  assert.equal(await git(b, 'rev-parse', 'ab/behind/a'), here)
  assert.ok(await exists(first.variants[0].path))
})

test('stop --remove does not put a record with a secret value on the remote: the record and the branches stay as they are', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'held')
  const value = 'fixture-secret-0123456789-abcdef'
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  t.after(() => { delete process.env.GUSTA_SECRETS_HOME })
  await mkdir(path.join(a, 'spec/kits/sample'), { recursive: true })
  await writeFile(path.join(a, 'spec/kits/sample/INTAKE.md'), renderIntake({ name: 'sample', version: '1.0.0', answers: [], secrets: [{ id: 'api', env: 'SAMPLE_API_KEY', state: 'provided', spendCap: null }] }))
  await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'kit intake')
  await writeKitSecrets(a, 'sample', { SAMPLE_API_KEY: value })
  await abStart({ targetRoot: a, slug: 'held', variants: 2, basePort: 4971 })
  for (const variant of ['a', 'b']) await run(a, 'held', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  // A run whose summary holds the value: the publish is refused, so the remote has the record without it.
  const leaking = async ({ job }) => ({ ...(await session('a again')({ job })), summary: `called the API with ${value}` })
  const refused = await run(a, 'held', 'a', { promptFile: await prompt(temporary, 'again.md', 'Again.') }, leaking)
  assert.deepEqual([refused.published.pushed, refused.published.reason], [false, 'secret-leak'], JSON.stringify(refused.published))
  // Another device goes on with variant b, so the cleanup would leave it with a record of what is left.
  await git(b, 'fetch', '-q', 'origin'); await git(b, 'checkout', '-q', '-b', 'ab/held/b', 'origin/ab/held/b')
  await git(b, 'commit', '-q', '--allow-empty', '-m', 'more'); await git(b, 'push', '-q', 'origin', 'ab/held/b')
  const before = await git(remote, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/ab/held/')
  const stopped = await abStop({ targetRoot: a, slug: 'held', remove: true })
  assert.deepEqual(stopped.remoteCopy, { removed: [], reason: 'secret-leak', ref: 'ab/held/record' })
  assert.equal(await git(remote, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/ab/held/'), before)
  assert.ok(!(await git(remote, 'show', 'refs/heads/ab/held/record:record.json')).includes(value))
})

test('a device that took a closing over opens the variant again once keep elsewhere left it standing at a newer commit', async (t) => {
  const { a, b, remote, temporary } = await devices(t, 'back')
  await abStart({ targetRoot: a, slug: 'back', variants: 3, basePort: 4981 })
  for (const variant of ['a', 'b', 'c']) await run(a, 'back', variant, { promptFile: await prompt(temporary, `${variant}.md`, `Make it ${variant}.`) }, session(variant))
  assert.deepEqual((await abResume({ targetRoot: b, slug: 'back', basePort: 4991 })).resumed, ['a', 'b', 'c'])
  // A third device goes on with c: the remote's c moves while both devices still stand at the published tip.
  const published = await git(b, 'rev-parse', 'ab/back/c')
  const changed = await git(b, 'commit-tree', `${published}^{tree}`, '-p', published, '-m', 'more')
  await git(b, 'push', '-q', 'origin', `${changed}:refs/heads/ab/back/c`)
  await choose(a, 'back', 'b')
  assert.deepEqual(await abClose({ targetRoot: a, slug: 'back', chosen: ['b'] }), ['a', 'c'])
  // The second device takes the closing over: c is closed here too.
  const taken = await abResume({ targetRoot: b, slug: 'back' })
  assert.deepEqual([taken.closed, taken.localWork], [['a', 'c'], undefined], JSON.stringify(taken))
  assert.deepEqual(await local(b, 'back'), ['ab/back/b'])
  // The first device keeps b: the changed c stays on the remote, standing in the record left.
  assert.equal((await abResume({ targetRoot: a, slug: 'back' })).ok, true)
  assert.deepEqual((await abKeep({ targetRoot: a, slug: 'back', variant: 'b' })).remoteCopy, { removed: ['ab/back/b'], kept: ['ab/back/c'] })
  const again = await abResume({ targetRoot: b, slug: 'back' })
  assert.deepEqual([again.ok, again.resumed], [true, ['c']], JSON.stringify(again))
  const c = again.variants.find((variant) => variant.variant === 'c')
  assert.equal(await git(c.path, 'rev-parse', 'HEAD'), changed)
  // Publishing from here leaves c open on the remote at the changed commit.
  assert.equal((await abPublish({ targetRoot: b, slug: 'back' })).ok, true)
  assert.equal(JSON.parse(await git(remote, 'show', 'refs/heads/ab/back/record:record.json')).variants.c.tip, undefined)
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/ab/back/c'), changed)
  assert.equal((await abResume({ targetRoot: b, slug: 'back' })).variants.find((variant) => variant.variant === 'c').path, c.path)
})
