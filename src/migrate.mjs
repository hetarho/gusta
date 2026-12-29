import { readFile, writeFile, mkdir, readdir, rmdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import path from 'node:path'
import { inspectWorkspace, git, showMany } from './workspace.mjs'
import { moveLegacyCfg, parseSettings, stateCfg, applySettings, effectiveSettings, readGlobalSettings, SETTINGS, SETTINGS_FILE } from './settings.mjs'
import { metadata, withMetadata } from './frontmatter.mjs'
import { lintSpec } from './spec-lint.mjs'
import { getPackageInfo } from './package-info.mjs'
import { AGENT_CONFIG, LOCK_FILE, PACKAGE_NAME, skillRoots } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { SESSIONS_FILE, EMPTY_SESSIONS, readSessions, splitState, mergeSessions, applyEvent } from './coord-doc.mjs'
import { cliLine, gradedText } from './inbox-level.mjs'
import { INBOX_LINE, ISO_UTC, quoteFields, quoteLine, yymmdd } from './spec-format.mjs'
import { INPUT_REFUSED } from './adapter-input.mjs'
import { COORD_BRANCH, openCoord } from './coord-branch.mjs'

const execute = promisify(execFile)
const BUNDLED_FORMAT = new URL('../skills/gusta-create-architecture/assets/FORMAT.md', import.meta.url)
const CHANGELOG = new URL('../CHANGELOG.md', import.meta.url)

// An inbox entry that worked around the adapter input cap of releases before the built-in adapter
// paged a large brief, and the one line that answers all of them.
const OLD_CAP = /\b(?:1 ?MiB|1048576-char|input)(?: input)? (?:cap|limit)\b/i
export const CAP_NOTE = 'GUSTA now pages a brief over the adapter input cap inside the built-in adapter, so the workarounds these entries chose for that cap no longer apply: run vibe loop or work run without a command adapter, which keeps task run: routing, usage-limit waits, sign-in checks and reviewer routing. Resolve the entries once read.'
export const CAP_NOTE_KO = 'GUSTA의 내장 어댑터가 이제 입력 한도를 넘는 brief를 나눠 읽으므로, 이 줄들이 그 한도 때문에 고른 우회 방법은 더 필요하지 않다. 명령 어댑터 없이 vibe loop나 work run을 실행하면 태스크 run: 배정, 사용량 한도 대기, 로그인 확인, 리뷰어 배정이 유지된다. 읽은 뒤 이 줄들을 해소한다.'

// Structural changes between versions, applied in order to the texts a project keeps: spec/STATE.md
// (`state`), spec/SETTINGS.md (`settings`) and SESSIONS.md on the coordination branch (`sessions`;
// null or absent when there is no branch to hold it — not a Git checkout). `today` (YYMMDD) dates a
// line a migration adds. Each run is pure over those texts and idempotent: on already-migrated
// input it returns the input itself. Semantic merges (a project's own FORMAT edits) are reported,
// not guessed — see formatDrift and syncFormat.
export const MIGRATIONS = [
  {
    id: 'branch-settings',
    summary: 'STATE cfg push/plan → spec/SETTINGS.md land·push·plan',
    run(input) {
      const { state, settings } = input
      if (state === null) return input
      const moved = moveLegacyCfg(settings, state)
      return moved.state === state ? input : { ...input, ...moved }
    },
  },
  {
    id: 'sessions-branch',
    summary: `STATE active·inbox·log → ${SESSIONS_FILE} on the coordination branch`,
    // The sections leave STATE and join what the coordination document already holds: lines are
    // unioned and a session row both hold keeps the later `at`, so a run repeated after the
    // branch was written (and STATE was not) ends in the same two texts. A six-cell active row
    // gets `-` for branch and commit. Without a coordination document STATE keeps its sections.
    // `history` (movedBefore) is what the branch held before this run: a line any of its commits
    // ever had was moved already — by an earlier run or another checkout — and is not moved again
    // (the owner may have resolved it since); the old active rows move only into a branch that did
    // not exist yet (the sessions on an existing one beat again). Absent: nothing was moved before.
    run(input) {
      const { state, sessions } = input
      if (state === null || sessions === null || sessions === undefined) return input
      const split = splitState(state, movedOnce(input.history))
      if (!split.moved.length) return input
      return { ...input, state: split.state, sessions: split.sessions === EMPTY_SESSIONS ? sessions : mergeSessions('', sessions, split.sessions).text }
    },
  },
  {
    id: 'coordinator-names',
    summary: 'SETTINGS orchestrator google → agy, openrouter → off',
    run(input) {
      const { settings } = input
      if (settings === null || settings === undefined) return input
      const { renamed = [] } = parseSettings(settings)
      if (!renamed.length) return input
      return { ...input, settings: applySettings(settings, Object.fromEntries(renamed.map(({ key, to }) => [key, to]))) }
    },
  },
  {
    id: 'agent-check-expiry',
    summary: 'SETTINGS agent-check-expiry removed: a missing observation holds the landing and no session',
    run(input) {
      const { settings } = input
      if (settings === null || settings === undefined || !parseSettings(settings).unknown.includes('agent-check-expiry')) return input
      return { ...input, settings: applySettings(settings, {}, ['agent-check-expiry']) }
    },
  },
  {
    id: 'adapter-cap-notes',
    summary: `${SESSIONS_FILE} inbox entries that worked around the old adapter input cap → one suggest line`,
    // Sessions follow inbox precedents, and these lead them to wrap the built-in adapter or to
    // implement in the start conversation. The entries are the owner's to resolve: they stay, and
    // the note is added once — a note the branch ever held (resolved since) does not come back.
    run(input) {
      const { sessions } = input
      if (!sessions) return input
      const note = (line) => { const text = INBOX_LINE.exec(line.trim())?.[4]; return Boolean(text) && [CAP_NOTE, CAP_NOTE_KO].some((said) => text.endsWith(said)) }
      const inbox = readSessions(sessions).inbox
      if (inbox.some(note) || input.history?.lines?.some(note)) return input
      const old = inbox.filter((line) => /\badapter\b/i.test(line) && OLD_CAP.test(line) && !line.includes(INPUT_REFUSED))
      if (!old.length) return input
      const refs = [...new Set(old.flatMap((line) => INBOX_LINE.exec(line.trim())?.[3].split(/\s+/) ?? []))].filter((ref) => ref !== '-')
      const { about, ...parts } = cliLine('oldCapNotes', stateCfg(input.state ?? '').get('lang'), [CAP_NOTE, CAP_NOTE_KO])
      const line = `- ${input.today ?? yymmdd()} suggest ${refs.join(' ') || '-'}: ${gradedText(about, parts)}`
      return { ...input, sessions: applyEvent(sessions, { type: 'inbox-add', line }).text }
    },
  },
]

// What of STATE's session sections a migration takes, given the branch's history.
function movedOnce(history) {
  const seen = new Set((history?.lines ?? []).map((line) => line.trim()))
  return { rows: !history?.existed, line: (line) => !seen.has(line.trim()) }
}

// Every migration over one input → the texts they end in and what each one changed.
export function runMigrations(input) {
  let current = input
  const applied = []
  for (const migration of MIGRATIONS) {
    const next = migration.run(current)
    const changed = ['state', 'settings', 'sessions'].filter((key) => next[key] !== current[key])
    if (changed.length) applied.push({ id: migration.id, summary: migration.summary, changed })
    current = next
  }
  return { result: current, applied }
}

// The session sections a STATE text still carries and what each holds; `carries` is false when
// they are all empty (nothing for the coordination branch to take). dropped: what of it the
// branch's history says is not moved again (see sessions-branch).
export function sessionSections(state, history) {
  const count = (split) => {
    const held = readSessions(split.sessions)
    return Object.fromEntries(split.moved.map((section) => [section, section === 'active' ? held.active.length : held[section].length]))
  }
  const split = splitState(state)
  const all = count(split), taken = count(splitState(state, movedOnce(history)))
  const entry = (section, value) => section === 'active' ? { section, rows: value } : { section, lines: value }
  return { carries: split.sessions !== EMPTY_SESSIONS, sections: split.moved.map((section) => entry(section, all[section])),
    dropped: split.moved.filter((section) => all[section] > taken[section]).map((section) => entry(section, all[section] - taken[section])) }
}

// Package FORMAT lines the project lacks (new or reworded rules) and project lines the package
// no longer has (obsolete or the project's own), per section. The update skill merges them.
// With `previous` (the previously installed template, null when there is none) each project line
// gets its provenance: previousTemplate when byte-identical to a line of it, projectOwned
// otherwise, unknown without it.
export function formatDrift(packaged, project, previous) {
  const bySection = (text) => {
    const result = new Map()
    let section = '(top)'
    for (const line of text.split('\n')) {
      if (/^## /.test(line)) { section = line.slice(3).trim(); continue }
      if (/^\s*(- |\| )/.test(line)) result.set(line.trim(), { section, raw: line.replace(/\r$/, '') })
    }
    return result
  }
  const ours = bySection(packaged), theirs = bySection(project)
  const template = previous ? new Set(previous.split(/\r?\n/)) : null
  const provenance = (raw) => previous === undefined ? {} : { provenance: !template ? 'unknown' : template.has(raw) ? 'previousTemplate' : 'projectOwned' }
  const missing = [...ours].filter(([line]) => !theirs.has(line)).map(([line, { section }]) => ({ section, line }))
  const extra = [...theirs].filter(([line]) => !ours.has(line)).map(([line, { section, raw }]) => ({ section, line, ...provenance(raw) }))
  return { missing, extra }
}

// Index pairs (a → b) of one longest common subsequence of two line lists.
function common(a, b) {
  const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1])
  const pairs = new Map()
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.set(i++, j++)
    else if (rows[i + 1][j] >= rows[i][j + 1]) i++
    else j++
  }
  return pairs
}

