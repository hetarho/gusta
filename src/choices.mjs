import { randomUUID } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { git, gitInput, inspectWorkspace, withGitEnv } from './workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { vibeYammy } from './vibe-yammy.mjs'
import { runRemote } from './session-publish.mjs'
import { readJSON, atomicJSON, controlTransaction } from './loop-control.mjs'
import { translator } from './ui-language.mjs'
import { allLanded, choiceSources, decisionRef, digest, liveHubs, refreshSources } from './choice-catalog.mjs'
import { portable } from './vibe-ab-remote.mjs'
import { readFeedback } from './vibe-ab-hub.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { forgetPick, heldHere, orchestratorHere, refuseHeld } from './yammy-run.mjs'

const fail = text => { throw new SkillPackageError(text) }
const CACHES = 'refs/gusta/choice-cache/'
// `by` of a stored choice that the orchestrator of an omakase project made in the owner's place (ARCH-59).
const ORCHESTRATOR = 'orchestrator'
const actionTypes = ['list', 'select', 'clear', 'dismiss', 'discard', 'prepare', 'finish']
const reviewFile = (ctx, group) => path.join(ctx.runtime, 'choices', group.revision + '.json')
const valid = (options, ids, kind) => Array.isArray(ids) && ids.length <= (kind === 'showcase' ? 1 : 64) &&
  ids.length === new Set(ids).size && ids.every(id => options.some(option => option.id === id))

async function context(targetRoot, language, known) {
  const inspection = known ?? await inspectWorkspace({ targetRoot })
  if (!inspection.git?.head) return null
  const ctx = await vibeSession({ inspection })
  const shared = Boolean(ctx.remote && ctx.branches.sessionPush)
  return { ...ctx, t: translator(language), shared, cache: CACHES + digest(ctx.remote).slice(0, 16) }
}

const absent = error => ['ENOENT', 'ENOTDIR'].includes(error.code)
// What one ref of this clone says about the choice of `id`: {at, stored}, `at` being its commit or ''. `unreadable`: a
// choice is there and this version cannot read it: a ref or a selection.json that does not open or parse, or one of
// another schema. The catalog and recordedChoice take that for none stored. unreadableRefs tells the two apart.
async function readStored({ root, workspace }, ref, id) {
  const at = (await git(root, ['rev-parse', '--verify', '--quiet', ref], [1, 128]))?.trim() || ''
  // Git answers for a ref it cannot open as for one that is not there. The file of the ref shows which it is.
  if (!at) return { at, unreadable: await stat(path.join(workspace.git.commonDir, ref)).then(found => found.isFile(), error => !absent(error)) }
  let stored
  try { stored = JSON.parse(await git(root, ['show', at + ':selection.json'], [128])) } catch { /* Ignore malformed data from a remote. */ }
  return { at, stored, unreadable: stored?.schemaVersion !== 1 || stored.id !== id || typeof stored.source !== 'string' || !Array.isArray(stored.selected) }
}

// Where a clone keeps its copy of the choice that is shared at `ref`. Each remote it synced from has a cache of its own.
const sharedCopy = (cache, ref) => ref.replace('refs/gusta/', cache + '/')

// The refs of this clone with a choice of `id` that exists and cannot be read: a copy of the shared one, and this
// machine's own. A copy stays here when the project stops sharing or its remote goes, so no setting hides one.
async function unreadableRefs(ctx, id) {
  const { root, workspace } = ctx, own = decisionRef(id), found = []
  const refs = await git(root, ['for-each-ref', '--format=%(refname)', sharedCopy(CACHES + '*', own)])
  // Git leaves a ref it cannot open out of that list, so the folders of the caches name the copies too.
  const folders = await readdir(path.join(workspace.git.commonDir, CACHES)).catch(error => { if (absent(error)) return []; throw error })
  const copies = new Set([...folders.map(name => sharedCopy(CACHES + name, own)), ...refs.split('\n').filter(Boolean)])
  for (const ref of [...copies, own]) if ((await readStored(ctx, ref, id)).unreadable) found.push(ref)
  return found
}
export async function unreadableChoice({ targetRoot, kind, slug }) {
  const ctx = await context(targetRoot)
  return ctx ? unreadableRefs(ctx, kind + ':' + slug) : []
}

