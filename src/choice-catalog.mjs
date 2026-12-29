import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { git, batchShow } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { yammyCatalog } from './vibe-yammy.mjs'
import { quoteFields, quoteLine, sections, yymmdd } from './spec-format.mjs'
import { atomicJSON, readJSON, processAlive } from './loop-control.mjs'
import { portable } from './vibe-ab-remote.mjs'
import { readFeedback, approachLine } from './vibe-ab-hub.mjs'
import { landedState, worktreeClean } from './landed.mjs'
import { heldTopics } from './yammy-run.mjs'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const plain = (text, limit = 500) => stripVTControlCharacters(String(text ?? ''))
  .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, limit)
const slugPattern = /^[a-z0-9][a-z0-9-]{0,39}$/
const parse = text => { try { return JSON.parse(text) } catch { return null } }
export const decisionRef = id => 'refs/gusta/choices/' + id.replace(':', '/')

const refTip = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', ref], [1, 128]))?.trim()

// Name below refs/heads → { ref, commit } of what others published, in this clone's regular tracking refs.
async function trackedRefs({ root, remote, branches }) {
  const base = 'refs/remotes/' + remote + '/', plan = branches.plan
  const lines = await git(root, ['for-each-ref', '--format=%(refname) %(objectname)', base + 'yammy', base + 'ab', ...(plan ? [base + plan] : [])])
  return new Map(lines.split('\n').filter(Boolean).flatMap(line => {
    const [ref, commit] = line.split(' '), name = ref.slice(base.length)
    return name === plan ? [['plan', { ref, commit }]] : /^yammy\/|^ab\/[^/]+\/record$/.test(name) ? [[name, { ref, commit }]] : []
  }))
}
const trackedFile = ({ runtime, cache }) => path.join(runtime, 'choices', 'tracked-' + path.basename(cache) + '.json')

// What this clone knows as published, without the remote: the cache, and over it each tracking ref that a push, a fetch
// or a deletion here moved after the last refresh. One that has not moved since then is not newer than the cache, which
// can have dropped it.
async function publishedRefs(ctx) {
  const { root, cache, shared } = ctx
  if (!shared) return new Map()
  const [lines, tracked, seen] = await Promise.all([
    git(root, ['for-each-ref', '--format=%(refname) %(objectname)', cache + '/yammy', cache + '/ab', cache + '/plan']),
    trackedRefs(ctx), readJSON(trackedFile(ctx)).catch(() => null)])
  const refs = new Map(lines.split('\n').filter(Boolean).map(line => {
    const [ref, commit] = line.split(' ')
    return [ref.slice(cache.length + 1), { ref, commit }]
  }))
  for (const name of new Set([...tracked.keys(), ...Object.keys(seen ?? {})])) {
    const now = tracked.get(name)
    if (now?.commit === seen?.[name]) continue
    if (now) refs.set(name, now)
    else refs.delete(name)
  }
  return refs
}

// Never check out a remote project or run its setup just to populate a menu.
// Only this private cache is pruned. Regular tracking refs and FETCH_HEAD stay put.
export async function refreshSources(ctx, signal) {
  // Read before the fetch: a ref that moves meanwhile counts as newer.
  const seen = Object.fromEntries([...await trackedRefs(ctx)].map(([name, { commit }]) => [name, commit]))
  await fetchSources(ctx, signal)
  await atomicJSON(trackedFile(ctx), seen)
}

async function fetchSources(ctx, signal) {
  const { remote, branches, cache } = ctx
  const specs = ['heads/yammy/*:yammy/*', 'heads/ab/*/record:ab/*/record', 'gusta/choices/*:choices/*']
  const fetch = list => runRemote(ctx, ['fetch', '--quiet', '--atomic', '--no-write-fetch-head', '--no-recurse-submodules',
    '--no-tags', '--prune', '--no-prune-tags', '--refmap=', remote, ...list.map(s => '+refs/' + s.replace(':', ':' + cache + '/'))], signal)
  if (!branches.plan) return fetch(specs)
  try { await fetch([...specs, 'heads/' + branches.plan + ':plan']) }
  catch (error) {
    if (!error.stderr?.includes("couldn't find remote ref")) throw error
    await fetch(specs)
    await git(ctx.root, ['update-ref', '-d', cache + '/plan'])
  }
}

