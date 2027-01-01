import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudePrompt } from './helpers/fake-coordinator.mjs'
import { runState, runSummary } from '../src/chat-yammy.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import * as lobbyModule from '../src/web-lobby.mjs'
import { create, routes } from '../src/web-notices.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { resetLabel } from '../src/provider-limits.mjs'
import { CURRENT_KIT, lockKit } from './helpers/kit.mjs'

test('journal frames and service events produce notices without spawning', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event); return event.id },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const project = { id: 'a', name: 'A', root: '/project' }
  const service = create({ journal, services: { projects: { find: async () => project }, previews: { list: async () => [{ url: 'https://preview.test' }] } }, deps: { spawn() { throw Error('spawn') } } })
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'answer', text: 'Done.' })
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'answer', text: 'Second.' })
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'questions', questions: { count: 2, work: 'w' } })
  journal.append('room:a', 'frame', { type: 'questions', questions: { count: 2, work: 'w' } })
  journal.append('room:a', 'frame', { type: 'questions', questions: { count: 1, work: 'w' } })
  journal.append('room:a', 'frame', { type: 'answer', approval: {}, text: 'Choose?' })
  journal.append('room:a', 'frame', { type: 'run', state: 'working' })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: { choice: 'yammy:x', saved: [{ title: 'Option A' }], held: [{}], unavailable: true } })
  journal.append('room:a', 'frame', { type: 'run', state: 'working' })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: 'Stopped.' })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: 'Stopped.' })
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'answer', text: 'Finished turn.' })
  journal.append('room:a', 'frame', { type: 'fatal', text: 'Failed.' })
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'answer', error: true, text: 'Turn failed.' })
  journal.append('system', 'accounts', { switch: { tool: 'tool', from: { label: 'one', secret: 'private' }, to: { label: 'two' }, project: null } })
  journal.append('system', 'accounts', { signIn: { tool: 'tool', account: { label: 'two' }, project } })
  journal.append('system', 'previews', { failed: { project, name: 'preview', reason: 'port busy' } })
  const notices = await service.list()
  assert.deepEqual(notices.map(e => e.data.kind), ['question', 'question', 'done', 'done', 'stopped', 'stopped', 'account-switch', 'sign-in', 'preview-failed'])
  assert.equal(notices[0].data.summary, '2 pending questions in w.')
  assert.equal(notices[2].data.summary, 'Saved: 1 (Option A). Held: 1. Candidate list unavailable.')
  assert.deepEqual(notices[2].data.links, { room: '/rooms/a', previews: ['https://preview.test'] })
  assert.equal(notices[3].data.summary, 'Stopped.')
  assert.equal(notices[6].data.project, null)
  assert.ok(!JSON.stringify(notices).includes('private'))
  assert.match(notices[8].data.summary, /port busy/)
  assert.equal(notices[8].data.links.previews, undefined)
  assert.equal((await routes({}, service)[0].handler({ query: new URLSearchParams(`after=${notices[7].id}`) })).length, 1)
  await service.dispose()
  journal.append('room:a', 'frame', { type: 'run', state: 'working' })
  const restarted = create({ journal, services: { projects: { find: async () => project } }, deps: { spawn() { throw Error('spawn') } } })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  const afterRestart = await restarted.list(notices.at(-1).id)
  assert.equal(afterRestart.length, 1)
  assert.equal(afterRestart[0].data.summary, 'Saved: 0. Held: 0.')
  await restarted.dispose()
})


test('only a rights request that starts waiting posts a notice', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const service = create({ journal, services: { projects: { find: async id => ({ id, name: 'A', root: '/project' }) } } })
  const request = { id: 'r', project: 'a', kind: 'system-package', reason: '\r\nNeeds ffmpeg\r\nfor the tests' }
  for (const state of ['waiting', 'allowed', 'done', 'failed', 'refused']) journal.append('room:a', 'rights', { ...request, state })
  assert.deepEqual((await service.list()).map(({ data }) => data), [
    { project: { id: 'a', name: 'A' }, kind: 'rights', summary: 'system-package: Needs ffmpeg', links: { room: '/rooms/a' }, at: 'now', alert: 'rights' },
  ])
  await service.dispose()
})

