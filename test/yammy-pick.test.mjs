import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { abKeep, abStart, abStop } from '../src/vibe-ab.mjs'
import { choices, settleByRecord } from '../src/choices.mjs'
import { sketchSave } from '../src/vibe-sketch-save.mjs'
import { vibePlanPush } from '../src/vibe-plan.mjs'
import { learnedCLI } from '../src/taste-cli.mjs'
import { vibePrune } from '../src/prune.mjs'
import { changeYammyRun, readYammyRun, vibeYammyRun } from '../src/yammy-run.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const exists = (file) => access(file).then(() => true, () => false)
const ONE = '11111111-1111-4111-8111-111111111111'
const GO_ON = /Go on without it: the owner chooses after the run/
const record = ({ st = 'open@260101', stage = 1, views = '- -', prototype = '- -' } = {}) =>
  `# IDEATION sample\n> st:${st} | stage:${stage} | Compare layouts\n\n## vision\nCompare two layouts\n\n## explored\n- [o] Compare\n\n## shape\n- flow: browse\n\n## views\n${views}\n\n## prototype\n${prototype}\n\n## domains\n- -\n\n## open\n- -\n`

// A project whose run works in the conversation ONE, with a saved sketch `sample` and a comparison `sample` of two variants.
async function project(t) {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'plan=main', 'agents=codex', 'version=off'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), doc = path.join(root, 'spec/ideation/sample.md'), drafts = path.join(root, '.tmp/sketch/sample')
  const yammy = (step, options = {}) => vibeYammyRun({ step: `run-${step}`, targetRoot: root, conversation: ONE, ...options }, { env: {} })
  assert.equal((await yammy('start')).ok, true)
  const held = { targetRoot: root, slug: 'sample', env: { GUSTA_CONVERSATION: ONE } }
  await mkdir(path.dirname(doc), { recursive: true })
  await mkdir(drafts, { recursive: true })
  await writeFile(path.join(root, '.git/info/exclude'), '.tmp/\n')
  await writeFile(doc, record())
  for (const name of ['grid', 'rows']) await writeFile(path.join(drafts, `${name}.html`), `<h1>${name}</h1>`)
  assert.equal((await sketchSave(held)).ok, true)
  const { variants } = await abStart({ ...held, variants: 2 })
  for (const { variant, path: tree } of variants) {
    await writeFile(path.join(tree, 'app.js'), `// ${variant}\n`)
    await git(tree, 'add', '.')
    await git(tree, 'commit', '-qm', variant)
  }
  const picks = async () => (await readYammyRun(runtime)).picks
  const open = async () => (await choices({ targetRoot: root })).groups.map((group) => [group.id, group.options.length])
  // Every variant, worktree, branch and wireframe, and no choice of any kind.
  const untouched = async () => {
    for (const { path: tree, branch } of variants) {
      assert.ok(await exists(tree))
      assert.ok(await git(root, 'rev-parse', '--verify', `refs/heads/${branch ?? `ab/sample/${path.basename(tree)}`}`))
    }
    for (const name of ['grid', 'rows']) assert.ok(await exists(path.join(root, 'spec/ideation/sample', `${name}.html`)))
    assert.deepEqual(await open(), [['showcase:sample', 2], ['sketch:sample', 2]])
    assert.equal(await git(root, 'for-each-ref', 'refs/gusta/choices'), '')
    assert.equal(await exists(path.join(runtime, 'CHOICES.md')), false)
    assert.equal(await exists(path.join(runtime, 'learned.json')), false)
  }
  return { root, runtime, doc, held, yammy, picks, untouched, variants }
}

test('a pick in the conversation of a run is provisional, and every wireframe, variant, worktree and branch stays', async (t) => {
  const { root, runtime, held, picks, untouched } = await project(t)
  const kept = await abKeep({ ...held, variant: 'a' })
  assert.deepEqual([kept.ok, kept.provisional, kept.pick], [true, true, { kind: 'showcase', slug: 'sample', option: 'a' }])
  await abKeep({ ...held, variant: 'b' })
  await assert.rejects(abKeep({ ...held, variant: 'f' }), /변형 f/)
  assert.equal(await git(root, 'branch', '--list', 'sketch/*'), '')
  const { run: { id } } = await readYammyRun(runtime)
  const say = (pick) => changeYammyRun(runtime, 'pick', { id, kind: 'sketch', slug: 'sample', ...pick })
  assert.equal((await say({ option: 'grid.html' })).ok, true)
  assert.deepEqual(await picks(), [{ kind: 'showcase', slug: 'sample', option: 'b' }, { kind: 'sketch', slug: 'sample', option: 'grid.html' }])
  await assert.rejects(say({ kind: 'yammy' }))
  // An empty option removes the pick.
  assert.equal((await say({ option: '' })).pick, null)
  assert.deepEqual(await picks(), [{ kind: 'showcase', slug: 'sample', option: 'b' }])
  await untouched()
})