// A removal writes the choice it goes by again, on top of itself (writtenAgain): `over` can be an earlier commit of `tip`.
const writtenOver = async (root, over, tip) => over === tip || Boolean(over && tip && await git(root, ['merge-base', '--is-ancestor', over, tip], [1, 128]) !== null)

// A choice stored as ended by its landing decides until a variant here gets work that has not landed (ARCH-38). `stored.tips`
// are the variants as they stood then: what they held had landed, whatever the land branch became since.
async function stillLanded(ctx, stored, tips = {}) {
  if (stored?.by !== 'landed') return true
  const moved = []
  for (const [id, tip] of Object.entries(tips)) if (!await writtenOver(ctx.root, tip, stored.tips?.[id])) moved.push(tip)
  return allLanded(ctx, moved)
}

// A pick of the orchestrator of an omakase project is final (ARCH-59), so it decides also once its set has changed: a sketch
// while its record keeps the same pages, a showcase unless another comparison was started under the name since.
async function stillFinal(ctx, group, stored, commit) {
  if (stored.by !== ORCHESTRATOR) return false
  if (group.kind === 'sketch') return Boolean(group.settledBy) && [...stored.selected].sort().join() === [...group.selected].sort().join()
  const made = Date.parse(group.createdAt ?? '')
  return Number.isNaN(made) || await recordedAt(ctx, commit) + 1000 > made
}

async function decorate(ctx, group) {
  const { shared } = ctx
  const { source, published, options, chosen, id, kind, title, hub, tips, createdAt } = group
  const ref = decisionRef(id)
  const share = shared && published
  const local = share ? sharedCopy(ctx.cache, ref) : ref
  const decides = async (stored, commit) => stored?.schemaVersion === 1 && stored.id === id && valid(options, stored.selected, kind)
    && (stored.source === source || await stillFinal(ctx, group, stored, commit)) && await stillLanded(ctx, stored, tips)
  let { at: tip, stored } = await readStored(ctx, local, id)
  // A choice the remote did not take (settleChoice) is held at this machine's own ref: it decides here until a published
  // one does. The published choice it was made over (`over`) is an older one, so the held one stands before it.
  let held = ''
  if (share) {
    const own = await readStored(ctx, ref, id)
    if (await decides(own.stored, own.at) && (!await decides(stored, tip) || await writtenOver(ctx.root, own.stored.over, tip))) ({ at: held, stored } = own)
  }
  const matches = await decides(stored, held || tip)
  // Where no choice is stored the planning record settles it (group.settledBy): what it kept is the choice, and a
  // record that moved on keeping nothing dropped them all. A showcase whose variants all landed is settled too, with the
  // one marked in its hub or none. Such a set is past, so it lists under archived only.
  // `due` is such a choice, which no step stored yet. A landing that would let go of what the owner chose before (`lost`)
  // settles nothing: the set stays open, so the owner can choose again (ARCH-38).
  const due = !matches && group.settledBy ? { selected: group.selected, by: group.settledBy } : null
  const lost = due ? lostChoice(await formerChoice(ctx, id, share), due.selected, createdAt) : undefined
  const settled = Boolean(due) && !(lost && due.by === 'landed')
  const selected = matches ? stored.selected : settled ? group.selected : chosen ?? []
  const revision = digest([id, source, tip, share, ...(held ? [held] : [])])
  // chosenAt: when the hub noted the selection, only while that selection is the hub's and not a stored one.
  const data = { id, kind, title, options, selected, revision, shared: share, ...(hub ? { hub } : {}), ...(!matches && chosen?.length && group.chosenAt ? { chosenAt: group.chosenAt } : {}) }
  if (settled) Object.assign(data, { settledBy: group.settledBy, archived: true }, selected.length ? {} : { discarded: true })
  if (matches && stored.by) data.by = stored.by
  if (matches && stored.by === ORCHESTRATOR) data.settledBy = stored.by
  if (matches && stored.dismissed === true) data.archived = true
  // Discarding rejects every option at this source. A new source asks again.
  if (matches && stored.discarded === true) data.discarded = true
  if (kind === 'yammy' && selected.length) {
    const review = await readJSON(reviewFile(ctx, data))
    if (review && review.branch && ctx.workspace.git.worktrees.some(tree => tree.path === review.targetRoot && tree.branch === review.branch)) {
      data.prepared = review.branch
    }
  }
  return { data, source, ref, local, tip, recorded: held || tip, decided: matches, by: matches ? stored.by : undefined, due, lost, assets: group.assets, tips }
}

