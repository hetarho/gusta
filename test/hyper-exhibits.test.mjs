import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { create, exhibitParts, readExhibits, routes } from '../src/hyper-exhibits.mjs'
import { git } from './helpers/vibe-fixture.mjs'

const previewName = (slug, id) => `${slug}-${id}`
const said = { title: 'Cards', approach: 'One card for each room', strengths: ['Reads at a glance'], weaknesses: ['Long lists scroll'], recommended: true }
const waitingTopic = (kind, slug, day, options) => ({ kind, slug, title: `title ${slug}`, day, waiting: true, options, chosen: null, dropped: false })
const pastTopic = (kind, slug, day, chosen, dropped = false) => ({ kind, slug, title: `title ${slug}`, day, waiting: false, options: [], chosen, dropped })
const preview = (kind, name, more) => ({ id: `${kind}-${name}`, project: 'a', kind, name, url: `https://${name}.example`, port: 1, openedAt: '2026-01-05T10:00:00.000Z', lastSeenAt: null, ...more })

// Every reader is injected. Anything else that is called on a service, and any write to the journal, fails the test.
function setup({ topics = [], previews = [], readExhibits: reader, projectAccess = async () => null, readMs } = {}) {
  const calls = []
  const closed = (name, own) => new Proxy(own, { get: (target, key) => target[key] ?? (() => { throw new Error(`${name}.${String(key)} was called`) }) })
  const context = {
    env: {}, clock: () => 0,
    journal: closed('journal', {}),
    services: closed('services', {
      projects: closed('projects', { find: async id => id === 'a' ? { id, name: 'app', root: '/srv/a' } : undefined }),
      previews: closed('previews', { list: async project => { calls.push(['previews', project]); return previews } }),
    }),
    deps: { projectAccess, readExhibits: reader ?? (async root => { calls.push(['readExhibits', root]); return topics }), previewNames: { previewName }, readMs },
  }
  const service = create(context), [route, ...others] = routes(context, service)
  return { calls, route, others, get: id => route.handler({ params: { id } }) }
}

test('the route answers the waiting and the past topics of both views, each option with its address and what was written', async () => {
  const topics = [
    waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'cards.html', name: 'cards', ...said }, { id: 'list.html', name: 'list' }]),
    waitingTopic('showcase', 'cart', '2026-01-03', [{ id: 'a', name: 'a', approach: 'Server rendered' }, { id: 'b', name: 'b' }]),
  ]
  const previews = [preview('sketch', 'home', { conversation: 'c1' }), preview('variant', 'cart-a'), preview('branch', 'cart-b'), preview('variant', 'other-a')]
  const { get, route, others, calls } = setup({ topics, previews })
  assert.deepEqual([route.method, route.path, others], [CONTRACT.routes.roomExhibits.method, '/api/rooms/:id/exhibits', []])
  assert.deepEqual(await get('a'), {
    sketch: {
      waiting: [{ slug: 'home', title: 'title home', day: '2026-01-02', conversation: 'c1', options: [
        { name: 'cards', ...said, address: 'https://home.example/cards.html' }, { name: 'list', address: 'https://home.example/list.html' }] }],
      past: [],
    },
    showcase: {
      waiting: [{ slug: 'cart', title: 'title cart', day: '2026-01-03', options: [{ name: 'a', approach: 'Server rendered', address: 'https://cart-a.example' }, { name: 'b' }] }],
      past: [],
    },
  })
  assert.deepEqual(calls.sort(), [['previews', 'a'], ['readExhibits', '/srv/a']])
})

test('an option that is not served has no address, and an idea without a wireframe never has one', () => {
  const topics = [waitingTopic('sketch', 'home', null, [{ id: 'cards.html', name: 'cards' }]), waitingTopic('sketch', 'ideas', null, [{ id: 'idea-1', name: 'idea-1' }])]
  const { sketch } = exhibitParts(topics, [preview('sketch', 'ideas')], previewName)
  assert.deepEqual(sketch.waiting, [
    // The day its preview opened stands in for a day nobody recorded.
    { slug: 'ideas', title: 'title ideas', day: '2026-01-05', options: [{ name: 'idea-1' }] },
    { slug: 'home', title: 'title home', day: null, options: [{ name: 'cards' }] },
  ])
})