const same = (a, b) => a.length === b.length && a.every((line, index) => line === b[index])
const find = (lines, part) => { for (let at = 0; at + part.length <= lines.length; at++) if (same(lines.slice(at, at + part.length), part)) return at; return -1 }

// Three-way line merge. Base lines both sides kept anchor the hunks between them.
function merge(base, ours, theirs) {
  const inOurs = common(base, ours), inTheirs = common(base, theirs), out = []
  let b = 0, o = 0, t = 0
  const hunk = (bEnd, oEnd, tEnd) => {
    const was = base.slice(b, bEnd), mine = ours.slice(o, oEnd), next = theirs.slice(t, tEnd)
    if (same(mine, was)) return out.push(...next)
    if (same(next, was)) return out.push(...mine)
    // Both changed. The project's lines stay; base lines it still holds whole become the bundled
    // ones, and lines both inserted here are both kept (once).
    const at = was.length ? find(mine, was) : find(mine, next) < 0 ? 0 : -1
    out.push(...at < 0 ? mine : [...mine.slice(0, at), ...next, ...mine.slice(at + was.length)])
  }
  for (let index = 0; index < base.length; index++) {
    if (!inOurs.has(index) || !inTheirs.has(index)) continue
    hunk(index, inOurs.get(index), inTheirs.get(index))
    out.push(base[index]); b = index + 1; o = inOurs.get(index) + 1; t = inTheirs.get(index) + 1
  }
  hunk(base.length, ours.length, theirs.length)
  return out
}