test('a letter that starts waiting posts one notice in its room, in an omakase project too', async () => {
  const { context, journal } = twoConversations()
  const letter = { id: 'l', from: { project: 'b', name: 'B' }, to: { project: 'a', name: 'A', conversation: SECOND }, what: '\r\nAdd an export\r\nwith a test', state: 'waiting' }
  Object.assign(context.services, { letters: { get: () => letter }, omakase: { works: () => true } })
  const tell = () => { for (const project of ['b', 'a']) journal.append(`room:${project}`, 'letter', { project, id: 'l' }) }
  const service = create(context)
  tell()
  // The owner answers before the notice is written, and the room gives the letter back.
  for (const state of ['working', 'waiting', 'refused']) { letter.state = state; tell() }
  journal.append('room:a', 'letter', { project: 'a', id: null })
  const expected = [{ project: { id: 'a', name: 'A' }, conversation: { id: SECOND, title: 'Two' }, kind: 'letter', summary: 'B: Add an export', links: { room: '/rooms/a' }, at: 'now', alert: 'letter' }]
  assert.deepEqual((await service.list()).map(({ data }) => data), expected)
  await service.dispose()
  const restarted = create(context)
  letter.state = 'waiting'
  tell()
  assert.deepEqual((await restarted.list()).map(({ data }) => data), expected)
  await restarted.dispose()
})

test('a publish request that starts waiting and a publishing that failed or keeps ending post a notice', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data, conversation) { const event = { id: events.length + 1, at: 'now', stream, kind, data, ...(conversation && { conversation }) }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const services = {
    projects: { find: async id => ({ id, name: 'A', root: '/project' }) },
    previews: { list: async () => [{ url: 'https://preview.test' }] },
    conversations: { list: async () => ({ conversations: [{ id: 'c1', title: 'Host it' }, { id: 'c2', title: 'Again' }] }) },
  }
  const commit = '0123456789abcdef0123456789abcdef01234567'
  // As the live service gives it: its texts are masked, and the commands are the session's own.
  const request = (id, state) => ({ id, project: 'a', commit, subject: 'Add the cart for ••••', ahead: 2, state, reason: null,
    commands: { build: 'TOKEN=saved-value npm run build', serve: 'npm start' } })
  const asked = (id, state, conversation) => journal.append('room:a', 'publish', request(id, state), conversation)
  const live = (change, data) => journal.append('room:a', 'live', { change, ...data })

  const service = create({ journal, services })
  asked('r1', 'waiting', 'c1')
  // A refused press lets it wait again, which is not told twice.
  asked('r1', 'publishing', 'c1')
  asked('r1', 'waiting', 'c1')
  asked('r1', 'publishing', 'c1')
  live('publishing', { step: 'build', commit })
  live('failed', { reason: 'The build ended with exit status 1.', commit, version: 'v1' })
  asked('r1', 'failed', 'c1')
  // One started in Live has no conversation, and neither has a product that keeps ending.
  live('failed', { reason: 'The release branch has no commit.' })
  live('keeps-ending', { version: 'v1', reason: 'The product kept ending when it was started.' })
  for (const change of ['published', 'refused', 'stopped', 'stop-failed', 'started', 'start-failed', 'values']) live(change, { reason: 'why' })
  asked('r2', 'waiting', 'c2')
  for (const state of ['not-now', 'overtaken', 'interrupted', 'published']) asked('r2', state, 'c2')

  const notices = (await service.list()).map(({ data }) => data)
  const room = { project: { id: 'a', name: 'A' }, links: { room: '/rooms/a' }, at: 'now' }
  const first = { id: 'c1', title: 'Host it' }, second = { id: 'c2', title: 'Again' }
  const waits = 'Waits for your press: 0123456789ab Add the cart for ••••'
  assert.deepEqual(notices, [
    { ...room, conversation: first, kind: 'publish-request', summary: waits },
    { ...room, conversation: first, kind: 'publish-failed', summary: 'Publishing 0123456789ab failed: The build ended with exit status 1.' },
    { ...room, kind: 'publish-failed', summary: 'Publishing failed: The release branch has no commit.' },
    { ...room, kind: 'keeps-ending', summary: 'The product kept ending when it was started.' },
    { ...room, conversation: second, kind: 'publish-request', summary: waits },
  ])
  assert.ok(!JSON.stringify(notices).includes('saved-value'))
  await service.dispose()

  // After a restart a request that was told stays told, and a press that was publishing keeps its conversation.
  asked('r3', 'waiting', 'c2')
  asked('r3', 'publishing', 'c2')
  const restarted = create({ journal, services })
  const before = (await restarted.list()).length
  asked('r3', 'waiting', 'c2')
  asked('r3', 'publishing', 'c2')
  live('failed', { reason: 'No answer.', commit })
  assert.deepEqual((await restarted.list()).slice(before).map(({ data }) => [data.kind, data.conversation?.id]), [['publish-failed', 'c2']])
  await restarted.dispose()
})