// The choice stored for a comparison as its gallery reads it now: {selected, discarded, at, by}, `at` being when it was
// recorded, in ms, and `by` what settled it when no step of the coordinator did (settleByRecord): 'record', the planning
// record, or 'landed', the landing of every variant.
// null when the catalog has no such comparison or nothing is stored at the ref it uses, and when the
// record names another source or an option the comparison lacks: such a record decides nothing. Null too where this machine
// holds a comparison it started apart under the same name: the choice is of the other one, and callers remove by it here.
export async function recordedChoice(targetRoot, kind, slug) {
  const ctx = await context(targetRoot)
  if (!ctx) return null
  const group = (await choiceSources(ctx, [kind])).find(source => source.id === kind + ':' + slug)
  return group && !group.apart ? choiceOf(ctx, await decorate(ctx, group)) : null
}
async function choiceOf(ctx, { data, decided, recorded, by }) {
  if (!decided) return null
  return { selected: data.selected, discarded: data.discarded === true, at: await recordedAt(ctx, recorded), ...(by ? { by } : {}) }
}
const recordedAt = async ({ root }, commit) => Number(await git(root, ['show', '-s', '--format=%ct', commit])) * 1000

// What a step that removes by the choice of a showcase asks beside that choice (settleByRecord's judge). `unreadable`:
// the refs that hold a choice of it which cannot be read. `published`: the record published under its name as last synced,
// with its commit (`state`, none when the remote has no record of it) and the `tips` of its branches. It is null for a
// comparison that never went up, which the catalog reads from this machine. Another device may have started a comparison
// of its own under the name. That one differs in `base` or `createdAt` (vibe ab resume), and its choice says nothing here.
async function doubts(ctx, { data }) {
  return { unreadable: await unreadableRefs(ctx, data.id), published: data.shared ? await publishedRecord(ctx, data.id.slice('showcase:'.length)) : null }
}
async function publishedRecord({ root, cache }, slug) {
  const state = (await git(root, ['rev-parse', '--verify', '--quiet', `${cache}/ab/${slug}/record`], [1, 128]))?.trim()
  if (!state) return { tips: {} }
  const [record, tips] = await Promise.all(['record', 'tips'].map(name => git(root, ['show', `${state}:${name}.json`], [128]).then(JSON.parse).catch(() => null)))
  return { ...record, tips: tips ?? {}, state }
}
// The comparisons of this machine that went up and that the catalog does not list: the remote has no record of them any
// more, or none that reads. The record here still names the choice made on it, and that choice stays when a record goes.
async function unlisted(ctx, entries) {
  const dir = path.join(ctx.runtime, 'ab'), groups = []
  for (const file of await readdir(dir).catch(error => { if (absent(error)) return []; throw error })) {
    const slug = file.slice(0, -5), id = 'showcase:' + slug
    if (!file.endsWith('.json') || entries.some(({ data }) => data.id === id)) continue
    const record = await readJSON(path.join(dir, file)).catch(() => null)
    if (record?.slug !== slug || !record.variants || !record.published?.state) continue
    groups.push({ kind: 'showcase', id, title: slug, options: Object.keys(record.variants).map(id => ({ id })), published: true,
      source: await sourceOf(record, path.join(dir, slug, 'feedback.json')).catch(() => null) })
  }
  return Promise.all(groups.map(group => decorate(ctx, group)))
}
// The comparisons this machine holds that nothing has ended (ARCH-33): a readable record here, no choice that decides
// (a selection or a drop) and no planning record or landing that settles it. One whose record or choice cannot be read
// is left out. It reads the last synced copy and stores nothing. A list of choices that cannot be read throws.
// → [{ slug, started }] oldest first, then by slug. `started` is the day of the record, null where it says none.
export async function openComparisons(targetRoot) {
  const inspection = await inspectWorkspace({ targetRoot })
  if (!inspection.git?.head) return []
  const dir = path.join(runtimeRoot(inspection), 'ab')
  const files = await readdir(dir).catch(error => { if (absent(error)) return []; throw error })
  const here = new Map()
  for (const file of files.filter(name => name.endsWith('.json'))) {
    const slug = file.slice(0, -5), record = await readJSON(path.join(dir, file)).catch(() => null)
    if (record?.slug === slug && record.variants) here.set(slug, record)
  }
  if (!here.size) return []
  const ctx = await context(targetRoot)
  const entries = []
  for (const source of await choiceSources(ctx, ['showcase'])) entries.push({ ...await decorate(ctx, source), apart: source.apart })
  const listed = new Map([...entries, ...await unlisted(ctx, entries)].map(entry => [entry.data.id.slice('showcase:'.length), entry]))
  const open = []
  for (const [slug, record] of here) {
    const entry = listed.get(slug)
    if (!entry) continue
    const { unreadable, published } = await doubts(ctx, entry)
    if (unreadable.length || (published?.state && !published.variants)) continue
    // Apart: what is listed under the name is a comparison another device started, so it decides nothing here.
    const { selected, discarded, settledBy } = entry.data
    if (!entry.apart && (settledBy || (entry.decided && (discarded || selected.length)))) continue
    const time = Date.parse(record.createdAt)
    open.push({ slug, started: Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null })
  }
  const order = slug => Date.parse(here.get(slug).createdAt) || 0
  return open.sort((a, b) => order(a.slug) - order(b.slug) || (a.slug < b.slug ? -1 : 1))
}