// The project FORMAT with the lines it still has as the previously installed template had them
// replaced by the bundled template (a three-way merge, that template as the base): a line the
// project wrote or changed is never replaced or removed, and a template line it deleted does not
// come back. Pure. A merge that would not give back its own result on a second run is not applied
// (the project text returns), so a synced text always returns unchanged.
export function syncFormat(previous, project, packaged) {
  // When the template first adopts YAML, merge into the project's own header.
  if (metadata(project, 'format').present && !metadata(previous, 'format').present && metadata(packaged, 'format').present) {
    previous = withMetadata(previous, 'format')
    project = withMetadata(project, 'format')
  }
  const [base, ours, incoming] = [previous, project, packaged].map((text) => text.split(/\r?\n/))
  // An owner may already have documented a newly introduced setting. Keep
  // that rule and let formatDrift report the difference for review.
  const settingKey = (line) => /^  - `([\w-]+)`/.exec(line)?.[1]
  const existing = new Set(ours.map(settingKey).filter((key) => key && Object.hasOwn(SETTINGS, key)))
  for (const line of base) existing.delete(settingKey(line))
  const theirs = incoming.filter((line) => !existing.has(settingKey(line)))
  const merged = merge(base, ours, theirs)
  const text = merged.join(project.includes('\r\n') ? '\r\n' : '\n')
  return text !== project && same(merge(base, merged, theirs), merged) ? text : project
}