test('without a server run-next records the pick of a message once it is answered, when its option is in a topic of the run', async (t) => {
  const { root, runtime, picks, untouched } = await project(t)
  const { run: { id } } = await readYammyRun(runtime), file = path.join(runtime, 'answer.txt')
  await writeFile(file, 'Done.')
  let count = 0
  const next = async (pick, options = {}) => {
    const receipt = await vibeYammyRun({ step: 'run-next', targetRoot: root, id, ...options }, { env: {}, isolate: async () => [], flags: async () => [],
      catalog: async (policy) => buildCatalog({ codex: { installed: true, loggedIn: true, models: [{ model: 'one', efforts: ['high'] }] } }, policy.tools),
      inspect: async () => ({ providers: [{ provider: 'codex', compatible: true }] }), taste: async () => ({ vision: [], project: [], global: [] }),
      execute: async () => ({ action: 'say', text: `message ${++count}`, pick, reason: 'next' }) })
    assert.equal(receipt.action, 'say', JSON.stringify(receipt))
  }
  await next({ kind: 'sketch', slug: 'sample', option: 'Grid' })
  // Not answered yet: the coordinator may not have read it.
  assert.deepEqual(await picks(), [])
  await next({ kind: 'showcase', slug: 'sample', option: 'b' }, { file })
  assert.deepEqual(await picks(), [{ kind: 'sketch', slug: 'sample', option: 'grid' }])
  await next({ kind: 'showcase', slug: 'sample', option: 'f' }, { file })
  const both = [{ kind: 'sketch', slug: 'sample', option: 'grid' }, { kind: 'showcase', slug: 'sample', option: 'b' }]
  assert.deepEqual(await picks(), both)
  // An option that is not there, then a topic of the owner's own.
  await next({ kind: 'sketch', slug: 'sample', option: 'rows' }, { file })
  assert.deepEqual(await picks(), both)
  await changeYammyRun(runtime, 'release', { slug: 'sample' })
  await next(null, { file })
  assert.deepEqual(await picks(), both)
  await untouched()
})

test('a held conversation records no choice, no drop, no taste and no default, also after its run ended, and reads stay', async (t) => {
  const { root, runtime, held, yammy, untouched } = await project(t)
  const { groups } = await choices({ targetRoot: root, env: held.env })
  const refused = async (env) => {
    for (const { id, revision, options } of groups) for (const action of ['select', 'clear', 'dismiss', 'discard']) {
      await assert.rejects(choices({ targetRoot: root, action, id, revision, selected: [options[0].id], env }), GO_ON)
    }
    await assert.rejects(abStop({ ...held, env, remove: true }), GO_ON)
    for (const args of [['note', '--line', 'x'], ['default', 'add', '--line', 'x'], ['default', 'confirm', 'x'], ['default', 'refuse', 'x'], ['default', 'remove', 'x']]) {
      await assert.rejects(learnedCLI([...args, '--target', root], { env, print() {} }), GO_ON)
    }
  }
  await refused(held.env)
  await refused({ GUSTA_WEB_CONVERSATION: ONE })
  // The commands themselves, by their environment.
  const command = (...args) => execute(process.execPath, [cli, ...args, '--target', root], { cwd: root, env: { ...process.env, ...held.env } })
  for (const args of [['record', 'design', '--choice', 'Two columns'], ['learn', 'design/density', '--from', 'x', '--principle', 'p', '--reason', 'r'], ['ask', 'design/density', '--from', 'x'],
    ['confirm', 'design/density', '--from', 'x', '--yes'], ['forget', 'design/density'], ['note', '--line', 'x']]) {
    await assert.rejects(command('taste', ...args), (error) => GO_ON.test(error.stderr))
  }
  await assert.rejects(command('choices', 'discard', groups[0].id, '--revision', groups[0].revision), (error) => GO_ON.test(error.stderr))
  await command('taste', 'show')
  await command('choices', 'list')
  assert.equal(await learnedCLI(['default', 'list', '--target', root], { env: held.env, print() {} }), undefined)
  await yammy('stop', { reason: 'owner' })
  await refused(held.env)
  await untouched()
  // A run file that cannot be read refuses there, and says nothing to the owner's own terminal.
  await writeFile(path.join(runtime, 'yammy-run.json'), '{')
  await assert.rejects(choices({ targetRoot: root, action: 'discard', id: groups[0].id, revision: groups[0].revision, env: held.env }), /손상/)
  await assert.rejects(sketchSave(held), /손상/)
  assert.equal((await choices({ targetRoot: root, action: 'discard', id: groups[0].id, revision: groups[0].revision, env: {} })).group.discarded, true)
})

