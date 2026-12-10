// The author's side of a toolkit, read from the project it is distilled from.
// harvest: where finished work was corrected or leaned on — a later task naming an earlier one, a decision
// changed or rejected while the work went on, an option an unattended session did not take, a unit this
// device ran again. Read-only. The result is the whole record; the command prints a bounded reading list.
// One source: the working tree, plus this clone's copy of the inbox and this device's observation log.
// lint: every file the package ships, and with --source what of the source project must not ride along.
import { execFile } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { observeFile, readObservations } from './observe.mjs'
import { EXIT_LINE, INBOX_LINE, exploreValue, parseSsot, quoteFields, quoteLine, sections, splitRefs } from './spec-format.mjs'
import { UNFILLED, inspectToolkit, lintToolkit } from './toolkit-manifest.mjs'
import { briefInbox } from './vibe-brief.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'

const run = promisify(execFile)
const fail = (message, details) => { throw new SkillPackageError(message, details) }
const TASK_TOKEN = /\bT\d{3,}\b/g
// A chg mark: `<ID>✎` modified, `<ID>+` added, `<ID>-` removed.
const MARK = /\b([A-Z]{2,6}-\d+)(✎|\+|-(?![\w-]))/g
const REF = /^[A-Z]{2,6}(?:-\d+)?$/
const WHERE = ['title', 'goal', 'acceptance', 'impl notes']
const number = (id) => Number(id.slice(1))
const absent = (error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error }