test('a notice carries an alert only when the owner is needed or work ended, once per turn', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const project = { id: 'a', name: 'A' }
  const service = create({ journal, services: { projects: { find: async () => project } } })
  const frame = data => journal.append('room:a', 'frame', data)
  const turn = (...frames) => { frame({ type: 'start' }); frames.forEach(frame) }
  const failure = { type: 'fatal', text: 'x' }
  const cases = [
    [['question'], () => frame({ type: 'questions', questions: { count: 1, work: 'w' } })],
    [['question'], () => turn({ type: 'answer', approval: {}, text: 'x' })],
    [['question'], () => turn({ type: 'answer', choices: ['A', 'B'], text: 'x' })],
    [['question'], () => turn({ type: 'answer', choices: ['A', 'B'], approval: {}, text: 'x' })],
    [['ended'], () => frame({ type: 'run', state: 'ended', summary: { choice: 'c' } })],
    [['failed'], () => turn({ type: 'answer', error: true, text: 'x' })],
    [['failed'], () => turn(failure)],
    // The engine ends after its turn did.
    [['question', undefined], () => turn({ type: 'answer', choices: ['A', 'B'], text: 'x' }, failure)],
    // An ordinary answer and a turn the owner stopped leave nothing to act on.
    [[], () => turn({ type: 'answer', text: 'Which one?' })],
    [[], () => turn({ type: 'answer', approval: {}, completed: {}, text: 'x' })],
    [[], () => turn({ type: 'answer', error: true, stopped: true, text: 'x' })],
    [[undefined], () => journal.append('system', 'accounts', { switch: { tool: 't', from: 'one', to: 'two', project } })],
    [[undefined], () => journal.append('system', 'accounts', { signIn: { tool: 't', account: 'two', project } })],
    [[undefined], () => journal.append('system', 'previews', { failed: { project, name: 'p', reason: 'r' } })],
    [[], () => journal.append('lobby', 'frame', { type: 'answer', choices: ['A', 'B'], text: 'x' })],
    [[], () => journal.append('room:a', 'rights', { id: 'r', kind: 'other', reason: 'x', state: 'allowed' })],
  ]
  for (const [index, [expected, happen]] of cases.entries()) {
    const after = events.length
    happen()
    assert.deepEqual((await service.list(after)).map(({ data }) => data.alert), expected, `case ${index}`)
  }
  await service.dispose()
})

test('the list shows the done notice of a run that ended and hides that of a plain turn, also among recorded ones', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const room = { room: '/rooms/a' }, report = 'spec/reports/r.md'
  const earlier = [
    { kind: 'done', summary: 'An ordinary answer.', links: room },
    { kind: 'done', summary: 'An ordinary answer with previews.', links: { ...room, previews: ['https://preview.test'] } },
    { kind: 'done', summary: 'A recorded notice with a report link and no alert.', links: { ...room, report } },
    { kind: 'done', summary: 'A run that ended.', links: { ...room, report }, alert: 'ended' },
    { kind: 'done', summary: 'An answer with option buttons.', links: room, alert: 'question' },
    { kind: 'question', summary: 'Approve?', links: room },
    { kind: 'stopped', summary: 'The engine ended.', links: room },
    { kind: 'account-switch', summary: 'tool: one → two', links: room },
    { kind: 'screen-skipped', summary: 'A screen.', links: {} },
  ]
  for (const data of earlier) journal.append('lobby', 'notice', data)
  const service = create({ journal, services: {} })
  assert.deepEqual((await service.list()).map(({ data }) => data), [{ ...earlier[3], links: room }, ...earlier.slice(4)])
  assert.deepEqual(journal.since(0).map(({ data }) => data), earlier, 'the journal stays as it is')
  await service.dispose()
})

test('restores question snapshots and deduplicates run endings by choice', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const context = { journal, services: { projects: { find: async () => ({ id: 'a', name: 'A', root: '/project' }) } } }
  const frame = data => journal.append('room:a', 'frame', data)
  let service = create(context)
  frame({ type: 'questions', questions: { count: 1, work: 'a' } })
  frame({ type: 'start' })
  frame({ type: 'answer', approval: {}, text: 'Approve?' })
  frame({ type: 'run', state: 'ended', summary: { choice: 'yammy:one' } })
  frame({ type: 'run', state: 'ended', summary: { choice: 'yammy:one' } })
  assert.deepEqual((await service.list()).map(e => e.data.kind), ['question', 'question', 'done'])
  await service.dispose()
  service = create(context)
  frame({ type: 'ready' })
  frame({ type: 'questions', questions: { count: 1, work: 'a' } })
  frame({ type: 'questions', questions: { count: 1, work: 'b' } })
  frame({ type: 'run', state: 'ended', summary: { choice: 'yammy:one' } })
  frame({ type: 'run', state: 'ended', summary: { choice: 'yammy:two' } })
  let notices = await service.list()
  assert.deepEqual(notices.map(e => e.data.kind), ['question', 'question', 'done', 'question', 'done'])
  assert.deepEqual(notices.at(-1).data.links, { room: '/rooms/a' })
  await service.dispose()
  service = create(context)
  frame({ type: 'ready' })
  frame({ type: 'questions', questions: { count: 2, work: 'b' } })
  notices = await service.list()
  assert.equal(notices.at(-1).data.summary, '2 pending questions in b.')
  await service.dispose()
})


