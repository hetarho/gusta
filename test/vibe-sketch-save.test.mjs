import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile, rm, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { machines, git, execute } from './helpers/vibe-fixture.mjs'
import { sketchServe, sketchStop, renderSketch, SKETCH_STEPS } from '../src/vibe-sketch.mjs'
import { sketchSave } from '../src/vibe-sketch-save.mjs'
import { vibePlanSync } from '../src/vibe-plan.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const exists = (file) => access(file).then(() => true, () => false)
const SLUG = 'tag-filter'
const DOC = `spec/ideation/${SLUG}.md`
const ideation = ({ stage, views = '- -', open = '- Should a tag be shared between projects?' }) => `# IDEATION ${SLUG}
> st:open@261216 | stage:${stage} | filter the list by tag

## vision
Finding one entry among many takes too long.

## explored
- [o] Filter by tag ← the list already carries tags
- [x] Full-text search ← needs an index v1 does not have

## shape
- flow: list → pick a tag → filtered list
- v1: one tag at a time / not: saved filters

## views
${views}

## prototype
- -

## domains
- [?] TAG: tags and filtering

## open
${open}
`
const draw = async (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, '.tmp/sketch', SLUG, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
}
const drawn = async (root) => (await readdir(path.join(root, '.tmp/sketch', SLUG)).catch(() => [])).filter((name) => name !== '.synced').sort()
const kept = async (root, ref) => (await git(root, 'ls-tree', '-r', '--name-only', ref, '--', `spec/ideation/${SLUG}/`)).split('\n').filter(Boolean).map((file) => path.basename(file))
const save = (root) => sketchSave({ targetRoot: root, slug: SLUG })
const CHOICE = `refs/gusta/choices/sketch/${SLUG}`
// The choice stored for the sketch at a repository, or null.
const choice = async (root) => { try { return JSON.parse(await git(root, 'show', `${CHOICE}:selection.json`)) } catch { return null } }
// The wireframe server itself is not under test here: serve is asked only for what it brings back.
const serve = async (t, root) => {
  t.after(() => sketchStop({ targetRoot: root, slug: SLUG }, { alive: () => false }).catch(() => {}))
  return sketchServe({ targetRoot: root, slug: SLUG }, { start: async () => ({ pid: 2 ** 22 + 1, port: 4999 }), alive: () => false })
}