function parseTask(text, file) {
  const head = text.match(/^# (T\d{3,})\s+(.*?)\s*$/m)
  if (!head) return null
  const fields = quoteFields(quoteLine(text) ?? ''), parts = sections(text)
  const body = (name) => (parts.get(name) ?? []).join('\n')
  const result = (key) => (parts.get('result') ?? []).map((line) => line.match(new RegExp(`^- ${key}:\\s*(.*)$`))?.[1]).find((value) => value !== undefined) ?? null
  return {
    id: head[1], title: head[2], file, st: (fields.get('st') ?? '').split('@')[0], date: (fields.get('st') ?? '').split('@')[1]?.slice(0, 6) ?? null,
    ssot: splitRefs(fields.get('ssot')), dep: splitRefs(fields.get('dep')), touches: splitRefs(fields.get('touches')), explore: exploreValue(fields.get('explore')),
    // The domain revision the task was written against, per domain it cites.
    base: new Map(splitRefs(fields.get('base')).map((entry) => entry.match(/^([A-Z]{2,6})@(\d+)$/)).filter(Boolean).map((entry) => [entry[1], Number(entry[2])])),
    exit: (parts.get('acceptance') ?? []).map((line) => line.trim()).find((line) => EXIT_LINE.test(line))?.replace(/^- \[.\] exit:\s*/, '') ?? null,
    text: { title: head[2], goal: body('goal'), acceptance: body('acceptance'), 'impl notes': body('impl notes') }, outcome: result('outcome'), limits: result('limits'),
  }
}

async function readTasks(root, deps) {
  const tasks = new Map()
  for (const directory of ['spec/tasks/done', 'spec/tasks']) {
    for (const name of (await deps.readdir(path.join(root, directory)).catch(absent) ?? []).filter((entry) => /^T\d{3,}\..*\.md$/.test(entry)).sort()) {
      const task = parseTask(await deps.readFile(path.join(root, directory, name), 'utf8'), `${directory}/${name}`)
      if (task && !tasks.has(task.id)) tasks.set(task.id, task)
    }
  }
  return tasks
}

// Every SSOT document: its decisions and each change its chg lines record, by decision.
async function readDecisions(root, deps) {
  const domains = new Map(), decisions = new Map(), changes = new Map()
  for (const name of (await deps.readdir(path.join(root, 'spec/ssot')).catch(absent) ?? []).filter((entry) => entry.endsWith('.md')).sort()) {
    const doc = parseSsot(await deps.readFile(path.join(root, 'spec/ssot', name), 'utf8'))
    if (!doc.title) continue
    domains.set(doc.title, { id: doc.title, rev: doc.rev })
    for (const [id, block] of doc.decisions) decisions.set(id, { id, domain: doc.title, file: `spec/ssot/${name}`, status: block.status, head: block.text.split('\n')[0].replace(/^-\s+\S+\s+\[.\]\s*/, '').trim(), block: block.text })
    for (const line of (doc.sections.get('chg')?.text ?? '').split('\n')) {
      const entry = line.match(/^- r(\d+) (\d{6}) (.*)$/)
      if (!entry) continue
      const marks = [...entry[3].matchAll(MARK)]
      const summaries = marks.map((mark, index) => {
        const rest = entry[3].slice(mark.index + mark[0].length, marks[index + 1]?.index ?? entry[3].length)
        return rest.slice(0, rest.search(/\s[·;]\s+(?=[A-Z]{2,6}-\d+)/) >>> 0).replace(/[\s·;,]+$/, '').trim()
      })
      // Marks written side by side share the summary that follows the last of them.
      for (let index = summaries.length - 2; index >= 0; index--) summaries[index] ||= summaries[index + 1]
      for (const [index, mark] of marks.entries()) {
        const list = changes.get(mark[1]) ?? changes.set(mark[1], []).get(mark[1])
        list.push({ rev: Number(entry[1]), date: entry[2], kind: mark[2] === '✎' ? 'modified' : mark[2] === '+' ? 'added' : 'removed', summary: summaries[index] })
      }
    }
  }
  for (const list of changes.values()) list.sort((a, b) => b.rev - a.rev)
  return { domains, decisions, changes }
}

// The sentence of `line` that holds the token at `index`.
function sentence(line, index) {
  const start = line.lastIndexOf('. ', index) + 1, end = line.indexOf('. ', index)
  return line.slice(start, end === -1 ? line.length : end + 1).replace(/^\s*(?:[-*]|\d+\.)?\s*(?:\[[ vx]\]\s*)?/, '')
}

// earlier task → the later tasks whose text names it (once per pair, the first place in WHERE order).
function namings(tasks) {
  const named = new Map()
  for (const later of tasks.values()) {
    const seen = new Set()
    for (const where of WHERE) {
      for (const line of later.text[where].split('\n')) {
        for (const token of line.matchAll(TASK_TOKEN)) {
          const earlier = tasks.get(token[0])
          if (!earlier || number(earlier.id) >= number(later.id) || seen.has(earlier.id)) continue
          seen.add(earlier.id)
          const list = named.get(earlier.id) ?? named.set(earlier.id, []).get(earlier.id)
          list.push({ by: later.id, where, text: sentence(line, token.index).replace(/\s+/g, ' ').trim() })
        }
      }
    }
  }
  return named
}

// Session reports keep what an unattended session decided (with the options it did not take) and what it
// parked, long after the owner cleared those lines from the inbox: every entry of their decided·parked sections.
async function readReports(root, deps) {
  const entries = []
  for (const name of (await deps.readdir(path.join(root, 'spec/reports')).catch(absent) ?? []).filter((entry) => /^\d{6}-.+\.md$/.test(entry)).sort()) {
    const parts = sections(await deps.readFile(path.join(root, 'spec/reports', name), 'utf8'))
    for (const kind of ['decided', 'parked']) {
      let open = null
      for (const line of parts.get(kind) ?? []) {
        if (/^- \S/.test(line)) { open = { file: `spec/reports/${name}`, date: name.slice(0, 6), kind, text: line.slice(2).trim() }; if (open.text !== '-') entries.push(open) }
        else if (open && /^\s+\S/.test(line)) open.text += ` ${line.trim()}`
      }
    }
  }
  // A report may carry an inbox line as it stood (`<date> <kind> <refs>: …`), and later reports repeat a line
  // that is still open: the line's own date and kind count, and its first report is where it is read.
  const seen = new Set()
  return entries.map((entry) => { const line = `- ${entry.text}`.match(INBOX_LINE); return line ? { ...entry, date: line[1], kind: line[2], text: `${line[3]}: ${line[4]}` } : entry })
    .filter((entry) => ['decided', 'parked'].includes(entry.kind) && !seen.has(entry.text) && seen.add(entry.text))
}
const ID_TOKEN = /\b(?:T\d{3,}|[A-Z]{2,6}-\d+)\b/g
// What a line is about: the IDs before its first colon, or every ID it names when it has no such subject.
const subject = (text) => { const head = text.slice(0, text.indexOf(': ') >>> 0).match(ID_TOKEN); return head ?? text.match(ID_TOKEN) ?? [] }

function taskIds(values) {
  const ids = new Set()
  for (const value of values) {
    const range = String(value).match(/^T(\d{3,})(?:\.\.T(\d{3,}))?$/)
    if (!range) fail(`--tasks 값은 T### 또는 T###..T###입니다: ${value}`)
    const from = Number(range[1]), to = Number(range[2] ?? range[1])
    if (to < from || to - from > 5000) fail(`--tasks 범위가 잘못됐습니다: ${value}`)
    for (let n = from; n <= to; n++) ids.add(`T${String(n).padStart(3, '0')}`)
  }
  return ids
}
const under = (file, prefix) => { const a = file.replace(/\/+$/, ''), b = prefix.replace(/\/+$/, ''); return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) }