// The source a choice names (showcases of choice-catalog.mjs), from this machine's own record: as the step that closed it
// wrote it down, or as the record went up before that.
async function sourceOf(record, feedbackFile) {
  if (record.closed?.source) return record.closed.source
  const { closed, ...open } = portable(record)
  open.variants = Object.fromEntries(Object.entries(open.variants).map(([id, { tip, ...variant }]) => [id, variant]))
  return digest([open, (await readFeedback(feedbackFile))?.chosen, (closed ?? record.published).state])
}
// The owner's choice of a set where no stored choice decides: {selected, at} of the last one stored, null when that one
// chose nothing or was settled without the owner (`by`). It was made before the set changed, or on an earlier set of the same name.
async function formerChoice(ctx, id, shared) {
  const own = decisionRef(id)
  let last = null
  for (const ref of shared ? [sharedCopy(ctx.cache, own), own] : [own]) {
    const { at: commit, stored, unreadable } = await readStored(ctx, ref, id)
    if (!commit || unreadable) continue
    const at = await recordedAt(ctx, commit)
    if (!last || at > last.at) last = { at, stored }
  }
  return last && !last.stored.by && last.stored.selected.length ? { selected: last.stored.selected, at: last.at } : null
}

// The variant of the owner's former choice that `selected` leaves out, or undefined. The owner chose it and the comparison
// changed since, so what settles a comparison by itself does not let it go (ARCH-38). A choice from before this comparison
// was made (`createdAt`) was of another one.
function lostChoice(former, selected, createdAt) {
  const lost = former?.selected.find(name => !selected.includes(name))
  return lost && !(former.at + 1000 <= Date.parse(createdAt ?? '')) ? lost : undefined
}

// The remote takes `next` as the choice of an entry only over the one last seen there.
// `beside` ([{ ref, from, to }], '' for a ref that is not there) moves with it: all of it, each from where it was seen, or none.
const pushChoice = (ctx, { ref, tip }, next, beside = []) => {
  const moves = [{ ref, from: tip, to: next }, ...beside]
  return runRemote(ctx, ['push', '--quiet', '--no-follow-tags', ...(beside.length ? ['--atomic'] : []), ...moves.map(({ ref, from }) => `--force-with-lease=${ref}:${from}`),
    ctx.remote, ...moves.map(({ ref, to }) => to + ':' + ref)])
}
const stale = ({ t }) => t('Could not save. Refresh to check the remote and the latest selection.', '저장하지 못했습니다. 새로 고침해 원격 연결과 최신 선택을 확인하세요.')

