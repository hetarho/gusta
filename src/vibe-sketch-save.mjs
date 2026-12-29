import { copyFile, mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { inspectWorkspace, git } from './workspace.mjs'
import { designOf } from './interactive-state.mjs'
import { vibeSession } from './vibe-session.mjs'
import { vibePlanPush } from './vibe-plan.mjs'
import { parseState, renderState } from './state-doc.mjs'
import { sections, quoteLine, quoteFields, rowCells, tableRows } from './spec-format.mjs'
import { metadata } from './frontmatter.mjs'
import { refuseSecrets } from './secret-guard.mjs'
import { SkillPackageError } from './errors.mjs'
import { settleChoice, settleByRecord } from './choices.mjs'
import { sketchSourceAt, comparisonsNamed } from './choice-catalog.mjs'
import { heldHere } from './yammy-run.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// What a sketch has settled so far, kept where another device finds it. The ideation document is the
// record; the wireframes are drawn in the git-ignored .tmp/sketch/<slug>/, so `save` copies them beside the
// document (spec/ideation/<slug>/), commits only those spec/ paths and publishes the commit to the planning
// branch — at every stop of the conversation, not only when a stage ends. `serve` brings the wireframes
// another device saved back into .tmp. `.synced` in the .tmp folder remembers what both sides last agreed
// on, so a file is copied only towards the side that did not change it.
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const VIEW_FILE = /\.(html|css|svg)$/
const SYNCED = '.synced'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const draftsOf = (root, slug) => path.join(root, '.tmp', 'sketch', slug)
const viewsOf = (root, slug) => path.join(root, 'spec', 'ideation', slug)

// Relative path → content hash of the wireframe files under dir (html·css·svg, no symlinks).
async function wireframes(dir, prefix = '') {
  const found = new Map()
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true }).catch(() => [])) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) for (const [file, hash] of await wireframes(dir, name)) found.set(file, hash)
    else if (entry.isFile() && VIEW_FILE.test(entry.name)) found.set(name, digest(await readFile(path.join(dir, name))))
  }
  return found
}
const readSynced = async (drafts) => { try { return JSON.parse(await readFile(path.join(drafts, SYNCED), 'utf8')) } catch { return {} } }
const writeSynced = (drafts, synced) => writeFile(path.join(drafts, SYNCED), `${JSON.stringify(synced, null, 2)}\n`)
async function put(from, to, file) {
  await mkdir(path.dirname(path.join(to, file)), { recursive: true })
  await copyFile(path.join(from, file), path.join(to, file))
}
// Removes a file and the folders it leaves empty, top itself too.
async function drop(top, file) {
  await rm(path.join(top, file), { force: true })
  for (let dir = path.dirname(path.join(top, file)); dir.startsWith(top); dir = path.dirname(dir)) if (!(await rmdir(dir).then(() => true, () => false))) break
}

// The wireframes the document keeps: the files its `## views` [o] lines point at.
function keptViews(text, slug) {
  const targets = (sections(text).get('views') ?? []).map((line) => line.trim().match(/^-\s+\[o\]\s.*→\s*(\S+)$/)?.[1])
  return new Set(targets.filter((target) => target?.startsWith(`${slug}/`)).map((target) => target.slice(slug.length + 1)))
}

// spec/ideation/<slug>/ → .tmp/sketch/<slug>/: what the planning branch brought since this checkout last
// agreed with it. A draft edited here since then stays and is reported (conflicts).
export async function restoreWireframes(root, slug) {
  const drafts = draftsOf(root, slug), views = viewsOf(root, slug)
  const [theirs, ours, synced] = [await wireframes(views), await wireframes(drafts), await readSynced(drafts)]
  const restored = [], removed = [], conflicts = []
  for (const file of new Set([...theirs.keys(), ...Object.keys(synced)])) {
    const [next, base, mine] = [theirs.get(file), synced[file], ours.get(file)]
    if (next === base) continue
    if (mine !== base && mine !== next) { conflicts.push(file); continue }
    if (next === undefined) { if (mine !== undefined) { await drop(drafts, file); removed.push(file) }; delete synced[file] } else {
      if (mine !== next) { await put(views, drafts, file); restored.push(file) }
      synced[file] = next
    }
  }
  if (restored.length || removed.length) { await mkdir(drafts, { recursive: true }); await writeSynced(drafts, synced) }
  return { restored: restored.sort(), removed: removed.sort(), conflicts: conflicts.sort() }
}