test('empty reconnect snapshot clears stale questions and falling counts do not notify', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const context = { journal, services: { projects: { find: async () => ({ id: 'a', name: 'A' }) } } }
  const frame = data => journal.append('room:a', 'frame', data)
  let service = create(context)
  frame({ type: 'ready' })
  frame({ type: 'questions', questions: { count: 1, work: 'a' } })
  await service.dispose()
  service = create(context)
  frame({ type: 'ready' })
  frame({ type: 'questions', questions: null })
  frame({ type: 'start' })
  frame({ type: 'answer', text: 'Done.' })
  frame({ type: 'questions', questions: { count: 1, work: 'a' } })
  frame({ type: 'questions', questions: { count: 2, work: 'a' } })
  frame({ type: 'questions', questions: { count: 1, work: 'b' } })
  frame({ type: 'questions', questions: { count: 1, work: 'c' } })
  assert.deepEqual((await service.list()).map(e => e.data.summary), [
    '1 pending question in a.', '1 pending question in a.', '2 pending questions in a.', '1 pending question in c.',
  ])
  await service.dispose()
})


test('a question the coordinator answers posts nothing, and one notice when it becomes the owner\'s', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-notices-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const journal = createJournal({ dir })
  const service = create({ journal, services: { projects: { find: async () => ({ id: 'a', name: 'A' }) } } })
  const ask = questions => journal.append('room:a', 'frame', { type: 'questions', questions })
  const posted = async () => (await service.list()).map(({ data }) => [data.alert, data.summary])
  ask({ count: 0, handled: ['a'] })
  assert.deepEqual(await posted(), [])
  journal.append('room:a', 'frame', { type: 'start' })
  journal.append('room:a', 'frame', { type: 'answer', approval: {}, text: 'Approve?' })
  assert.deepEqual(await posted(), [['question', 'Approve?']])
  for (let i = 0; i < 2; i++) ask({ count: 1, work: 'a' })
  assert.deepEqual(await posted(), [['question', 'Approve?'], ['question', '1 pending question in a.']])
  await service.dispose()
})

test('a sign-in from the accounts view or a removal ends the standing sign-in notice, also after a restart', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  // No status and no usage ever shows a new sign-in here, so only the events end a rejection.
  const context = { journal, services: { accounts: { signInState: async () => ({ loggedIn: null, usedAt: NaN }) } } }
  const account = data => journal.append('system', 'accounts', data)
  const reject = () => account({ signIn: { tool: 'codex', account: 'team', project: null } })
  let service = create(context)
  const count = async () => (await service.list()).filter(e => e.data.kind === 'sign-in').length
  reject(); reject()
  assert.equal(await count(), 1)
  account({ signedIn: { tool: 'codex', account: 'team' } })
  reject(); reject()
  assert.equal(await count(), 2)
  account({ removed: { tool: 'codex', label: 'team' } })
  reject()
  assert.equal(await count(), 3)
  account({ signedIn: { tool: 'codex', account: 'team' } })
  await service.dispose()
  service = create(context)
  reject()
  assert.equal(await count(), 4)
  await service.dispose()
})

