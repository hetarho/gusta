import test from 'node:test'
import assert from 'node:assert/strict'
import { create, routes } from '../src/hyper-notices.mjs'

test('journal frames and service events produce notices without spawning', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event); return event.id },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const project = { id: 'a', name: 'A', root: '/project' }
  const service = create({ journal, services: { projects: { find: async () => project }, previews: { list: async () => [{ url: 'https://preview.test' }] } }, deps: { spawn() { throw Error('spawn') }, fs: { readdir: async () => ['old.md', 'new.md'], stat: async p => ({ mtimeMs: p.includes('new.md') ? 2 : 1 }) } } })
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
  assert.deepEqual(notices.map(e => e.data.kind), ['done', 'done', 'question', 'question', 'done', 'done', 'done', 'stopped', 'stopped', 'account-switch', 'sign-in', 'preview-failed'])
  assert.equal(notices[2].data.summary, '2 pending questions in w.')
  assert.equal(notices[4].data.summary, 'Saved: 1 (Option A). Held: 1. Candidate list unavailable.')
  assert.equal(notices[4].data.links.report, 'spec/reports/new.md')
  assert.equal(notices[9].data.project, null)
  assert.ok(!JSON.stringify(notices).includes('private'))
  assert.match(notices[11].data.summary, /port busy/)
  assert.equal(notices[11].data.links.previews, undefined)
  assert.equal((await routes({}, service)[0].handler({ query: new URLSearchParams(`after=${notices[10].id}`) })).length, 1)
  await service.dispose()
  journal.append('room:a', 'frame', { type: 'run', state: 'working' })
  const restarted = create({ journal, services: { projects: { find: async () => project } }, deps: { fs: { readdir: async () => [] }, spawn() { throw Error('spawn') } } })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  const afterRestart = await restarted.list(notices.at(-1).id)
  assert.equal(afterRestart.length, 1)
  assert.equal(afterRestart[0].data.summary, 'Saved: 0. Held: 0.')
  await restarted.dispose()
})


test('restores question snapshots and deduplicates run endings by choice', async () => {
  const events = [], listeners = new Set()
  const journal = {
    append(stream, kind, data) { const event = { id: events.length + 1, at: 'now', stream, kind, data }; events.push(event); for (const fn of listeners) fn(event) },
    since(id, streams) { return events.filter(e => e.id > id && (!streams || streams.includes(e.stream))) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const context = { journal, services: { projects: { find: async () => ({ id: 'a', name: 'A', root: '/project' }) } }, deps: { fs: { readdir: async () => ['report.md'], stat: async () => ({ mtimeMs: 1 }) } } }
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
  assert.equal(notices.at(-1).data.links.report, 'spec/reports/report.md')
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
    '1 pending question in a.', 'Done.', '1 pending question in a.', '2 pending questions in a.', '1 pending question in c.',
  ])
  await service.dispose()
})
