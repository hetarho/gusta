// Plan data owns the words. Only this boundary assigns numbers and writes documents.
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { commitTree } from './commit-tree.mjs'
import { SkillPackageError } from './errors.mjs'
import { metadata } from './frontmatter.mjs'
import { controlTransaction, readJSON } from './loop-control.mjs'
import { readInOrder } from './read-in-order.mjs'
import { runRemote } from './session-publish.mjs'
import { specSource } from './spec-context.mjs'
import { DECISION_HEAD, DECISION_STATUS, parseSsot, rowCells, RUN, sections, SESSION_TAG, tableRows, TASK_ID, TASK_KINDS, yymmdd } from './spec-format.mjs'
import { lintSpec } from './spec-lint.mjs'
import { parseState, renderState, updateTaskNext } from './state-doc.mjs'
import { dependencyErrors, LANE, laneErrors, laneValue } from './task-graph.mjs'
import { reserveTaskIds, RESERVATION_PREFIX } from './vibe-plan.mjs'
import { vibeSession } from './vibe-session.mjs'
import { touchesErrors } from './work-policy.mjs'
import { git, gitInput, inspectWorkspace, withGitEnv } from './workspace.mjs'

const STATE = 'spec/STATE.md'
const DOMAIN = /^[A-Z]{2,6}$/
const DECISION = /^[A-Z]{2,6}-\d+$/
const schema = {
  schemaVersion: 1,
  decisions: [{ key: 'optional alias', id: 'existing ID OR use domain', domain: 'existing domain for an addition',
    base: 'integer revision read', status: 'o (default), ? or x', text: 'one line', points: 'optional array of lines or {text, points}', change: 'one line, old→new for edits' }],
  tasks: [{ key: 'unique alias', title: 'one line', slug: 'optional kebab-case', decisions: ['ID or alias'], dep: 'optional array of task IDs or aliases',
    touches: 'optional array of paths', lane: 'optional kebab-case', run: 'optional tool/model@effort', kind: `optional string, one of: ${TASK_KINDS.join(', ')}`, goal: 'one line',
    acceptance: ['one line per check'], notes: 'optional array of strings' }],
}
const example = { schemaVersion: 1,
  decisions: [{ key: 'limit', domain: 'ARCH', base: 1, text: 'Keep the last ten entries.', change: 'Bound the history.' }],
  tasks: [{ key: 'trim', title: 'Limit history', decisions: ['limit'], goal: 'Keep recent entries.', acceptance: ['Unit test retains the newest ten entries.'] }] }

const unique = items => [...new Set(items)]
const domainOf = id => id.split('-')[0]
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))