// What a save keeps of the drafts: while stage 2 is open every file, once it has ended the kept views and their css·svg.
const keeps = (kept, stage) => (file) => stage < 2 || (kept.size > 0 && (!file.endsWith('.html') || kept.has(file)))
const isPage = (file) => file.endsWith('.html')

// The line that says the Sketch view does not show what .tmp/sketch/<slug>/ serves (ARCH-40), or null when it does. Asked
// after restoreWireframes: a saved file missing here was deleted here. A settled record hangs nothing more, so no line.
export async function unsavedNotice(root, slug) {
  const read = (file) => readFile(path.join(root, 'spec', 'ideation', file), 'utf8').catch(() => null)
  const text = await read(`${slug}.md`)
  if (text === null && await read(`done/${slug}.md`) !== null) return null
  const { stage } = sketchStage(text ?? '', slug), kept = keptViews(text ?? '', slug)
  if (stage >= 3 || /^(ready|converted)@/.test(quoteFields(quoteLine(text ?? '') ?? '').get('st') ?? '') || (stage === 2 && !kept.size)) return null
  const theirs = await wireframes(viewsOf(root, slug)), ours = await wireframes(draftsOf(root, slug))
  if (text === null || ![...theirs.keys()].some(isPage)) return `저장된 기록이 없어 Sketch 뷰에 아직 보이지 않습니다. 와이어프레임을 그린 뒤 vibe sketch save ${slug}를 실행하세요.`
  const changed = [...new Set([...ours.keys(), ...theirs.keys()])].filter((file) => keeps(kept, stage)(file) && ours.get(file) !== theirs.get(file)).sort()
  return changed.length ? `저장된 것과 다른 와이어프레임은 Sketch 뷰에 아직 보이지 않습니다(${changed.join(', ')}). vibe sketch save ${slug}를 실행하세요.` : null
}

// The format errors `gusta lint` would give for this one document, as saved with its wireframes.
async function formatErrors({ root, slug, text, state }) {
  const { ideationChecks } = await import('./spec-lint.mjs')
  const file = `ideation/${slug}.md`, errors = metadata(text, 'ideation').errors.map((message) => `${file}: ${message}`)
  const ssotInfo = new Map()
  for (const [id] of tableRows(sections(state).get('ssot'))) {
    if (/^[A-Z]{2,6}$/.test(id ?? '')) ssotInfo.set(id, { doc: await stat(path.join(root, 'spec', 'ssot', `${id}.md`)).then(() => true, () => false) })
  }
  ideationChecks({ content: text, file, slug, archived: false, folder: new Set((await wireframes(viewsOf(root, slug))).keys()), ssotInfo, errors, warnings: [] })
  return errors
}

// .tmp/sketch/<slug>/ → spec/ideation/<slug>/. While stage 2 is open every draft goes; once it has
// ended only the kept views (and their css·svg) stay, so a dropped draft leaves the document's folder.
// A stage that ended keeping no view leaves no file there.
async function saveWireframes(root, slug, { kept, stage }) {
  const drafts = draftsOf(root, slug), views = viewsOf(root, slug)
  const [ours, theirs, synced] = [await wireframes(drafts), await wireframes(views), await readSynced(drafts)]
  const wanted = keeps(kept, stage)
  const missing = [...kept].filter((file) => !ours.has(file) && !theirs.has(file))
  if (missing.length) fail(`## views의 [o] 줄이 가리키는 와이어프레임이 없습니다. .tmp/sketch/${slug}/에 그리거나 줄을 고친 뒤 다시 실행하세요.`, missing.map((file) => `${slug}/${file}`))
  const copied = [], removed = [], next = {}
  for (const [file, hash] of ours) {
    if (!wanted(file)) continue
    if (theirs.get(file) !== hash) { await put(drafts, views, file); copied.push(file) }
    next[file] = hash
  }
  for (const file of theirs.keys()) {
    if (ours.has(file) && wanted(file)) continue
    // Not drawn here: a file this checkout once had and deleted goes; one it never received stays.
    if (wanted(file) && !(file in synced)) continue
    await drop(views, file)
    removed.push(file)
  }
  if (ours.size) await writeSynced(drafts, next)
  return { copied: copied.sort(), removed: removed.sort() }
}