test('a sketch stopped in the middle of a stage goes on from another device: what is settled and the wireframes drawn so far, the stage still open', async (t) => {
  const { a, b, remote } = await machines(t)
  // Stage 1 stops on a question: no stage is finished yet.
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 0 }))
  const first = await save(a)
  assert.deepEqual([first.ok, first.stage, first.changed, first.remote], [true, 0, true, 'origin/main'], JSON.stringify(first))
  assert.equal(await git(remote, 'show', `main:${DOC}`), ideation({ stage: 0 }).trimEnd())
  // Only spec/ paths are in the commit, and the STATE row was added for the document.
  assert.deepEqual((await git(a, 'show', '--name-only', '--format=', first.commit)).split('\n').sort(), ['spec/STATE.md', DOC])
  assert.match(await git(remote, 'show', 'main:spec/STATE.md'), /## ideation\n\| id \| st \|\n\|---\|---\|\n\| tag-filter \| open@261216 \|\n\n## ssot/)
  assert.deepEqual((await lintSpec({ targetRoot: a })).errors, [])

  // Stage 2 stops with drafts on screen: every draft goes along, nothing else from .tmp.
  await writeFile(path.join(a, DOC), ideation({ stage: 1, views: '- [x] wizard: step by step ← too slow for repeat use', open: '- Cards or table?' }))
  await draw(a, { 'kit.css': '.c-Card {}\n', 'index.html': '<iframe src="cards.html"></iframe>\n', 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n', 'icons/tag.svg': '<svg/>\n', 'notes.md': 'scratch\n' })
  const second = await save(a)
  assert.deepEqual([second.ok, second.remote, second.wireframes.copied], [true, 'origin/main', ['cards.html', 'icons/tag.svg', 'index.html', 'kit.css', 'table.html']])
  assert.deepEqual(await kept(remote, 'main'), ['cards.html', 'tag.svg', 'index.html', 'kit.css', 'table.html'])
  const lint = await lintSpec({ targetRoot: a })
  assert.deepEqual([lint.errors, lint.warnings.filter((warning) => warning.includes('ideation'))], [[], []])
  // Nothing new: no commit, and it is already there.
  assert.deepEqual(await save(a).then((again) => [again.ok, again.changed, again.commit, again.plan.reason, again.remote]), [true, false, null, 'up-to-date', 'origin/main'])

  // The other device continues stage 2 from those drafts.
  await vibePlanSync({ targetRoot: b })
  assert.match(await readFile(path.join(b, DOC), 'utf8'), /stage:1 [\s\S]*Cards or table\?/)
  const received = await serve(t, b)
  assert.deepEqual(received.restored, ['cards.html', 'icons/tag.svg', 'index.html', 'kit.css', 'table.html'])
  assert.equal(await readFile(path.join(b, '.tmp/sketch', SLUG, 'cards.html'), 'utf8'), '<main>cards</main>\n')
  assert.match(renderSketch('serve', received), /저장된 와이어프레임을 받았습니다: cards\.html/)
  // It redraws one draft, drops another and saves at its own stop.
  await draw(b, { 'cards.html': '<main>cards v2</main>\n', 'index.html': '<iframe src="cards.html"></iframe><!-- v2 -->\n' })
  await rm(path.join(b, '.tmp/sketch', SLUG, 'table.html'))
  await writeFile(path.join(b, DOC), ideation({ stage: 1, views: '- [x] wizard: step by step ← too slow for repeat use\n- [x] table: dense table ← hides the tag colours', open: '- -' }))
  const third = await save(b)
  assert.deepEqual([third.ok, third.remote, third.wireframes], [true, 'origin/main', { copied: ['cards.html', 'index.html'], removed: ['table.html'] }])
  assert.deepEqual(await kept(remote, 'main'), ['cards.html', 'tag.svg', 'index.html', 'kit.css'])

  // Back on the first device: its untouched drafts follow, the one it edited meanwhile stays and is reported.
  await draw(a, { 'index.html': '<iframe src="cards.html"></iframe><!-- mine -->\n' })
  await vibePlanSync({ targetRoot: a })
  const back = await serve(t, a)
  assert.deepEqual([back.restored, back.removed, back.conflicts], [['cards.html'], ['table.html'], ['index.html']])
  assert.equal(await readFile(path.join(a, '.tmp/sketch', SLUG, 'cards.html'), 'utf8'), '<main>cards v2</main>\n')
  assert.match(await readFile(path.join(a, '.tmp/sketch', SLUG, 'index.html'), 'utf8'), /mine/)
  assert.equal((await serve(t, a)).restored, undefined)

  // The stage ends: only the kept view and its assets stay beside the document; the drafts stay in .tmp.
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html\n- [x] table: dense table ← hides the tag colours`, open: '- -' }))
  const done = await save(a)
  assert.deepEqual([done.ok, done.stage, done.remote, done.wireframes.removed], [true, 2, 'origin/main', ['index.html']])
  // Ending the stage recorded the kept wireframe as the choice, where every device reads it. No save before did.
  assert.deepEqual([first.settled, second.settled, third.settled], [null, null, null])
  assert.deepEqual(done.settled, { selected: ['cards.html'], recorded: true, shared: true })
  const stored = await choice(remote)
  assert.deepEqual([stored.id, stored.selected, stored.dismissed, stored.discarded], [`sketch:${SLUG}`, ['cards.html'], true, undefined])
  assert.match(renderSketch('save', done), /^스케치 tag-filter: 고른 와이어프레임을 선택으로 기록했습니다\(cards\.html\)\.\n스케치 tag-filter 저장: origin\/main에 올렸습니다/)
  // The same record saved again settles nothing anew.
  assert.equal((await save(a)).settled, null)
  assert.deepEqual(await kept(remote, 'main'), ['cards.html', 'tag.svg', 'kit.css'])
  assert.deepEqual(await drawn(a), ['cards.html', 'icons', 'index.html', 'kit.css', 'notes.md'])
  const closed = await lintSpec({ targetRoot: a })
  assert.deepEqual([closed.errors, closed.warnings.filter((warning) => warning.includes('ideation'))], [[], []])
  // A kept view that was never drawn is refused before anything is committed.
  const head = await git(a, 'rev-parse', 'HEAD')
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html\n- [o] board: kanban → ${SLUG}/board.html` }))
  await assert.rejects(save(a), (error) => { assert.match(error.message, /## views의 \[o\] 줄이 가리키는 와이어프레임이 없습니다/); assert.deepEqual(error.details, [`${SLUG}/board.html`]); return true })
  assert.equal(await git(a, 'rev-parse', 'HEAD'), head)
})

test('a stage that ends keeping no wireframe records the sketch as dropped, removes its wireframes and stops the served sketch', async (t) => {
  const { a, remote } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  const calls = []
  const stops = { alive: () => false, kill: (pid, signal) => calls.push([pid, signal]) }
  const step = () => SKETCH_STEPS.save({ targetRoot: a, slug: SLUG }, stops)
  // Dropped before any wireframe was saved: nothing to record, the stage still ended.
  await writeFile(path.join(a, DOC), ideation({ stage: 2 }))
  assert.deepEqual((await save(a)).settled, { selected: [], recorded: false, shared: false })
  assert.equal(await choice(remote), null)

  // Drafts published while the stage is open (stage 0 and 1 record nothing), served from this checkout.
  await writeFile(path.join(a, DOC), ideation({ stage: 1, views: '- [x] wizard: step by step ← too slow for repeat use' }))
  await draw(a, { 'kit.css': '.c-Card {}\n', 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n' })
  const open = await step()
  assert.deepEqual([open.settled, open.stopped, await choice(remote)], [null, undefined, null])
  assert.deepEqual(await kept(remote, 'main'), ['cards.html', 'kit.css', 'table.html'])
  await serve(t, a)
  assert.equal((await SKETCH_STEPS.status({ targetRoot: a, slug: SLUG }, stops)).sketches.length, 1)

  // The stage ends with [x] lines only: dropped, every wireframe file gone, the server record gone.
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: '- [x] cards: card grid ← too playful\n- [x] table: dense table ← hides the tag colours' }))
  const dropped = await step()
  assert.deepEqual([dropped.ok, dropped.settled, dropped.stopped], [true, { selected: [], recorded: true, shared: true }, true], JSON.stringify(dropped))
  const stored = await choice(remote)
  assert.deepEqual([stored.id, stored.selected, stored.dismissed, stored.discarded], [`sketch:${SLUG}`, [], true, true])
  assert.deepEqual([await kept(remote, 'main'), await exists(path.join(a, 'spec/ideation', SLUG))], [[], false])
  assert.equal((await SKETCH_STEPS.status({ targetRoot: a, slug: SLUG }, stops)).sketches.length, 0)
  assert.match(renderSketch('save', dropped), /^스케치 tag-filter: 버린 것으로 기록했습니다\.\n/)
})