// Collect shape errors without losing the other records needed for reference and cycle diagnostics.
// The fixed field order and explicit defaults also give equivalent JSON the same receipt.
function normalize(data, errors) {
  function record(value, shape, at) {
    if (!isObject(value)) { errors.push(`${at}: expected an object`); return {} }
    for (const field of Object.keys(value)) if (!Object.hasOwn(shape, field)) errors.push(`${at}.${field}: unknown field`)
    return value
  }
  function line(value, at, multiline = false) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0') || (!multiline && /[\r\n\u2028\u2029]/.test(value))) {
      errors.push(`${at}: expected ${multiline ? 'text' : 'one non-empty line'}`)
      return ''
    }
    return value.replace(/\r\n?/g, () => '\n')
  }
  function list(value, at, required = false) {
    if (value === undefined && !required) return []
    if (!Array.isArray(value) || (required && !value.length)) {
      errors.push(`${at}: expected ${required ? 'a non-empty' : 'an'} array`)
      return []
    }
    return value
  }
  function points(values, at) {
    return list(values, at).map((point, i) => {
      const here = `${at}[${i}]`
      if (typeof point === 'string') return { text: line(point, here), points: [] }
      const item = record(point, { text: '', points: [] }, here)
      return { text: line(item.text, here + '.text'), points: points(item.points, here + '.points') }
    })
  }
  function alias(value, at, seen, pattern) {
    const key = line(value, at)
    if (seen.has(key) || pattern.test(key)) errors.push(`${at}: duplicate or ambiguous key ${key}`)
    seen.add(key)
    return key
  }
  const plan = record(data, schema, 'plan')
  if (plan.schemaVersion !== 1) errors.push('schemaVersion: expected 1')
  const decisionKeys = new Set(), taskKeys = new Set(), edited = new Set()
  const decisions = list(plan.decisions, 'decisions').map((value, index) => {
    const at = `decisions[${index}]`, item = record(value, schema.decisions[0], at)
    const key = item.key === undefined ? null : alias(item.key, at + '.key', decisionKeys, DECISION)
    if ((item.id === undefined) === (item.domain === undefined)) errors.push(at + ': supply either id or domain')
    const id = item.id === undefined ? null : line(item.id, at + '.id')
    const domain = id === null ? line(item.domain, at + '.domain') : domainOf(id)
    if (!DOMAIN.test(domain) || (id !== null && !DECISION.test(id))) errors.push(`${at}: invalid decision ${id ?? domain}`)
    if (id && edited.has(id)) errors.push(`${at}: duplicate decision ${id}`)
    if (id) edited.add(id)
    const base = item.base, status = item.status === undefined ? 'o' : item.status
    if (!Number.isSafeInteger(base) || base < 1) errors.push(at + '.base: expected a positive revision')
    if (typeof status !== 'string' || !Object.hasOwn(DECISION_STATUS, status)) errors.push(at + '.status: expected o, ? or x')
    return { key, id, domain, base, status, text: line(item.text, at + '.text'), points: points(item.points, at + '.points'), change: line(item.change, at + '.change') }
  })
  const tasks = list(plan.tasks, 'tasks').map((value, index) => {
    const at = `tasks[${index}]`, item = record(value, schema.tasks[0], at)
    const lines = (field, required) => list(item[field], at + '.' + field, required).map((v, i) => line(v, `${at}.${field}[${i}]`, field === 'notes'))
    const key = alias(item.key, at + '.key', taskKeys, TASK_ID)
    const optional = field => item[field] === undefined ? '-' : line(item[field], at + '.' + field)
    const slug = item.slug === undefined ? (LANE.test(key) ? key : 'task') : optional('slug')
    const lane = optional('lane'), kind = optional('kind'), run = optional('run')
    if (!LANE.test(slug)) errors.push(at + '.slug: expected kebab-case')
    if (kind !== '-' && !TASK_KINDS.includes(kind)) errors.push(at + '.kind: invalid task kind')
    if (run !== '-' && !RUN.test(run)) errors.push(at + '.run: expected tool/model@effort')
    const touches = typeof item.touches === 'string' ? optional('touches').split(/\s+/) : lines('touches')
    for (const file of touches) if (/[\s|,]/.test(file) || touchesErrors(file).length) errors.push(`${at}.touches: invalid path ${file}`)
    return { key, slug, title: line(item.title, at + '.title'), decisions: lines('decisions', true), dep: lines('dep'),
      touches, lane, run, kind, goal: line(item.goal, at + '.goal'), acceptance: lines('acceptance', true), notes: lines('notes') }
  })
  if (!decisions.length && !tasks.length) errors.push('Supply decisions or tasks.')
  if (tasks.length > 50) errors.push('tasks: at most 50 per reservation')
  return { decisions, tasks }
}

const pointLines = (points, indent = '  ') => points.flatMap(point => [`${indent}- ${point.text}`, ...pointLines(point.points, indent + '  ')])
const bodyOf = item => [`[${item.status}] ${item.text}`, ...pointLines(item.points)].join('\n')
const decisionBody = block => block.text.replace(DECISION_HEAD, (_, domain, number, status) => `[${status}]`)