const TEMPLATE = 'gusta-create-architecture/assets/FORMAT.md'
const digest = (text) => createHash('sha256').update(text).digest('hex')

// The FORMAT template of the install before the running version, from Git — no network. An
// install is committed with its lock file (gusta-update's install commit), so one commit holds the
// installed copy and the SHA-256 the installer recorded for it. Candidates, newest first: HEAD,
// then — when HEAD's lock already names the running version — the state before each commit that
// changed the lock. The first whose lock names another version is the previous install; its copy
// counts only when it matches the recorded hash (an unmodified package copy).
// Limits: a project that does not commit its installed skills and lock, or committed an edited
// copy, has none (provenance unknown, nothing replaced). Installs before that one are not
// consulted: lines only they had count as the project's own — reported, never replaced.
export async function previousTemplate(root, running, { show = (specs) => showMany(root, specs), log = () => git(root, ['log', '--format=%H', '-n', '20', 'HEAD', '--', LOCK_FILE], [128]) } = {}) {
  const copies = skillRoots().map((prefix) => `${prefix}/${TEMPLATE}`)
  const revs = ['HEAD']
  for (let index = 0; index < revs.length; index++) {
    const [lockText, ...texts] = await show([`${revs[index]}:${LOCK_FILE}`, ...copies.map((file) => `${revs[index]}:${file}`)])
    let lock
    try { lock = JSON.parse(lockText ?? 'null') } catch { return { reason: 'invalid-lock' } }
    if (lock?.packageName !== PACKAGE_NAME || !lock.files || typeof lock.files !== 'object') return { reason: 'no-lock' }
    if (lock.packageVersion === running) {
      if (!index) revs.push(...((await log()) ?? '').split('\n').filter(Boolean).map((commit) => `${commit}^`))
      continue
    }
    const found = copies.findIndex((file, at) => {
      const expected = lock.files[file]?.sha256, text = texts[at]
      if (!expected || typeof text !== 'string') return false
      // As in the installer, a Git checkout may have changed only line endings.
      return expected === digest(text) || (text.includes('\r\n') && expected === digest(text.replaceAll('\r\n', '\n')))
    })
    const version = lock.packageVersion ?? null
    return found < 0 ? { reason: 'no-unmodified-copy', version } : { version, source: `${revs[index]}:${copies[found]}`, text: texts[found] }
  }
  return { reason: 'no-previous-version' }
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const REPORTS = 'spec/reports'
const REPORTS_REMOVED = { id: 'reports-removed', summary: 'spec/reports/ session reports removed: Git history keeps them' }

// Which session reports of an older version go and which stay, with the reason. One goes when Git
// history holds it as it is on disk and its run is over: closed, or open with no session of its tag
// in `sessions` (SESSIONS.md). unsynced: why the remote's sessions could not be read — another clone's
// session may then run unseen, so every open report stays. Reads only.
async function planReports(root, { tracked, sessions, unsynced }) {
  const names = await readdir(path.join(root, REPORTS)).catch((error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error })
  const files = names.filter((name) => name.endsWith('.md')).sort().map((name) => `${REPORTS}/${name}`)
  const plan = { removed: [], kept: [] }
  if (!files.length) return plan
  const list = async (...args) => tracked ? (await git(root, args)).split('\0').filter(Boolean) : []
  const known = new Set(await list('ls-files', '-z', '--', REPORTS))
  // `XY <path>`: a change in the index counts like one in the file.
  const changed = new Set((await list('status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--', REPORTS)).map((entry) => entry.slice(3)))
  const running = new Set(readSessions(sessions ?? '').active.map((row) => row.tag))
  const reasonToKeep = async (file) => {
    if (!known.has(file)) return 'untracked'
    if (changed.has(file)) return 'uncommitted change'
    const to = quoteFields(quoteLine(await readFile(path.join(root, file), 'utf8')) ?? '').get('to')
    if (ISO_UTC.test(to ?? '')) return null
    if (to !== '-') return 'no readable to: field, so it may still be open'
    const tag = path.basename(file).match(/^\d{6}-([A-Za-z0-9]{2,8})\.md$/)?.[1]
    if (!tag) return 'open (to:-) and its name holds no session tag'
    if (running.has(tag)) return `open (to:-) and session ${tag} is registered`
    return unsynced ? `open (to:-) and the remote's sessions could not be read (${unsynced})` : null
  }
  for (const file of files) {
    const reason = await reasonToKeep(file)
    if (reason) plan.kept.push({ file, reason })
    else plan.removed.push(file)
  }
  return plan
}

// Through Git, so the caller commits the removal with the rest. Only an empty folder goes.
async function removeReports(root, files) {
  if (files.length) await git(root, ['--literal-pathspecs', 'rm', '--quiet', '--', ...files])
  await rmdir(path.join(root, REPORTS)).catch((error) => { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error.code)) throw error })
}