// Each selection replaces one small parentless record, independently of the
// alternatives it names. Never publish paths, prompts, diffs or server details.
// `hold`: a record the remote does not take stays on this machine instead of failing. Returns whether it was shared.
// `by`: what made the choice when no step of the coordinator did ('record': the planning record, 'landed': the landing of
// every variant, whose commits it names), or the orchestrator of an omakase project in place of the owner.
async function save(ctx, entry, selected, dismissed, discarded, { hold = false, by } = {}) {
  const { data, ref, local, tip } = entry
  const { root } = ctx
  const content = choiceContent(entry, selected, dismissed, discarded, by)
  const next = await commitChoice(root, content)
  if (data.shared && !await pushChoice(ctx, entry, next).then(() => true, () => false)) {
    if (!hold) fail(stale(ctx))
    // `over`: the published choice this one was made over, which it stands before (decorate). Only this machine reads it.
    await git(root, ['update-ref', ref, await commitChoice(root, { ...content, over: tip })])
    return false
  }
  await git(root, ['update-ref', local, next, tip]).catch(() => fail(stale(ctx)))
  return data.shared
}
const choiceContent = ({ data, source, tips }, selected, dismissed, discarded, by) =>
  ({ schemaVersion: 1, id: data.id, source, selected, dismissed, ...(discarded ? { discarded } : {}), ...(by ? { by } : {}), ...(by === 'landed' ? { tips } : {}), change: randomUUID() })
async function commitChoice(root, content) {
  const blob = String(await gitInput(root, ['hash-object', '-w', '--stdin'], JSON.stringify(content))).trim()
  return commitTree(root, String(await gitInput(root, ['mktree'], `100644 blob ${blob}\tselection.json\n`)).trim())
}
const commitTree = async (root, tree, parents = []) =>
  (await git(root, ['-c', 'commit.gpgsign=false', '-c', 'user.name=GUSTA', '-c', 'user.email=choices@localhost', 'commit-tree', tree, ...parents, '-m', 'Record choice'])).trim()

// The same choice with the time it was made, in a commit of its own on top. A push says nothing to the remote of a ref it
// leaves where it is, so a choice that changed a moment ago would go unnoticed. Moved like this, the remote takes either the
// removal or another choice, never both, and whoever chooses from an older list is asked to look again.
async function writtenAgain(root, commit) {
  const made = `@${(await git(root, ['show', '-s', '--format=%ct', commit])).trim()} +0000`
  return withGitEnv({ GIT_AUTHOR_DATE: made, GIT_COMMITTER_DATE: made }, () => commitTree(root, commit + '^{tree}', ['-p', commit]))
}
// The choice a removal goes by, taken where it decides: the one that is due is stored, one held here goes up with the time
// it was made, and any other is written again. What `beside` names moves on the remote with it. When the remote refuses,
// nothing changed there or here and Git's error is thrown.
async function take(ctx, entry, due, beside) {
  const { data, local, tip, recorded } = entry
  const next = due ? await commitChoice(ctx.root, choiceContent(entry, data.selected, true, !data.selected.length, data.settledBy))
    : recorded === tip ? await writtenAgain(ctx.root, tip) : recorded
  if (data.shared) await pushChoice(ctx, entry, next, beside)
  await git(ctx.root, ['update-ref', local, next, tip])
}

async function readChoices(ctx, options) {
  const { shared, t } = ctx
  const warnings = []
  if (shared && !options.localOnly) {
    try { await refreshSources(ctx, options.signal) }
    catch {
      options.signal?.throwIfAborted()
      const warning = t('Could not sync choices. Showing the last available copy.', '선택 목록 동기화에 실패해 마지막 사본을 보여줍니다.')
      if (options.action !== 'list') fail(warning)
      warnings.push(warning)
    }
  }
  const entries = []
  for (const source of await choiceSources(ctx)) entries.push(await decorate(ctx, source))
  return { entries, warnings }
}

