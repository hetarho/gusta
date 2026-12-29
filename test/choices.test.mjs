import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fixture, execute, git, configure } from './helpers/vibe-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { yymmdd } from '../src/spec-format.mjs'
import { choices, recordedChoice, settleByRecord, sketchAsset, unreadableChoice } from '../src/choices.mjs'
import { gitInput } from '../src/workspace.mjs'
import { taste } from '../src/taste.mjs'
import { vibeYammy } from '../src/vibe-yammy.mjs'
import { abPublish, abStart, abStop } from '../src/vibe-ab.mjs'
import { readProposals } from '../src/web-progress.mjs'
import { vibeIntegration } from '../src/integration-run.mjs'
import { finishChoices } from '../src/choice-finish.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const act = (targetRoot, action = 'list', group, selected) => choices({ targetRoot, action, id: group?.id, revision: group?.revision, selected })

test('finishing a choice refuses the integration branch before deleting anything', async t => {
  const { root, temporary } = await fixture(t, 0)
  const file = path.join(temporary, 'review.json')
  await writeFile(file, JSON.stringify({ land: 'main', selected: ['one'] }))
  const ctx = { root, t: english => english, branches: { land: 'main', integration: 'shared-work', coord: 'ledger' }, settings: { values: { 'prune-branches': true } } }
  await assert.rejects(finishChoices(ctx, { data: { selected: ['one'], options: [{ id: 'one', branch: 'shared-work' }] }, tip: 'tip' }, file), /Keep these copies/)
  assert.ok(await readFile(file))
})

async function setup(t, shared = true) {
  const { temporary, root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'plan=main', 'agents=codex', 'version=off', 'session-push=' + shared] })
  const dir = path.join(root, 'spec/ideation/sample')
  await mkdir(dir, { recursive: true })
  await writeFile(dir + '.md', '# IDEATION sample\n> st:open@260101 | stage:1 | Compare layouts\n## vision\nCompare two layouts\n## explored\n- [o] Compare\n## shape\n- flow: browse\n## views\n## domains\n## open\n')
  for (const file of ['index', 'grid', 'rows']) await writeFile(path.join(dir, file + '.html'), '<h1>' + file + '</h1>')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'drafts')
  const origin = path.join(temporary, 'origin.git')
  const other = path.join(temporary, 'other')
  if (shared) {
    await execute('git', ['init', '-q', '--bare', '-b', 'main', origin])
    await git(root, 'remote', 'add', 'origin', origin)
    await git(root, 'push', '-q', 'origin', 'main')
    await execute('git', ['clone', '-q', origin, other])
    await configure(other, temporary)
  }
  const run = (step, options) => vibeYammy({ targetRoot: root, tag: 'pick1', step, ...options })
  async function save(item, name) {
    await writeFile(path.join(item.targetRoot, name), 'done')
    await git(item.targetRoot, 'add', '.')
    await git(item.targetRoot, 'commit', '-qm', 'one change')
    const head = await git(item.targetRoot, 'rev-parse', 'HEAD')
    const file = path.join(temporary, name + '.json')
    await writeFile(file, JSON.stringify({ head, title: name, evidence: 'less waiting', checks: 'verified', author: 'one',
      reviewer: 'two', passed: true, verdict: 'approved', level: 'performance' }))
    return (await run('save', { file })).saved
  }
  return { root, other, temporary, origin, run, save, dir }
}

test('two clones see the same saved sketches, reject stale selections and archive without deleting files', async t => {
  const { root, other, dir, origin } = await setup(t)
  const initial = await act(root)
  assert.deepEqual(initial.warnings, [])
  const group = initial.groups[0]
  assert.equal(group.shared, true)
  assert.deepEqual(group.options.map(o => o.id), ['grid.html', 'rows.html'])
  assert.equal(await sketchAsset(root, group.id, group.revision, '../base'), null)
  assert.equal(await sketchAsset(root, group.id, group.revision, 'grid.html'), '<h1>grid</h1>')
  assert.deepEqual((await act(other)).groups[0], group)
  await assert.rejects(act(root, 'select', group, ['unknown']), /valid options/)
  await assert.rejects(act(root, 'select', group, ['rows.html', 'rows.html']), /valid options/)
  const pick = why => choices({ targetRoot: other, action: 'select', id: group.id, revision: group.revision, selected: ['rows.html'], why })
  await assert.rejects(pick('not|one field'), /short reason/)
  const saved = (await pick('Less scrolling')).groups[0]
  const recent = (await taste({ targetRoot: other })).recent
  assert.equal(recent.length, 1)
  assert.equal(recent[0].why, 'Less scrolling')
  assert.equal(await git(other, 'status', '--porcelain'), '')
  assert.deepEqual((await taste({ targetRoot: root })).recent, [])
  assert.deepEqual(saved.selected, ['rows.html'])
  await assert.rejects(act(root, 'clear', group), /out of date/)
  assert.deepEqual((await act(root)).groups[0], saved)
  const decision = await git(origin, 'show', 'refs/gusta/choices/sketch/sample:selection.json')
  assert.doesNotMatch(decision, /Less scrolling/)
  assert.ok(!decision.includes(root) && !decision.includes(other) && !decision.includes('Compare layouts'))
  await writeFile(path.join(dir, 'rows.html'), '<b>updated</b>')
  await git(root, 'commit', '-qam', 'changed draft')
  await git(root, 'push', 'origin', 'main')
  await assert.rejects(act(other, 'select', saved, ['rows.html']), /out of date/)
  const updated = (await act(other)).groups[0]
  assert.deepEqual(updated.selected, [])
  assert.equal(await sketchAsset(other, updated.id, updated.revision, 'rows.html'), '<b>updated</b>')
  assert.deepEqual((await act(other, 'dismiss', updated)).groups, [])
  assert.deepEqual((await act(root)).groups, [])
  const archived = (await choices({ targetRoot: root, archived: true })).groups[0]
  assert.ok(archived.archived)
  const [restored] = (await act(root, 'clear', archived)).groups
  // Discarding records that no option was chosen. Every clone sees the set closed.
  await assert.rejects(act(root, 'discard', archived), /out of date/)
  const ended = await act(root, 'discard', restored)
  assert.deepEqual([ended.groups, ended.group.discarded, ended.group.archived, ended.group.selected], [[], true, true, []])
  assert.deepEqual((await act(other)).groups, [])
  assert.deepEqual((await choices({ targetRoot: other, archived: true })).groups[0], ended.group)
  assert.equal((await act(other, 'clear', ended.group)).group.discarded, undefined)
  assert.equal(await readFile(path.join(other, 'spec/ideation/sample/rows.html'), 'utf8'), '<h1>rows</h1>')
  assert.equal(await git(other, 'status', '--porcelain'), '')
})