const counted = (entry) => `${entry.section} ${entry.rows ?? entry.lines}${entry.rows === undefined ? '줄' : '행'}`

// gusta migrate [--dry-run]: apply every pending migration, the removal of saved session reports
// (planReports; result `reports` names what stays and why) and the FORMAT sync (syncFormat over
// deps.previousFormat(root), default previousTemplate), then report the FORMAT drift left, unset
// settings and lint. The caller reviews and commits (spec/ only). deps.coord opens the
// coordination branch (openCoord's signature); deps.history(store) → { existed, lines } is what
// that branch held before (default store.history(): its log here and on the remote).
// SESSIONS.md is an input like the files: read from the coordination branch — synced with the
// remote first, so a checkout that never fetched it does not start a second history — and written
// there before any file: once STATE loses its session sections that branch holds their only copy.
// A run that dies in between leaves the lines in both, and the next one ends in the same texts;
// so does a run in another checkout whose STATE still has the sections (see sessions-branch).
// --dry-run writes neither (and reads the branch as last fetched). A target that is not a Git
// checkout has no branch to move them to: that migration is skipped and STATE keeps the sections.
export async function migrateSpec(options = {}, deps = {}) {
  const workspace = await inspectWorkspace(options)
  const root = workspace.git?.root ?? workspace.targetRoot
  const files = { state: path.join(root, 'spec/STATE.md'), settings: path.join(root, SETTINGS_FILE) }
  const disk = { state: await readOptional(files.state), settings: await readOptional(files.settings) }
  if (disk.state === null) throw new SkillPackageError('spec/STATE.md가 없습니다. 새 프로젝트는 gusta-create-architecture로 시작하세요.')
  // Invalid owner choices are evidence to preserve, not absent keys for a migration to fill.
  const global = await readGlobalSettings()
  const before = effectiveSettings(disk.settings, disk.state, global)
  const invalidInput = before.errors.length > 0
  const chosen = (key, fallback) => before.settings.find((entry) => entry.key === key)?.value ?? fallback
  const coord = invalidInput || !workspace.git ? null
    : await (deps.coord ?? openCoord)({ cwd: root, branch: chosen('coord', COORD_BRANCH), push: chosen('coord-push', true) !== false })
  // Migrations over the coordination document read what the remote holds. A sync that cannot reach
  // the remote, or cannot take it in, leaves the branch as last fetched.
  const taken = coord?.sync && !options.dryRun ? await coord.sync().catch(() => ({ reason: 'sync-failed' })) : null
  // Without a remote, or a branch on it, no other clone shares its sessions: what is here is all.
  const unsynced = taken?.reason && !['disabled', 'no-remote', 'remote-branch-missing'].includes(taken.reason) ? taken.reason : null
  const held = coord ? await coord.read() : { commit: null, text: null }
  const historyOf = async () => deps.history ? deps.history(coord) : coord.history ? coord.history() : { existed: held.commit !== null, lines: [] }
  const history = coord ? await historyOf() : undefined
  const today = yymmdd(new Date(deps.now?.() ?? Date.now()))
  const original = { ...disk, today, sessions: held.text, ...(history ? { history } : {}) }
  const { result: current, applied: ran } = invalidInput ? { result: original, applied: [] } : runMigrations(original)
  const settings = effectiveSettings(current.settings, current.state, global)
  const ok = !settings.errors.length
  const place = { ...Object.fromEntries(Object.entries(files).map(([key, file]) => [key, path.relative(root, file)])), sessions: `${coord?.branch}:${SESSIONS_FILE}` }
  const applied = ok ? ran.map(({ id, summary, changed }) => ({ id, summary, files: changed.map((key) => place[key]) })) : []
  const changed = new Set(ok ? ran.flatMap((entry) => entry.changed) : [])
  const formatFile = path.join(root, 'spec/FORMAT.md'), projectFormat = await readOptional(formatFile)
  const packaged = projectFormat === null ? null : await readFile(BUNDLED_FORMAT, 'utf8')
  const prior = projectFormat === null ? null : !workspace.git ? { reason: 'not-git' }
    : await (deps.previousFormat ?? (async (at) => previousTemplate(at, (await getPackageInfo()).version)))(root)
  const synced = ok && prior?.text ? syncFormat(prior.text, projectFormat, packaged) : projectFormat
  if (synced !== projectFormat) applied.push({ id: 'format-template', summary: 'spec/FORMAT.md lines as the previous template had them → the bundled template', files: ['spec/FORMAT.md'] })
  const reports = ok ? await planReports(root, { tracked: Boolean(workspace.git), sessions: current.sessions, unsynced }) : null
  if (reports?.removed.length) applied.push({ ...REPORTS_REMOVED, files: reports.removed })
  const found = ok ? sessionSections(disk.state, history) : { carries: false, sections: [], dropped: [] }
  let commit = held.commit, published = null
  if (!options.dryRun && ok) {
    if (changed.has('sessions')) {
      // The branch may have moved since it was read: the same migrations run on what it holds now.
      const ids = ran.filter((entry) => entry.changed.includes('sessions')).map((entry) => entry.id).join(', ')
      commit = (await coord.update(async (text, at) => runMigrations({ ...disk, today, sessions: text, history: at.commit === held.commit ? history : await historyOf() }).result.sessions, { message: `gusta: migrate ${ids}` })).commit
    }
    for (const key of Object.keys(files).filter((name) => changed.has(name))) {
      await mkdir(path.dirname(files[key]), { recursive: true })
      await writeFile(files[key], current[key])
    }
    if (synced !== projectFormat) await writeFile(formatFile, synced)
    // Other clones read the moved or added lines from the remote (SETTINGS coord-push); a run
    // repeated after a failure publishes too. publish never throws: its answer is reported.
    if (coord && (found.carries || changed.has('sessions'))) {
      const sent = await coord.publish()
      published = { pushed: sent.pushed, reason: sent.reason ?? null, error: sent.error ?? null, lost: sent.lost ?? [] }
      if (sent.commit) commit = sent.commit
    }
    await removeReports(root, reports.removed)
  }
  const dropped = coord ? found.dropped : []
  const sessions = !ok ? null : {
    branch: coord?.branch ?? null, moved: coord ? found.sections : [], commit: coord ? commit : null, published, skipped: coord ? null : 'not-git', ...(dropped.length ? { dropped } : {}),
    note: !found.sections.length ? 'STATE에 옮길 세션 섹션(active·inbox·log)이 없습니다.'
      : !coord ? `Git checkout이 아니어서 STATE의 ${found.sections.map((entry) => entry.section).join('·')}를 옮기지 않았습니다 — 조정 브랜치는 Git 저장소에만 둘 수 있습니다.`
      : `조정 브랜치 ${coord.branch}의 ${SESSIONS_FILE}로 ${options.dryRun ? '옮길 예정입니다' : '옮겼습니다'}: ${found.sections.map(counted).join(' · ')}.${dropped.length ? ` 그중 이미 조정 브랜치에 있던(그 뒤 해소된 것 포함) 줄과, 브랜치가 이미 있어 세션이 다시 등록할 옛 active 행은 옮기지 않았습니다: ${dropped.map(counted).join(' · ')}.` : ''}`,
  }
  // The drift left once the sync is written (--dry-run too): what the update skill still reviews.
  const { text: _text, ...previous } = prior ?? {}
  const format = projectFormat === null ? { missing: [], extra: [], absent: true } : { previous, ...formatDrift(packaged, synced, prior.text ?? null) }
  const lint = options.dryRun || !ok ? null : await lintSpec({ targetRoot: root })
  return { schemaVersion: 1, ok, dryRun: Boolean(options.dryRun), applied, sessions, reports, format, unset: settings.unset, settingsErrors: settings.errors,
    lint: lint && { ok: lint.ok, errors: lint.errors, warnings: lint.warnings } }
}