test('a sketch reopened after a wireframe was kept and saved keeping none replaces that choice with the drop', async (t) => {
  const { a, remote } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  await draw(a, { 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n' })
  await save(a)
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html` }))
  assert.deepEqual((await save(a)).settled, { selected: ['cards.html'], recorded: true, shared: true })
  assert.deepEqual((await choice(remote)).selected, ['cards.html'])
  // Every view is now [x]: the stored choice becomes the drop the save reports, and the kept file goes.
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: '- [x] cards: card grid ← too playful' }))
  const dropped = await save(a)
  assert.deepEqual(dropped.settled, { selected: [], recorded: true, shared: true }, JSON.stringify(dropped))
  const stored = await choice(remote)
  assert.deepEqual([stored.selected, stored.dismissed, stored.discarded], [[], true, true])
  assert.deepEqual(await kept(remote, 'main'), [])
  assert.match(renderSketch('save', dropped), /^스케치 tag-filter: 버린 것으로 기록했습니다\.\n/)
})

test('a drop of the choice this device kept leaves the different choice another device made since', async (t) => {
  const { a, b, remote } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  await draw(a, { 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n' })
  await save(a)
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html` }))
  assert.deepEqual((await save(a)).settled, { selected: ['cards.html'], recorded: true, shared: true })
  // The other device takes that record, keeps the table instead and shares it; this one still holds its own.
  await vibePlanSync({ targetRoot: b })
  await draw(b, { 'table.html': '<main>table</main>\n' })
  await writeFile(path.join(b, DOC), ideation({ stage: 2, views: `- [o] table: dense table → ${SLUG}/table.html` }))
  const other = await save(b)
  assert.deepEqual(other.settled, { selected: ['table.html'], recorded: true, shared: true }, JSON.stringify(other))
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: '- [x] cards: card grid ← too playful' }))
  const dropped = await save(a)
  assert.deepEqual(dropped.settled.selected, ['table.html'], JSON.stringify(dropped))
  assert.match(renderSketch('save', dropped), /^스케치 tag-filter: 다른 기기에서 고른 최신 선택이 유지됐습니다\(table\.html\)/)
  const stored = await choice(remote)
  assert.deepEqual([stored.selected, Boolean(stored.discarded)], [['table.html'], false])
})