test('Showcase loads comparison metadata on a second machine without executing setup or creating a worktree', async t => {
  const { root, other } = await setup(t)
  const result = await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  assert.ok(result.published.pushed, JSON.stringify(result.published))
  const before = await git(other, 'worktree', 'list')
  const group = (await act(other)).groups.find(g => g.kind === 'showcase')
  assert.deepEqual(group.options.map(o => o.id), ['a', 'b'])
  await assert.rejects(act(other, 'select', group, ['a', 'b']), /valid options/)
  await act(other, 'select', group, ['b'])
  assert.deepEqual((await act(root)).groups.find(g => g.id === group.id).selected, ['b'])
  assert.equal(await git(other, 'worktree', 'list'), before)
  // Prototypes run on one device. Where they run, the set leads to their hub; the shared revision is the same.
  const file = path.join(root, '.git/gusta/v1/ab/compare.json'), stopped = await readFile(file, 'utf8')
  const live = JSON.parse(stopped)
  live.hub = { pid: process.pid, port: 4100, url: 'http://localhost:4100' }
  live.variants.a.server = { pid: process.pid }
  await writeFile(file, JSON.stringify(live))
  const shown = (await act(root)).groups.find(g => g.id === group.id), elsewhere = (await act(other)).groups.find(g => g.id === group.id)
  assert.deepEqual([shown.hub, elsewhere.hub, shown.revision], ['http://localhost:4100', undefined, elsewhere.revision])
  assert.deepEqual(await choices({ targetRoot: root, action: 'preview', id: group.id }), { url: 'http://localhost:4100', forward: [live.variants.a.port] })
  const listed = (await execute(process.execPath, [cli, 'choices', 'list', '--target', root])).stdout
  assert.ok(listed.includes('View prototypes  http://localhost:4100'), listed)
  await writeFile(file, stopped)
  assert.equal((await act(root)).groups.find(g => g.id === group.id).hub, undefined)
  await abStop({ targetRoot: root, slug: 'compare', remove: true })
  assert.ok(!(await act(other)).groups.some(g => g.kind === 'showcase'))
})

test('Yammy choices survive provider and device changes, prepare only reviewed commits, and require landing before cleanup', async t => {
  const { root, other, origin, run, save } = await setup(t)
  const first = await run('open')
  assert.equal((await act(other)).groups.some(g => g.kind === 'yammy'), false)
  const saved = await save(first, 'first.txt')
  const second = await save(await run('next'), 'second.txt')
  await run('close')
  const initial = (await act(other)).groups.find(g => g.kind === 'yammy')
  assert.deepEqual(initial.options.map(o => o.id), [saved, second])
  assert.deepEqual(initial.options[1].files, ['second.txt'])
  const selected = (await act(other, 'select', initial, [second])).groups.find(g => g.kind === 'yammy')
  assert.deepEqual((await act(root)).groups.find(g => g.id === initial.id).selected, [second])
  const { prepared } = await act(other, 'prepare', selected)
  assert.equal((await act(other, 'prepare', selected)).prepared.branch, prepared.branch)
  assert.equal(await git(prepared.targetRoot, 'diff', '--name-only', prepared.base), 'second.txt')
  assert.equal(await git(other, 'rev-parse', 'HEAD'), prepared.base)
  await assert.rejects(act(other, 'finish', selected), /passed integration/)
  const result = await vibeIntegration({ step: 'finish', targetRoot: prepared.targetRoot, tag: prepared.tag, noPush: true, verify: ['node --version'] })
  assert.ok(result.verified, JSON.stringify(result))
  await assert.rejects(act(other, 'finish', selected), /destination/)
  await git(other, 'push', 'origin', 'main')
  const done = await act(other, 'finish', selected)
  assert.deepEqual(done.groups.find(g => g.id === initial.id).options.map(o => o.id), [saved])
  assert.equal(await git(origin, 'rev-parse', 'yammy/pick1/1'), saved)
  await assert.rejects(git(origin, 'rev-parse', 'yammy/pick1/2'))
  assert.equal(await git(other, 'status', '--porcelain'), '')
})

