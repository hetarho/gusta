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
  assert.deepEqual(notices.map(e => e.data.kind), ['done', 'done', 'question', 'done', 'done', 'done', 'stopped', 'stopped', 'account-switch', 'sign-in', 'preview-failed'])
  assert.equal(notices[2].data.summary, '2 pending questions in w.')
  assert.equal(notices[3].data.summary, 'Saved: 1 (Option A). Held: 1. Candidate list unavailable.')
  assert.equal(notices[3].data.links.report, 'spec/reports/new.md')
  assert.equal(notices[8].data.project, null)
  assert.ok(!JSON.stringify(notices).includes('private'))
  assert.match(notices[10].data.summary, /port busy/)
  assert.equal(notices[10].data.links.previews, undefined)
  assert.equal((await routes({}, service)[0].handler({ query: new URLSearchParams(`after=${notices[9].id}`) })).length, 1)
  await service.dispose()
  journal.append('room:a', 'frame', { type: 'run', state: 'working' })
  const restarted = create({ journal, services: { projects: { find: async () => project } }, deps: { fs: { readdir: async () => [] }, spawn() { throw Error('spawn') } } })
  journal.append('room:a', 'frame', { type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  const afterRestart = await restarted.list(notices.at(-1).id)
  assert.equal(afterRestart.length, 1)
  assert.equal(afterRestart[0].data.summary, 'Saved: 0. Held: 0.')
  await restarted.dispose()
})