test('a held planning record is saved with every draft and nothing in it settles the topic, at the server start and in prune alike', async (t) => {
  const { root, doc, held, yammy, untouched } = await project(t)
  const head = await git(root, 'rev-parse', 'HEAD')
  for (const settled of [{ stage: 2 }, { stage: 3 }, { stage: 7 }, { st: 'ready@260101' }, { views: '- [o] grid: cards → sample/grid.html' }, { views: '- [x] rows: a table' },
    { prototype: '- [o] a: calm' }, { prototype: '- [x] ab/sample/a and ab/sample/b' }]) {
    await writeFile(doc, record(settled))
    await assert.rejects(sketchSave(held), /its planning record settles nothing/)
  }
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  await writeFile(doc, record({ views: '- grid and rows are drawn' }))
  const saved = await sketchSave(held)
  assert.deepEqual([saved.ok, saved.changed, saved.settled], [true, true, null])
  assert.deepEqual(await settleByRecord({ targetRoot: root }), [])
  await vibePrune({ targetRoot: root, comparisons: true })
  await vibePrune({ targetRoot: root })
  await untouched()
  // A record that got there in another way is stored as no choice from the held conversation either.
  await writeFile(doc, record({ stage: 3, prototype: '- [o] a: calm' }).replace('260101', '991231'))
  await git(root, 'commit', '-qam', 'by hand')
  assert.deepEqual(await settleByRecord({ targetRoot: root, env: held.env }), [])
  assert.deepEqual(await settleByRecord({ targetRoot: root }), [])
  await yammy('take')
  assert.deepEqual((await settleByRecord({ targetRoot: root })).map(({ slug, selected }) => [slug, selected]), [['sample', ['a']]])
})

test('a settled record committed on the planning branch itself settles nothing until the owner took over', async (t) => {
  const { root, runtime, doc, held, yammy, untouched, variants } = await project(t)
  const commit = async (fields) => {
    await writeFile(doc, record(fields).replace('260101', '991231'))
    await git(root, 'commit', '-qam', 'by hand')
    return git(root, 'rev-parse', 'HEAD')
  }
  const clean = async () => {
    assert.deepEqual(await settleByRecord({ targetRoot: root }), [])
    await vibePrune({ targetRoot: root, comparisons: true })
    await untouched()
  }
  const commits = []
  for (const fields of [{ stage: 3 }, { st: 'ready@260101' }, { stage: 2, views: '- [o] grid: cards → sample/grid.html' }, { stage: 3, prototype: '- [o] a: calm' }, { prototype: '- [x] ab/sample/a and ab/sample/b' }]) {
    commits.push(await commit(fields))
    // Before any push. The test below looks after a refused one.
    await clean()
    await assert.rejects(vibePlanPush({ targetRoot: root, env: held.env }), /its planning record settles nothing/)
  }
  await vibePrune({ targetRoot: root })
  // The end of the run is no word of the owner either.
  await yammy('stop', { reason: 'owner' })
  await clean()
  commits.push(await commit({ views: '- grid and rows are drawn' }))
  assert.equal((await vibePlanPush({ targetRoot: root, commit: commits, env: held.env })).reason, 'up-to-date')
  await commit({ stage: 3, prototype: '- [o] a: calm' })
  await clean()
  // A run file that cannot be read holds every topic.
  const file = path.join(runtime, 'yammy-run.json'), text = await readFile(file, 'utf8')
  await writeFile(file, '{')
  await clean()
  await writeFile(file, text)
  await yammy('take')
  await vibePrune({ targetRoot: root, comparisons: true })
  assert.deepEqual(await Promise.all(variants.map(({ path: tree }) => exists(tree))), [true, false])
})

test('a refused push alone holds the topic of its record, and the record the owner saves elsewhere settles it', async (t) => {
  const { root, runtime, doc, held, untouched, variants } = await project(t)
  // As if the comparison and the sketch were the owner's, from before the run.
  const file = path.join(runtime, 'yammy-run.json')
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), topics: undefined }))
  await writeFile(doc, record({ stage: 3, prototype: '- [o] a: calm' }).replace('260101', '991231'))
  await git(root, 'commit', '-qam', 'by hand')
  await assert.rejects(vibePlanPush({ targetRoot: root, env: held.env }), /its planning record settles nothing/)
  await vibePrune({ targetRoot: root, comparisons: true })
  await untouched()
  const saved = await sketchSave({ ...held, env: {} })
  assert.deepEqual(saved.showcase.selected, ['a'])
  assert.equal(await exists(variants[1].path), false)
})