async function improvements(ctx, published) {
  const byId = new Map()
  const branches = new Map([...published].filter(([name]) => name.startsWith('yammy/')).map(([name, { ref }]) => [ref, name]))
  for (const item of await yammyCatalog(ctx, undefined, branches)) {
    const [, tag] = item.branch.split('/')
    const id = 'yammy:' + tag
    if (!byId.has(id)) byId.set(id, { id, kind: 'yammy', title: tag, options: [], published: true })
    const group = byId.get(id)
    if (group.options.some(option => option.id === item.commit)) continue
    if (!item.remote) group.published = false
    const changed = await git(ctx.root, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', item.base, item.head], [128])
    if (!changed) continue
    group.options.push({
      id: item.commit, title: plain(item.title), summary: plain(item.evidence),
      detail: [plain(item.checks), item.level, plain(item.reviewer), item.branch, item.commit.slice(0, 10)].join(' · '),
      files: changed.split('\0').filter(Boolean).slice(0, 30).map(file => plain(file, 160)),
      branch: item.branch,
    })
  }
  return [...byId.values()].map(group => ({ ...group, source: digest(group.options.map(o => o.id)) }))
}

// Planning records are always read from one immutable tree. Even the preview resolves
// approved blob ids from that tree, never a filesystem path supplied by a page.
// → { remote, tip, docs: slug → { blob, body, fields, quote, done }, assets: slug → (file → blob) }. A record in
// ideation/done/ is read as what was chosen then, never as a rule.
const planning = new WeakMap()
function ideation(ctx, published) {
  if (!planning.has(published)) planning.set(published, readIdeation(ctx, published))
  return planning.get(published)
}
async function readIdeation({ root, branches, workspace }, published) {
  const remote = branches.plan ? published.get('plan')?.commit : null
  const local = branches.plan && await refTip(root, 'refs/heads/' + branches.plan) || workspace.git.head
  const ahead = remote && remote !== local && await git(root, ['merge-base', '--is-ancestor', remote, local], [1, 128]) !== null
  const tip = remote && !ahead ? remote : local
  const { blobs, assets } = await ideationTree(root, tip)
  const docs = new Map()
  if (!blobs.size) return { remote, tip, docs, assets }
  const text = await batchShow(root, [...blobs.values()].map(doc => doc.blob))
  let i = 0
  for (const [slug, doc] of blobs) {
    const body = text[i++] ?? '', quote = quoteLine(body) ?? ''
    docs.set(slug, { ...doc, body, quote, fields: quoteFields(quote) })
  }
  return { remote, tip, docs, assets }
}
// The planning records and wireframes of one commit: { blobs: slug → { blob, done }, assets: slug → (file → blob) }.
async function ideationTree(root, tip) {
  const entries = (await git(root, ['ls-tree', '-r', '-z', tip, '--', 'spec/ideation'])).split('\0')
  const blobs = new Map(), assets = new Map()
  for (const line of entries) {
    const m = line.match(/^100(?:644|755) blob ([0-9a-f]{40,64})\tspec\/ideation\/(done\/)?([a-z0-9][a-z0-9-]{0,39})(?:\.md|\/([a-zA-Z0-9_./-]{1,150}\.(?:html|css|svg)))$/)
    if (!m) continue
    const [, blob, done, slug, file] = m
    // The active record stands for a slug that an old archive also names.
    if (!file) { if (!done || !blobs.has(slug)) blobs.set(slug, { blob, done: Boolean(done) }) }
    else if (!done && !file.split('/').some(p => !p || p.startsWith('.'))) {
      if (!assets.has(slug)) assets.set(slug, new Map())
      assets.get(slug).set(file, blob)
    }
  }
  return { blobs, assets }
}
// The source a sketch has: its planning record and its wireframes, by content. A choice names the source it was made on.
const sketchSource = (blob, files) => digest([blob, [...files]])
// The source of the sketch <slug> as one commit holds it, null when that commit has no active record of it.
export async function sketchSourceAt(root, commit, slug) {
  const { blobs, assets } = await ideationTree(root, commit)
  const doc = blobs.get(slug)
  return doc && !doc.done ? sketchSource(doc.blob, assets.get(slug) ?? new Map()) : null
}
// The last stage finished: absent means 1 (FORMAT).
const stageOf = fields => /^\d$/.test(fields.get('stage') ?? '') ? Number(fields.get('stage')) : 1
const kept = (body, section) => (sections(body).get(section) ?? []).filter(line => /^-\s+\[o\]\s/.test(line))

// A sketch is a set of wireframes: planning without one yields no group. While stage 2 is open its drafts are the
// options. Once that stage ended, the wireframes its record kept are the choice (settledBy: 'record').
// The record of a topic that the planning agent of a Yammy run holds ends no stage (ARCH-51): every draft stays an option.
async function sketches(ctx, published) {
  const { root } = ctx, held = await heldTopics(ctx.runtime)
  const { remote, tip, docs, assets } = await ideation(ctx, published)
  const groups = []
  for (const [slug, { blob, body, quote, fields, done }] of docs) {
    if (done || !/^(?:open|ready)@\d{6}$/.test(fields.get('st') ?? '')) continue
    const files = assets.get(slug) ?? new Map()
    const views = sections(body).get('views') ?? []
    const named = file => {
      const line = views.find(v => v.trim().endsWith('→ ' + slug + '/' + file))
      return plain(line?.replace(/^-\s*\[.\]\s*/, '').split('→')[0]) || file.slice(0, -5)
    }
    const settled = stageOf(fields) >= 2 && !held.has(slug)
    let pages
    if (settled) {
      pages = kept(body, 'views').map(line => line.trim().match(/→ (\S+\.html)$/)?.[1])
        .filter(file => file?.startsWith(slug + '/')).map(file => file.slice(slug.length + 1))
    } else {
      if (!fields.get('st').startsWith('open@') && !held.has(slug)) continue
      const html = [...files.keys()].filter(f => f.endsWith('.html'))
      pages = html.length > 1 ? html.filter(f => f !== 'index.html') : html
    }
    const options = pages.map(file => ({ id: file, title: named(file), summary: slug + '/' + file, ...(files.has(file) ? { preview: true } : {}) }))
    if (!options.length) continue
    const subject = quote.split('|').slice(2).join('|').trim()
    const same = Boolean(remote && (remote === tip || await git(root, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', remote, tip, '--',
      'spec/ideation/' + slug + '.md', 'spec/ideation/' + slug], [1]) !== null))
    groups.push({ kind: 'sketch', id: 'sketch:' + slug, title: plain(subject, 150) || slug, options, published: same,
      assets: files, source: sketchSource(blob, files), ...(settled ? { settledBy: 'record', selected: options.map(o => o.id) } : {}) })
  }
  return groups
}