test('a drop of the choice this device kept leaves the choice another device made since of the same page with other content', async (t) => {
  const { a, b, remote } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  await draw(a, { 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n' })
  await save(a)
  const keeps = ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html` })
  await writeFile(path.join(a, DOC), keeps)
  assert.deepEqual((await save(a)).settled, { selected: ['cards.html'], recorded: true, shared: true })
  // The other device takes that record, reopens the stage, redraws the same page and keeps it again under its name.
  await vibePlanSync({ targetRoot: b })
  await writeFile(path.join(b, DOC), ideation({ stage: 1 }))
  await draw(b, { 'cards.html': '<main>cards, redrawn</main>\n' })
  await save(b)
  await writeFile(path.join(b, DOC), keeps)
  const other = await save(b)
  assert.deepEqual(other.settled, { selected: ['cards.html'], recorded: true, shared: true }, JSON.stringify(other))
  const theirs = await choice(remote)
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: '- [x] cards: card grid ← too playful' }))
  const dropped = await save(a)
  assert.deepEqual(dropped.settled, { selected: ['cards.html'], recorded: true, shared: true, kept: true }, JSON.stringify(dropped))
  assert.deepEqual(await choice(remote), theirs)
  const line = renderSketch('save', dropped)
  assert.match(line, /^스케치 tag-filter: 다른 기기에서 고른 최신 선택이 유지됐습니다\(cards\.html\)/)
  assert.doesNotMatch(line, /선택으로 기록했습니다/)
})

test('a kept wireframe the remote does not take is still recorded where the save runs', async (t) => {
  const { a, temporary } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  await draw(a, { 'cards.html': '<main>cards</main>\n', 'table.html': '<main>table</main>\n' })
  await save(a)
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] cards: card grid → ${SLUG}/cards.html` }))
  const done = await save(a)
  assert.deepEqual([done.ok, done.settled], [false, { selected: ['cards.html'], recorded: true, shared: false }], JSON.stringify(done))
  assert.deepEqual((await choice(a)).selected, ['cards.html'])
  // A failed choice write holds nothing: the save stands and says no choice was recorded.
  await writeFile(path.join(a, DOC), ideation({ stage: 2, views: `- [o] table: dense table → ${SLUG}/table.html` }))
  const again = await sketchSave({ targetRoot: a, slug: SLUG, settle: async () => { throw new Error('no ref') } })
  assert.deepEqual([Boolean(again.commit), again.settled], [true, { selected: ['table.html'], recorded: false, shared: false }])
})