test('a read without the remote knows what was published and chosen here after the last sync, and changes no ref', async t => {
  const { root, other, origin, run, save } = await setup(t)
  const open = async cwd => {
    const refs = () => git(cwd, 'for-each-ref')
    const before = await refs(), ids = (await readProposals(cwd)).map(({ id }) => id)
    assert.equal(await refs(), before)
    return ids
  }
  await act(root)
  assert.deepEqual(await open(root), ['sketch:sample'])
  const saved = await save(await run('open'), 'first.txt')
  assert.ok((await abStart({ targetRoot: root, slug: 'compare', variants: 2 })).published.pushed)
  const all = ['showcase:compare', 'sketch:sample', 'yammy:pick1']
  assert.deepEqual(await open(root), all)
  // A clone that never listed the choices knows them from an ordinary fetch.
  await git(other, 'fetch', '-q', 'origin')
  assert.deepEqual(await open(other), all)
  const group = (await act(root)).groups.find(({ kind }) => kind === 'yammy')
  await act(root, 'select', group, [saved])
  assert.deepEqual(await open(root), ['showcase:compare', 'sketch:sample'])
  // Another device removed the candidate. The ordinary tracking ref outlives the sync that dropped it.
  await git(origin, 'update-ref', '-d', 'refs/heads/yammy/pick1/1')
  await act(other)
  assert.equal(await git(other, 'rev-parse', 'refs/remotes/origin/yammy/pick1/1'), saved)
  assert.deepEqual(await open(other), ['showcase:compare', 'sketch:sample'])
})

