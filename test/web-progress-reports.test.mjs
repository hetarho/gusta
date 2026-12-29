import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { create, PROGRESS, readReportRows, readReports, routes } from '../src/web-progress.mjs'
import { readReport, REPORT } from '../src/web-rooms.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

// A conversation's id: its folder and branch carry the first eight characters of a UUID, and any other name whole.
const TALK = 'abcdef01-2345-4678-9abc-def012345678'
const reports = root => path.join(root, 'spec', 'reports')
const put = async (root, name, text) => { await mkdir(reports(root), { recursive: true }); await writeFile(path.join(reports(root), name), text) }

function service(root, options = {}) {
  const calls = [], context = {
    env: {}, journal: { subscribe: () => () => {} },
    services: {
      projects: { find: async id => id === 'one' ? { id, root } : undefined },
      conversations: { list: async (place, page) => { calls.push([place, page]); return { conversations: [{ id: TALK }] } } },
    },
    deps: { projectAccess: options.projectAccess ?? (async () => null), ...options.deps },
  }
  const instance = create(context)
  const route = routes(context, instance).find(row => row.path === CONTRACT.routes.roomReports.path)
  return { calls, instance, route, get: (id, before) => route.handler({ params: { id }, query: new URLSearchParams(before ? { before } : {}) }) }
}

test('workspace reports precede project copies, with checked bounded reads and unchanged contents', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-report-')))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'project'), workspace = path.join(temp, 'workspace')
  await put(root, 'same.md', '# Project copy\nold')
  await put(workspace, 'same.md', '# **Workspace** title\n\nFirst [link](https://example.test), `code` and *text*.')
  await put(root, 'plain.md', 'First unheaded line\nsecond')
  await put(root, 'large.md', '# Large\n' + 'a'.repeat(REPORT.maxBytes + 200))
  await put(root, 'ignored.txt', '# Not markdown')
  await mkdir(path.join(reports(root), 'nested.md'))
  await writeFile(path.join(temp, 'outside.md'), '# Outside\nsecret')
  await symlink(path.join(temp, 'outside.md'), path.join(reports(root), 'escape.md'))
  await mkdir(path.join(reports(root), 'sub'))
  await put(root, 'sub/hidden.md', '# Nested')
  const source = await readFile(path.join(reports(workspace), 'same.md'), 'utf8')
  const found = new Map((await readReportRows([workspace, root])).map(row => [row.name, row]))
  assert.deepEqual([...found.keys()].sort(), ['large.md', 'plain.md', 'same.md'])
  assert.deepEqual({ title: found.get('same.md').title, summary: found.get('same.md').summary }, { title: 'Workspace title', summary: 'First link, code and text.' })
  assert.deepEqual({ title: found.get('plain.md').title, summary: found.get('plain.md').summary }, { title: 'plain.md', summary: 'First unheaded line second' })
  assert.equal(found.get('large.md').summary, 'a'.repeat(PROGRESS.summaryChars))
  assert.ok(!Number.isNaN(Date.parse(found.get('same.md').at)))
  assert.equal(await readReport(workspace, 'same.md'), source)
  await assert.rejects(readReport(root, 'large.md'), { statusCode: 413 })
  assert.equal(await readFile(path.join(reports(workspace), 'same.md'), 'utf8'), source)
  const linkedRoot = path.join(temp, 'linked')
  await mkdir(path.join(linkedRoot, 'spec'), { recursive: true })
  await symlink(reports(root), reports(linkedRoot))
  assert.deepEqual(await readReportRows([linkedRoot]), [])
})

test('conversation worktrees are discovered and their reports read before the project', async t => {
  const { root } = await fixture(t, 0)
  const folder = path.join(worktreeHome(await inspectWorkspace({ targetRoot: root })), 'chat-abcdef01')
  await git(root, 'worktree', 'add', '-q', '-b', 'gusta-chat-abcdef01', folder, 'HEAD')
  await put(root, 'same.md', '# Project\nproject')
  await put(folder, 'same.md', '# Workspace\nworkspace')
  await put(folder, 'only.md', '# Only\nworktree')
  const found = await readReports(root, [TALK, 'missing-conversation'])
  assert.deepEqual(new Map(found.map(({ name, title }) => [name, title])), new Map([['only.md', 'Only'], ['same.md', 'Workspace']]))
})

test('a new worktree does not make the reports it checks out newer than later ones of the project', async t => {
  const { root } = await fixture(t, 0)
  const dated = async (folder, name, text, at) => { await put(folder, name, text); await utimes(path.join(reports(folder), name), new Date(at), new Date(at)) }
  await dated(root, 'old.md', '# Old\none', '2026-01-01T00:00:00Z')
  await dated(root, 'older.md', '# Older\none', '2025-01-01T00:00:00Z')
  await dated(root, 'edited.md', '# Edited\none', '2024-01-01T00:00:00Z')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'reports')
  await dated(root, 'new.md', '# New\nnot committed', '2026-02-01T00:00:00Z')
  const folder = path.join(worktreeHome(await inspectWorkspace({ targetRoot: root })), 'chat-abcdef01')
  await git(root, 'worktree', 'add', '-q', '-b', 'gusta-chat-abcdef01', folder, 'HEAD')
  // The same length, so that only the content tells the copies apart.
  await dated(folder, 'edited.md', '# Edited\ntwo', '2026-03-01T00:00:00Z')
  const { reports: rows } = await service(root).get('one')
  assert.deepEqual(rows.map(({ name, summary, at }) => [name, summary, at.slice(0, 10)]), [
    ['edited.md', 'two', '2026-03-01'], ['new.md', 'not committed', '2026-02-01'], ['old.md', 'one', '2026-01-01'], ['older.md', 'one', '2025-01-01'],
  ])
})

test('the route pages newest first with stable ties, and returns an empty page or 404', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-pages-')))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const api = service(temp)
  assert.deepEqual(await api.get('one'), { count: 0, reports: [], next: null })
  await assert.rejects(api.get('other'), { statusCode: 404 })
  for (let i = 0; i < PROGRESS.pageSize + 3; i++) {
    const name = `${String(i).padStart(3, '0')}.md`
    await put(temp, name, `# ${name}\nText`)
    const at = new Date(i < 3 ? 1000 : 2000)
    await utimes(path.join(reports(temp), name), at, at)
  }
  const first = await api.get('one'), second = await api.get('one', first.next)
  assert.equal(first.reports.length, PROGRESS.pageSize)
  assert.ok(first.next)
  assert.equal(second.next, null)
  assert.equal(second.reports.length, 3)
  const all = [...first.reports, ...second.reports]
  assert.equal(new Set(all.map(row => row.name)).size, all.length)
  assert.deepEqual(all.map(row => row.name), [...all].sort((a, b) => (b.at + '~' + b.name).localeCompare(a.at + '~' + a.name)).map(row => row.name))
  assert.deepEqual(api.calls.at(-1), ['room:one', { limit: Infinity }])
})

test('all workspace discovery and report reads use the second user when available', async () => {
  const invoked = [], rows = [{ name: 'a.md', title: 'A', at: '2026-01-01T00:00:00.000Z', summary: 'text' }]
  const api = service('/project', { projectAccess: async () => ({ invoke: async (...args) => { invoked.push(args); return rows } }) })
  assert.deepEqual(await api.get('one'), { count: rows.length, reports: rows, next: null })
  assert.deepEqual(invoked, [['./web-progress.mjs', 'readReports', '/project', [TALK]]])
})