// The sketch stage of a record: the last stage finished (absent means 1) and the wireframe pages it keeps.
export function sketchStage(text, slug) {
  const stage = quoteFields(quoteLine(text) ?? '').get('stage') ?? ''
  return { stage: /^[0-3]$/.test(stage) ? Number(stage) : 1, pages: [...keptViews(text, slug)].filter((file) => file.endsWith('.html')).sort() }
}

// What of a planning record settles its topic for the catalog of choices: its status, its stage and the decided lines of
// its views and its prototype. In a conversation the planning agent of a Yammy run holds, a save refuses them (ARCH-51).
async function refuseSettled(text) {
  const fields = quoteFields(quoteLine(text) ?? ''), st = fields.get('st') ?? '', stage = fields.get('stage') ?? ''
  const found = [...(/^(ready|converted)@/.test(st) ? [`st:${st}`] : []), ...(/^[01]?$/.test(stage) ? [] : [`stage:${stage}`]),
    ...['views', 'prototype'].flatMap((name) => (sections(text).get(name) ?? []).filter((line) => /^\s*-\s+\[[ox]\]/.test(line)).map((line) => `## ${name}: ${line.trim()}`))]
  if (found.length) fail(translator(await readUiLanguage())('The planning agent of a Yammy run holds this conversation, so its planning record settles nothing. Keep it at st:open and stage:1 without [o] or [x] lines in ## views and ## prototype, and save again. The owner chooses after the run.',
    '이 대화는 Yammy 실행의 기획 에이전트가 진행하고 있어 기획 기록이 아무것도 확정하지 않습니다. st:open, stage:1로 두고 ## views와 ## prototype의 [o]·[x] 줄을 뺀 뒤 다시 저장하세요. 소유자가 실행이 끝난 뒤 고릅니다.'), found)
}

// The STATE ideation row of an active document, with the st the document says.
function withIdeationRow(state, slug, st) {
  const blocks = parseState(state), row = `| ${slug} | ${st} |`
  let block = blocks.find((entry) => entry.name === 'ideation')
  if (!block) {
    block = { name: 'ideation', body: ['| id | st |', '|---|---|'] }
    const before = blocks.findIndex((entry) => entry.name === 'ssot')
    blocks.splice(before < 0 ? blocks.length : before, 0, block)
  }
  const index = block.body.findIndex((line) => line.trim().startsWith('|') && rowCells(line)[0] === slug)
  if (index >= 0 && rowCells(block.body[index])[1] === st) return state
  if (index >= 0) block.body[index] = row
  else block.body.push(row)
  return renderState(blocks)
}

// A record past the showcase stage settles the showcase of its slug, and its lines settle those they name by branch
// (ARCH-38): the catalog's reading is stored as the choice, then the variants not chosen go with their worktrees and branches. With none kept every worktree goes and the
// branches stay for prune. → { selected, dropped, removed } (`reason` when the removal was refused), or null when the
// catalog settled nothing: no such comparison, a stored choice, or a comparison made after the record.
async function closeShowcase(root, slug, deps) {
  const [found] = await deps.settleShowcase({ targetRoot: root, slug }).catch(() => [])
  if (!found) return null
  const { selected, dropped } = found, { abClose } = await import('./vibe-ab.mjs')
  return { selected, dropped, ...await abClose({ targetRoot: root, slug, chosen: selected, keepBranches: dropped }).then((removed) => ({ removed }), (error) => ({ removed: [], reason: error.message })) }
}