test('what cannot reach the remote stays on this device and the result says why; the next save sends it', async (t) => {
  const { a, remote, temporary } = await machines(t)
  await assert.rejects(save(a), /spec\/ideation\/tag-filter\.md가 없습니다.*템플릿/)
  await assert.rejects(sketchSave({ targetRoot: a, slug: 'Bad Name' }), /vibe sketch save <slug>/)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 0 }))
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  const failed = await save(a)
  assert.deepEqual([failed.ok, failed.remote, Boolean(failed.commit)], [false, null, true], JSON.stringify(failed))
  assert.match(renderSketch('save', failed), /원격에 올리지 못했습니다.*다른 기기에서 이어 갈 수 없다고 보고하세요/)
  await git(a, 'remote', 'set-url', 'origin', remote)
  const sent = await save(a)
  assert.deepEqual([sent.ok, sent.changed, sent.remote], [true, false, 'origin/main'], JSON.stringify(sent))
  assert.equal(await git(remote, 'show', `main:${DOC}`), ideation({ stage: 0 }).trimEnd())
  assert.match(renderSketch('save', sent), /스케치 tag-filter 저장: origin\/main에 올렸습니다/)

  // Other uncommitted work in the checkout: the sketch is committed, and the line says what keeps it here.
  await writeFile(path.join(a, 'app.txt'), 'one\n'); await git(a, 'add', 'app.txt'); await git(a, 'commit', '-q', '-m', 'app')
  await writeFile(path.join(a, 'app.txt'), 'two\n')
  await writeFile(path.join(a, DOC), ideation({ stage: 0, open: '- Which colours?' }))
  const held = await save(a)
  assert.deepEqual([held.ok, held.changed, held.remote], [false, true, null], JSON.stringify(held))
  assert.match(renderSketch('save', held), /원격에 올리지 못했습니다\(커밋하지 않은 변경이 있습니다/)
  assert.equal(await git(a, 'status', '--porcelain'), 'M app.txt')
  await git(a, 'commit', '-q', '-am', 'app two')
  assert.deepEqual(await save(a).then((again) => [again.ok, again.changed, again.remote]), [true, false, 'origin/main'])

  // No plan branch (SETTINGS plan -): the sketch still reaches the remote, as the planning backup copy.
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- plan: -\n'); await git(a, 'add', 'spec/SETTINGS.md'); await git(a, 'commit', '-q', '-m', 'no plan branch')
  await writeFile(path.join(a, DOC), ideation({ stage: 0, open: '- -' }))
  const copied = await save(a)
  assert.deepEqual([copied.ok, copied.changed, copied.backup], [true, true, true], JSON.stringify(copied)); assert.match(copied.remote, /^origin\/gusta-plan-[0-9a-f]+$/)
  assert.equal(await git(remote, 'show', `${copied.remote.slice('origin/'.length)}:${DOC}`), ideation({ stage: 0, open: '- -' }).trimEnd())
  assert.notEqual(await git(remote, 'show', `main:${DOC}`), ideation({ stage: 0, open: '- -' }).trimEnd())

  // Work copies turned off too: saved here only, and the line says so.
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- plan: -\n- push: false\n- session-push: false\n'); await git(a, 'add', 'spec/SETTINGS.md'); await git(a, 'commit', '-q', '-m', 'local planning')
  await writeFile(path.join(a, DOC), ideation({ stage: 0, open: '- Later.' }))
  const local = await save(a)
  assert.deepEqual([local.ok, local.changed, local.remote, local.reason], [true, true, null, 'plan-disabled'], JSON.stringify(local))
  assert.match(renderSketch('save', local), /이 기기에만 저장했습니다\(plan-disabled\)/)
})

test('a toolkit secret in a draft is refused before it is copied or committed; the CLI prints one line', async (t) => {
  const { a, temporary } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  await draw(a, { 'cards.html': '<main>cards</main>\n' })
  const run = (...args) => execute(process.execPath, [cli, 'vibe', 'sketch', 'save', SLUG, ...args, '--target', a], { encoding: 'utf8' })
  assert.match((await run()).stdout, /^스케치 tag-filter 저장: origin\/main에 올렸습니다 \([0-9a-f]{12}\)\.\n$/)
  assert.deepEqual(JSON.parse((await run('--json')).stdout).changed, false)

  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  await toolkitAdd({ path: KIT, targetRoot: a, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  if (await git(a, 'status', '--porcelain')) { await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'kit') }
  const head = await git(a, 'rev-parse', 'HEAD')
  await draw(a, { 'table.html': `<main data-key="${SECRET}">table</main>\n` })
  await assert.rejects(save(a), /스케치 저장에 secret 값이 들어 있어 내보내지 않았습니다/)
  assert.equal(await git(a, 'rev-parse', 'HEAD'), head)
  assert.equal(await exists(path.join(a, 'spec/ideation', SLUG, 'table.html')), false)
})