test('CLI selections, local-only sessions and persistent language do not require a provider or a remote', async t => {
  const { root, temporary } = await setup(t, false)
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(temporary, 'config') }
  const command = async (...args) => (await execute(process.execPath, [cli, ...args], { cwd: root, env })).stdout.trim()
  assert.equal(await command('language'), 'en')
  assert.match(await command('--help'), /Compare sketches/)
  assert.equal(await command('language', 'ko'), 'ko')
  assert.match(await command('--help'), /후보 비교/)
  await assert.rejects(command('language', 'invalid'))
  const [group] = JSON.parse(await command('choices', 'list', '--json')).groups
  assert.equal(group.shared, false)
  const receipt = await command('choices', 'select', group.id, '--revision', group.revision, '--option', 'grid.html', '--json')
  assert.deepEqual(JSON.parse(receipt).groups[0].selected, ['grid.html'])
  assert.match(JSON.parse(receipt).notice, /이 기기/)
  const { group: chosen } = JSON.parse(receipt)
  const ended = JSON.parse(await command('choices', 'discard', chosen.id, '--revision', chosen.revision, '--json'))
  assert.deepEqual([ended.groups, ended.group.discarded, ended.group.selected], [[], true, []])
  assert.match(await command('choices', 'list', '--archived'), /sketch:sample .* · 버림/)
  await assert.rejects(command('choices', 'select', group.id, '--option', 'rows.html'))
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('the list says what each waiting sketch and showcase says, beside every line and field it always gave', async t => {
  const { root, temporary, run, save } = await setup(t, false)
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(temporary, 'config') }
  const command = (...args) => execute(process.execPath, [cli, 'choices', ...args], { cwd: path.join(root, 'spec'), env })
  const list = async (...args) => JSON.parse((await command('list', '--json', ...args)).stdout)
  const commit = await save(await run('open'), 'first.txt')
  await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  const file = path.join(root, '.git/gusta/v1/ab/compare.json'), record = JSON.parse(await readFile(file, 'utf8'))
  record.createdAt = '2026-01-03T00:00:00.000Z'
  record.variants.a.approach = 'Server rendered'
  await writeFile(file, JSON.stringify(record))
  const drafts = path.join(root, '.tmp/sketch/sample'), options = path.join(drafts, 'options.json')
  await mkdir(drafts, { recursive: true })
  const grid = { title: 'Card grid', approach: 'One card for each room', strengths: ['Reads at a glance', 'Red \u001b[31mtext'], weaknesses: ['Long lists\nscroll'], recommended: true }
  await writeFile(options, JSON.stringify([{ name: 'grid', ...grid }]))

  // Without what the list adds, it is what `choices` gives.
  const today = (await act(root)).groups, listed = await list()
  const without = ({ day, ...group }) => ({ ...group, options: group.options.map(({ description, ...option }) => option) })
  assert.deepEqual({ ...listed, groups: listed.groups.map(without) }, { schemaVersion: 1, ok: true, groups: today, warnings: [] })
  assert.deepEqual(listed.groups.map(({ id, day, options }) => [id, day, options.map(({ description }) => description)]), [
    ['showcase:compare', '2026-01-03', [{ approach: 'Server rendered' }, undefined]],
    ['sketch:sample', '2026-01-01', [grid, undefined]],
    ['yammy:pick1', undefined, [undefined]],
  ])
  const [showcase, sketch, yammy] = listed.groups
  // A line that starts with + is new. Every other one is printed as before, in its place.
  const lines = [
    '', 'showcase:compare  ·  compare  ·  Local', '--revision ' + showcase.revision, '+  Made 2026-01-03',
    '  [ ] Server rendered  ·  a', '      Server rendered', '      ab/compare/a', '  [ ] B  ·  b', '      ab/compare/b',
    '  Prototypes are not running on this device. Ask your coordinator to start them.',
    '', 'sketch:sample  ·  Compare layouts  ·  Local', '--revision ' + sketch.revision, '+  Made 2026-01-01',
    '  [ ] grid  ·  grid.html', '      sample/grid.html', '+      Recommended', '+      Card grid', '+      One card for each room',
    '+      Strengths', '+      - Reads at a glance', '+      - Red text', '+      Weaknesses', '+      - Long lists scroll',
    '  [ ] rows  ·  rows.html', '      sample/rows.html',
    '', 'yammy:pick1  ·  pick1  ·  Local', '--revision ' + yammy.revision,
    '  [ ] first.txt  ·  ' + commit, '      less waiting', `      verified · performance · two · yammy/pick1/1 · ${commit.slice(0, 10)}`, '      first.txt',
    '', 'Compare in your browser with  gusta choices serve', '',
  ]
  assert.deepEqual((await command('list')).stdout.split('\n'), lines.map(line => line.replace(/^\+/, '')))

  // The planning agent's pick is one more line under its option, which stays unchecked, and a field of its group.
  const runFile = path.join(root, '.git/gusta/v1/yammy-run.json')
  await writeFile(runFile, JSON.stringify({ schemaVersion: 1, picks: [{ kind: 'sketch', slug: 'sample', option: 'rows.html' }] }))
  const marked = lines.map(line => line.replace(/^\+/, ''))
  marked.splice(marked.indexOf('      sample/rows.html') + 1, 0, '      Provisional pick of the planning agent')
  assert.deepEqual((await command('list')).stdout.split('\n'), marked)
  assert.deepEqual((await list()).groups, listed.groups.map(group => group.id === 'sketch:sample' ? { ...group, pick: 'rows' } : group))
  await rm(runFile)

  // A description that cannot be read takes no line of the list away.
  await rm(options); await mkdir(options)
  const { groups, warnings } = await list()
  assert.deepEqual([groups, warnings.length], [today, 1])
  assert.match(warnings[0], /^Could not read what the options say\. EISDIR/)
  await rm(options, { recursive: true })

  // `select` takes what the list gives and answers as before. A set with a choice waits no more and is listed as before.
  const receipt = JSON.parse((await command('select', sketch.id, '--revision', sketch.revision, '--option', sketch.options[0].id, '--json')).stdout)
  assert.deepEqual(receipt.groups, (await act(root)).groups)
  await command('discard', showcase.id, '--revision', showcase.revision)
  const settled = await choices({ targetRoot: root, archived: true })
  assert.deepEqual((await list('--archived')).groups, settled.groups)
  assert.deepEqual(settled.groups.map(({ selected, discarded }) => [selected, discarded]), [[[], true], [['grid.html'], undefined], [[], undefined]])
})

test('a project with nothing waiting prints what it always printed', async t => {
  const { root } = await fixture(t, 0)
  const command = async (...args) => (await execute(process.execPath, [cli, 'choices', 'list', '--target', root, ...args])).stdout
  assert.deepEqual([await command(), await command('--json')], ['No choices pending.\n', '{"schemaVersion":1,"ok":true,"groups":[],"warnings":[]}\n'])
})

test('a reviewed run opens one private gallery, restricts HTTP actions and retires its workspace after verified integration', async t => {
  const { root, run, save } = await setup(t, false)
  const command = async (cwd, ...args) => JSON.parse((await execute(process.execPath, [cli, ...args, '--json'], { cwd })).stdout)
  const candidate = await run('open')
  const commit = await save(candidate, 'small.txt')
  const closed = await command(root, 'vibe', 'yammy', 'close', '--tag', 'pick1')
  t.after(() => choices({ targetRoot: root, action: 'stop' }).catch(() => {}))
  const { url } = closed.gallery
  const { origin } = new URL(url)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/)
  assert.equal((await command(root, 'choices', 'serve')).url, url)
  assert.equal((await fetch(origin)).status, 404)
  assert.equal((await fetch(url + 'package.json')).status, 404)
  const { groups } = await (await fetch(url + 'choices')).json()
  const [sketch, yammy] = groups
  const asset = url + 'view/sample/' + sketch.revision + '/grid.html'
  const page = await fetch(asset)
  assert.match(page.headers.get('content-security-policy'), /sandbox; default-src 'none'/)
  assert.equal(await page.text(), '<h1>grid</h1>')
  const post = (action, group, source = origin) => fetch(url + 'choices', {
    method: 'POST', headers: { origin: source, 'x-gusta': 'choices', 'content-type': 'application/json' },
    body: JSON.stringify({ action, id: group.id, revision: group.revision, selected: [commit] }),
  })
  assert.equal((await post('select', yammy, 'https://example.org')).status, 403)
  assert.equal((await post('prepare', yammy)).status, 400)
  assert.equal((await post('dismiss', sketch)).status, 200)
  assert.equal((await fetch(asset)).status, 404)
  const [selected] = (await (await post('select', yammy)).json()).groups
  assert.equal((await post('select', yammy)).status, 409)
  const { prepared } = await act(root, 'prepare', selected)
  const result = await command(prepared.targetRoot, 'vibe', 'integration', 'finish', '--tag', prepared.tag, '--verify', 'node --version')
  assert.ok(result.choices?.cleaned, JSON.stringify(result.choices ?? result))
  assert.deepEqual((await act(root)).groups, [])
  await assert.rejects(readFile(path.join(candidate.targetRoot, 'small.txt')))
  await assert.rejects(fetch(url))
})

