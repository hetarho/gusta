import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { create, exhibitParts, routes } from '../src/web-exhibits.mjs'
import { create as createPreviews } from '../src/publish-previews.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const previewName = (slug, id) => `${slug}-${id}`
const said = { title: 'Cards', approach: 'One card for each room', strengths: ['Reads at a glance'], weaknesses: ['Long lists scroll'], recommended: true }
const waitingTopic = (kind, slug, day, options) => ({ kind, slug, title: `title ${slug}`, day, waiting: true, options, chosen: null, dropped: false })
const pastTopic = (kind, slug, day, chosen, dropped = false) => ({ kind, slug, title: `title ${slug}`, day, waiting: false, options: [], chosen, dropped })
const preview = (kind, name, more) => ({ id: `${kind}-${name}`, project: 'a', kind, name, url: `https://${name}.example`, port: 1, openedAt: '2026-01-05T10:00:00.000Z', lastSeenAt: null, ...more })

// Every reader is injected. Anything else that is called on a service, and any write to the journal, fails the test.
function setup({ topics = [], previews = [], readExhibits: reader, projectAccess = async () => null, readMs, openSaved } = {}) {
  const calls = []
  const closed = (name, own) => new Proxy(own, { get: (target, key) => target[key] ?? (() => { throw new Error(`${name}.${String(key)} was called`) }) })
  const context = {
    env: {}, clock: () => 0,
    journal: closed('journal', {}),
    services: closed('services', {
      projects: closed('projects', { find: async id => id === 'a' ? { id, name: 'app', root: '/srv/a' } : undefined }),
      previews: closed('previews', { standing: async project => { calls.push(['previews', project]); return previews },
        openSaved: openSaved ?? (async (project, slug) => { calls.push(['openSaved', project, slug]) }) }),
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
      past: [], unsaved: [],
    },
    showcase: {
      waiting: [
        { slug: 'cart-b', title: 'cart-b', day: '2026-01-05', options: [{ name: 'cart-b', address: 'https://cart-b.example' }], single: true },
        { slug: 'cart', title: 'title cart', day: '2026-01-03', options: [{ name: 'a', approach: 'Server rendered', address: 'https://cart-a.example' }, { name: 'b' }] },
      ],
      past: [],
    },
  })
  assert.deepEqual(calls.sort(), [['openSaved', 'a', 'home'], ['previews', 'a'], ['readExhibits', '/srv/a']])
})

test('a waiting topic keeps its provisional pick, and not one whose option the view does not show', () => {
  const options = [{ id: 'cards.html', name: 'cards' }, { id: 'idea-2', name: 'idea-2' }]
  const picked = pick => exhibitParts([{ ...waitingTopic('sketch', 'home', null, options), pick }], [], previewName).sketch.waiting[0]
  assert.deepEqual(picked('cards'), { slug: 'home', title: 'title home', day: null, pick: 'cards', options: [{ name: 'cards' }] })
  assert.equal('pick' in picked('idea-2'), false)
})

test('an option that is not served has no address, and planning without a wireframe is no topic', () => {
  const topics = [waitingTopic('sketch', 'home', null, [{ id: 'cards.html', name: 'cards' }, { id: 'idea-2', name: 'idea-2' }]),
    waitingTopic('sketch', 'ideas', null, [{ id: 'idea-1', name: 'idea-1' }])]
  const { sketch, showcase } = exhibitParts(topics, [preview('sketch', 'ideas')], previewName)
  assert.deepEqual(sketch, { waiting: [{ slug: 'home', title: 'title home', day: null, options: [{ name: 'cards' }] }], past: [],
    // Its preview is open and nothing of it is saved.
    unsaved: [{ slug: 'ideas', address: 'https://ideas.example', day: '2026-01-05' }] })
  assert.deepEqual(showcase, { waiting: [], past: [] })
  // The day its preview opened stands in for a day nobody recorded.
  assert.equal(exhibitParts(topics, [preview('sketch', 'home')], previewName).sketch.waiting[0].day, '2026-01-05')
})