async function processChoices(ctx, options) {
  const { t } = ctx
  const { action, id, selected, revision, archived, why } = options
  const { entries, warnings } = await readChoices(ctx, options)
  const list = () => entries.map(entry => entry.data).filter(g => archived || !g.archived)
  if (action === 'list') return { groups: list(), warnings }
  const entry = entries.find(e => e.data.id === id)
  if (!entry || revision !== entry.data.revision || (entry.data.archived && action !== 'clear')) {
    fail(t('This view is out of date. Refresh Choices and review the options again.', '목록이 바뀌었습니다. 새로 고침한 뒤 다시 확인하세요.'))
  }
  const { data } = entry
  if (action === 'prepare' || action === 'finish') {
    if (data.kind !== 'yammy' || !data.selected.length) fail(t('Save a Yammy selection first.', '먼저 Yammy 후보를 선택해 저장하세요.'))
    const file = reviewFile(ctx, data)
    if (action === 'finish') {
      const { finishChoices } = await import('./choice-finish.mjs')
      const notice = await finishChoices(ctx, entry, file)
      const remaining = await processChoices(ctx, { action: 'list' })
      if (!remaining.groups.length) {
        const { stopGallery } = await import('./choice-server.mjs')
        await stopGallery(ctx).catch(() => {})
      }
      return { ...remaining, notice }
    }
    // A second click reopens the receipt. Revalidate through the same
    // candidate checks as the CLI pick before creating a new workspace.
    let prepared = data.prepared && await readJSON(file)
    if (!prepared) {
      prepared = await vibeYammy({ step: 'pick', targetRoot: ctx.root, tag: data.title, commit: data.selected })
      await atomicJSON(file, prepared)
      await atomicJSON(path.join(ctx.runtime, 'choices', 'sessions', prepared.tag + '.json'),
        { id, revision, root: ctx.root, branch: prepared.branch })
    }
    data.prepared = prepared.branch
    return { groups: list(), warnings, prepared, notice: t('Ready for verification in ', '검증할 작업 폴더 · ') + prepared.targetRoot }
  }
  if (action === 'select' && (!valid(data.options, selected, data.kind) || !selected.length)) {
    fail(t('Choose valid options from this set.', '이 목록에 있는 안을 선택하세요.'))
  }
  if (why !== undefined && (action !== 'select' || typeof why !== 'string' || why.length > 140 || /[|\x00-\x1f\x7f\u2028\u2029]/u.test(why))) {
    fail(t('Use a short reason without pipes or newlines.', '이유는 줄바꿈과 세로줄 없이 140자 이내로 적어 주세요.'))
  }
  const discard = action === 'discard', agent = await settledByAgent(ctx, options.env)
  await save(ctx, entry, action === 'select' ? selected : action === 'dismiss' ? data.selected : [], action === 'dismiss' || discard || (agent && action === 'select'), discard,
    { by: agent && action !== 'clear' ? ORCHESTRATOR : undefined })
  if (action !== 'clear') await forgetPick(ctx.runtime, ...topicOf(data.id))
  if (!agent && (action === 'select' || action === 'clear')) {
    // A successful selection remains valid even if this device cannot update its local history.
    try {
      const { galleryChoice } = await import('./taste.mjs')
      await galleryChoice(ctx, data, action === 'select' ? selected : [], why)
    } catch (error) { warnings.push('CHOICES.md · ' + error.message) }
  }
  const next = await decorate(ctx, { ...data, source: entry.source, published: data.shared })
  entry.data = next.data
  const notice = action === 'dismiss' ? t('Archived. Your work is preserved.', '작업 결과를 유지하고 목록에서 숨겼습니다.')
    : discard ? t('Discarded every option and closed this set.', '모든 후보를 버리고 이 목록을 닫았습니다.')
    : action === 'clear' ? t('Selection cleared.', '선택을 해제했습니다.')
    : data.shared ? t('Selection saved and shared.', '선택을 저장하고 공유했습니다.') : t('Selection saved on this machine.', '이 기기에 선택을 저장했습니다.')
  // `group` is the changed set as stored now, archived or not.
  return { groups: list(), warnings, notice, group: next.data }
}