test('planning without a wireframe is no sketch, and the planning record settles a sketch or a showcase with no stored choice', async t => {
  const { root } = await setup(t, false)
  const doc = (slug, quote, parts = {}) => writeFile(path.join(root, 'spec/ideation', slug + '.md'), `# IDEATION ${slug}\n> ${quote}\n## vision\nv\n## explored\n- [?] an idea\n- [?] another idea\n## shape\n- flow: browse\n## views\n${parts.views ?? '- -'}\n## prototype\n${parts.prototype ?? '- -'}\n## domains\n## open\n`)
  const commit = async () => { await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'plan') }
  const lists = async () => [(await act(root)).groups, (await choices({ targetRoot: root, archived: true })).groups]
  const today = yymmdd()
  await doc('ideas', `st:open@${today} | stage:1 | Only ideas`)
  await doc('sample', `st:open@${today} | stage:2 | Compare layouts`, { views: '- [o] rows: Rows → sample/rows.html\n- [x] grid: Grid ← too dense' })
  await commit()
  await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  await abStart({ targetRoot: root, slug: 'later', variants: 2 })
  let [open, all] = await lists()
  assert.deepEqual(open.map(g => g.id), ['showcase:compare', 'showcase:later'])
  const sketch = all.find(g => g.id === 'sketch:sample')
  assert.deepEqual([sketch.selected, sketch.archived, sketch.settledBy, sketch.options.map(o => o.title)], [['rows.html'], true, 'record', ['rows: Rows']])
  assert.ok(!all.some(g => g.id === 'sketch:ideas'))
  await assert.rejects(git(root, 'rev-parse', '--verify', '--quiet', 'refs/gusta/choices/sketch/sample'))

  // A kept variant in the active record, and an archived record of a day before the comparison was made.
  await doc('compare', `st:open@${today} | stage:2 | Compare`, { prototype: '- [o] b: second → sketch/compare' })
  await mkdir(path.join(root, 'spec/ideation/done'), { recursive: true })
  await doc('done/later', 'st:converted@200101 | stage:3 | Later')
  await commit()
  ;[open, all] = await lists()
  assert.deepEqual(open.map(g => g.id), ['showcase:later'])
  const settled = all.find(g => g.id === 'showcase:compare')
  assert.deepEqual([settled.selected, settled.archived, settled.settledBy], [['b'], true, 'record'])
  assert.deepEqual(await readProposals(root), [{ kind: 'showcase', id: 'showcase:later', title: 'later' }])

  // Converted on the day the comparison was made: decided, and with no variant kept every option was dropped.
  await doc('done/later', `st:converted@${today} | Later`)
  await commit()
  ;[open, all] = await lists()
  assert.deepEqual(open, [])
  const dropped = all.find(g => g.id === 'showcase:later')
  assert.deepEqual([dropped.selected, dropped.archived, dropped.discarded], [[], true, true])

  // A stored choice wins over the record.
  await act(root, 'clear', settled)
  const reopened = (await act(root)).groups.find(g => g.id === 'showcase:compare')
  assert.deepEqual([reopened.selected, reopened.settledBy], [[], undefined])
  const stored = (await act(root, 'select', reopened, ['a'])).group
  assert.deepEqual([stored.selected, stored.archived, stored.settledBy], [['a'], undefined, undefined])
})

// A commit that holds `text` as a choice.
async function holding(root, text) {
  const blob = String(await gitInput(root, ['hash-object', '-w', '--stdin'], text)).trim()
  return git(root, 'commit-tree', String(await gitInput(root, ['mktree'], `100644 blob ${blob}\tselection.json\n`)).trim(), '-m', 'x')
}