// What this device saw of each task: units run, units that did not end ok, minutes. Null off a Git checkout.
async function deviceRecord(options, deps) {
  const workspace = await deps.workspace(options).catch(() => null)
  if (!workspace?.git) return null
  const units = new Map(), notes = []
  for (const event of await deps.observations(observeFile(runtimeRoot(workspace)))) {
    if (event.kind === 'note' && typeof event.text === 'string') notes.push({ date: String(event.at ?? '').slice(2, 10).replaceAll('-', ''), text: event.text })
    if (event.kind !== 'run' || event.role !== 'unit' || typeof event.task !== 'string') continue
    const entry = units.get(event.task) ?? units.set(event.task, { units: 0, failed: 0, ms: 0 }).get(event.task)
    entry.units++; entry.ms += Number(event.ms) || 0
    if (event.ok === false) entry.failed++
  }
  return { units, notes }
}

async function commitCounts(root, deps) {
  const subjects = await deps.git(root, ['log', '--format=%s']).catch(() => null)
  if (subjects === null) return null
  const counts = new Map()
  for (const line of subjects.split('\n')) for (const id of new Set(line.match(TASK_TOKEN) ?? [])) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
}

// gusta toolkit harvest [--match <text>...] [--ref <ID>...] [--tasks <T###|T###..T###>...] [--paths <prefix>...] [--top <n>]
// The result is the whole record (nothing clipped); the command prints a bounded reading list from it.
export async function toolkitHarvest(options = {}, injected = {}) {
  const deps = {
    readFile, readdir, workspace: inspectWorkspace, observations: readObservations, exists: (file) => stat(file).then(() => true, () => false),
    git: async (root, args) => (await run('git', ['-C', root, ...args], { maxBuffer: 256 * 1024 * 1024 })).stdout,
    // The owner's inbox as this clone has it: nothing fetched, nothing written.
    inbox: async (root) => (await briefInbox(root).catch(() => null))?.inbox ?? [], ...injected,
  }
  const root = path.resolve(options.targetRoot ?? process.cwd())
  const refs = [options.ref ?? []].flat(), paths = [options.paths ?? []].flat(), ids = taskIds([options.tasks ?? []].flat())
  // A word matches where a word starts ("rating" finds "ratings", not "operating").
  const words = [options.match ?? []].flat().map((word) => String(word).trim())
  if (words.some((word) => !word)) fail('--match 값은 찾을 낱말입니다.')
  const matchers = words.map((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu'))
  for (const ref of refs) if (!REF.test(ref)) fail(`--ref 값은 도메인(예: AUTH) 또는 결정 ID(예: AUTH-3)입니다: ${ref}`)
  const top = options.top === undefined ? 8 : Number(options.top)
  if (!Number.isInteger(top) || top < 1) fail('--top 값은 1 이상의 정수입니다.')
  const tasks = await readTasks(root, deps)
  if (!tasks.size) fail('spec/tasks에 태스크가 없습니다 — 끝낸 태스크가 있는 프로젝트에서 실행하세요.')
  const { domains, decisions, changes } = await readDecisions(root, deps)
  for (const ref of refs) if (!domains.has(ref.split('-')[0])) fail(`--ref ${ref}: spec/ssot에 ${ref.split('-')[0]} 도메인이 없습니다.`, [`도메인: ${[...domains.keys()].join(' ')}`])
  const named = namings(tasks), done = [...tasks.values()].filter((task) => task.st === 'done')
  const inGoal = (id) => (named.get(id) ?? []).filter((entry) => entry.where === 'title' || entry.where === 'goal').length
  if (!(refs.length + paths.length + ids.size + words.length)) {
    // No scope yet: one row per domain, so the author can choose one.
    const rows = [...domains.keys()].map((domain) => {
      const citing = done.filter((task) => task.ssot.some((id) => id.startsWith(`${domain}-`)))
      const own = [...decisions.values()].filter((decision) => decision.domain === domain)
      return {
        domain, tasks: citing.length, named: citing.filter((task) => inGoal(task.id) > 0).length, decisions: own.length,
        modified: [...changes].filter(([id]) => id.startsWith(`${domain}-`)).reduce((sum, [, list]) => sum + list.filter((change) => change.kind === 'modified').length, 0),
        rejected: own.filter((decision) => decision.status === 'rejected').length,
      }
    }).sort((a, b) => b.tasks - a.tasks || a.domain.localeCompare(b.domain))
    return { schemaVersion: 1, ok: true, scope: null, done: done.length, domains: rows, next: 'gusta toolkit harvest --match <낱말> — 낼 기능을 가리키는 낱말로 그 태스크와 결정을 찾는다. 결정을 알면 --ref <결정 ID|도메인>, 좁히려면 --paths <접두어>' }
  }
  const scope = done.filter((task) => (!refs.length || refs.some((ref) => task.ssot.some((id) => id === ref || id.startsWith(`${ref}-`))))
    && (!ids.size || ids.has(task.id)) && (!paths.length || paths.some((prefix) => task.touches.some((touch) => under(touch, prefix))))
    && (!matchers.length || matchers.some((matcher) => matcher.test(`${task.title}\n${task.text.goal}`))))
  const citedAll = new Map()
  for (const task of done) for (const id of task.ssot) citedAll.set(id, (citedAll.get(id) ?? 0) + 1)
  // A word names a feature before the author knows its decision: every decision whose text has the word,
  // first the one whose opening line says it soonest (its subject), then the one that says it most.
  const counters = words.map((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'giu'))
  const first = (text) => Math.min(...matchers.map((matcher) => text.search(matcher) >>> 0))
  const matched = [...decisions.values()].map((decision) => ({ id: decision.id, status: decision.status, head: decision.head, at: first(decision.head), hits: counters.reduce((sum, counter) => sum + (decision.block.match(counter) ?? []).length, 0), tasks: citedAll.get(decision.id) ?? 0 }))
    .filter((entry) => entry.hits).sort((a, b) => a.at - b.at || b.hits - a.hits || b.tasks - a.tasks || a.id.localeCompare(b.id, 'en', { numeric: true })).map(({ at, ...entry }) => entry)
  if (!scope.length) fail('그 범위에 끝난(done) 태스크가 없습니다.', [
    ...(matched.length ? [`그 낱말이 있는 결정: ${matched.slice(0, 8).map((entry) => `${entry.id}(태스크 ${entry.tasks})`).join(' ')} — --ref <결정 ID>로 범위를 잡으세요.`] : []),
    '범위 없이 gusta toolkit harvest를 실행하면 도메인별 태스크 수를 봅니다.'])
  const [device, commits, inbox, reports] = await Promise.all([deviceRecord({ targetRoot: root }, deps), commitCounts(root, deps), deps.inbox(root), readReports(root, deps)])
  const inScope = new Set(scope.map((task) => task.id))
  const entries = [...scope].sort((a, b) => number(a.id) - number(b.id)).map((task) => {
    const seen = device?.units.get(task.id)
    // A naming by a task of this scope is about this feature; one from outside is about another.
    const namedBy = (named.get(task.id) ?? []).map((naming) => ({ ...naming, inScope: inScope.has(naming.by) }))
      .sort((a, b) => b.inScope - a.inScope || WHERE.indexOf(a.where) - WHERE.indexOf(b.where) || number(a.by) - number(b.by))
    return {
      id: task.id, title: task.title, done: task.date, file: task.file, ssot: task.ssot, dep: task.dep, touches: task.touches, explore: task.explore, exit: task.exit,
      namedBy, namedInGoal: inGoal(task.id), commits: commits?.get(task.id) ?? null, units: seen?.units ?? null, failed: seen?.failed ?? null, minutes: seen ? Math.round(seen.ms / 60000) : null,
      outcome: task.outcome, limits: task.limits,
    }
  })
  const order = (list, keys) => list.sort((a, b) => { const x = keys(a), y = keys(b); for (const index of x.keys()) if (x[index] !== y[index]) return y[index] - x[index]; return number(a.id) - number(b.id) })
  const within = (entry, goal) => entry.namedBy.filter((naming) => naming.inScope && ['title', 'goal'].includes(naming.where) === goal).length
  // Corrected: a later task exists because of it, or this device ran it again. Reused: later tasks lean on it without correcting it.
  const corrected = order(entries.filter((entry) => entry.namedInGoal || entry.failed || (entry.units ?? 0) > 1), (entry) => [within(entry, true), entry.namedInGoal, entry.failed ?? 0, entry.units ?? 0, entry.commits ?? 0])
  const reused = order(entries.filter((entry) => entry.namedBy.length - entry.namedInGoal > 1), (entry) => [within(entry, false), entry.namedBy.length - entry.namedInGoal])
  const cited = new Map(), base = new Map()
  for (const task of scope) {
    for (const id of task.ssot) cited.set(id, (cited.get(id) ?? 0) + 1)
    for (const [domain, rev] of task.base) base.set(domain, Math.min(base.get(domain) ?? Infinity, rev))
  }
  // How much a decision is this scope's own: a rule every task cites is cited here too, but mostly elsewhere.
  const weight = (id) => cited.get(id) ** 2 / citedAll.get(id)
  const decided = [...cited].map(([id, count]) => {
    const decision = decisions.get(id), all = changes.get(id) ?? [], since = base.get(id.split('-')[0]) ?? Infinity
    // A change at or after the revision the scope's first task was written against happened while this work went on.
    const modified = all.filter((change) => change.kind === 'modified').map((change) => ({ rev: change.rev, date: change.date, summary: change.summary, during: change.rev >= since }))
    return { id, status: decision?.status ?? (all.some((change) => change.kind === 'removed') ? 'removed' : 'unknown'), head: decision?.head ?? null, file: decision?.file ?? null, block: decision?.block ?? null,
      tasks: count, of: citedAll.get(id), modified: modified.length, during: modified.filter((change) => change.during).length, changes: modified }
  }).sort((a, b) => refs.includes(b.id) - refs.includes(a.id) || weight(b.id) - weight(a.id) || b.during - a.during || a.id.localeCompare(b.id, 'en', { numeric: true }))
  // A whole-domain scope reads every dead end of the domain; a narrower one only those that are mostly its own.
  const whole = new Set(refs.filter((ref) => !ref.includes('-')))
  const mostly = (id) => cited.has(id) && cited.get(id) * 2 >= citedAll.get(id)
  const dead = (id) => whole.has(id.split('-')[0]) || refs.includes(id) || mostly(id)
  const rejected = [...decisions.values()].filter((decision) => decision.status === 'rejected' && dead(decision.id)).map((decision) => ({ id: decision.id, head: decision.head }))
  const removed = [...changes].filter(([id]) => dead(id)).flatMap(([id, list]) => list.filter((change) => change.kind === 'removed').map((change) => ({ id, rev: change.rev, date: change.date, summary: change.summary })))
  // Where the work went: a path that is gone was moved or deleted by a later task that touched it.
  const shared = new Map(), touched = new Map()
  for (const task of scope) for (const touch of new Set(task.touches)) shared.set(touch, [...(shared.get(touch) ?? []), task.id])
  for (const task of done) if (!inScope.has(task.id)) for (const touch of new Set(task.touches)) if (shared.has(touch)) touched.set(touch, [...(touched.get(touch) ?? []), task.id])
  const places = await Promise.all([...shared].map(async ([file, by]) => {
    const last = Math.max(...by.map(number)), later = (touched.get(file) ?? []).filter((id) => number(id) > last).sort((a, b) => number(a) - number(b))
    return { path: file, tasks: by.length, exists: /[*?{]/.test(file) ? null : await deps.exists(path.join(root, file)), later: later.length, lastLater: later.slice(-3) }
  }))
  // What an unattended session decided for the owner, with the options it did not take, and what it left open:
  // lines about a task in scope or a decision that is mostly this scope's.
  const own = new Set([...inScope, ...refs, ...[...cited.keys()].filter(mostly)])
  const about = (text) => [...new Set(subject(text))].filter((id) => own.has(id))
  const left = inbox.map((line) => String(line).trim().match(INBOX_LINE)).filter((entry) => entry && ['decided', 'parked'].includes(entry[2]) && entry[3].split(/\s+/).some((ref) => own.has(ref)))
    .map((entry) => ({ date: entry[1], kind: entry[2], refs: entry[3].split(/\s+/), text: entry[4] }))
  const reported = reports.map((entry) => ({ ...entry, refs: about(entry.text) })).filter((entry) => entry.refs.length)
  const notes = (device?.notes ?? []).filter((note) => (note.text.match(TASK_TOKEN) ?? []).some((id) => inScope.has(id))).map((note) => ({ date: note.date, text: note.text }))
  const dates = scope.map((task) => task.date).filter(Boolean).sort(), sorted = scope.map((task) => task.id).sort((a, b) => number(a) - number(b))
  return {
    schemaVersion: 1, ok: true,
    scope: { match: [options.match ?? []].flat(), ref: refs, tasks: [options.tasks ?? []].flat(), paths, count: scope.length, first: sorted[0], last: sorted.at(-1), from: dates[0] ?? null, to: dates.at(-1) ?? null },
    top, corrected: corrected.map((entry) => entry.id), reused: reused.map((entry) => entry.id), tasks: entries, decisions: decided, matched, rejected, removed, reports: reported, inbox: left,
    paths: places.sort((a, b) => b.tasks - a.tasks || a.path.localeCompare(b.path)),
    explore: entries.filter((entry) => entry.explore).map((entry) => ({ id: entry.id, title: entry.title, explore: entry.explore, exit: entry.exit, outcome: entry.outcome })),
    notes, device: { observed: Boolean(device && (device.units.size || device.notes.length)), commits: commits !== null },
    next: '위 태스크 파일(spec/tasks/done/)의 acceptance·result를 읽는다. 결정의 전문과 바뀐 이력 전부, 잘린 줄의 전체는 --json(decisions[].block·changes, reports[])에 있다. 지금 되는 값은 코드에 있다 — 건드린 경로에서 시작하고, 없어진 경로는 →의 태스크가 옮긴 곳을 따라간다. 낱말로 찾았으면 그 기능의 결정을 골라 --ref <결정 ID>로 다시 돌린다',
  }
}

// What a project that installs the kit does not have: the source project's task and decision IDs, its paths, its name.
async function sourceMarks(root, deps) {
  const tasks = await readTasks(root, deps), { decisions, changes } = await readDecisions(root, deps)
  if (!tasks.size && !decisions.size) fail(`--source ${root}: spec/tasks·spec/ssot를 읽지 못했습니다 — 툴킷을 뽑아 낸 프로젝트의 루트를 주세요.`)
  const paths = new Set()
  for (const file of (await deps.git(root, ['ls-files']).catch(() => '')).split('\n').filter((line) => line.includes('/'))) {
    paths.add(file)
    for (let directory = path.posix.dirname(file); directory.includes('/'); directory = path.posix.dirname(directory)) paths.add(directory)
  }
  // The project's own names: its package and its repository. A checkout folder is only a guess (a worktree is
  // often called by its branch), so it counts when nothing else names the project.
  const named = await deps.readFile(path.join(root, 'package.json'), 'utf8').then((text) => JSON.parse(text).name, () => null)
  const origin = (await deps.git(root, ['config', '--get', 'remote.origin.url']).catch(() => '')).trim().replace(/\.git$/, '').split(/[/:]/).pop()
  const known = [...(typeof named === 'string' ? [named, named.split('/').pop()] : []), origin].filter(Boolean)
  const names = [...new Set(known.length ? known : [path.basename(root)])].filter((name) => name.length >= 4)
  return { tasks: new Set(tasks.keys()), decisions: new Set([...decisions.keys(), ...changes.keys()]), paths, names }
}

async function textFiles(directory, skip, deps, found = []) {
  for (const entry of await deps.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (skip.has(file) || entry.name === '.git' || entry.name === 'node_modules') continue
    if (entry.isDirectory()) await textFiles(file, skip, deps, found)
    else if (entry.isFile() && (await deps.stat(file)).size <= 2 * 1024 * 1024) found.push(file)
  }
  return found
}
const shown = (hits, size) => [...hits.slice(0, size), ...(hits.length > size ? [`… 외 ${hits.length - size}곳`] : [])]
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// gusta toolkit lint <path> [--source <project dir>]: the package's own rules, every file it ships
// (the sample project aside, which is the kit's own), and with --source what must not ride along.
export async function toolkitLint(options = {}, injected = {}) {
  const deps = { readFile, readdir, stat, git: async (root, args) => (await run('git', ['-C', root, ...args], { maxBuffer: 256 * 1024 * 1024 })).stdout, ...injected }
  const result = await lintToolkit(options)
  if (!result.name) return result
  const kit = await inspectToolkit(options.path), source = options.source ? await sourceMarks(path.resolve(options.source), deps) : null
  // The sample project is the kit's own: its IDs, paths and name are not the source's. Its slots still have to be filled.
  const sample = typeof kit.manifest?.verify?.sample === 'string' ? path.join(kit.root, kit.manifest.verify.sample) : null
  // toolkit.json and the templates were read by the package check above.
  const checked = new Set(['toolkit.json', ...(Array.isArray(kit.manifest?.tasks) ? kit.manifest.tasks.map((task) => task?.template).filter((file) => typeof file === 'string').map((file) => path.normalize(file)) : [])])
  const names = source?.names.length ? new RegExp(`(?<![\\w-])(?:${source.names.map(escaped).join('|')})(?![\\w-])`, 'gi') : null
  const unfilled = [], ids = [], paths = [], named = []
  for (const file of (await textFiles(kit.root, new Set(), deps)).sort()) {
    const text = await deps.readFile(file, 'utf8'), relative = path.relative(kit.root, file), own = sample !== null && (file === sample || file.startsWith(`${sample}${path.sep}`))
    if (text.includes('\u0000')) continue
    for (const [index, line] of text.split('\n').entries()) {
      const at = `${relative}:${index + 1}`
      if (!checked.has(relative) && UNFILLED.test(line)) unfilled.push(`${at}: ${line.match(UNFILLED)[0]}`)
      if (!source || own) continue
      for (const token of new Set([...(line.match(TASK_TOKEN) ?? []).filter((id) => source.tasks.has(id)), ...[...line.matchAll(/\b[A-Z]{2,6}-\d+\b/g)].map((match) => match[0]).filter((id) => source.decisions.has(id))])) ids.push(`${at}: ${token}`)
      for (const token of new Set((line.match(/(?<![\w./@-])[\w.@-]+(?:\/[\w.@-]+)+/g) ?? []).map((token) => token.replace(/[.,]+$/, '')).filter((token) => source.paths.has(token)))) paths.push(`${at}: ${token}`)
      if (names) for (const token of new Set(line.match(names) ?? [])) named.push(`${at}: ${token}`)
    }
  }
  const errors = [...result.errors], warnings = [...result.warnings]
  if (unfilled.length) errors.push(`채우지 않은 골격 자리가 ${unfilled.length}곳 남아 있습니다.`, ...shown(unfilled, 20))
  if (ids.length) errors.push(`원본 프로젝트의 ID가 ${ids.length}곳에 남아 있습니다 — 구매자 프로젝트에는 없는 참조입니다. 그 규칙을 본문으로 옮겨 쓰고, 같은 툴킷의 태스크는 {{task.<key>}}로 가리키세요.`, ...shown(ids, 20))
  if (paths.length) warnings.push(`원본 프로젝트의 경로가 ${paths.length}곳에 있습니다 — 설치될 프로젝트의 경로는 intake로 받습니다: ${shown(paths, 8).join(' · ')}`)
  if (named.length) warnings.push(`원본 프로젝트의 이름이 ${named.length}곳에 있습니다: ${shown(named, 8).join(' · ')}`)
  const ok = !errors.length
  // Lint reads each file alone. What only a reader finds comes next.
  return { ...result, ok, errors, warnings, ...(ok ? { next: `lint는 파일을 하나씩만 봅니다. 다음 관문은 읽기입니다 — 패키지 폴더만 받은 새 세션이 설치된 프로젝트의 세션처럼 태스크를 의존 순서로 읽고, 구현을 막는 것(어디서도 주지 않는 입력·서로 어긋나는 두 곳·따를 수 없는 지시나 검사)을 찾습니다. 막는 것이 없으면 gusta toolkit verify ${options.path}(실제 세션 — 시간·토큰)` } : {}) }
}