// Whether a choice made here is the orchestrator's (ARCH-59) and never the owner's. Every command of a held conversation has
// asked refuseHeld before, so a choice that comes this far there is one, also when the project was stopped in between.
const settledByAgent = (ctx, env) => heldHere(ctx.runtime, env).catch(() => false)

// The kind and the slug of a set.
const topicOf = id => [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)]

// The step that settles a comparison records its choice (ARCH-38): `selected` as chosen, none as dropped. Either way
// the set leaves the open list. A remote that does not answer leaves the record on this machine, where it decides.
// A drop of a set whose choice already settled it (kept on another device) records nothing: that choice stands.
// `replaces` is the source of the choice the drop is of (the planning record that kept it, before it kept none): the
// drop is recorded over that very choice, never over one made since on another device, be it of the same pages.
// → { selected, shared, source }: the choice that stands and the source it names, with `kept: true` when it is a choice
// that stood already and nothing was recorded. null when the catalog has no such set or it lacks an option named.
// The caller has asked refuseHeld before its first change: a refusal here would come after what the step removes.
export async function settleChoice({ targetRoot, kind, slug, selected = [], why, replaces = null, env }) {
  const ctx = await context(targetRoot)
  if (!ctx) return null
  const agent = await settledByAgent(ctx, env)
  return controlTransaction(path.join(ctx.runtime, 'choices', 'sync'), async () => {
    await forgetPick(ctx.runtime, kind, slug)
    const { entries } = await readChoices(ctx, { action: 'settle' }).catch(() => readChoices(ctx, { action: 'list', localOnly: true }))
    const entry = entries.find(e => e.data.id === kind + ':' + slug)
    if (!entry || !valid(entry.data.options, selected, kind)) return null
    const { data, source } = entry
    // A stored choice decides only at the source the catalog reads now, so that source is the one it names.
    const own = Boolean(replaces) && replaces === source
    if (!selected.length && !own && entry.decided && data.archived && data.selected.length) return { selected: data.selected, shared: data.shared, source, kept: true }
    const shared = await save(ctx, entry, selected, true, !selected.length, { hold: true, by: agent ? ORCHESTRATOR : undefined })
    if (selected.length && !agent) {
      const { galleryChoice } = await import('./taste.mjs')
      await galleryChoice(ctx, entry.data, selected, typeof why === 'string' ? why.replace(/[|\x00-\x1f\x7f\u2028\u2029]+/gu, ' ').slice(0, 140) : undefined).catch(() => {})
    }
    return { selected, shared, source }
  })
}