test('a choice that is there and cannot be read is told apart from an absent one, and no drop is recorded over it', async t => {
  const { root, other, origin } = await setup(t)
  const started = await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  const own = 'refs/gusta/choices/showcase/compare', shared = /^refs\/gusta\/choice-cache\/\w+\/choices\/showcase\/compare$/
  // A list reads the remote first. What it then says of the choice: the refs that cannot be read, and the choice.
  const read = async () => { await act(root); return [await unreadableChoice({ targetRoot: root, kind: 'showcase', slug: 'compare' }), (await recordedChoice(root, 'showcase', 'compare'))?.selected] }
  const drop = () => abStop({ targetRoot: root, slug: 'compare', remove: true })
  assert.deepEqual(await read(), [[], undefined])

  // Another device shared one that is cut off, then one of a version this one does not know.
  for (const text of ['{"schemaVersion":1,', '{"schemaVersion":2,"id":"showcase:compare","source":"s","selected":["b"]}']) {
    const commit = await holding(other, text)
    await git(other, 'push', '-qf', 'origin', commit + ':' + own)
    const [refs, selected] = await read()
    assert.deepEqual([refs.length, selected], [1, undefined]); assert.match(refs[0], shared)
    await assert.rejects(drop(), error => error.message.includes(refs[0]))
    assert.equal(await git(origin, 'rev-parse', own), commit)
  }
  // The one this machine holds, as a ref that does not open: both are named.
  const file = path.join(root, '.git', own)
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'not a commit\n')
  const [both] = await read()
  assert.deepEqual([both.length, both[1]], [2, own]); assert.match(both[0], shared)
  await assert.rejects(drop(), error => both.every(ref => error.message.includes(ref)))
  assert.equal(await readFile(file, 'utf8'), 'not a commit\n')
  assert.deepEqual((await git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/ab/')).split('\n'), ['ab/compare/a', 'ab/compare/b', 'ab/compare/record'])
  for (const variant of started.variants) assert.ok(await readFile(path.join(variant.path, 'spec/STATE.md')))

  // A choice that reads stands in nobody's way.
  await rm(file)
  await act(other, 'select', (await act(other)).groups.find(g => g.kind === 'showcase'), ['b'])
  assert.deepEqual(await read(), [[], ['b']])
  assert.equal((await drop()).removed, true)
})

test('a shared choice that cannot be read stands in the way of a drop, whatever the project shares by now', async t => {
  const { root, other } = await setup(t)
  const started = await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  const own = 'refs/gusta/choices/showcase/compare', read = () => unreadableChoice({ targetRoot: root, kind: 'showcase', slug: 'compare' })
  const drop = () => abStop({ targetRoot: root, slug: 'compare', remove: true })
  await git(other, 'push', '-q', 'origin', await holding(other, '{"schemaVersion":1,') + ':' + own)
  await act(root)
  const [copy] = await read(), file = path.join(root, '.git', copy)
  const refused = async () => {
    assert.deepEqual(await read(), [copy])
    await assert.rejects(drop(), error => error.message.includes(copy))
    assert.equal(await git(root, 'for-each-ref', own), '')
    for (const variant of started.variants) assert.ok(await readFile(path.join(variant.path, 'spec/STATE.md')))
  }
  // Nothing refreshes the copy any more: the project stops sharing, then the remote it came from goes.
  await vibeSettings({ targetRoot: root, set: ['session-push=false'] })
  assert.deepEqual((await act(root)).groups.map(group => [group.id, group.shared]), [['showcase:compare', false], ['sketch:sample', false]])
  await refused()
  await git(root, 'remote', 'remove', 'origin')
  await refused()
  // Git keeps it as a packed ref, and lists it no more once it does not open.
  await git(root, 'pack-refs', '--all', '--prune')
  await assert.rejects(readFile(file)); await refused()
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'not a commit\n')
  assert.equal(await git(root, 'for-each-ref', copy), '')
  await refused()

  // Without it the drop goes on, and is recorded on this machine.
  await rm(file); await git(root, 'update-ref', '-d', copy)
  assert.deepEqual([await read(), (await drop()).removed], [[], true])
  assert.deepEqual([(await recordedChoice(root, 'showcase', 'compare')).discarded, (await git(root, 'for-each-ref', '--format=%(refname)', own))], [true, own])
})