test('an open branch preview is a waiting showcase of one option, counted with the comparisons, and never past', () => {
  const topics = [waitingTopic('showcase', 'cart', '2026-01-03', [{ id: 'a', name: 'a' }]), pastTopic('showcase', 'old', '2026-01-01', 'b'), pastTopic('sketch', 'settled', '2026-01-02', 'cards')]
  const open = [preview('branch', 'feat/cart', { conversation: 'c1' }), preview('branch', 'plain', { openedAt: '2026-01-02T10:00:00.000Z' }), preview('variant', 'cart-a'), preview('sketch', 'settled')]
  const { sketch, showcase } = exhibitParts(topics, open, previewName)
  assert.deepEqual(showcase.waiting, [
    { slug: 'feat/cart', title: 'feat/cart', day: '2026-01-05', options: [{ name: 'feat/cart', address: 'https://feat/cart.example' }], single: true, conversation: 'c1' },
    { slug: 'cart', title: 'title cart', day: '2026-01-03', options: [{ name: 'a', address: 'https://cart-a.example' }] },
    { slug: 'plain', title: 'plain', day: '2026-01-02', options: [{ name: 'plain', address: 'https://plain.example' }], single: true },
  ])
  // A settled sketch group waits in neither view, whatever preview of it is still open.
  assert.deepEqual([sketch.waiting.length, showcase.waiting.length], [0, 3])
  // Its preview closed: it leaves the waiting list and is not listed as past.
  const closed = exhibitParts(topics, open.filter(({ name }) => name !== 'feat/cart'), previewName).showcase
  assert.deepEqual([closed.waiting.map(({ slug }) => slug), closed.past.map(({ slug }) => slug)], [['cart', 'plain'], ['old']])
})

test('an open sketch preview without a waiting or past sketch is listed as unsaved, newest first, and is no topic', () => {
  const topics = [waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'a.html', name: 'a' }]), pastTopic('sketch', 'settled', '2026-01-01', 'a'),
    pastTopic('sketch', 'gone', '2026-01-01', null, true), waitingTopic('showcase', 'draft', '2026-01-03', [{ id: 'a', name: 'a' }])]
  const open = [preview('sketch', 'early', { openedAt: '2026-01-03T10:00:00.000Z' }), preview('sketch', 'draft', { conversation: 'c1' }),
    ...['home', 'settled', 'gone'].map(name => preview('sketch', name)), preview('variant', 'draft-a'), preview('branch', 'feat/cart')]
  const { sketch, showcase } = exhibitParts(topics, open, previewName)
  // A showcase of the same name is no record of the sketch.
  assert.deepEqual(sketch.unsaved, [
    { slug: 'draft', address: 'https://draft.example', day: '2026-01-05', conversation: 'c1' },
    { slug: 'early', address: 'https://early.example', day: '2026-01-03' },
  ])
  assert.deepEqual([sketch.waiting.map(({ slug }) => slug), 'unsaved' in showcase], [['home'], false])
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
  assert.deepEqual(await get('a'), { sketch: { waiting: [], past: [], unsaved: [] }, showcase: { waiting: [], past: [] } })
  assert.deepEqual([invoked, calls], [[['./exhibits.mjs', 'readExhibits', '/srv/a']], [['previews', 'a']]])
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

// What `invoke` of src/host-users.mjs does in a process of the project user: a module of src by its name, and JSON both ways.
const invoke = async (module, name, ...args) =>
  JSON.parse(JSON.stringify(await (await import(new URL(module, new URL('../src/', import.meta.url)).href))[name](...JSON.parse(JSON.stringify(args)))))