test('the two sign-ins of one account stand and end apart', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: new Date(events.length * 1000).toISOString(), stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  // Each side has a status of its own. The lobby's tool does not say.
  const status = { lobby: null, rooms: false }, asked = []
  const context = {
    journal, deps: { signInPlace: () => ({ role: 'service' }) },
    services: { accounts: { signInState: async (tool, account, side) => { asked.push(side); return { loggedIn: status[side], usedAt: NaN } } } },
  }
  const account = data => journal.append('system', 'accounts', data)
  let service = create(context)
  // One at a time, as sessions report them: each is handled before the next. A room's own engine and the lobby's name
  // no side: their project tells it.
  const reject = async side => { account({ signIn: { tool: 'agy', account: 'default', project: side === 'rooms' ? { id: 'a', name: 'A' } : null } }); await service.list() }
  const summaries = async () => (await service.list()).filter(e => e.data.kind === 'sign-in').map(e => e.data.summary)
  const answers = () => events.filter(e => e.data.signedIn).map(e => e.data.signedIn)
  await reject('rooms')
  await reject('rooms')
  assert.deepEqual(await summaries(), ['agy: default (rooms) — sign in again from the accounts view'])
  assert.deepEqual([...new Set(asked)], ['rooms'])

  // What the lobby does ends nothing of the rooms: its relay signs in, a lobby session works, and its own rejection is told.
  account({ signedIn: { tool: 'agy', account: 'default', side: 'lobby' } })
  service.worked({ tool: 'agy', account: 'default', side: 'lobby', startedAt: Date.now() })
  await reject('rooms')
  assert.equal((await summaries()).length, 1)
  await reject('lobby')
  assert.deepEqual((await summaries()).slice(1), ['agy: default (lobby) — sign in again from the accounts view'])
  assert.deepEqual(answers().filter(({ after }) => after !== undefined), [])

  // The same after a restart, and a session that worked in a room ends the rooms' alone, with its side.
  await service.dispose()
  service = create(context)
  await reject('rooms')
  await reject('lobby')
  assert.equal((await summaries()).length, 2)
  const standing = events.findLast(e => e.data.signIn?.project)
  service.worked({ tool: 'agy', account: 'default', project: 'a', startedAt: Date.now() })
  await reject('lobby')
  assert.equal((await summaries()).length, 2)
  assert.deepEqual(answers().at(-1), { tool: 'agy', account: 'default', after: standing.id, side: 'rooms' })
  await reject('rooms')
  assert.equal((await summaries()).length, 3)

  // A status of the rooms' user that turns good ends the rooms' rejection, so the next one is told. The lobby's still stands.
  const last = events.findLast(e => e.data.signIn?.project)
  status.rooms = true
  await reject('rooms')
  await reject('lobby')
  assert.equal((await summaries()).length, 4)
  assert.deepEqual(answers().at(-1), { tool: 'agy', account: 'default', after: last.id, side: 'rooms' })
  // A removal ends both.
  account({ removed: { tool: 'agy', label: 'default' } })
  await reject('lobby')
  await reject('rooms')
  assert.equal((await summaries()).length, 6)
  await service.dispose()
})

// The `tools` event of src/host-tools-service.mjs, and a tools record in memory.
function toolsFixture() {
  const events = [], listeners = new Set()
  let clock = Date.parse('2026-03-10T00:00:00.000Z')
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: new Date(clock).toISOString(), stream, kind, data }; events.push(event); for (const fn of listeners) fn(event); return event.id },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const saved = { value: { codex: { newest: '2.0.0', last: null } } }
  const toolsRecord = { read: async () => saved.value, write: async value => { saved.value = value } }
  const start = () => create({ journal, services: {}, deps: { toolsRecord } })
  const daysAgo = days => new Date(clock - days * 86400000).toISOString()
  const tool = (more = {}) => ({ tool: 'codex', installed: true, service: '1.0.0', project: '1.0.0', newest: '2.0.0', behind: true, behindSince: daysAgo(4), last: null, ...more })
  const tell = (event, tools, more = {}) => journal.append('system', 'tools', { event, setting: 'on', running: false, waiting: false, checkedAt: null, tools, ...more })
  return { journal, saved, start, daysAgo, tool, tell, later(ms) { clock += ms } }
}

test('a tool that is behind for more than the notice days posts one notice for each version, also after a restart', async () => {
  const { saved, start, daysAgo, tool, tell, later } = toolsFixture()
  const failed = { at: daysAgo(1), result: 'failed', newest: '2.0.0', reason: 'service: the update command ended with exit code 1' }
  let service = start()
  tell('check', [tool({ behindSince: daysAgo(2), last: failed }), { tool: 'agy', installed: false, service: null, project: null, newest: null, behind: false, behindSince: null, last: null }])
  tell('update', [tool({ behind: false, behindSince: null, last: { ...failed, result: 'updated', reason: undefined } })], { results: [{ tool: 'codex', result: 'updated' }] })
  tell('check', [tool({ behind: false, behindSince: null, service: '2.0.0', project: '2.0.0' })])
  tell('check', [tool({ last: failed })], { setting: 'off' })
  assert.deepEqual(await service.list(), [])
  tell('check', [tool({ project: '1.5.0', last: failed })])
  const [notice, ...rest] = await service.list()
  assert.deepEqual(rest, [])
  assert.deepEqual(notice.data, {
    project: null, kind: 'tool-behind', links: { settings: true }, at: notice.at,
    summary: 'codex is still at 1.0.0 / 1.5.0, the newest version is 2.0.0. The last update failed: service: the update command ended with exit code 1',
    tool: { name: 'codex', service: '1.0.0', project: '1.5.0', newest: '2.0.0', reason: failed.reason },
  })
  assert.equal(notice.data.alert, undefined)
  assert.equal(saved.value.codex.notified.behind, '2.0.0')
  assert.equal(saved.value.codex.newest, '2.0.0')
  later(3600000)
  tell('check', [tool({ last: failed })])
  assert.equal((await service.list()).length, 1)
  await service.dispose()
  service = start()
  tell('check', [tool({ last: failed })])
  assert.equal((await service.list()).length, 1)
  // The failed update was of an earlier version: no reason is told.
  tell('check', [tool({ newest: '3.0.0', last: failed })])
  const notices = await service.list()
  assert.deepEqual(notices.map(e => e.data.summary), [notice.data.summary, 'codex is still at 1.0.0, the newest version is 3.0.0.'])
  assert.equal(saved.value.codex.notified.behind, '3.0.0')
  await service.dispose()
})