// The planning record of the same slug settles a comparison: a kept variant, stage 3 or later, or a ready or converted
// record (ready: planning ended, whatever stage it names). Where it settles nothing, settledByBranch reads the others.
// → the option ids it kept, or null while the comparison waits: no such record, nothing decided in it, or a comparison
// made after the day the record names (a new one under an old slug).
function settledShowcase(doc, record, options) {
  if (!doc) return null
  const variants = kept(doc.body, 'prototype').map(line => line.match(/\[o\]\s+([^:\s]+)/)?.[1]?.toLowerCase())
  const st = doc.fields.get('st') ?? ''
  if (!variants.length && stageOf(doc.fields) < 3 && !/^(?:ready|converted)@/.test(st)) return null
  const day = st.match(/@(\d{6})$/)?.[1], made = new Date(record.createdAt ?? NaN)
  if (day && !Number.isNaN(made.getTime()) && yymmdd(made) > day) return null
  return options.filter(o => variants.includes(o.id)).map(o => o.id)
}

// The decided `## prototype` lines of a planning record (its last such section, as sections() reads it), each with its
// number in the file and the part that can name a branch: what stands before the reason.
function prototypeLines(body) {
  let inside = false, found = []
  for (const [index, line] of body.split(/\r?\n/).entries()) {
    const heading = line.match(/^##\s+(.+?)\s*$/)?.[1]
    if (heading) {
      inside = heading === 'prototype'
      if (inside) found = []
      continue
    }
    const mark = inside && line.match(/^-\s+\[([ox])\]\s/)?.[1]
    if (mark) found.push({ number: index + 1, keeps: mark === 'o', text: line.split(' ← ')[0] })
  }
  return found
}

// The comparisons a planning record names by branch in those lines, by slug: the ones settledByBranch can settle by it.
export const comparisonsNamed = body => [...new Set(prototypeLines(body).flatMap(line =>
  [...line.text.matchAll(/(?<![\p{L}\p{N}_/-])ab\/([a-z0-9][a-z0-9-]{0,39})\/[a-f](?![\p{L}\p{N}_/-])/gu)].map(match => match[1])))]

// When the commit that last wrote this one line was made, in seconds. NaN when Git cannot tell.
async function writtenAt(root, tip, file, number) {
  const blame = await git(root, ['blame', '--porcelain', '-L', number + ',' + number, tip, '--', file], [128])
  return Number(blame?.match(/^committer-time (\d+)$/m)?.[1] ?? NaN)
}

// A comparison can have another name than its planning: any record, active or converted, that names its variants by
// branch settles it (ARCH-38). A kept line wins over every rejected one. Rejected lines drop it only when those of one
// record name every variant. A line written before the comparison was made was about another one of that name.
// A record of a topic in `held` says nothing (ARCH-51).
// → the option ids kept, [] for dropped, or null while it waits.
async function settledByBranch(root, { tip, docs }, slug, record, options, held) {
  const made = Math.floor(Date.parse(record.createdAt) / 1000)
  if (Number.isNaN(made)) return null
  const branches = options.map(({ id }) => ({ id, pattern: new RegExp('(?<![\\p{L}\\p{N}_/-])ab/' + slug + '/' + id + '(?![\\p{L}\\p{N}_/-])', 'u') }))
  const kept = new Set()
  let dropped = false
  for (const [name, doc] of docs) {
    if (held.has(name)) continue
    const file = 'spec/ideation/' + (doc.done ? 'done/' : '') + name + '.md', rejected = new Set()
    for (const line of prototypeLines(doc.body)) {
      const named = branches.filter(({ pattern }) => pattern.test(line.text))
      if (!named.length || !(await writtenAt(root, tip, file, line.number) >= made)) continue
      for (const { id } of named) (line.keeps ? kept : rejected).add(id)
    }
    dropped ||= rejected.size > 0 && rejected.size === options.length
  }
  if (kept.size) return options.filter(o => kept.has(o.id)).map(o => o.id)
  return dropped ? [] : null
}

// Whether the land branch, here or as the remote last showed it, holds the work of every one of these commits. One copy
// that holds it is enough. False when Git cannot tell. Nothing is fetched.
export async function allLanded({ root, remote, branches }, commits) {
  const land = branches.land ?? branches.landTarget
  const lands = land ? ['refs/heads/' + land, ...(remote ? ['refs/remotes/' + remote + '/' + land] : [])] : []
  for (const branch of commits) {
    let landed = false
    for (const copy of lands) landed ||= (await landedState({ cwd: root, branch, land: copy, git })).state === 'landed'
    if (!landed) return false
  }
  return true
}

// The variants of `own`, this machine's record of a comparison, that stand here: option id → the commit of its branch.
async function standingTips(root, own) {
  const tips = await Promise.all(Object.keys(own.variants).map(async id => [id, await refTip(root, 'refs/heads/ab/' + own.slug + '/' + id)]))
  return Object.fromEntries(tips.filter(([, tip]) => tip))
}

// Nothing is left to choose in a comparison of this machine once one variant got a change after the start (record.base,
// the scaffold included) and the work of every variant has landed (ARCH-38). It waits while a variant runs or holds a
// changed or untracked file, while its branch lacks what was `published` of it (the record that went up last, with its tips),
// and while Git cannot tell.
async function endedByLanding(ctx, own, tips, published) {
  const { root } = ctx, names = Object.keys(own.variants)
  if (!own.base || !published.tips || !names.length || names.some(id => !tips[id])) return false
  // Commits that change nothing are no work that could be in the product.
  const [start, ...trees] = await Promise.all([own.base, ...Object.values(tips)].map(commit => refTip(root, commit + '^{tree}')))
  if (!start || trees.every(tree => tree === start) || !await allLanded(ctx, Object.values(tips))) return false
  const { atWork, made, publishedAt } = await import('./vibe-ab.mjs')
  for (const id of names) {
    const there = publishedAt(published, id, 'ab/' + own.slug + '/' + id)
    if (there && await git(root, ['merge-base', '--is-ancestor', there, tips[id]], [1, 128]) === null) return false
  }
  if (atWork(own)) return false
  for (const [, { path: cwd }] of made(own)) if (cwd && !await worktreeClean({ cwd, git })) return false
  return true
}

// Prototypes run on one device: the hub that shows them side by side and the ports its page frames.
// They never enter a set's shared revision.
export async function liveHubs({ runtime }, alive = processAlive) {
  const dir = path.join(runtime, 'ab'), hubs = []
  for (const name of await readdir(dir).catch(() => [])) {
    const slug = name.slice(0, -5)
    if (!name.endsWith('.json') || !slugPattern.test(slug)) continue
    const live = await readJSON(path.join(dir, name)).catch(() => null)
    const url = live?.hub?.url
    if (typeof url !== 'string' || !/^http:\/\/localhost:[0-9]{1,5}$/.test(url) || !alive(live.hub.pid)) continue
    const ports = Object.values(live.variants ?? {}).filter(v => Number.isInteger(v?.port) && v.server?.pid && alive(v.server.pid)).map(v => v.port)
    hubs.push({ slug, url, ports })
  }
  return hubs
}

// A comparison closed on its choice says so in its record (abClose). The choice named the record as it was before that.
function beforeClose(record) {
  const { closed, ...rest } = record
  return { ...rest, variants: Object.fromEntries(Object.entries(record.variants).map(([id, variant]) => {
    if (!variant || typeof variant !== 'object') return [id, variant]
    const { tip, ...open } = variant
    return [id, open]
  })) }
}

// The record commit a closed comparison's choice was made on, or null once it no longer names what is published: the
// comparison is not closed, or a variant left was published at another tip than closing left it at (closed.tips; a
// record closed before that field existed names its commit for good).
async function closedAt(root, tip, closed) {
  if (typeof closed?.state !== 'string') return null
  if (!closed.tips || typeof closed.tips !== 'object') return closed.state
  const [now] = await batchShow(root, [tip + ':tips.json'])
  const left = parse(now)
  return left && Object.entries(left).every(([branch, sha]) => closed.tips[branch] === sha) ? closed.state : null
}

async function showcases(ctx, published) {
  const { root, runtime, shared } = ctx
  const groups = [], records = new Map(), planned = await ideation(ctx, published), { docs } = planned, held = await heldTopics(runtime)
  const hubs = new Map((await liveHubs(ctx)).map(hub => [hub.slug, hub.url]))
  for (const [name, { commit: tip }] of published) {
    const slug = name.match(/^ab\/([^/]+)\/record$/)?.[1]
    if (!slug || !slugPattern.test(slug)) continue
    const [record, feedback] = await batchShow(root, [tip + ':record.json', tip + ':feedback.json'])
    records.set(slug, { tip, record: parse(record), feedback: parse(feedback), published: true })
  }
  const dir = path.join(runtime, 'ab')
  // No folder is no comparison on this machine. Any other failure of reading it fails the list.
  for (const name of await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error })) {
    const slug = name.slice(0, -5)
    if (!name.endsWith('.json') || !slugPattern.test(slug)) continue
    // The published record stands for the comparison. The one here tells whether it ended by its landing.
    if (records.has(slug)) {
      records.get(slug).own = await readJSON(path.join(dir, name)).catch(() => null)
      continue
    }
    // Only a record that is not JSON is skipped. One that cannot be read fails the list.
    const local = await readJSON(path.join(dir, name)).catch(error => { if (error instanceof SyntaxError) return null; throw error })
    if (!local || (shared && local.published?.state)) continue
    records.set(slug, { local, own: local, record: portable(local), feedback: await readFeedback(path.join(dir, slug, 'feedback.json')), published: false })
  }
  for (const [slug, { record, feedback, published: listed, tip, local, own }] of records) {
    if (record?.slug !== slug || !record.variants) continue
    const options = []
    for (const [id, variant] of Object.entries(record.variants)) {
      if (!/^[a-f]$/.test(id) || variant?.branch !== 'ab/' + slug + '/' + id) continue
      const run = Array.isArray(variant.runs) ? variant.runs.at(-1) : null
      const title = approachLine(plain(variant.approach)) || id.toUpperCase()
      const detail = [run?.view, run?.outcome, feedback?.notes?.[id]?.note, variant.branch].map(v => plain(v)).filter(Boolean).join(' · ')
      options.push({ id, title, summary: plain(run?.summary || variant.approach), detail })
    }
    // Published record commits include the variant tips: a closed comparison names the commit its choice was made on
    // while the variants left stand where that commit published them. One published again since then names a new source.
    // Compare local branches directly when the project has sharing disabled. A variant removed once the choice was
    // recorded keeps the tip its record holds, so that choice still names this source.
    // The step that ended a comparison wrote the source its choice names into the closed record (closed.source): the
    // record that went up then may hold runs the choice never saw.
    const state = tip ? await closedAt(root, tip, record.closed) : null
    const named = state && /^[0-9a-f]{64}$/.test(record.closed.source ?? '') ? record.closed.source : null
    const tips = (tip && (state ?? tip)) ?? await Promise.all(options.map(async o => await refTip(root, 'refs/heads/ab/' + slug + '/' + o.id) || local?.variants[o.id]?.tip))
    const chosen = feedback?.chosen?.variant
    // chosenAt: when the hub noted that choice, from the same feedback that names it.
    const marked = options.some(o => o.id === chosen)
    const settled = held.has(slug) ? null : settledShowcase(docs.get(slug), record, options) ?? await settledByBranch(root, planned, slug, record, options, held)
    // Another device can have started a comparison of its own under this name: what stands here says nothing of that one.
    const stands = own?.slug === slug && Boolean(own.variants)
    const mine = stands && own.base === record.base && own.createdAt === record.createdAt
    const here = mine ? await standingTips(root, own) : null
    // What went up last: with the record listed here, or with the one this machine published before the project stopped sharing.
    const last = tip ?? own?.published?.state
    const landed = !settled && mine && await endedByLanding(ctx, own, here, { ...record, tips: last ? parse((await batchShow(root, [last + ':tips.json']))[0]) : {} })
    groups.push({ kind: 'showcase', id: 'showcase:' + slug, title: slug, options, published: listed, hub: hubs.get(slug),
      chosen: marked ? [chosen] : [], ...(marked && feedback.chosen.at ? { chosenAt: feedback.chosen.at } : {}), source: named ?? digest([beforeClose(record), feedback?.chosen, tips]),
      createdAt: record.createdAt, ...(here ? { tips: here } : {}), ...(stands && !mine ? { apart: true } : {}),
      ...(settled ? { settledBy: 'record', selected: settled } : landed ? { settledBy: 'landed', selected: marked ? [chosen] : [] } : {}) })
  }
  return groups
}

const KINDS = { yammy: improvements, sketch: sketches, showcase: showcases }
// `kinds` narrows what is read to those comparison kinds.
export async function choiceSources(ctx, kinds = Object.keys(KINDS)) {
  const published = await publishedRefs(ctx)
  const sets = await Promise.all(kinds.map(kind => KINDS[kind](ctx, published)))
  return sets.flat().filter(g => g.options.length).sort((a, b) => a.id.localeCompare(b.id))
}