test('a settled record committed by hand in a held conversation does not reach the planning branch, so nothing is settled or removed', async (t) => {
  const { root, held, yammy, untouched, variants } = await project(t)
  const talk = path.join(path.dirname(root), `${path.basename(root)}-talk`), file = path.join(talk, 'spec/ideation/sample.md')
  await git(root, 'worktree', 'add', '-q', '-b', 'talk', talk)
  t.after(() => rm(talk, { recursive: true, force: true }))
  const push = (options = {}) => vibePlanPush({ targetRoot: talk, env: held.env, ...options })
  const commit = async (fields) => {
    await writeFile(file, record(fields).replace('260101', '991231'))
    await git(talk, 'commit', '-qam', 'by hand')
    return git(talk, 'rev-parse', 'HEAD')
  }
  const before = await git(root, 'rev-parse', 'main'), commits = []
  for (const fields of [{ stage: 3 }, { st: 'ready@260101' }, { views: '- [o] grid: cards → sample/grid.html' }, { prototype: '- [o] a: calm' }]) {
    commits.push(await commit(fields))
    await assert.rejects(push({ commit: commits }), /its planning record settles nothing/)
  }
  // The archive of a record is one too.
  await mkdir(path.join(talk, 'spec/ideation/done'), { recursive: true })
  await git(talk, 'mv', 'spec/ideation/sample.md', 'spec/ideation/done/sample.md')
  await git(talk, 'commit', '-qm', 'archive')
  await assert.rejects(push({ commit: [...commits, 'HEAD'] }), /its planning record settles nothing/)
  await git(talk, 'reset', '-q', '--hard', 'HEAD~1')
  assert.equal(await git(root, 'rev-parse', 'main'), before)
  // The correction goes up with the commits it corrects.
  commits.push(await commit({ views: '- grid and rows are drawn' }))
  assert.equal((await push({ commit: commits })).ok, true)
  assert.notEqual(await git(root, 'rev-parse', 'main'), before)
  assert.deepEqual(await settleByRecord({ targetRoot: root }), [])
  await vibePrune({ targetRoot: root, comparisons: true })
  await untouched()
  // The owner took over: the same record goes up and settles the topic.
  await yammy('take')
  await commit({ stage: 3, prototype: '- [o] a: calm' })
  assert.equal((await push()).ok, true)
  await vibePrune({ targetRoot: root, comparisons: true })
  assert.equal(await exists(variants[1].path), false)
})

test('after the owner took over the same commands work, and the choice settles the topic and takes the pick away', async (t) => {
  const { root, runtime, doc, held, yammy, picks, variants } = await project(t)
  await abKeep({ ...held, variant: 'a' })
  await changeYammyRun(runtime, 'pick', { conversation: ONE, kind: 'sketch', slug: 'sample', option: 'grid.html' })
  await yammy('take')
  assert.equal((await picks()).length, 2)
  assert.equal((await changeYammyRun(runtime, 'pick', { conversation: ONE, kind: 'sketch', slug: 'sample', option: 'rows.html' })).reason, 'not-held')

  await learnedCLI(['note', '--line', 'Short answers', '--target', root], { env: held.env, print() {} })
  await writeFile(doc, record({ stage: 2, views: '- [o] rows: a table → sample/rows.html' }))
  assert.deepEqual((await sketchSave(held)).settled.selected, ['rows.html'])
  assert.deepEqual(await picks(), [{ kind: 'showcase', slug: 'sample', option: 'a' }])
  const kept = await abKeep({ ...held, variant: 'b' })
  assert.deepEqual([kept.kept, kept.branch], ['b', 'sketch/sample'])
  for (const { path: tree } of variants) assert.equal(await exists(tree), false)
  assert.deepEqual(await picks(), [])
  assert.match(await readFile(path.join(runtime, 'CHOICES.md'), 'utf8'), /showcase · sample/)
})

test('a choice made in the gallery takes the pick away, and a cleared one leaves it', async (t) => {
  const { root, held, picks } = await project(t)
  await abKeep({ ...held, variant: 'a' })
  const act = async (action, selected) => {
    const { groups: [{ id, revision }] } = await choices({ targetRoot: root })
    return choices({ targetRoot: root, action, id, revision, selected, env: {} })
  }
  await act('clear')
  assert.equal((await picks()).length, 1)
  await act('select', ['b'])
  assert.deepEqual(await picks(), [])
})