test('an update that ends not-working posts one notice at once and names no account', async () => {
  const { saved, start, daysAgo, tool, tell } = toolsFixture()
  const last = { at: daysAgo(0), result: 'not-working', newest: '2.0.0', notWorking: [{ copy: 'project', what: 'copy' }, { copy: 'service', what: 'account' }, { copy: 'service', what: 'account' }] }
  const results = [{ tool: 'codex', result: 'not-working', notWorking: [{ copy: 'project' }, { copy: 'service', account: 'private-one' }, { copy: 'service', account: 'private-two' }] }]
  let service = start()
  tell('update', [tool({ behindSince: daysAgo(2), project: null, last })], { mode: 'scheduled', results })
  const [notice, ...rest] = await service.list()
  assert.deepEqual(rest, [])
  assert.deepEqual(notice.data, {
    project: null, kind: 'tool-not-working', links: { settings: true }, at: notice.at,
    summary: 'codex does not work after its update to 2.0.0: project copy does not start, service account is signed out.',
    tool: { name: 'codex', newest: '2.0.0', notWorking: [{ copy: 'project', what: 'copy' }, { copy: 'service', what: 'account' }] },
  })
  assert.ok(!JSON.stringify(notice).includes('private'))
  assert.equal(saved.value.codex.notified.notWorking, '2.0.0')
  tell('check', [tool({ behindSince: daysAgo(2), project: null, last })])
  await service.dispose()
  service = start()
  tell('update', [tool({ behindSince: daysAgo(2), project: null, last })], { mode: 'scheduled', results })
  assert.equal((await service.list()).length, 1)
  await service.dispose()
})

test('a tool that is behind and not working at one version posts the not-working notice alone, also at later checks and after a restart', async () => {
  const { saved, start, daysAgo, tool, tell, later } = toolsFixture()
  const last = { at: daysAgo(0), result: 'not-working', newest: '2.0.0', notWorking: [{ copy: 'project', what: 'copy' }] }
  const kinds = async service => (await service.list()).map(e => `${e.data.kind} ${e.data.tool.newest}`)
  let service = start()
  // One copy stayed behind for more than the notice days and the other does not start.
  tell('update', [tool({ project: null, last })])
  assert.deepEqual(await kinds(service), ['tool-not-working 2.0.0'])
  later(3600000)
  tell('check', [tool({ project: null, last })])
  // The not-working record is gone and the tool is still behind that version.
  tell('check', [tool({ last: null })])
  await service.dispose()
  service = start()
  tell('check', [tool({ project: null, last })])
  tell('check', [tool({ last: null })])
  assert.deepEqual(await kinds(service), ['tool-not-working 2.0.0'])
  assert.equal(saved.value.codex.notified.behind, undefined)
  // Behind another version than the one that does not work is told.
  tell('check', [tool({ newest: '3.0.0', project: null, last })])
  assert.deepEqual(await kinds(service), ['tool-not-working 2.0.0', 'tool-behind 3.0.0'])
  await service.dispose()
})

const FIRST = '11111111-1111-4111-8111-111111111111', SECOND = '22222222-2222-4222-8222-222222222222'

// Two conversations of one room. `folder` is the one that works in the project folder.
function twoConversations() {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data, conversation) { const event = { id: events.length + 1, at: 'now', stream, kind, data, ...(conversation && { conversation }) }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const project = { id: 'a', name: 'A', root: '/project' }
  const conversations = { list: async () => ({ conversations: [{ id: FIRST, title: 'One' }, { id: SECOND, title: 'Two' }] }), folder: () => FIRST }
  const context = { journal, services: { projects: { find: async () => project }, conversations } }
  const frame = (conversation, data) => journal.append('room:a', 'frame', data, conversation)
  return { context, journal, project, frame }
}

