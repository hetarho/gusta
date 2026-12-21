import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import test from 'node:test'
import { createMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu } from '../src/tui.mjs'
import { languageFile, readUiLanguage, setUiLanguage } from '../src/ui-language.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

async function project(t) {
  const { root, temporary } = await fixture(t, 1)
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
  })
  return { targetRoot: root, file: path.join(temporary, 'recent.json') }
}

const screen = (ui, columns = 80, rows = 24) => stripVTControlCharacters(renderMenu(ui, { columns, rows }))
const press = (ui, name) => handleKey(ui, undefined, { name })
async function choose(ui, label) {
  const index = ui.page.items.findIndex(item => label.test(item.label))
  assert.ok(index >= 0, 'No ' + label + ' in ' + ui.page.title)
  ui.page.index = index
  await press(ui, 'return')
}
const group = {
  id: 'yammy:trial', title: 'trial', kind: 'yammy', revision: 'old', selected: [], shared: true,
  options: [
    { id: 'first', title: 'Use cache', summary: 'Lower latency', detail: 'Reviewer approved', files: ['sample.js'] },
    { id: 'second', title: 'Group requests', summary: 'Fewer requests' },
  ],
}

test('English is the default even for Korean project content and language changes persist outside the project', async t => {
  const opts = await project(t)
  const original = await readFile(path.join(opts.targetRoot, 'spec/STATE.md'), 'utf8')
  const ui = await createMenu(opts)
  assert.equal(ui.language, 'en')
  assert.match(screen(ui), /Choose coordinator/)
  assert.doesNotMatch(screen(ui), /[가-힣]/)
  ui.page.filter('/language')
  await press(ui, 'return')
  await choose(ui, /한국어/)
  assert.equal(ui.language, 'ko')
  assert.match(screen(ui), /조정자 선택/)
  assert.equal(await readUiLanguage(), 'ko')
  assert.equal((await readFile(languageFile(), 'utf8')).trim(), 'ko')
  const reopened = await createMenu(opts)
  assert.match(screen(reopened), /작업 보드/)
  await choose(reopened, /언어/)
  await choose(reopened, /English/)
  assert.equal(await readUiLanguage(), 'en')
  await assert.rejects(setUiLanguage('en\nko'), /English/)
  assert.equal(await readFile(path.join(opts.targetRoot, 'spec/STATE.md'), 'utf8'), original)
  assert.equal(await git(opts.targetRoot, 'status', '--porcelain'), '')
  await Promise.all([ui.choices.refresh(), reopened.choices.refresh()])
})

test('startup uses the local snapshot while syncing, preserves typing and cancels reads on a project switch', async t => {
  const opts = await project(t)
  let resolveRemote, signal
  const choiceRequest = async options => options.localOnly ? { groups: [group] } : new Promise(resolve => {
    resolveRemote = resolve
    signal = options.signal
  })
  const other = path.join(path.dirname(opts.targetRoot), 'other')
  await mkdir(other)
  const ui = await createMenu({ ...opts, choiceRequest })
  const loading = ui.choices.refresh()
  assert.match(screen(ui), /1 Yammy/)
  assert.match(screen(ui, 44, 16), /1 pending/)
  handleKey(ui, 'my draft', {})
  assert.equal(ui.page.text, 'my draft')
  await handleKey(ui, undefined, { ctrl: true, name: 'o' })
  handleKey(ui, 'other', {})
  await press(ui, 'return')
  assert.equal(ui.root, other)
  assert.equal(signal.aborted, true)
  handleKey(ui, 'new draft', {})
  resolveRemote({ groups: [group] })
  await loading
  assert.doesNotMatch(screen(ui), /1 Yammy/)
  assert.equal(ui.page.text, 'new draft')
})

