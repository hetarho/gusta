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
import { spawn } from 'node:child_process'
import { choices, recordedChoice } from '../src/choices.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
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

// A comparison as `vibe ab` records it: one worktree and branch per variant, `servers` naming the pid that serves one.
async function comparison(root, slug, names, servers = {}) {
  const workspace = await inspectWorkspace({ targetRoot: root }), variants = {}
  for (const name of names) {
    const tree = path.join(worktreeHome(workspace), 'ab', `${slug}-${name}`)
    await git(root, 'worktree', 'add', '-q', '-b', `ab/${slug}/${name}`, tree, 'main')
    variants[name] = { branch: `ab/${slug}/${name}`, path: tree, runs: [], ...(servers[name] ? { server: { pid: servers[name] } } : {}) }
  }
  await mkdir(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
  await writeFile(path.join(runtimeRoot(workspace), 'ab', `${slug}.json`), JSON.stringify({ slug, variants }))
  return variants
}
const record = (root, slug, quote, prototype = '- -') => writeFile(path.join(root, 'spec/ideation', `${slug}.md`),
  `# IDEATION ${slug}\n> ${quote} | compare\n\n## vision\nCompare.\n\n## explored\n- [o] Compare\n\n## shape\n- flow: browse\n\n## views\n- -\n\n## prototype\n${prototype}\n\n## domains\n- [?] TAG: tags\n\n## open\n- -\n`)
const variantHeads = async (root) => (await git(root, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/ab/')).split('\n').filter(Boolean)
const standing = (variants) => Promise.all(Object.values(variants).map((variant) => exists(variant.path)))

test('a save past the showcase stage records the variant its record kept and removes the others; a stored choice and a later comparison stay', async (t) => {
  const { a } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  const cart = await comparison(a, 'cart', ['a', 'b', 'c'])
  const menu = await comparison(a, 'menu', ['a', 'b'])
  const side = await comparison(a, 'side', ['a', 'b'])
  // The showcase stage still open: nothing is recorded or removed.
  await record(a, 'cart', 'st:open@261216 | stage:2')
  const open = await sketchSave({ targetRoot: a, slug: 'cart' })
  assert.deepEqual([open.showcase, await recordedChoice(a, 'showcase', 'cart'), await standing(cart)], [undefined, null, [true, true, true]])

  await record(a, 'cart', 'st:ready@261216 | stage:3', '- [o] b: second → sketch/cart\n- [x] a: first ← too dense')
  const saved = await sketchSave({ targetRoot: a, slug: 'cart' })
  assert.deepEqual(saved.showcase, { selected: ['b'], dropped: false, removed: ['a', 'c'] }, JSON.stringify(saved))
  const stored = await recordedChoice(a, 'showcase', 'cart')
  assert.deepEqual([stored.selected, stored.discarded, stored.by, await standing(cart)], [['b'], false, 'record', [false, true, false]])
  // The chosen variant has no reference branch here: its own branch is the only copy and stays.
  assert.deepEqual((await variantHeads(a)).filter((name) => name.startsWith('ab/cart/')), ['ab/cart/b'])
  // The next save finds the stored choice and writes none.
  await record(a, 'cart', 'st:ready@261216 | stage:3', '- [o] a: first → sketch/cart')
  const again = await sketchSave({ targetRoot: a, slug: 'cart' })
  assert.deepEqual([again.showcase, await recordedChoice(a, 'showcase', 'cart')], [undefined, stored])

  // menu: the owner's stored choice stands over what the record names.
  const group = (await choices({ targetRoot: a, localOnly: true })).groups.find((entry) => entry.id === 'showcase:menu')
  await choices({ targetRoot: a, action: 'select', id: group.id, revision: group.revision, selected: ['a'] })
  await record(a, 'menu', 'st:ready@261216 | stage:3', '- [o] b: second → sketch/menu')
  assert.equal((await sketchSave({ targetRoot: a, slug: 'menu' })).showcase, undefined)
  assert.deepEqual([(await recordedChoice(a, 'showcase', 'menu')).selected, await standing(menu)], [['a'], [true, true]])

  // side: a comparison made after the day its record names is not the one that record settled.
  const file = path.join(runtimeRoot(await inspectWorkspace({ targetRoot: a })), 'ab', 'side.json')
  await writeFile(file, JSON.stringify({ slug: 'side', createdAt: '2026-12-20T00:00:00.000Z', variants: side }))
  await record(a, 'side', 'st:ready@261216 | stage:3', '- [o] b: second → sketch/side')
  assert.equal((await sketchSave({ targetRoot: a, slug: 'side' })).showcase, undefined)
  assert.deepEqual([await recordedChoice(a, 'showcase', 'side'), await standing(side)], [null, [true, true]])
})

test('a save past the showcase stage that keeps no variant records the showcase as dropped, removes the worktrees, stops the served screens and leaves the branches', async (t) => {
  const { a } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  const ended = new Promise((resolve) => server.once('exit', resolve))
  t.after(() => { try { process.kill(-server.pid, 'SIGKILL') } catch {} })
  const cart = await comparison(a, 'cart', ['a', 'b'], { a: server.pid })
  await record(a, 'cart', 'st:converted@261216 | stage:3')
  const saved = await sketchSave({ targetRoot: a, slug: 'cart' })
  assert.deepEqual(saved.showcase, { selected: [], dropped: true, removed: ['a', 'b'] }, JSON.stringify(saved))
  const stored = await recordedChoice(a, 'showcase', 'cart')
  assert.deepEqual([stored.selected, stored.discarded, stored.by], [[], true, 'record'])
  assert.deepEqual([await standing(cart), await variantHeads(a)], [[false, false], ['ab/cart/a', 'ab/cart/b']])
  await ended
  // A ready record ends the planning whatever stage it names: stage 2 or none, with no variant kept.
  for (const [slug, quote] of [['menu', 'st:ready@261216 | stage:2'], ['side', 'st:ready@261216']]) {
    const made = await comparison(a, slug, ['a', 'b'])
    await record(a, slug, quote)
    assert.deepEqual((await sketchSave({ targetRoot: a, slug })).showcase, { selected: [], dropped: true, removed: ['a', 'b'] })
    const choice = await recordedChoice(a, 'showcase', slug)
    assert.deepEqual([choice.selected, choice.discarded, choice.by, await standing(made)], [[], true, 'record', [false, false]])
  }
})

test('a save settles the comparisons of other names its record names by branch, and leaves one the lines do not decide', async (t) => {
  const { a } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  // Made as `vibe ab` makes them, with the time a line naming a branch is compared to.
  const made = async (slug) => {
    const variants = await comparison(a, slug, ['a', 'b'])
    const file = path.join(runtimeRoot(await inspectWorkspace({ targetRoot: a })), 'ab', `${slug}.json`)
    await writeFile(file, JSON.stringify({ slug, createdAt: new Date().toISOString(), variants }))
    return variants
  }
  const [picked, dropped, open] = [await made('picked'), await made('dropped'), await made('open')]
  // Stage 2 and another name than every comparison: only the branches in the lines tie them to this record.
  await record(a, 'plan', 'st:open@261216 | stage:2', [
    '- [o] b: second (ab/picked/b) → sketch/plan',
    '- [x] a: first (ab/dropped/a) ← too dense', '- [x] b: second (ab/dropped/b) ← too slow',
    '- [x] a: first (ab/open/a) ← too dense',
  ].join('\n'))
  const saved = await sketchSave({ targetRoot: a, slug: 'plan' })
  assert.deepEqual(saved.comparisons, [
    { slug: 'picked', selected: ['b'], dropped: false, removed: ['a'] },
    { slug: 'dropped', selected: [], dropped: true, removed: ['a', 'b'] },
  ], JSON.stringify(saved))
  assert.equal(saved.showcase, undefined)
  assert.deepEqual([(await recordedChoice(a, 'showcase', 'picked')).selected, (await recordedChoice(a, 'showcase', 'dropped')).discarded], [['b'], true])
  assert.deepEqual([await standing(picked), await standing(dropped), await standing(open)], [[false, true], [false, false], [true, true]])
  assert.equal(await recordedChoice(a, 'showcase', 'open'), null)
})

test('a save warns when it holds no wireframe and reports the format errors of the document, and still commits and publishes', async (t) => {
  const { a, remote } = await machines(t)
  await mkdir(path.join(a, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  const run = async (...args) => (await execute(process.execPath, [cli, 'vibe', 'sketch', 'save', SLUG, ...args, '--target', a], { encoding: 'utf8' })).stdout
  const bare = JSON.parse(await run('--json'))
  assert.deepEqual([bare.ok, bare.changed, bare.remote, bare.formatErrors], [true, true, 'origin/main', undefined], JSON.stringify(bare))
  assert.match(bare.noWireframe, /저장한 와이어프레임이 없어 Sketch 뷰에 보이지 않습니다.*vibe sketch save tag-filter/)
  assert.match(await run(), /올렸습니다.*\n  저장한 와이어프레임이 없어/)

  // A domains line that names a decision ID instead of a domain: what `gusta lint` refuses is told here.
  await draw(a, { 'cards.html': '<main>cards</main>\n' })
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }).replace('- [?] TAG:', '- [?] TAG-3:'))
  const wrong = JSON.parse(await run('--json'))
  assert.deepEqual([wrong.ok, wrong.changed, wrong.remote, wrong.noWireframe], [true, true, 'origin/main', undefined], JSON.stringify(wrong))
  assert.equal(wrong.formatErrors.length, 1); assert.match(wrong.formatErrors[0], /domains 줄 형식 오류: "- \[\?\] TAG-3: tags and filtering"/)
  assert.deepEqual((await lintSpec({ targetRoot: a })).errors, wrong.formatErrors)
  assert.match(await git(remote, 'show', `main:${DOC}`), /TAG-3/)
  assert.match(await run(), /형식 오류가 있습니다.*TAG-3/)
  // Saved again unchanged: the wireframe is there although nothing was copied now.
  assert.equal((await save(a)).noWireframe, undefined)
  // An arrow to a domain the spec does not have is an error too, as lint reads it.
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }).replace('tags and filtering', 'tags and filtering →NOPE'))
  assert.deepEqual((await save(a)).formatErrors, (await lintSpec({ targetRoot: a })).errors)
  await writeFile(path.join(a, DOC), ideation({ stage: 1 }))
  assert.equal((await save(a)).formatErrors, undefined)
})