test('a notice names the conversation it comes from, and each conversation keeps its own states', async () => {
  const { context, journal, project, frame } = twoConversations()
  const service = create(context)
  const one = { id: FIRST, title: 'One' }, two = { id: SECOND, title: 'Two' }
  // Both turns are open at once and end together.
  frame(FIRST, { type: 'start' }); frame(SECOND, { type: 'start' })
  frame(FIRST, { type: 'answer', choices: ['A', 'B'], text: 'First done.' }); frame(SECOND, { type: 'answer', choices: ['A', 'B'], text: 'Second done.' })
  frame(FIRST, { type: 'questions', questions: { count: 1, work: 'w' } }); frame(SECOND, { type: 'questions', questions: { count: 1, work: 'w' } })
  journal.append('room:a', 'rights', { id: 'r', kind: 'other', reason: 'why', state: 'waiting' }, SECOND)
  frame(FIRST, { type: 'run', state: 'working' }); frame(SECOND, { type: 'run', state: 'working' })
  frame(FIRST, { type: 'run', state: 'ended', summary: 'First run.' }); frame(SECOND, { type: 'run', state: 'ended', summary: 'Second run.' })
  journal.append('system', 'previews', { failed: { project, name: 'p', reason: 'r' } })
  journal.append('system', 'accounts', { signIn: { tool: 't', account: 'two', project: null } })
  const notices = (await service.list()).map(({ data }) => data)
  assert.deepEqual(notices.map(({ kind, conversation }) => [kind, conversation]), [
    ['done', one], ['done', two], ['question', one], ['question', two], ['rights', two], ['done', one], ['done', two],
    ['preview-failed', undefined], ['sign-in', undefined],
  ])
  assert.deepEqual(notices.map(data => Object.keys(data).includes('conversation')).slice(-2), [false, false])
  assert.equal(notices[0].summary, 'First done.', 'the title is not part of the text')
  await service.dispose()
})

test('the states of each conversation are read back from the journal after a start', async () => {
  const { context, frame } = twoConversations()
  let service = create(context)
  // An earlier version named no conversation: it had the one in the project folder.
  frame(undefined, { type: 'run', state: 'working' })
  frame(SECOND, { type: 'questions', questions: { count: 1, work: 'w' } })
  frame(SECOND, { type: 'run', state: 'ended', summary: { choice: 'c' } })
  const before = (await service.list()).at(-1).id
  await service.dispose()
  service = create(context)
  frame(FIRST, { type: 'questions', questions: { count: 1, work: 'w' } })
  frame(SECOND, { type: 'questions', questions: { count: 1, work: 'w' } })
  frame(SECOND, { type: 'run', state: 'ended', summary: { choice: 'c' } })
  frame(SECOND, { type: 'run', state: 'ended', summary: 'Nothing worked here.' })
  frame(FIRST, { type: 'run', state: 'ended', summary: 'The earlier run.' })
  assert.deepEqual((await service.list(before)).map(({ data }) => [data.kind, data.conversation.id]), [['question', FIRST], ['done', FIRST]])
  await service.dispose()
})

// Real rooms, lobby and notices over one journal. `editorChat` replaces the engine; without it the real one
// runs `claude` from the fixture, which fails the way the message asks for.
function composed(t, { editorChat, resetsAt } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-notices-')))
  const saved = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'].map(key => [key, process.env[key]])
  for (const [key] of saved) process.env[key] = path.join(base, key)
  const root = path.join(base, 'app'), bin = path.join(base, 'bin')
  for (const dir of [bin, path.join(root, 'spec'), path.join(root, '.claude/skills/gusta')]) mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root)
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n')
  execFileSync('git', ['init', '-q', root])
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const limited = ${claudePrompt}.endsWith('User: limited')
console.log(JSON.stringify(limited ? { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: ${resetsAt} } }
  : { type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 401, result: 'private detail' }))