test('a project is read through the core module, with the same answer for the caller and for the project user', async t => {
  const { root } = await fixture(t, 0)
  const plan = path.join(root, 'spec', 'ideation'), drafts = path.join(root, '.tmp', 'sketch', 'home')
  for (const folder of [path.join(plan, 'home'), path.join(plan, 'menu'), drafts]) await mkdir(folder, { recursive: true })
  await writeFile(path.join(plan, 'home.md'), '# home\n> st:open@260102 | stage:1 | The home screen\n\n## views\n- [ ] Cards → home/cards.html\n')
  // Its planning record kept a wireframe: it is past.
  await writeFile(path.join(plan, 'menu.md'), '# menu\n> st:open@260102 | stage:2 | The menu\n\n## views\n- [o] Cards → menu/cards.html\n')
  for (const page of ['home/cards', 'home/list', 'menu/cards']) await writeFile(path.join(plan, `${page}.html`), '<p>page</p>')
  await git(root, 'add', 'spec'); await git(root, 'commit', '-q', '-m', 'sketches')
  await writeFile(path.join(drafts, 'options.json'), JSON.stringify([{ name: 'cards', ...said }]))

  const invoked = [], projectUser = { invoke: (...args) => { invoked.push(args); return invoke(...args) } }
  for (const users of [null, projectUser]) {
    const service = create({ env: {}, services: { projects: { find: async () => ({ id: 'a', root }) }, previews: { standing: async () => [preview('sketch', 'home')], openSaved: async () => {} } },
      deps: { projectAccess: async () => users } })
    assert.deepEqual(await service.exhibits('a'), {
      sketch: {
        waiting: [{ slug: 'home', title: 'The home screen', day: '2026-01-02', options: [
          { name: 'cards', ...said, address: 'https://home.example/cards.html' }, { name: 'list', address: 'https://home.example/list.html' }] }],
        past: [{ slug: 'menu', title: 'The menu', day: null, chosen: 'cards', dropped: false, showcase: false }],
        unsaved: [],
      },
      showcase: { waiting: [], past: [] },
    })
  }
  assert.deepEqual(invoked, [['./exhibits.mjs', 'readExhibits', root]])
})

// The real registry of previews over an injected machine. Each project has the conversation c1.
async function registry(t, more = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-exhibits-previews-'))
  const world = { ports: new Set([5001, 5002, 5003]), pids: new Set([71, 72]), choices: new Map(), signals: [], events: [], told: [], removals: [] }
  const projects = { find: async id => [{ id: 'aaa', name: 'Shop', root: '/srv/shop' }, { id: 'bbb', name: 'notes', root: '/srv/notes' }].find(project => project.id === id) }
  const conversations = { resolve: async (place, id) => {
    if (id !== 'c1') throw Object.assign(new Error('no such conversation'), { statusCode: 404 })
    return id
  } }
  const previews = await createPreviews({
    env: { XDG_STATE_HOME: dir }, root: '/srv', clock: () => 0,
    settings: { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'web-port': '4600', 'publish-preview-port': '0', 'publish-preview-base': 'preview.example.com' },
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }) },
    services: { projects, conversations, rooms: { tell: async (...told) => { world.told.push(told) } } },
    deps: { projectAccess: async () => null, previews: {
      connects: async port => world.ports.has(port),
      environ: async () => 'PATH=/bin\0',
      kill(pid, signal) {
        if (!world.pids.has(-pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
        if (signal) { world.signals.push([pid, signal]); world.pids.delete(-pid) }
      },
      run: async () => {}, removeTree: async () => {},
      choiceStates: async (root, asked) => asked.map(({ kind, name }) => world.choices.get(`${kind}:${name}`) ?? null),
      removeUnchosen: async (...asked) => { world.removals.push(asked) },
      ...more,
    } },
  })
  t.after(async () => { await previews.dispose(); await rm(dir, { recursive: true, force: true }) })
  return { dir, world, projects, previews }
}

test('a topic names the conversation whose session opened its preview, from the registry to the answer', async t => {
  const { projects, previews } = await registry(t)
  await previews.open({ project: 'aaa', kind: 'branch', name: 'feat/cart', port: 5001, conversation: 'c1' })
  await previews.open({ project: 'aaa', kind: 'sketch', name: 'home', port: 5002, conversation: 'c1' })
  // No conversation of the project has this name: the topic names none.
  await previews.open({ project: 'aaa', kind: 'branch', name: 'plain', port: 5003, conversation: 'zz' })
  const service = create({ env: {}, services: { projects, previews }, deps: {
    projectAccess: async () => null, previewNames: { previewName },
    readExhibits: async () => [waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'cards.html', name: 'cards' }])],
  } })
  const { sketch, showcase } = await service.exhibits('aaa')
  assert.deepEqual(showcase.waiting.map(({ slug, single, conversation }) => [slug, single, conversation]), [['feat/cart', true, 'c1'], ['plain', true, undefined]])
  assert.deepEqual(sketch.waiting.map(({ slug, conversation }) => [slug, conversation]), [['home', 'c1']])
  // The list of previews that the web client reads carries none.
  assert.ok((await previews.list('aaa')).every(view => !('conversation' in view)))
})