const parts = (version) => version.split('.').map(Number)
const newer = (a, b) => {
  const [x, y] = [parts(a), parts(b)]
  for (let index = 0; index < 3; index++) if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) > (y[index] ?? 0)
  return false
}

// CHANGELOG sections after `since` up to `until` (inclusive), newest first, each bullet cut to its
// first sentence: what the update skill reports as changed behavior.
export function changesSince(changelog, since, until) {
  const result = []
  let current = null
  for (const line of changelog.split('\n')) {
    const heading = line.match(/^## (\d+\.\d+\.\d+)\s*$/)
    if (heading) { current = (!since || newer(heading[1], since)) && (!until || !newer(heading[1], until)) ? { version: heading[1], items: [] } : null; if (current) result.push(current); continue }
    if (/^## /.test(line)) { current = null; continue }
    if (current && line.startsWith('- ')) current.items.push(line.slice(2).split(/(?<=\.)\s/)[0].slice(0, 240))
  }
  return result
}

// gusta outdated: the version this project installed (lock file), the one running,
// and the newest on npm, plus the running package's CHANGELOG since the installed version.
// A failed npm lookup is reported, not fatal.
export async function packageVersions(options = {}, { view = (name) => execute('npm', ['view', name, 'version'], { encoding: 'utf8', timeout: 30000 }).then((result) => result.stdout.trim()) } = {}) {
  const workspace = await inspectWorkspace(options)
  const root = workspace.git?.root ?? workspace.targetRoot
  const lock = await readOptional(path.join(root, LOCK_FILE))
  let metadata
  try { metadata = JSON.parse(lock ?? 'null') } catch { metadata = null }
  // Older locks have only packageVersion. After a partial update, report
  // changes from the oldest installed agent so no migration is missed.
  const agentVersions = {}
  for (const agent of Object.keys(AGENT_CONFIG)) {
    const version = metadata?.agentVersions?.[agent]
    if (typeof version === 'string') agentVersions[agent] = version
  }
  const versions = Object.values(agentVersions)
  const installed = versions.length ? versions.reduce((a, b) => newer(a, b) ? b : a)
    : typeof metadata?.packageVersion === 'string' ? metadata.packageVersion : null
  const mixed = new Set(versions).size > 1
  const running = (await getPackageInfo()).version
  let latest = null, error = null
  try { latest = await view(PACKAGE_NAME) } catch (caught) { error = (caught.stderr || caught.message || '').trim().slice(-300) }
  const changes = installed ? changesSince(await readOptional(CHANGELOG) ?? '', installed, running) : []
  return { schemaVersion: 1, ok: true, installed, agentVersions, mixed, running, latest, outdated: mixed || Boolean(latest && (!installed || newer(latest, installed))), changes, error }
}