// vibe sketch save <slug>: one call per stop. Returns { ok, slug, stage, commit, wireframes, plan, remote }:
// remote is where another device finds this state ('<remote>/<plan branch>', or the planning backup
// branch), null when it stays on this device — `reason` then says why.
// A save that ends the sketch stage settles the sketch (ARCH-38): the pages its record keeps are recorded as the
// choice of sketch:<slug>, none kept as dropped — also over the choice an earlier save of this record made. `settled`
// is then { selected, recorded, shared }: the choice that stands, `recorded` false when no choice was written (no
// wireframe was ever saved, or the write failed: the record itself still settles it). `kept: true` marks a drop that left
// the choice another device made since standing. Two notices never refuse a save (ARCH-40): `noWireframe` says that an open
// record holds no wireframe page, `formatErrors` lists what `gusta lint` refuses in the document.
// `showcase` is what closeShowcase did for the showcase of this slug, `comparisons` for those of other names the record
// names by branch.
export async function sketchSave(input = {}) {
  const options = { settle: settleChoice, settleShowcase: settleByRecord, ...input }
  const slug = options.slug
  if (!SLUG.test(slug ?? '')) fail('스케치 이름(slug)은 소문자·숫자·하이픈 40자 이내입니다: vibe sketch save <slug>')
  const workspace = await inspectWorkspace(options)
  if (!workspace.git?.head) fail('커밋이 있는 Git checkout 안에서 실행하세요.')
  const root = workspace.git.root, doc = `spec/ideation/${slug}.md`, folder = `spec/ideation/${slug}`, stateFile = 'spec/STATE.md'
  if (await designOf(workspace)) fail('이 checkout은 디자인 중입니다(vibe design). 디자인을 마감한 뒤 저장하세요.')
  const text = await readFile(path.join(root, doc), 'utf8').catch(() => null)
  if (text === null) fail(`${doc}가 없습니다. gusta-sketch의 ideation 템플릿을 그 경로로 복사해 지금까지 정한 것을 쓴 뒤 다시 실행하세요.`)
  if (await heldHere(runtimeRoot(workspace), options.env)) await refuseSettled(text)
  const st = quoteFields(quoteLine(text) ?? '').get('st') ?? '', { stage, pages } = sketchStage(text, slug)
  const state = await readFile(path.join(root, stateFile), 'utf8').catch(() => null)
  if (state === null) fail('spec/STATE.md가 없습니다.')
  const drawn = [...(await wireframes(draftsOf(root, slug))).keys()].map((file) => readFile(path.join(draftsOf(root, slug), file), 'utf8'))
  // Everything saved here goes straight to the shared planning branch: no secret value rides in it.
  await refuseSecrets(root, [text, state, ...await Promise.all(drawn)].join('\n'), '스케치 저장')
  // The stage ends with this save when the saved record had it open, or kept other pages.
  const before = sketchStage(await git(root, ['show', `HEAD:${doc}`], [128]) ?? '', slug)
  const ends = stage >= 2 && (before.stage < 2 || before.pages.join() !== pages.join())
  // Keeping none now drops the choice made on the record saved before, which kept pages: not one made elsewhere since.
  const replaces = ends && !pages.length && before.pages.length ? await sketchSourceAt(root, 'HEAD', slug) : null
  const settle = (selected) => options.settle({ targetRoot: root, kind: 'sketch', slug, selected, replaces }).catch(() => null)
  // A drop is recorded while the drafts are still the listed options: the commit below takes them away.
  let choice = ends && !pages.length ? await settle([]) : null
  const saved = await saveWireframes(root, slug, { kept: keptViews(text, slug), stage })
  const rowed = /^(open|ready)@\d{6}$/.test(st) ? withIdeationRow(state, slug, st) : state
  if (rowed !== state) await writeFile(path.join(root, stateFile), rowed)
  const invalid = await formatErrors({ root, slug, text, state })
  const bare = stage < 2 && !/^(ready|converted)@/.test(st) && ![...(await wireframes(viewsOf(root, slug))).keys()].some(isPage)
  // The folder is a path only while a file of it exists here or in the index.
  const paths = [doc, stateFile, ...((await wireframes(viewsOf(root, slug))).size || (await git(root, ['ls-files', '--', folder])).trim() ? [folder] : [])]
  await git(root, ['add', '-A', '--', ...paths])
  let commit = null
  if ((await git(root, ['diff', '--cached', '--quiet', '--', ...paths], [1])) === null) {
    try { await git(root, ['commit', '--quiet', '-m', `sketch ${slug}: saved after stage ${stage}`, '--', ...paths]) } catch (error) { fail('스케치를 커밋하지 못했습니다.', [String(error.stderr || error.message).trim().slice(-400)]) }
    commit = (await git(root, ['rev-parse', 'HEAD'])).trim()
  }
  const session = await vibeSession(options)
  // Nothing new and already there: no push. Nothing new but not there: the last commit of this sketch goes again.
  const last = commit ?? (await git(root, ['log', '-1', '--format=%H', '--', doc, folder])).trim()
  const plan = !commit && (await published(session, { ok: true }, [doc, folder])).remote ? { ok: true, pushed: null, reason: 'up-to-date' }
    : await vibePlanPush({ targetRoot: options.targetRoot, remote: options.remote, commit: [last] }).catch((error) => {
      if (!(error instanceof SkillPackageError)) throw error
      return { ok: false, pushed: null, error: error.message, details: error.details }
    })
  // A keep is recorded on the record as saved, after it went up, so the choice names what every device reads.
  if (ends && pages.length) choice = await settle(pages)
  const past = stage >= 3 || /^(ready|converted)@/.test(st) || (sections(text).get('prototype') ?? []).some((line) => /^-\s+\[o\]\s/.test(line))
  const named = comparisonsNamed(text), comparisons = []
  const showcase = past || named.includes(slug) ? await closeShowcase(root, slug, options) : null
  for (const other of named.filter((name) => name !== slug)) {
    const closed = await closeShowcase(root, other, options)
    if (closed) comparisons.push({ slug: other, ...closed })
  }
  const settled = ends ? { selected: choice?.selected ?? pages, recorded: Boolean(choice), shared: Boolean(choice?.shared), ...(choice?.kept ? { kept: true } : {}) } : null
  return { schemaVersion: 1, ok: plan.ok !== false, slug, stage, commit, changed: Boolean(commit), wireframes: saved, settled,
    ...(bare ? { noWireframe: `저장한 와이어프레임이 없어 Sketch 뷰에 보이지 않습니다. .tmp/sketch/${slug}/에 html을 그린 뒤 vibe sketch save ${slug}를 다시 실행하세요.` } : {}),
    ...(invalid.length ? { formatErrors: invalid } : {}), ...(showcase ? { showcase } : {}), ...(comparisons.length ? { comparisons } : {}), plan, ...await published(session, plan, [doc, folder]) }
}

// Where the saved state is on the remote: the planning branch as last fetched holds the same document and wireframes.
async function published(session, plan, paths) {
  const { root, remote } = session, branch = session.branches.plan
  if (plan.planBackup?.pushed) return { remote: `${plan.planBackup.remote}/${plan.planBackup.branch}`, backup: true }
  if (plan.ok === false) return { remote: null, reason: plan.reason ?? 'plan-push-failed' }
  if (!branch) return { remote: null, reason: 'plan-disabled' }
  if (!remote) return { remote: null, reason: 'no-remote' }
  const objects = async (ref) => (await Promise.all(paths.map((file) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}:${file}`], [1, 128])))).map((id) => id?.trim() || null).join()
  const there = await objects(`refs/remotes/${remote}/${branch}`)
  return there !== ',' && there === await objects('HEAD') ? { remote: `${remote}/${branch}` } : { remote: null, reason: 'plan-branch-not-on-remote' }
}