test('a read leaves the previews as they are, also one that the next check closes', async t => {
  const { dir, world, projects, previews } = await registry(t)
  await previews.open({ project: 'aaa', kind: 'sketch', name: 'home', port: 5001, stop: { pid: 71 } })
  await previews.open({ project: 'bbb', kind: 'sketch', name: 'other', port: 5002, stop: { pid: 72 } })
  // The room's own preview has a recorded choice and another room's server is gone: a check closes both.
  world.choices.set('sketch:home', { slug: 'home', chosen: ['cards.html'], dropped: false, at: 1000 })
  world.ports.delete(5002)
  const files = async () => Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
    .map(async entry => [entry.name, await readFile(path.join(entry.parentPath, entry.name), 'utf8')]))
  const before = [structuredClone(world.events), await files()]

  const service = create({ env: {}, services: { projects, previews }, deps: {
    projectAccess: async () => null, previewNames: { previewName },
    readExhibits: async () => [waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'cards.html', name: 'cards' }])],
  } })
  const { sketch } = await service.exhibits('aaa')
  assert.match(sketch.waiting[0].options[0].address, /^https:\/\/home--shop\.preview\.example\.com\/cards\.html$/)
  assert.deepEqual([world.events, await files(), world.signals, world.told, world.removals], [...before, [], [], []])
  assert.deepEqual((await previews.standing()).map(({ name }) => name), ['home', 'other'])

  // The same registry under the check that the list of previews runs.
  assert.deepEqual(await previews.list(), [])
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
})

test('only a waiting sketch with a saved wireframe is opened, and each says why it could not be', async () => {
  const topics = [waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'cards.html', name: 'cards' }]),
    waitingTopic('sketch', 'menu', '2026-01-01', [{ id: 'list.html', name: 'list' }]),
    waitingTopic('sketch', 'ideas', null, [{ id: 'idea-1', name: 'idea-1' }]), pastTopic('sketch', 'settled', '2026-01-01', 'cards'),
    waitingTopic('showcase', 'cart', '2026-01-03', [{ id: 'a.html', name: 'a' }])]
  const asked = []
  const { get } = setup({ topics, previews: [preview('sketch', 'home'), preview('sketch', 'menu')], openSaved: async (project, slug) => {
    asked.push(slug)
    if (slug === 'home') throw new Error(`The sketch server did not start.\n${'log tail'}`)
  } })
  const { sketch } = await get('a')
  assert.deepEqual(asked, ['home', 'menu'])
  // The preview that was listed for the failed one has no server: it gives no address. The other topic is as it was.
  assert.deepEqual(sketch.waiting.map(({ slug, unserved, options }) => [slug, unserved, options[0].address]), [
    ['home', 'The sketch server did not start.', undefined], ['menu', undefined, 'https://menu.example/list.html']])
})

test('an open that takes longer than the read goes on, and the topic has neither address nor reason', async () => {
  const topics = [waitingTopic('sketch', 'home', null, [{ id: 'cards.html', name: 'cards' }])]
  const { get } = setup({ topics, previews: [preview('sketch', 'home')], readMs: 20, openSaved: () => new Promise(() => {}) })
  const [topic] = (await get('a')).sketch.waiting
  assert.deepEqual(['unserved' in topic, topic.options], [false, [{ name: 'cards' }]])
})

test('reading a room opens the preview of a saved sketch that has none, and answers its options with addresses', async t => {
  const { projects, previews, world } = await registry(t, { serveSketch: async (root, name) => ({ port: 5001, pid: 71 }) })
  const service = create({ env: {}, services: { projects, previews }, deps: {
    projectAccess: async () => null, previewNames: { previewName },
    readExhibits: async () => [waitingTopic('sketch', 'home', '2026-01-02', [{ id: 'cards.html', name: 'cards' }])],
  } })
  const { sketch } = await service.exhibits('aaa')
  assert.equal(sketch.waiting[0].options[0].address, 'https://home--shop.preview.example.com/cards.html')
  assert.deepEqual([sketch.waiting[0].conversation, sketch.unsaved, world.told], [undefined, [], []])
})