async function readPlanSource(source, plan, errors) {
  const state = await source.read(STATE)
  if (!state) throw new SkillPackageError('Missing spec/STATE.md')
  const parts = sections(state)
  for (const name of ['tasks', 'next', 'ssot']) if (!parts.has(name)) errors.push(`STATE.md: missing ## ${name}`)
  const rows = new Map(tableRows(parts.get('ssot')).map(row => [row[0], row]))
  const domains = new Map()
  const names = unique([...plan.decisions.map(d => d.domain), ...plan.tasks.flatMap(t => t.decisions.filter(id => DECISION.test(id)).map(domainOf))])
  for (const name of names) {
    if (!DOMAIN.test(name)) continue
    const file = `spec/ssot/${name}.md`
    const content = rows.has(name) && await source.read(file)
    if (!content) { errors.push(`Unknown domain ${name}`); continue }
    const doc = parseSsot(content)
    if (!doc.rev || doc.rev !== Number(rows.get(name)[1]) || !doc.sections.has('decisions') || !doc.sections.has('chg')) errors.push(`${file}: invalid sections or revision`)
    domains.set(name, { name, file, content, doc, row: rows.get(name), changes: [], rev: doc.rev })
  }
  const ids = async folder => new Set((await source.list(folder)).map(file => file.match(/^(T\d{3,})\..+\.md$/)?.[1]).filter(Boolean))
  const active = await ids('spec/tasks'), done = await ids('spec/tasks/done')
  return { state, domains, existing: new Set([...active, ...done]) }
}

function resolveDecisions(plan, domains, errors) {
  const aliases = new Map(), ids = []
  for (const domain of domains.values()) {
    const { doc, name } = domain
    const standing = new Map([...doc.decisions.values()].map(block => [decisionBody(block), block.id]))
    let number = Math.max(0, ...[...doc.decisions.values()].map(block => block.number))
    const items = [...plan.decisions.entries()].filter(([, item]) => item.domain === name)
    // Resolve edits first so additions can also reuse their final wording.
    for (const [index, item] of items.sort(([, a], [, b]) => Number(!!b.id) - Number(!!a.id))) {
      if (item.base !== doc.rev && Number.isSafeInteger(item.base)) {
        const since = doc.sections.get('chg')?.text.split('\n').filter(line => Number(line.match(/^-\s+r(\d+)\b/)?.[1]) > item.base)
        errors.push(`${name}: stale base r${item.base}, current r${doc.rev}. ${since?.join(' ') ?? ''}`)
      }
      const previous = doc.decisions.get(item.id)
      if (item.id && !previous) { errors.push(`Unknown decision ${item.id}`); continue }
      if (typeof item.status !== 'string') continue
      const body = bodyOf(item)
      const id = item.id ?? standing.get(body) ?? `${name}-${++number}`
      ids[index] = id
      if (item.key) aliases.set(item.key, id)
      if (previous ? decisionBody(previous) === body : standing.has(body)) continue
      if (previous) standing.delete(decisionBody(previous))
      standing.set(body, id)
      const mark = id + (!previous ? '+' : item.status === 'x' ? '-' : '✎')
      const change = mark.endsWith('✎') && !item.change.includes('→')
        ? `${item.change} (${decisionBody(previous).split('\n').join(' ')}→${body.split('\n').join(' ')})` : item.change
      domain.changes.push({ id, previous, mark, change, block: `- ${id} ${body}` })
    }
    if (domain.changes.length) domain.rev++
  }
  for (const task of plan.tasks) {
    task.decisions = unique(task.decisions.map(ref => {
      if (aliases.has(ref)) return aliases.get(ref)
      if (!domains.get(domainOf(ref))?.doc.decisions.has(ref)) errors.push(`${task.key}: unknown decision ${ref}`)
      return ref
    }))
  }
  return ids
}

