import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { git, batchShow } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { yammyCatalog } from './vibe-yammy.mjs'
import { quoteFields, quoteLine, sections } from './spec-format.mjs'
import { atomicJSON, readJSON, processAlive } from './loop-control.mjs'
import { portable } from './vibe-ab-remote.mjs'
import { readFeedback, approachLine } from './vibe-ab-hub.mjs'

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

// A sketch is always read from one immutable tree. Even the preview resolves
// approved blob ids from that tree, never a filesystem path supplied by a page.
async function sketches(ctx, published) {
  const { root, branches, workspace } = ctx
  const remote = branches.plan ? published.get('plan')?.commit : null
  const local = branches.plan && await refTip(root, 'refs/heads/' + branches.plan) || workspace.git.head
  const ahead = remote && remote !== local && await git(root, ['merge-base', '--is-ancestor', remote, local], [1, 128]) !== null
  const tip = remote && !ahead ? remote : local
  const entries = (await git(root, ['ls-tree', '-r', '-z', tip, '--', 'spec/ideation'])).split('\0')
  const docs = new Map(), assets = new Map()
  for (const line of entries) {
    const m = line.match(/^100(?:644|755) blob ([0-9a-f]{40,64})\tspec\/ideation\/([a-z0-9][a-z0-9-]{0,39})(?:\.md|\/([a-zA-Z0-9_./-]{1,150}\.(?:html|css|svg)))$/)
    if (!m) continue
    const [, blob, slug, file] = m
    if (!file) docs.set(slug, blob)
    else if (!file.split('/').some(p => !p || p.startsWith('.'))) {
      if (!assets.has(slug)) assets.set(slug, new Map())
      assets.get(slug).set(file, blob)
    }
  }
  const groups = []
  if (!docs.size) return groups
  const text = await batchShow(root, [...docs.values()])
  let i = 0
  for (const [slug, blob] of docs) {
    const body = text[i++] ?? '', quote = quoteLine(body) ?? '', fields = quoteFields(quote)
    if (!/^open@\d{6}$/.test(fields.get('st')) || !/^[01]$/.test(fields.get('stage'))) continue
    const files = assets.get(slug) ?? new Map()
    const html = [...files.keys()].filter(f => f.endsWith('.html'))
    const pages = html.length > 1 ? html.filter(f => f !== 'index.html') : html
    const views = sections(body).get('views') ?? []
    const options = pages.map(file => {
      const line = views.find(v => v.trim().endsWith('→ ' + slug + '/' + file))
      const title = plain(line?.replace(/^-\s*\[.\]\s*/, '').split('→')[0]) || file.slice(0, -5)
      return { id: file, title, summary: slug + '/' + file, preview: true }
    })
    if (!options.length) {
      for (const line of sections(body).get('explored') ?? []) {
        const idea = line.match(/^-\s+\[\?\]\s+(.+)/)?.[1]
        if (idea) options.push({ id: 'idea-' + (options.length + 1), title: plain(idea), summary: slug })
      }
    }
    const subject = quote.split('|').slice(2).join('|').trim()
    const same = Boolean(remote && (remote === tip || await git(root, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', remote, tip, '--',
      'spec/ideation/' + slug + '.md', 'spec/ideation/' + slug], [1]) !== null))
    groups.push({ kind: 'sketch', id: 'sketch:' + slug, title: plain(subject, 150) || slug, options, published: same,
      assets: files, source: digest([blob, [...files]]) })
  }
  return groups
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
  const groups = [], records = new Map()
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
    if (!name.endsWith('.json') || !slugPattern.test(slug) || records.has(slug)) continue
    // Only a record that is not JSON is skipped. One that cannot be read fails the list.
    const local = await readJSON(path.join(dir, name)).catch(error => { if (error instanceof SyntaxError) return null; throw error })
    if (!local || (shared && local.published?.state)) continue
    records.set(slug, { local, record: portable(local), feedback: await readFeedback(path.join(dir, slug, 'feedback.json')), published: false })
  }
  for (const [slug, { record, feedback, published: listed, tip, local }] of records) {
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
    const tips = (tip && (await closedAt(root, tip, record.closed) ?? tip)) ?? await Promise.all(options.map(async o => await refTip(root, 'refs/heads/ab/' + slug + '/' + o.id) || local?.variants[o.id]?.tip))
    const chosen = feedback?.chosen?.variant
    // chosenAt: when the hub noted that choice, from the same feedback that names it.
    const marked = options.some(o => o.id === chosen)
    groups.push({ kind: 'showcase', id: 'showcase:' + slug, title: slug, options, published: listed, hub: hubs.get(slug),
      chosen: marked ? [chosen] : [], ...(marked && feedback.chosen.at ? { chosenAt: feedback.chosen.at } : {}), source: digest([beforeClose(record), feedback?.chosen, tips]) })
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
