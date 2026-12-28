import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { choices } from '../src/choices.mjs'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { create, exhibitParts, readExhibits, routes } from '../src/hyper-exhibits.mjs'
import { create as createPreviews } from '../src/hyper-previews.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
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
      previews: closed('previews', { standing: async project => { calls.push(['previews', project]); return previews } }),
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
  assert.deepEqual(calls.sort(), [['previews', 'a'], ['readExhibits', '/srv/a']])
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

// The real registry of previews over an injected machine. Each project has the conversation c1.
async function registry(t) {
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

// Records the choice as the gallery saves it, at `date`.
async function choose(root, id, date, change) {
  const { revision } = (await choices({ targetRoot: root, localOnly: true })).groups.find(group => group.id === id)
  process.env.GIT_COMMITTER_DATE = date
  try { await choices({ targetRoot: root, id, revision, ...change }) } finally { delete process.env.GIT_COMMITTER_DATE }
}

test('a chosen and a dropped comparison carry the day of the choice, the hub\'s day when only the hub has it, and stand newest first', async t => {
  const { root } = await project(t)
  for (const slug of ['menu', 'nav']) {
    await mkdir(path.join(root, 'spec', 'ideation', slug), { recursive: true })
    await writeFile(path.join(root, 'spec', 'ideation', `${slug}.md`), `# ${slug}\n> st:open@260102 | stage:1 | The ${slug}\n\n## views\n- [ ] Cards → ${slug}/cards.html\n`)
    await writeFile(path.join(root, 'spec', 'ideation', slug, 'cards.html'), '<p>cards</p>')
  }
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'more sketches')
  // A showcase on this machine whose hub noted a choice that the gallery never recorded.
  await localShowcase(root, 'cart', { notes: {}, chosen: { variant: 'b', at: '2026-02-03T04:05:06.000Z' } })

  await choose(root, 'sketch:home', '2026-03-05T12:00:00Z', { action: 'select', selected: ['cards.html'] })
  await choose(root, 'sketch:menu', '2026-03-09T12:00:00Z', { action: 'select', selected: ['cards.html'] })
  await choose(root, 'sketch:nav', '2026-03-07T12:00:00Z', { action: 'discard' })
  const topics = await readExhibits(root)
  assert.deepEqual(topics.map(({ kind, slug, day, waiting, chosen, dropped }) => [kind, slug, day, waiting, chosen, dropped]).sort(), [
    ['showcase', 'cart', '2026-02-03', false, 'b', false],
    ['sketch', 'home', '2026-03-05', false, 'cards', false],
    ['sketch', 'menu', '2026-03-09', false, 'cards', false],
    ['sketch', 'nav', '2026-03-07', false, null, true],
  ])
  const { sketch, showcase } = exhibitParts(topics, [], previewName)
  assert.deepEqual([sketch.past.map(({ slug }) => slug), showcase.past.map(({ day }) => day)], [['menu', 'nav', 'home'], ['2026-02-03']])
})

// A showcase on this machine: its record with variants a and b, and what its hub noted when `feedback` is given.
async function localShowcase(root, slug, feedback) {
  const runtime = runtimeRoot(await inspectWorkspace({ targetRoot: root }))
  await mkdir(path.join(runtime, 'ab', slug), { recursive: true })
  const variants = {}
  for (const name of ['a', 'b']) {
    await git(root, 'branch', '-f', `ab/${slug}/${name}`)
    variants[name] = { branch: `ab/${slug}/${name}`, path: path.join(root, '..', `${slug}-${name}`), runs: [] }
  }
  await writeFile(path.join(runtime, 'ab', `${slug}.json`), JSON.stringify({ slug, createdAt: '2026-01-01T00:00:00.000Z', variants }))
  if (feedback) await writeFile(path.join(runtime, 'ab', slug, 'feedback.json'), JSON.stringify(feedback))
  return { record: path.join(runtime, 'ab', `${slug}.json`), feedback: path.join(runtime, 'ab', slug, 'feedback.json') }
}

// A comparison as another machine published it: this clone has only the tracking ref of its record.
function publishedShowcase(root, slug, chosen) {
  const run = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8' }).trim()
  const variants = Object.fromEntries(['a', 'b'].map(name => [name, { branch: `ab/${slug}/${name}`, runs: [] }]))
  const blob = value => run(['hash-object', '-w', '--stdin'], JSON.stringify(value))
  const tree = run(['mktree'], `100644 blob ${blob({ notes: {}, chosen })}\tfeedback.json\n100644 blob ${blob({ slug, createdAt: '2026-01-01T00:00:00.000Z', variants })}\trecord.json\n`)
  run(['update-ref', `refs/remotes/origin/ab/${slug}/record`, run(['commit-tree', tree, '-m', 'record'])])
}