function previewIds(tasks, existing, errors) {
  const max = Math.max(0, ...[...existing].map(id => Number(id.slice(1))))
  const width = Math.max(3, String(max + tasks.length).length)
  const ids = tasks.map((_, i) => 'T' + String(max + i + 1).padStart(width, '0'))
  const aliases = new Map(tasks.map((task, i) => [task.key, ids[i]]))
  const graph = new Map(), lanes = new Map()
  for (const [i, task] of tasks.entries()) {
    const deps = []
    for (const ref of task.dep) {
      if (aliases.has(ref)) deps.push(aliases.get(ref))
      else if (!existing.has(ref)) errors.push(`${task.key}: unknown dependency ${ref}`)
    }
    graph.set(ids[i], deps)
    lanes.set(ids[i], laneValue(task.lane))
  }
  const names = new Map(tasks.map((task, i) => [ids[i], task.key]))
  for (const error of [...dependencyErrors(graph, existing), ...laneErrors(lanes, graph)]) {
    errors.push(error.replace(/T\d{3,}/g, id => names.get(id) ?? id))
  }
  return ids
}

const eolOf = content => content.includes('\r\n') ? '\r\n' : '\n'
function revisedDocument({ content, doc, rev, changes, name }, date) {
  const eol = eolOf(content), lines = content.split(/\r?\n/)
  const summary = changes.map(entry => `${entry.mark} ${entry.change}`).join(' · ')
  // Work backwards in the original parser's line coordinates.
  lines.splice(doc.sections.get('chg').start, 0, `- r${rev} ${date} ${summary}`)
  lines.splice(doc.sections.get('decisions').end, 0, ...changes.filter(c => !c.previous).map(c => c.block))
  for (const { previous, block } of changes.filter(c => c.previous).sort((a, b) => b.previous.start - a.previous.start)) {
    lines.splice(previous.start - 1, previous.end - previous.start + 1, block)
  }
  let next = lines.join('\n').replace(/^> r\d+\b/m, () => `> r${rev}`)
  const header = metadata(content, 'ssot')
  if (header.values.kind === 'ssot') {
    const active = [...parseSsot(next).decisions.values()].filter(d => d.status === 'decided').map(d => String(d.number))
    const first = header.first.filter(n => active.includes(n))
    if (name === 'VISION') first.push(...active.filter(n => !first.includes(n)))
    if (first.join() !== header.first.join()) {
      const value = `gusta-first: [${first.join(', ')}]`
      next = header.values.first === undefined ? next.replace(/^gusta-kind:.*$/m, line => line + '\n' + value)
        : next.replace(/^gusta-first:[ \t]*\[[^\]]*\]/m, () => value)
    }
  }
  return next.replace(/\n/g, () => eol)
}

function taskDocument(task, id, bases, dep) {
  const goal = /^##\s/.test(task.goal) ? ' ' + task.goal : task.goal
  const notes = task.notes.map(note => '- ' + note.replace(/\n/g, () => '\n  '))
  return `---
gusta-kind: task
---
# ${id} ${task.title}
> st:todo | ssot:${task.decisions.join(' ')} | base:${bases} | dep:${dep} | touches:${task.touches.join(' ') || '-'} | lane:${task.lane} | explore:- | run:${task.run} | kind:${task.kind} | ref:- | kit:-

## goal
${goal}

## acceptance
${task.acceptance.map(check => '- [ ] ' + check).join('\n')}

## impl notes
${notes.join('\n') || '- -'}

## result
- outcome: <what works now>
- at: <git commit SHA the checks ran on, or ->
- verified: <the checks that actually ran>
- limits: <what is still open, or ->
`
}

function ssotRow(domain, content, cited) {
  const { row, changes, name, rev } = domain
  const cells = [...row]
  cells[1] = String(rev)
  const previous = !row[3] || row[3] === '-' ? [] : row[3].split(/\s+/)
  const pending = unique([...previous, ...changes.map(c => c.mark)])
  const doc = parseSsot(content)
  const remaining = pending.filter(mark => mark === 'all'
    ? [...doc.decisions.values()].some(d => d.status === 'decided' && !cited.has(d.id))
    : !cited.has(mark.replace(/[+✎-]$/, () => '')))
  if (!remaining.length && [...cited].some(id => domainOf(id) === name)) {
    cells[2] = String(rev)
    cells[3] = '-'
  } else if (remaining.length) cells[3] = Number(row[2]) === 0 ? 'all' : remaining.join(' ')
  cells[4] = String([...doc.decisions.values()].filter(d => d.status === 'open').length)
  return cells.every((cell, i) => cell === row[i]) ? null : `| ${cells.join(' | ')} |`
}

