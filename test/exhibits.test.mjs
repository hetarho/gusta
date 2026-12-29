import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { choices } from '../src/choices.mjs'
import { readExhibits, waitingExhibits } from '../src/exhibits.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { git } from './helpers/vibe-fixture.mjs'

const said = { title: 'Cards', approach: 'One card for each room', strengths: ['Reads at a glance'], weaknesses: ['Long lists scroll'], recommended: true }

test('the reading imports no module of the screen, the host or the publishing', async () => {
  const text = await readFile(new URL('../src/exhibits.mjs', import.meta.url), 'utf8')
  // Static and dynamic imports and re-exports.
  const modules = [...text.matchAll(/\b(?:from|import)[\s(]*['"]([^'"]+)['"]/g)].map(([, name]) => name)
  for (const name of ['./errors.mjs', './choices.mjs']) assert.ok(modules.includes(name), name)
  assert.deepEqual(modules.filter(name => /^\.\/(?:hyper|web|host|publish)-/.test(name)), [])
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
const home = { kind: 'sketch', slug: 'home', title: 'The home screen', day: '2026-01-02', waiting: true, chosen: null, dropped: false }

// A showcase on this machine: its record with variants a and b, and what its hub noted when `feedback` is given.
async function localShowcase(root, slug, feedback, approach) {
  const runtime = runtimeRoot(await inspectWorkspace({ targetRoot: root }))
  await mkdir(path.join(runtime, 'ab', slug), { recursive: true })
  const variants = {}
  for (const name of ['a', 'b']) {
    await git(root, 'branch', '-f', `ab/${slug}/${name}`)
    variants[name] = { branch: `ab/${slug}/${name}`, path: path.join(root, '..', `${slug}-${name}`), runs: [] }
  }
  if (approach) variants.a.approach = approach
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

// Records the choice as the gallery saves it, at `date`.
async function choose(root, id, date, change) {
  const { revision } = (await choices({ targetRoot: root, localOnly: true })).groups.find(group => group.id === id)
  process.env.GIT_COMMITTER_DATE = date
  try { await choices({ targetRoot: root, id, revision, ...change }) } finally { delete process.env.GIT_COMMITTER_DATE }
}

test('an open sketch has its day and what its description file says, and nothing is written', async t => {
  const { root, temporary } = await project(t)
  const drafts = path.join(root, '.tmp', 'sketch', 'home')
  await mkdir(drafts, { recursive: true })
  await writeFile(path.join(drafts, 'options.json'), JSON.stringify([{ name: 'cards', ...said }]))
  const [before, head] = [await tree(temporary), await git(root, 'rev-parse', 'HEAD')]
  assert.deepEqual(await readExhibits(root), [{ ...home, options: [{ id: 'cards.html', name: 'cards', ...said }, { id: 'list.html', name: 'list' }] }])
  // A description that is not the form is no description here: serve and save are where it is refused.
  await writeFile(path.join(drafts, 'options.json'), '[{"name":"cards.html"}]')
  assert.deepEqual(await readExhibits(root), [{ ...home, options: [{ id: 'cards.html', name: 'cards' }, { id: 'list.html', name: 'list' }] }])
  assert.deepEqual([await tree(temporary), await git(root, 'rev-parse', 'HEAD'), await git(root, 'status', '--porcelain')], [before, head, ''])
})

test('a waiting comparison has the day it was made and one line on the approach of each variant that recorded one', async t => {
  const { root } = await project(t)
  await localShowcase(root, 'cart', null, 'Server rendered')
  const options = [{ id: 'cards.html', name: 'cards' }, { id: 'list.html', name: 'list' }]
  const cart = { kind: 'showcase', slug: 'cart', title: 'cart', day: '2026-01-01', waiting: true, options: [{ id: 'a', name: 'a', approach: 'Server rendered' }, { id: 'b', name: 'b' }], chosen: null, dropped: false }
  assert.deepEqual(await readExhibits(root), [cart, { ...home, options }])

  // The same topics for a list that the caller holds, from any folder of the checkout. A set of another kind and one with
  // a choice are none of them, and a list without a waiting one reads nothing.
  const { groups } = await choices({ targetRoot: root, localOnly: true })
  const candidate = { kind: 'yammy', id: 'yammy:run', title: 'run', options: [{ id: 'c' }], selected: [] }
  const topics = await waitingExhibits(path.join(root, 'spec', 'ideation'), [candidate, ...groups])
  assert.deepEqual([...topics], [['showcase:cart', cart], ['sketch:home', { ...home, options }]])
  assert.deepEqual([...await waitingExhibits(path.join(root, 'nowhere'), [candidate, { ...groups[0], selected: ['a'] }, { ...groups[1], discarded: true }])], [])
})

test('a waiting topic names the planning agent\'s pick beside no choice, and a pick of no present option is left out', async t => {
  const { root } = await project(t)
  await localShowcase(root, 'cart')
  const file = path.join(runtimeRoot(await inspectWorkspace({ targetRoot: root })), 'yammy-run.json')
  const read = async picks => {
    await writeFile(file, JSON.stringify({ schemaVersion: 1, picks }))
    return (await readExhibits(root)).map(({ slug, waiting, chosen, pick }) => [slug, waiting, chosen, pick])
  }
  const unmarked = [['cart', true, null, undefined], ['home', true, null, undefined]]
  // A wireframe is recorded by its file or by its name, and either way the topic has its name.
  for (const option of ['list.html', 'list']) {
    assert.deepEqual(await read([{ kind: 'sketch', slug: 'home', option }, { kind: 'showcase', slug: 'cart', option: 'b' }]),
      [['cart', true, null, 'b'], ['home', true, null, 'list']])
  }
  // No such option, no such topic, and a pick of the other kind.
  assert.deepEqual(await read([{ kind: 'sketch', slug: 'home', option: 'gone.html' }, { kind: 'showcase', slug: 'gone', option: 'a' }, { kind: 'sketch', slug: 'cart', option: 'a' }]), unmarked)
  // A run file that says nothing readable takes no topic away.
  await writeFile(file, '{')
  assert.equal((await readExhibits(root)).length, 2)
})

test('a waiting comparison that only another machine holds has no day, and the remote is not asked for one', async t => {
  const { root, temporary } = await project(t)
  await git(root, 'remote', 'add', 'origin', path.join(temporary, 'gone.git'))
  publishedShowcase(root, 'cart', null)
  const trace = path.join(temporary, 'trace')
  process.env.GIT_TRACE = trace
  let topics
  try { topics = await readExhibits(root) } finally { delete process.env.GIT_TRACE }
  assert.deepEqual(topics.map(({ kind, slug, day, waiting }) => [kind, slug, day, waiting]), [['showcase', 'cart', null, true], ['sketch', 'home', '2026-01-02', true]])
  const asked = await readFile(trace, 'utf8')
  assert.match(asked, /for-each-ref/)
  assert.doesNotMatch(asked, /ls-remote|fetch|gone\.git/)
  // A record here that is no JSON names no day either, and one that cannot be opened fails the read.
  const { record } = await localShowcase(root, 'cart')
  await writeFile(record, '{')
  assert.equal((await readExhibits(root))[0].day, null)
  await rm(record); await mkdir(record)
  await assert.rejects(readExhibits(root), { code: 'EISDIR' })
})

test('a chosen and a dropped comparison carry the day of the choice, or the hub\'s day when only the hub has it', async t => {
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
  const past = { waiting: false, options: [], dropped: false }
  assert.deepEqual(await readExhibits(root), [
    { ...past, kind: 'showcase', slug: 'cart', title: 'cart', day: '2026-02-03', chosen: 'b' },
    { ...past, kind: 'sketch', slug: 'home', title: 'The home screen', day: '2026-03-05', chosen: 'cards' },
    { ...past, kind: 'sketch', slug: 'menu', title: 'The menu', day: '2026-03-09', chosen: 'cards' },
    { ...past, kind: 'sketch', slug: 'nav', title: 'The nav', day: '2026-03-07', chosen: null, dropped: true },
  ])
})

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
  assert.deepEqual(await past(), expected)
})

test('a comparison whose record or feedback is there and cannot be read fails the read, and never stands as waiting', async t => {
  const { root } = await project(t), slugs = async () => (await readExhibits(root)).map(({ slug, waiting }) => [slug, waiting])
  // No feedback file is no choice yet: the showcase waits.
  const files = await localShowcase(root, 'cart')
  assert.deepEqual(await slugs(), [['cart', true], ['home', true]])
  // A folder where a file stands is no missing file.
  await mkdir(files.feedback)
  await assert.rejects(readExhibits(root), { code: 'EISDIR' })
  // The choice was there and can no longer be read: no list at all, rather than the showcase waiting again.
  await rm(files.feedback, { recursive: true })
  await writeFile(files.feedback, JSON.stringify({ notes: {}, chosen: { variant: 'a', at: '2026-02-03T04:05:06.000Z' } }))
  assert.deepEqual(await slugs(), [['cart', false], ['home', true]])
  await writeFile(files.feedback, '{"notes":{},"chosen":{"vari')
  await assert.rejects(readExhibits(root), /^Error: feedback\.json of the comparison is damaged/)
  await rm(files.record); await mkdir(files.record)
  await assert.rejects(readExhibits(root), { code: 'EISDIR' })
  // A file where the folder of comparisons stands is no missing folder.
  const folder = path.dirname(files.record)
  await rm(folder, { recursive: true })
  assert.deepEqual(await slugs(), [['home', true]])
  await writeFile(folder, '')
  await assert.rejects(readExhibits(root), { code: 'ENOTDIR' })
})

test('a description that is there and cannot be read fails the read, and a missing one or a missing document does not', async t => {
  const { root } = await project(t)
  // The catalog reads the planning commit, so a sketch is listed before its document reaches this checkout.
  await rm(path.join(root, 'spec', 'ideation', 'home.md'))
  assert.deepEqual(await readExhibits(root), [{ ...home, day: null, options: [{ id: 'cards.html', name: 'cards' }, { id: 'list.html', name: 'list' }] }])
  // A folder where the description file stands is no missing file.
  await mkdir(path.join(root, '.tmp', 'sketch', 'home', 'options.json'), { recursive: true })
  await assert.rejects(readExhibits(root), { code: 'EISDIR' })
})