test('a published showcase chosen only in its hub carries the day of that published choice, whatever this machine noted', async t => {
  const { root, temporary } = await project(t)
  await git(root, 'init', '-q', '--bare', path.join(temporary, 'remote.git'))
  await git(root, 'remote', 'add', 'origin', path.join(temporary, 'remote.git'))
  publishedShowcase(root, 'cart', { variant: 'b', at: '2026-02-03T04:05:06.000Z' })
  publishedShowcase(root, 'dock', { variant: 'a', at: '2026-02-09T04:05:06.000Z' })
  const past = async () => (await readExhibits(root)).filter(({ kind }) => kind === 'showcase').map(({ slug, day, waiting, chosen }) => [slug, day, waiting, chosen])
  const expected = [['cart', '2026-02-03', false, 'b'], ['dock', '2026-02-09', false, 'a']]
  // No comparison on this machine.
  assert.deepEqual(await past(), expected)
  // A record here that noted another choice on another day decides neither the choice nor its day.
  await localShowcase(root, 'cart', { notes: {}, chosen: { variant: 'a', at: '2026-05-05T00:00:00.000Z' } })
  const topics = await readExhibits(root)
  assert.deepEqual(await past(), expected)
  assert.deepEqual(exhibitParts(topics, [], previewName).showcase.past.map(({ slug }) => slug), ['dock', 'cart'])
})

test('a comparison whose record or feedback is there and cannot be read fails the read, and never stands as waiting', async t => {
  const { root } = await project(t)
  const reads = () => create({ env: {}, services: { projects: { find: async () => ({ id: 'a', root }) } }, deps: { projectAccess: async () => null } }).exhibits('a')
  const fails = () => assert.rejects(reads(), error => {
    assert.deepEqual([error.statusCode, error.data], [424, { reason: 'failed' }])
    assert.match(error.message, /could not be read: EISDIR/)
    return true
  })
  // No feedback file is no choice yet: the showcase waits.
  const files = await localShowcase(root, 'cart')
  assert.deepEqual((await reads()).showcase.waiting.map(({ slug, day }) => [slug, day]), [['cart', '2026-01-01']])
  // A folder where a file stands is no missing file.
  await mkdir(files.feedback)
  await fails()
  await rm(files.feedback, { recursive: true })
  await rm(files.record)
  await mkdir(files.record)
  await fails()
})

test('a damaged feedback or an unreadable folder of comparisons fails the read, and a chosen showcase never waits again', async t => {
  const { root } = await project(t)
  const reads = () => create({ env: {}, services: { projects: { find: async () => ({ id: 'a', root }) } }, deps: { projectAccess: async () => null } }).exhibits('a')
  const fails = words => assert.rejects(reads(), error => {
    assert.deepEqual([error.statusCode, error.data], [424, { reason: 'failed' }])
    assert.match(error.message, words)
    return true
  })
  const files = await localShowcase(root, 'cart', { notes: {}, chosen: { variant: 'a', at: '2026-02-03T04:05:06.000Z' } })
  const chosen = await reads()
  assert.deepEqual([chosen.showcase.waiting.length, chosen.showcase.past.map(({ slug }) => slug)], [0, ['cart']])
  // The choice can no longer be read: no list at all, rather than the showcase waiting again.
  await writeFile(files.feedback, '{"notes":{},"chosen":{"vari')
  await fails(/could not be read: feedback\.json of the comparison is damaged/)
  // A file where the folder of comparisons stands is no missing folder.
  const folder = path.dirname(files.record)
  await rm(folder, { recursive: true })
  assert.deepEqual((await reads()).showcase.waiting, [])
  await writeFile(folder, '')
  await fails(/could not be read: ENOTDIR/)
})

test('a file that is there and cannot be read fails the read with its reason, and a missing one does not', async t => {
  const { root } = await project(t)
  const reads = () => create({ env: {}, services: { projects: { find: async () => ({ id: 'a', root }) } }, deps: { projectAccess: async () => null } }).exhibits('a')
  // No description file and no previews: the sketch is listed without what was written.
  assert.deepEqual((await reads()).sketch.waiting, [{ slug: 'home', title: 'The home screen', day: '2026-01-02', options: [{ name: 'cards' }, { name: 'list' }] }])
  // A folder where the description file stands is no missing file: reading it fails.
  await mkdir(path.join(root, '.tmp', 'sketch', 'home', 'options.json'), { recursive: true })
  await assert.rejects(reads(), error => {
    assert.deepEqual([error.statusCode, error.data], [424, { reason: 'failed' }])
    assert.match(error.message, /could not be read: EISDIR/)
    return true
  })
})