// Replace just the changed section bodies. Keep hand-written headings, blank lines and unknown sections.
function editState(state, rows, tasks, ids) {
  const blocks = parseState(state), eol = eolOf(state)
  const edit = (name, change) => {
    const block = blocks.find(entry => entry.name === name)
    const before = block.body.join(eol)
    const updated = renderState([{ name: null, body: change(block.body) }]).slice(0, -1).split('\n').join(eol)
    const heading = new RegExp(`^##[ \\t]+${name}[ \\t]*\\r?$`, 'm').exec(state)
    const end = heading.index + heading[0].length
    if (!before) {
      state = state.slice(0, end) + '\n' + updated + state.slice(end)
      return
    }
    const start = state.indexOf(before, end)
    if (start === -1) throw new SkillPackageError(`Cannot locate STATE section ${name}`)
    state = state.slice(0, start) + updated + state.slice(start + before.length)
  }
  if (rows.size) edit('ssot', body => body.map(line => line.trim().startsWith('|') ? rows.get(rowCells(line)[0]) ?? line : line))
  if (tasks.length) {
    edit('tasks', body => {
      const end = body.findLastIndex(line => line.trim().startsWith('|')) + 1
      return [...body.slice(0, end), ...tasks, ...body.slice(end)]
    })
    edit('next', body => updateTaskNext(body, [], ['- gusta-implement-task ' + ids.join(' ')]))
  }
  return state
}

function documents({ domains, state }, tasks, ids, date) {
  const files = new Map(), rows = new Map(), taskRows = []
  const cited = new Set(tasks.flatMap(task => task.decisions))
  for (const domain of domains.values()) {
    const { file, content, changes } = domain
    if (changes.length) files.set(file, revisedDocument(domain, date))
    const row = ssotRow(domain, files.get(file) ?? content, cited)
    if (row) rows.set(domain.name, row)
  }
  const aliases = new Map(tasks.map((task, i) => [task.key, ids[i]]))
  for (const [i, task] of tasks.entries()) {
    const names = unique(task.decisions.map(domainOf))
    const bases = names.map(name => `${name}@${domains.get(name).rev}`).join(' ')
    const dep = unique(task.dep.map(ref => aliases.get(ref) ?? ref)).join(' ') || '-'
    files.set(`spec/tasks/${ids[i]}.${task.slug}.md`, taskDocument(task, ids[i], bases, dep))
    const title = task.title.replace(/\|/g, () => '\\|')
    taskRows.push(`| ${ids[i]} | ${title} | ${names.join(' ')} | ${dep} | todo |`)
  }
  if (rows.size || tasks.length) files.set(STATE, editState(state, rows, taskRows, ids))
  return files
}