test('waiting topics are newest first, and one with a choice or dropped stands in past with its day, the chosen option and no address', () => {
  const topics = [
    waitingTopic('sketch', 'old', '2026-01-01', [{ id: 'a.html', name: 'a' }]), waitingTopic('sketch', 'new', '2026-01-09', [{ id: 'a.html', name: 'a' }]),
    waitingTopic('sketch', 'mid-b', '2026-01-05', [{ id: 'a.html', name: 'a' }]), waitingTopic('sketch', 'mid-a', '2026-01-05', [{ id: 'a.html', name: 'a' }]),
    pastTopic('sketch', 'shown', '2026-01-04', 'cards'), pastTopic('sketch', 'plain', '2026-01-06', 'list'), pastTopic('sketch', 'gone', '2026-01-02', null, true),
    pastTopic('showcase', 'shown', '2026-01-07', 'b'), pastTopic('showcase', 'left', null, null, true),
  ]
  const previews = ['old', 'new', 'shown', 'plain', 'gone'].map(name => preview('sketch', name)).concat(preview('variant', 'shown-b'))
  const { sketch, showcase } = exhibitParts(topics, previews, previewName)
  assert.deepEqual(sketch.waiting.map(({ slug }) => slug), ['new', 'mid-a', 'mid-b', 'old'])
  assert.deepEqual(sketch.past, [
    // A sketch whose wireframe is chosen says whether a showcase of that slug exists. A dropped one says nothing.
    { slug: 'plain', title: 'title plain', day: '2026-01-06', chosen: 'list', dropped: false, showcase: false },
    { slug: 'shown', title: 'title shown', day: '2026-01-04', chosen: 'cards', dropped: false, showcase: true },
    { slug: 'gone', title: 'title gone', day: '2026-01-02', chosen: null, dropped: true },
  ])
  assert.deepEqual(showcase, { waiting: [], past: [
    { slug: 'shown', title: 'title shown', day: '2026-01-07', chosen: 'b', dropped: false }, { slug: 'left', title: 'title left', day: null, chosen: null, dropped: true }] })
  assert.equal(JSON.stringify([sketch.past, showcase.past]).includes('example'), false)
})

test('the project is read as the second user when there is one', async () => {
  const invoked = []
  const { get, calls } = setup({ projectAccess: async () => ({ invoke: async (...args) => { invoked.push(args); return [] } }) })
  assert.deepEqual(await get('a'), { sketch: { waiting: [], past: [] }, showcase: { waiting: [], past: [] } })
  assert.deepEqual([invoked, calls], [[['./hyper-exhibits.mjs', 'readExhibits', '/srv/a']], [['previews', 'a']]])
})

test('a reader that fails answers an error with the reason and no partial list', async () => {
  const fails = (options, reason, words) => assert.rejects(setup(options).get('a'), error => {
    assert.deepEqual([error.statusCode, error.data, words.test(error.message)], [424, { reason }, true])
    assert.ok(CONTRACT.progressRefusals.includes(reason))
    return true
  })
  await fails({ readExhibits: async () => { throw new Error('fatal: not a git repository\nsecond line') } }, 'failed', /could not be read: fatal: not a git repository$/)
  await fails({ topics: [waitingTopic('sketch', 'home', null, [])], previews: null }, 'failed', /could not be read/)
  await fails({ readExhibits: () => new Promise(() => {}), readMs: 5 }, 'timeout', /took too long/)
  await assert.rejects(setup().get('b'), { statusCode: 404 })
})

// A checkout with one open sketch that has two wireframes on its planning tip.
async function project(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-exhibits-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'project')
  await mkdir(path.join(root, 'spec', 'ideation', 'home'), { recursive: true })
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(root, 'config', key, value)
  await writeFile(path.join(root, 'spec', 'ideation', 'home.md'), '# home\n> st:open@260102 | stage:1 | The home screen\n\n## views\n- [ ] Cards → home/cards.html\n- [ ] List → home/list.html\n')
  for (const name of ['cards', 'list']) await writeFile(path.join(root, 'spec', 'ideation', 'home', `${name}.html`), `<p>${name}</p>`)
  await writeFile(path.join(root, '.gitignore'), '/.tmp/\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'sketch')
  return { root, temporary }
}
const tree = async folder => (await readdir(folder, { recursive: true })).filter(name => !name.startsWith('.git/objects')).sort()

test('the project reader gives an open sketch its day and what its description file says, and writes nothing', async t => {
  const { root, temporary } = await project(t)
  const drafts = path.join(root, '.tmp', 'sketch', 'home')
  await mkdir(drafts, { recursive: true })
  await writeFile(path.join(drafts, 'options.json'), JSON.stringify([{ name: 'cards', ...said }]))
  const [before, head] = [await tree(temporary), await git(root, 'rev-parse', 'HEAD')]
  const expected = { kind: 'sketch', slug: 'home', title: 'The home screen', day: '2026-01-02', waiting: true, chosen: null, dropped: false }
  assert.deepEqual(await readExhibits(root), [{ ...expected, options: [{ id: 'cards.html', name: 'cards', ...said }, { id: 'list.html', name: 'list' }] }])
  // A description that is not the form is no description here: serve and save are where it is refused.
  await writeFile(path.join(drafts, 'options.json'), '[{"name":"cards.html"}]')
  assert.deepEqual(await readExhibits(root), [{ ...expected, options: [{ id: 'cards.html', name: 'cards' }, { id: 'list.html', name: 'list' }] }])
  assert.deepEqual([await tree(temporary), await git(root, 'rev-parse', 'HEAD'), await git(root, 'status', '--porcelain')], [before, head, ''])
})