test('reviewed Yammy choices require explicit confirmation, bind the viewed revision and never start a coordinator', async t => {
  let current = structuredClone(group)
  const mutations = []
  const choiceRequest = async options => {
    if (options.action !== 'list') {
      mutations.push(options)
      if (options.action === 'select') current = { ...current, selected: options.selected, revision: 'selected' }
      if (options.action === 'prepare') current = { ...current, prepared: 'review-branch' }
      if (options.action === 'clear') current = { ...current, selected: [], revision: 'cleared', prepared: null }
      if (options.action === 'dismiss') return { groups: [] }
    }
    return { groups: [current] }
  }
  const ui = await createMenu({ ...await project(t), choiceRequest })
  await ui.choices.refresh()
  assert.equal(ui.tool, 'off')
  await choose(ui, /^Choices/)
  await choose(ui, /^Yammy/)
  await press(ui, 'return')
  assert.match(screen(ui), /Reviewer approved[\s\S]*sample\.js/)
  await press(ui, 'escape')
  await press(ui, 'space')
  await press(ui, 'down')
  await press(ui, 'space')
  assert.match(screen(ui), /Selected 2\/2/)
  await press(ui, 's')
  assert.match(screen(ui), /Shared with the project remote/)
  await press(ui, 'return')
  assert.deepEqual(mutations, [])
  await choose(ui, /Save selection/)
  await choose(ui, /Why this choice/)
  await handleKey(ui, 'Less waiting', {})
  await press(ui, 'return')
  await choose(ui, /Confirm/)
  assert.equal(mutations[0].why, 'Less waiting')
  assert.equal(mutations[0].id, group.id)
  assert.equal(mutations[0].revision, 'old')
  assert.deepEqual(mutations[0].selected, ['first', 'second'])
  await choose(ui, /^Yammy/)
  await choose(ui, /Prepare for review/)
  await choose(ui, /Confirm/)
  assert.equal(mutations[1].revision, 'selected')
  await choose(ui, /^Yammy/)
  assert.match(screen(ui), /Verification workspace/)
  await choose(ui, /Clear selection/)
  await choose(ui, /Confirm/)
  await choose(ui, /^Yammy/)
  await choose(ui, /Archive/)
  await choose(ui, /Confirm/)
  assert.match(screen(ui), /No choices/)
  assert.deepEqual(mutations.map(m => m.action), ['select', 'prepare', 'clear', 'dismiss'])
  assert.equal(ui.launch, undefined)
})

test('Showcase allows one alternative and a changed revision never silently replaces a comparison', async t => {
  const base = { ...group, kind: 'showcase', id: 'showcase:trial' }
  let finish
  const choiceRequest = async options => {
    if (options.localOnly) return { groups: [base] }
    if (options.action === 'list') return new Promise(resolve => { finish = resolve })
    assert.deepEqual(options.selected, ['second'])
    assert.equal(options.revision, 'old')
    throw new Error('Out of date')
  }
  const ui = await createMenu({ ...await project(t), choiceRequest })
  const loading = ui.choices.refresh()
  await choose(ui, /^Choices/)
  await choose(ui, /^Showcase/)
  await press(ui, 'space')
  await press(ui, 'down')
  await press(ui, 'space')
  finish({ groups: [{ ...base, revision: 'new', options: base.options.slice(0, 1) }] })
  await loading
  assert.match(screen(ui), /Selected 1\/2/)
  assert.match(screen(ui), /\[✓\]\s+Group requests/)
  await choose(ui, /Save selection/)
  await assert.rejects(choose(ui, /Confirm/), /Out of date/)
  await press(ui, 'escape')
  await press(ui, 'escape')
  await choose(ui, /^Showcase/)
  assert.match(screen(ui), /Selected 0\/1/)
})

test('a real committed sketch is discoverable and saved across terminal sessions before choosing any chat tool', async t => {
  const opts = await project(t)
  const root = opts.targetRoot
  const drafts = path.join(root, 'spec/ideation')
  await mkdir(path.join(drafts, 'plans'), { recursive: true })
  await writeFile(path.join(drafts, 'plans.md'), '# Plans\n> st:open@261101 | stage:1 | Layout ideas\n\n## views\n- [?] Columns → plans/columns.html\n')
  await writeFile(path.join(drafts, 'plans', 'columns.html'), '<h1>Sample</h1>\n')
  await git(root, 'add', 'spec/ideation')
  await git(root, 'commit', '-qm', 'Save draft')
  const ui = await createMenu(opts)
  await ui.choices.refresh()
  assert.match(screen(ui), /1 Sketch/)
  await choose(ui, /^Choices/)
  await choose(ui, /^Sketch/)
  assert.match(screen(ui), /Columns/)
  await press(ui, 'space')
  await choose(ui, /Save selection/)
  await choose(ui, /Confirm/)
  assert.match(screen(ui), /saved on this machine/)
  const fresh = await createMenu(opts)
  await fresh.choices.refresh()
  await choose(fresh, /^Choices/)
  await choose(fresh, /^Sketch/)
  assert.match(screen(fresh), /\[✓\]\s+Columns/)
  assert.equal(await git(root, 'status', '--porcelain'), '')
})