// lintSpec lists and opens Markdown on disk. Mirror only the directories we change,
// sharing untouched subtrees (especially tasks/done) and resolving external sources at the checkout.
async function lintPreview(source, files, runtime) {
  const targetRoot = await mkdtemp(path.join(runtime, 'preview-'))
  const readSource = file => files.has(file) ? files.get(file) : source.read(file)
  try {
    for (const folder of ['spec', 'spec/ssot', 'spec/tasks']) {
      await mkdir(path.join(targetRoot, folder), { recursive: true })
      const entries = await readdir(path.join(source.root, folder), { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      await readInOrder(entries, async entry => {
        const file = folder + '/' + entry.name
        if (file === 'spec/tasks' || file === 'spec/ssot' || files.has(file)) return
        const from = path.join(source.root, file), to = path.join(targetRoot, file)
        if (entry.isDirectory()) await symlink(from, to, 'junction')
        else if (file.endsWith('.md')) await copyFile(from, to)
      })
    }
    for (const file of files.keys()) await writeFile(path.join(targetRoot, file), await readSource(file))
    const result = await lintSpec({ targetRoot, readSource })
    if (result.errors.length) throw new SkillPackageError('Plan failed spec lint', result.errors)
    return result.warnings
  } finally { await rm(targetRoot, { recursive: true, force: true }) }
}

// Prepare the commit from HEAD and only the named paths. Leave the branch untouched
// until every document and the repeat receipt have been installed successfully.
async function prepareCommit(root, runtime, files, head) {
  const index = path.join(runtime, randomUUID() + '.index')
  try {
    return await withGitEnv({ GIT_INDEX_FILE: index }, async () => {
      await git(root, ['read-tree', head])
      await git(root, ['add', '--', ...files])
      const tree = (await git(root, ['write-tree'])).trim()
      return commitTree(root, tree, [head], 'Apply planning decisions and tasks')
    })
  } finally { await rm(index, { force: true }) }
}

const missing = error => { if (error.code === 'ENOENT') return null; throw error }

async function install({ root, runtime, receipt, files, answer, snapshot, commit }, io) {
  const staged = [], installed = [], token = randomUUID()
  const tasks = path.join(root, 'spec/tasks')
  let created, head, complete = false
  async function stage(target, content, expected) {
    const info = await lstat(target).catch(missing)
    if (info && !info.isFile()) throw new SkillPackageError(`Not a regular file: ${target}`)
    const old = info && await readFile(target)
    if (expected !== undefined && (old?.toString() ?? null) !== expected) throw new SkillPackageError(`Changed during planning: ${target}`)
    const temp = target + '.' + token + '.tmp'
    const entry = { target, temp, old, mode: info?.mode }
    staged.push(entry)
    await io.writeFile(temp, content, { flag: 'wx', mode: info?.mode })
    return entry
  }
  async function publish(entry) {
    await io.rename(entry.temp, entry.target)
    installed.push(entry)
  }
  try {
    if (answer.tasks.length) created = await mkdir(tasks, { recursive: true })
    for (const [file, content] of files) {
      const expected = file === STATE ? snapshot.state : snapshot.domains.get(path.basename(file, '.md'))?.content ?? null
      await stage(path.join(root, file), content, expected)
    }
    for (const entry of staged) await publish(entry)
    if (commit) {
      head = (await git(root, ['rev-parse', 'HEAD'])).trim()
      answer.commit = await prepareCommit(root, runtime, answer.files, head)
    }
    await publish(await stage(receipt, JSON.stringify(answer) + '\n'))
    if (commit) {
      const index = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'])).trim())
      const old = await readFile(index).catch(missing)
      await git(root, ['add', '--', ...answer.files])
      installed.push({ target: index, old })
      await git(root, ['update-ref', '-m', 'gusta plan-apply', 'HEAD', answer.commit, head])
    }
    complete = true
  } catch (error) {
    for (const { target, old, mode } of installed.reverse()) {
      if (old === null) await rm(target, { force: true })
      else await writeFile(target, old, { mode })
    }
    throw error
  } finally {
    if (!complete) {
      for (const { temp } of staged) await rm(temp, { force: true })
      if (created) await rmdir(tasks).catch(() => {})
    }
  }
}

async function releaseReservation(root, { ids, published }, remote) {
  const refs = ids.map(id => RESERVATION_PREFIX + id)
  const oid = (await git(root, ['rev-parse', refs[0]])).trim()
  if (published) {
    await runRemote({ root }, ['push', '--quiet', '--atomic', ...refs.map(ref => `--force-with-lease=${ref}:${oid}`), remote, ...refs.map(ref => ':' + ref)])
  }
  await gitInput(root, ['update-ref', '--stdin'], refs.map(ref => `delete ${ref} ${oid}\n`).join(''))
}

async function apply(options, data, runtime, inspection, io) {
  const source = await specSource({ inspection }), { root } = source
  for (const folder of ['spec', 'spec/ssot', 'spec/tasks']) {
    const info = await lstat(path.join(root, folder)).catch(missing)
    if (info && !info.isDirectory()) throw new SkillPackageError(`Expected a checkout directory: ${folder}`)
  }
  const errors = [], plan = normalize(data, errors)
  const tag = options.tag ?? process.env.GUSTA_VIBE_TAG ?? 'plan'
  if (!SESSION_TAG.test(tag)) errors.push('Invalid --tag (2–8 letters or digits)')
  const snapshot = await readPlanSource(source, plan, errors)
  const { domains, existing } = snapshot
  const digest = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
  const receipt = path.join(runtime, digest + '.json')
  const saved = await readJSON(receipt)
  if (!errors.length && saved && saved.tasks.every(({ id }) => existing.has(id))
    && saved.decisions.every(({ id }) => domains.get(domainOf(id))?.doc.decisions.has(id))
    && plan.tasks.every(task => task.decisions.every(ref => !DECISION.test(ref) || domains.get(domainOf(ref))?.doc.decisions.has(ref)))) {
    return { ...saved, repeated: true }
  }

  const decisions = resolveDecisions(plan, domains, errors)
  const provisional = previewIds(plan.tasks, existing, errors)
  if (errors.length) throw new SkillPackageError('Invalid plan', unique(errors))
  const date = yymmdd(io.now()), baseline = await lintSpec({ targetRoot: root })
  async function render(ids) {
    const files = documents(snapshot, plan.tasks, ids, date)
    const warnings = await lintPreview(source, files, runtime)
    const answer = { schemaVersion: 1, ok: true,
      decisions: decisions.map((id, i) => ({ key: plan.decisions[i].key, id })),
      tasks: ids.map((id, i) => ({ key: plan.tasks[i].key, id })),
      revisions: Object.fromEntries([...domains].map(([name, domain]) => [name, domain.rev])),
      files: [...files.keys()], commit: null, warnings: warnings.filter(w => !baseline.warnings.includes(w)) }
    return { files, answer }
  }
  let result = await render(provisional)
  if (options.dryRun) return { ...result.answer, dryRun: true }
  if (!result.files.size) return result.answer
  let reservation
  try {
    if (plan.tasks.length) {
      reservation = await io.reserve({ targetRoot: root, remote: options.remote, tag, count: plan.tasks.length })
      if (reservation.ids.join() !== provisional.join()) result = await render(reservation.ids)
    }
    await install({ root, runtime, receipt, snapshot, ...result, commit: options.commit }, io)
    return result.answer
  } catch (error) {
    if (reservation) {
      const remote = reservation.published ? (await vibeSession(options)).remote : null
      await releaseReservation(root, reservation, remote)
    }
    throw error
  }
}

export async function vibePlanApply(options = {}, injected = {}) {
  if (options.schema) return { schemaVersion: 1, ok: true, schema, example }
  if (!options.file) throw new SkillPackageError('vibe plan-apply --file <path|-> or --schema')
  const io = { writeFile, rename, reserve: reserveTaskIds, now: () => new Date(), stdin: process.stdin, ...injected }
  try {
    const data = JSON.parse(options.file === '-' ? await text(io.stdin) : await readFile(options.file, 'utf8'))
    const inspection = await inspectWorkspace(options)
    if (!inspection.git?.head) throw new SkillPackageError('A Git checkout with a commit is required.')
    const runtime = path.join(inspection.git.gitDir, 'gusta-plan-apply')
    return await controlTransaction(path.join(runtime, 'lock'), () => apply(options, data, runtime, inspection, io), { wait: 120_000 })
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    throw new SkillPackageError('plan-apply failed', [error.message])
  }
}