// A showcase the catalog reads as settled, with no choice stored, gets that choice stored (ARCH-38), marked `by` what
// settled it: 'record', the variant its planning record kept as chosen and none kept as dropped, or 'landed', the variant
// marked in its hub or none, once all of them landed. A stored choice is never touched, and neither is a comparison the
// catalog leaves waiting, or one whose records keep more variants than a choice can hold. `slug` narrows it to one
// comparison, for the save of a planning record: without a judge it then settles by a record alone.
// → [{ slug, selected, dropped }] of the choices stored now: what the caller removes the rest of.
// `judge` (vibe prune --comparisons) is asked about each showcase instead, those the catalog lost included (unlisted), and
// nothing is stored for one it answers with nothing. It hears the `choice` that decides, as recordedChoice answers it, or
// the one that would be stored (`due`) with the variant it takes from the owner's former choice (`lost`), the `source` it names,
// whether it is `unsynced` (shared, while the remote did not answer), and the doubts above. Its answer is the removal: a
// function that runs while no other command of this machine changes a choice, and that is given `take(beside)` to take the
// choice it goes by (take, above).
// In a conversation that the planning agent of a Yammy run holds (`env`) nothing is due: no choice is stored (ARCH-51).
// In one of an omakase project the variant its record keeps is the orchestrator's choice. A drop read from the record stays
// 'record', so prune still keeps its branches for a time.
// Without a judge this machine's list stands in for the shared one, and a choice the remote does not take is held here.
export async function settleByRecord({ targetRoot, slug, judge, env } = {}) {
  const ctx = await context(targetRoot)
  if (!ctx) return []
  const agent = orchestratorHere(ctx.runtime, env), held = !agent && await heldHere(ctx.runtime, env)
  return controlTransaction(path.join(ctx.runtime, 'choices', 'sync'), async () => {
    let synced = true
    const { entries } = await readChoices(ctx, { action: 'settle' }).catch(() => {
      synced = false
      return readChoices(ctx, { action: 'list', localOnly: true })
    })
    const settled = []
    for (const entry of judge ? [...entries, ...await unlisted(ctx, entries)] : entries) {
      const { data } = entry, name = data.id.slice('showcase:'.length)
      if (data.kind !== 'showcase' || (slug && name !== slug)) continue
      const { due, lost } = held ? {} : entry
      if (judge) {
        const choice = due ? { selected: due.selected, discarded: !due.selected.length, at: Date.now(), by: due.by } : await choiceOf(ctx, entry)
        const remove = await judge(name, { due: Boolean(due), choice, lost, source: entry.source, unsynced: data.shared && !synced, ...await doubts(ctx, entry) })
        if (remove) {
          await remove((beside = []) => take(ctx, entry, due, beside))
          await forgetPick(ctx.runtime, 'showcase', name)
        }
        continue
      }
      // Records that keep two variants decide nothing a choice can say: stored, it would be refused when read.
      if (!due || !valid(data.options, due.selected, data.kind)) continue
      // A judge leaves such a landing whole too (choiceInDoubt), so the outcome does not depend on which command runs first.
      if (due.by === 'landed' && (slug || lost)) continue
      await save(ctx, entry, data.selected, true, !data.selected.length, { hold: true, by: agent && due.by === 'record' && data.selected.length ? ORCHESTRATOR : data.settledBy })
      await forgetPick(ctx.runtime, 'showcase', name)
      settled.push({ slug: name, selected: data.selected, dropped: !data.selected.length })
    }
    return settled
  })
}

export async function choices({ targetRoot, action = 'list', id, revision, selected, why, language = 'en', localOnly = false, archived = false, signal, env, inspection } = {}) {
  const ctx = await context(targetRoot, language, inspection)
  if (!ctx && action === 'list') return { groups: [], warnings: [] }
  if (!ctx) fail(translator(language)('Open a Git project with a commit first.', '커밋이 있는 Git 프로젝트를 먼저 여세요.'))
  if (action === 'preview' || action === 'stop') {
    const { openGallery, stopGallery } = await import('./choice-server.mjs')
    if (action === 'stop') return stopGallery(ctx)
    // A showcase is compared on its running prototypes: open their hub. The gallery links to the hubs,
    // so a remote window forwards their ports too.
    const hubs = await liveHubs(ctx)
    const hub = hubs.find(entry => 'showcase:' + entry.slug === id)
    if (hub) return { url: hub.url, forward: hub.ports }
    const forward = hubs.flatMap(entry => [Number(new URL(entry.url).port), ...entry.ports])
    return { ...await openGallery(ctx, { language, id }), ...(forward.length ? { forward } : {}) }
  }
  if (!actionTypes.includes(action) || (localOnly && action !== 'list')) fail('Invalid choices action')
  // An orchestrator settles wireframes and variants. Which Yammy candidate lands stays the owner's.
  if (action !== 'list') await refuseHeld(ctx.runtime, env, String(id).startsWith('yammy:') ? 'candidate' : 'choice')
  const run = () => processChoices(ctx, { action, id, revision, selected, why, localOnly, archived, env, signal: action === 'list' ? signal : undefined })
  if (localOnly) return run()
  return controlTransaction(path.join(ctx.runtime, 'choices', 'sync'), run)
}

export async function sketchAsset(targetRoot, id, revision, file) {
  const ctx = await context(targetRoot)
  if (!ctx || !id.startsWith('sketch:')) return null
  const { entries } = await readChoices(ctx, { localOnly: true, action: 'list' })
  const entry = entries.find(e => e.data.id === id && !e.data.archived && e.data.revision === revision)
  const blob = entry?.assets?.get(file)
  if (!blob || !/\.(?:html|svg|css)$/.test(file)) return null
  return git(ctx.root, ['cat-file', 'blob', blob], [128])
}