process.exitCode = 1
`, { mode: 0o755 })
  const project = { id: 'a', name: 'app', root }
  const context = {
    root: base, settings: {}, clock: Date.now, env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
    journal: createJournal({ dir: path.join(base, 'events') }),
    services: { projects: { list: async () => [project], find: async id => id === 'a' ? project : undefined } },
    deps: { projectAccess: async () => null, ...(editorChat && { editorChat }), readSetup: async () => ({ policy: { tools: ['claude'], switchAt: null }, tools: [{ tool: 'claude', available: true, usage: null }] }) },
  }
  context.services.conversations = conversationsModule.create(context)
  const rooms = context.services.rooms = roomsModule.create(context)
  const notices = create(context), lobby = lobbyModule.create(context)
  t.after(async () => {
    rooms.dispose(); lobby.dispose()
    await notices.dispose()
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  const answer = (stream, send) => new Promise((resolve, reject) => {
    const stop = context.journal.subscribe(({ stream: from, kind, data }) => { if (from === stream && kind === 'frame' && data.type === 'answer') { stop(); resolve(data) } })
    send().catch(reject)
  })
  return { context, rooms, notices, lobby, answer }
}

test('an engine answer that reports a rejected sign-in posts a sign-in notice that names the tool', { timeout: 20000 }, async t => {
  const { context, rooms, notices, lobby, answer } = composed(t)
  await answer('room:a', () => rooms.send('a', 'expired'))
  await answer('lobby', () => lobby.receive({ type: 'send', text: 'expired' }))
  const signIns = (await notices.list()).filter(({ data }) => data.kind === 'sign-in')
  // The title comes from the real conversations of the room.
  assert.deepEqual(signIns[0].data.conversation, { id: context.services.conversations.last('room:a'), title: 'expired' })
  const posted = signIns.map(({ data: { project, summary, links } }) => ({ project, summary, links }))
  const summary = 'claude: default — sign in again from the accounts view'
  assert.deepEqual(posted, [
    { project: { id: 'a', name: 'app' }, summary, links: { room: '/rooms/a', accounts: true } },
    { project: null, summary, links: { room: null, accounts: true } },
  ])
  // A sign-in of the lobby names no conversation.
  assert.equal(signIns[1].data.conversation, undefined)
  assert.doesNotMatch(JSON.stringify(context.journal.since(0)), /private detail/)
})

test('a usage limit on every allowed tool shows its reset time in the room', { timeout: 20000 }, async t => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  const resetAt = new Date(resetsAt * 1000).toISOString(), until = `claude ${resetLabel(resetAt)}`
  const turn = composed(t, { resetsAt })
  const { text, failure } = await turn.answer('room:a', () => turn.rooms.send('a', 'limited'))
  assert.equal(text, `claude could not finish. Usage limit until ${until}.`)
  assert.deepEqual(failure, { kind: 'usage-limit', tool: 'claude', account: 'default', resetAt })
  const { conversations: [{ at: lastChat, result }] } = await turn.context.services.conversations.list('room:a')
  assert.deepEqual(await turn.rooms.list(), [{ id: 'a', name: 'app', state: 'idle', status: text, kit: CURRENT_KIT, yammy: null, lastChat, result }])
  assert.deepEqual((await turn.notices.list()).map(({ data }) => [data.kind, data.summary]), [['stopped', text]])
})

test('a run at its limits shows the reset time of its receipt while it waits and after it ends', async t => {
  const resetAt = new Date(Date.now() + 3600000).toISOString(), until = `usage limit until claude ${resetLabel(resetAt)}`
  const limit = { until: resetAt, limits: [{ tool: 'claude', account: 'default', reason: 'usage-limit', resetAt, source: 'reported' }] }
  const receipts = {
    waiting: { running: true, dispatches: [], limitWait: limit },
    stopped: { running: false, dispatches: [], result: { outcome: 'needs-attention', limit } },
  }
  const deps = { record: async () => null, yammy: async () => ({ candidates: [] }), work: async ({ work }) => receipts[work], guard: async () => () => {} }
  let emit
  const { rooms, notices } = composed(t, { editorChat: async options => { emit = options.emit; return { receive: async () => {}, dispose() {} } } })
  await rooms.receive('a', { type: 'runStatus' })
  const { working, ...status } = await runState({ root: '/x', tag: 't', works: ['waiting'] }, deps)
  assert.equal(working, true)
  emit({ type: 'run', state: 'working', status })
  assert.equal((await rooms.list())[0].status, `${until} · saved 0 · held 0`)
  emit({ type: 'run', state: 'ended', summary: await runSummary({ root: '/x', tag: 't', works: ['stopped'] }, deps) })
  assert.equal((await rooms.list())[0].status, `saved 0 · held 0 · ${until}`)
  assert.match((await notices.list())[0].data.summary, new RegExp(until, 'i'))
})

test('a notice of the work of an omakase project says so, and one of another room or kind does not', async () => {
  const { context, journal } = twoConversations()
  let work = { conversation: FIRST }
  context.services.omakase = { works: () => false, now: () => work }
  const service = create(context)
  await service.yammy('a', { run: 'proposal', conversation: FIRST, text: 'Proposed', asks: true, alert: 'proposal' })
  journal.append('room:a', 'rights', { state: 'waiting', reason: 'Install' })
  work = null
  await service.yammy('a', { run: 'after', conversation: SECOND, text: 'Done', asks: true })
  const data = (await service.list()).map(entry => entry.data)
  assert.deepEqual(data.map(({ kind, omakase }) => [kind, omakase ?? false]), [['question', true], ['rights', false], ['question', false]])
  await service.dispose()
})