test('a record of another name settles a comparison it names by branch, and waits where the lines do not say enough', async t => {
  const { root } = await setup(t, false)
  await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  const ideation = path.join(root, 'spec/ideation')
  const commit = async (env = {}) => {
    await git(root, 'add', '-A', 'spec/ideation')
    await execute('git', ['-C', root, 'commit', '-qm', 'plan', '--allow-empty'], { env: { ...process.env, ...env } })
  }
  const write = async (name, lines, st = 'st:open@' + yymmdd()) => {
    await mkdir(path.dirname(path.join(ideation, name)), { recursive: true })
    await writeFile(path.join(ideation, name + '.md'), `# IDEATION ${path.basename(name)}\n> ${st} | stage:2 | Plan\n## vision\nv\n## prototype\n${lines.join('\n')}\n## domains\n## open\n`)
  }
  // Records go in a commit of their own, so that Git takes none of the next case for a renamed one.
  const clear = async () => {
    for (const name of ['other', 'second', 'compare', 'done']) await rm(path.join(ideation, name === 'done' ? name : name + '.md'), { recursive: true, force: true })
    await commit()
  }
  const read = async () => {
    const group = (await choices({ targetRoot: root, archived: true })).groups.find(g => g.id === 'showcase:compare')
    return group.settledBy === 'record' ? { selected: group.selected, discarded: group.discarded === true } : 'waits'
  }
  const x = v => `- [x] ${v}: layout ${v} (ab/compare/${v}) ← too slow`
  const o = v => `- [o] ${v}: layout ${v} (ab/compare/${v}) → sketch/compare`
  const dropped = { selected: [], discarded: true }, chose = id => ({ selected: [id], discarded: false })
  const past = { GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' }
  const cases = [
    ['every variant rejected', { other: [x('a'), x('b')] }, dropped],
    ['every variant rejected in an archived record', { 'done/other': [x('a'), x('b')] }, dropped],
    ['one variant kept', { other: [o('b')] }, chose('b')],
    ['one kept after the word branch', { other: ['- [o] B: second on branch ab/compare/b → sketch/compare'] }, chose('b')],
    ['a kept line over the rejected ones of another record', { other: [x('a'), x('b')], second: [o('b')] }, chose('b')],
    ['the record of the same name, rejecting both at stage 2', { compare: [x('a'), x('b')] }, dropped],
    ['the record of the same name before another one', { compare: [o('a')], other: [o('b')] }, chose('a')],
    ['only some variants rejected', { other: [x('a'), '- [x] b: layout b ← too slow'] }, 'waits'],
    ['a branch only in the reason', { other: [x('a'), '- [x] b: layout b ← worse than ab/compare/b'] }, 'waits'],
    ['a longer name', { other: ['- [o] a: (ab/compare-two/a) → x', '- [o] b: (xab/compare/b) → x', '- [o] c: (ab/compare/b-2) → x', '- [o] d: (origin/ab/compare/a) → x'] }, 'waits'],
    ['two records that each reject a part', { other: [x('a')], second: [x('b')] }, 'waits'],
    ['lines that are neither kept nor rejected', { other: ['- [?] a: (ab/compare/a)', '- [?] b: (ab/compare/b)'] }, 'waits'],
    ['lines written before the comparison', { other: [x('a'), x('b')], second: [o('a')] }, 'waits', past],
  ]
  for (const [title, records, expected, env] of cases) {
    await clear()
    for (const [name, lines] of Object.entries(records)) await write(name, lines)
    await commit(env)
    assert.deepEqual(await read(), expected, title)
  }
  // Moved to the archive now, with a new status line, the old lines keep their age. Written again, they count.
  await mkdir(path.join(ideation, 'done'), { recursive: true })
  await rm(path.join(ideation, 'other.md')); await rm(path.join(ideation, 'second.md'))
  await write('done/other', [x('a'), x('b')], 'st:converted@' + yymmdd())
  await commit()
  assert.equal(await read(), 'waits', 'an old line in a record archived now')
  await write('done/other', [x('a') + ' still', x('b') + ' still'], 'st:converted@' + yymmdd())
  await commit()
  assert.deepEqual(await read(), dropped)
})

test('records that keep different variants of one comparison store no choice', async t => {
  const { root } = await setup(t, false)
  await abStart({ targetRoot: root, slug: 'compare', variants: 2 })
  await mkdir(path.join(root, 'spec/ideation'), { recursive: true })
  for (const [name, variant] of [['other', 'a'], ['second', 'b']]) {
    await writeFile(path.join(root, 'spec/ideation', name + '.md'), `# IDEATION ${name}\n> st:open@${yymmdd()} | stage:2 | Plan\n## prototype\n- [o] ${variant}: layout (ab/compare/${variant}) → sketch/compare\n`)
  }
  await git(root, 'add', '-A', 'spec/ideation'); await git(root, 'commit', '-qm', 'plan')
  const refs = () => git(root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/gusta/choices/')
  const before = await refs()
  assert.deepEqual([await settleByRecord({ targetRoot: root }), await refs()], [[], before])
})

test('a comparison of this machine whose variants all landed is settled by that, and waits in every other case', async t => {
  const { root, other } = await setup(t)
  const recordFile = slug => path.join(root, '.git/gusta/v1/ab', slug + '.json')
  const record = async slug => JSON.parse(await readFile(recordFile(slug), 'utf8'))
  const change = async (slug, edit) => { const live = await record(slug); edit(live); await writeFile(recordFile(slug), JSON.stringify(live)) }
  const at = async (slug, id) => (await record(slug)).variants[id].path
  const commit = async (slug, id, text = id) => {
    const cwd = await at(slug, id)
    await writeFile(path.join(cwd, slug + '-' + id + '.txt'), text + '\n')
    await git(cwd, 'add', '-A'); await git(cwd, 'commit', '-qm', text)
  }
  const merge = (slug, id) => git(root, 'merge', '-q', '--no-ff', '-m', 'land', `ab/${slug}/${id}`)
  const squash = async (slug, id) => { await git(root, 'merge', '-q', '--squash', `ab/${slug}/${id}`); await git(root, 'commit', '-qm', 'land in one') }
  const publish = async slug => assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  const both = async slug => { for (const id of ['a', 'b']) { await commit(slug, id); await merge(slug, id) } }
  const mark = async (slug, variant) => {
    await mkdir(path.join(root, '.git/gusta/v1/ab', slug), { recursive: true })
    await writeFile(path.join(root, '.git/gusta/v1/ab', slug, 'feedback.json'), JSON.stringify({ notes: {}, chosen: { variant, at: new Date().toISOString() } }))
    await publish(slug)
  }
  const read = async (slug, targetRoot = root) => (await choices({ targetRoot, archived: true })).groups.find(g => g.id === 'showcase:' + slug)
  const cases = [
    ['merged', both, []],
    ['only-one-began', async slug => { await commit(slug, 'a'); await merge(slug, 'a') }, []],
    ['squashed', async slug => { await commit(slug, 'a', 'first'); await commit(slug, 'a', 'second'); await squash(slug, 'a') }, []],
    ['marked', async slug => { await both(slug); await mark(slug, 'b') }, ['b']],
    ['just-begun', () => {}, null],
    ['one-ahead', async slug => { await commit(slug, 'a'); await merge(slug, 'a'); await commit(slug, 'b') }, null],
    ['running', async slug => { await both(slug); await change(slug, live => { live.variants.b.active = process.pid }) }, null],
    ['changed', async slug => { await both(slug); await writeFile(path.join(await at(slug, 'b'), slug + '-b.txt'), 'more\n') }, null],
    ['untracked', async slug => { await both(slug); await writeFile(path.join(await at(slug, 'b'), 'new.txt'), 'new\n') }, null],
    ['no-branch', async slug => { await both(slug); await git(root, 'update-ref', '-d', `refs/heads/ab/${slug}/b`) }, null],
    ['published-more', async slug => {
      await both(slug); await commit(slug, 'b', 'later'); await publish(slug)
      await git(await at(slug, 'b'), 'reset', '-q', '--hard', 'HEAD~1')
    }, null],
    ['apart-by-day', async slug => { await both(slug); await change(slug, live => { live.createdAt = '2026-01-01T00:00:00.000Z' }) }, null],
    ['apart-by-base', async slug => { await both(slug); await change(slug, async live => { live.base = live.base.replace(/^.{4}/, '0000') }) }, null],
    ['chosen-before', async slug => {
      await act(root, 'select', await read(slug), ['b'])
      await both(slug); await publish(slug)
    }, null],
  ]
  for (const [slug, prepare, expected] of cases) {
    await abStart({ targetRoot: root, slug, variants: 2 })
    await prepare(slug)
  }
  const { groups } = await choices({ targetRoot: root, archived: true })
  for (const [slug, , expected] of cases) {
    const group = groups.find(g => g.id === 'showcase:' + slug)
    assert.deepEqual(group.settledBy ? group.selected : null, expected, slug)
    if (expected) assert.deepEqual([group.settledBy, group.archived, group.discarded], ['landed', true, expected.length ? undefined : true], slug)
  }
  // The one the owner chose from before is open in the plain list, and stays so once the others are settled below.
  const asked = async () => (await choices({ targetRoot: root })).groups.find(g => g.id === 'showcase:chosen-before')
  assert.deepEqual([(await asked()).selected, (await asked()).archived], [[], undefined])
  // Another machine has the published record of it and no record of its own.
  assert.deepEqual([(await read('merged', other)).settledBy, (await read('merged', other)).archived], [undefined, undefined])
  // Without a land branch that reads, everything waits.
  const settings = path.join(root, 'spec/SETTINGS.md'), text = await readFile(settings, 'utf8')
  await writeFile(settings, text.replace('land: main', 'land: nowhere'))
  assert.equal((await read('merged')).settledBy, undefined)
  await writeFile(settings, text)

  // The save of a planning record settles by a record alone. The variant the owner chose before is not let go.
  assert.deepEqual(await settleByRecord({ targetRoot: root, slug: 'merged' }), [])
  const settled = await settleByRecord({ targetRoot: root })
  assert.deepEqual(settled.sort((a, b) => a.slug.localeCompare(b.slug)), [
    { slug: 'marked', selected: ['b'], dropped: false }, { slug: 'merged', selected: [], dropped: true },
    { slug: 'only-one-began', selected: [], dropped: true }, { slug: 'squashed', selected: [], dropped: true }])
  const stored = async slug => { const choice = await recordedChoice(root, 'showcase', slug); return choice && [choice.selected, choice.discarded, choice.by] }
  assert.deepEqual([await stored('marked'), await stored('merged'), await stored('chosen-before'), await stored('one-ahead')], [[['b'], false, 'landed'], [[], true, 'landed'], null, null])
  assert.deepEqual([(await read('merged')).by, (await read('merged')).settledBy, (await read('merged', other)).by], ['landed', undefined, 'landed'])
  const { stdout } = await execute(process.execPath, [cli, 'choices', 'list', '--archived', '--target', root])
  assert.match(stdout, /showcase:merged .* Ended: its variants landed/)
  assert.match(stdout, /showcase:marked .* Ended: its variants landed[^]*?\[x\] [^\n]*·  b\n/)

  // Asked again, the owner chooses right from the list.
  await act(root, 'select', await asked(), ['b'])
  assert.deepEqual([await stored('chosen-before'), (await asked()).selected], [[['b'], false, undefined], ['b']])

  // What the land branch becomes later does not open it again. Work of a variant that has not landed does.
  await writeFile(path.join(root, 'squashed-a.txt'), 'rewritten\n')
  await git(root, 'commit', '-qam', 'go on')
  assert.deepEqual(await stored('squashed'), [[], true, 'landed'])
  await commit('merged', 'a', 'more')
  assert.deepEqual([await stored('merged'), (await read('merged')).archived], [null, undefined])
  await merge('merged', 'a')
  assert.deepEqual(await stored('merged'), [[], true, 'landed'])
})
