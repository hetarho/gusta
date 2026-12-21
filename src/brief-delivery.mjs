import { createHash } from 'node:crypto'
import { renderBrief } from './spec-context.mjs'
import { references, refId } from './spec-format.mjs'

// A page target in UTF-8 bytes, independent of the adapter's JSON ceiling.
// Only whole groups move to another page. Warnings, holds and verification stay.
export const BRIEF_BYTES = 40_000
// Leave headroom below the measured 30,000-byte tool output limit for rendered follow-up pages.
export const BRIEF_VIEW_BYTES = 28_000
const bytes = text => Buffer.byteLength(text)

// Identifies what a brief serves, so a pinned page is refused only when a served block changed.
// Two labels say where the read happened and move while every served byte stays the same: the
// coordination branch's commit (any session's log or beat advances it) and, for a working-tree
// read, the checkout's HEAD (a commit outside spec/ advances it). A --ref read keeps its commit.
export function briefSnapshot(brief) {
  const { commit, source: { head, inbox, ...source }, ...served } = brief
  // JSON drops an undefined key: the inbox's branch and STATE count stay, its commit does not.
  if (inbox) source.inbox = { ...inbox, commit: undefined }
  const pinned = source.commit ? { commit, source: { ...source, head } } : { source }
  return createHash('sha256').update(JSON.stringify({ ...served, ...pinned })).digest('hex')
}

export function briefCommand(brief) {
  const { commit, head, dirty } = brief.source
  // The checkout might already have advanced when a reviewer reads the next page.
  const ref = commit ?? (!dirty.length ? head : null)
  return `vibe brief ${brief.roots.join(' ')}${brief.deep ? ' --deep' : ''}${ref ? ` --ref ${ref}` : ` --snapshot ${briefSnapshot(brief)}`}`
}

// A task can be split along its own citations. The size of a shared policy graph
// does not say how much work that task represents.
export const namedDecision = entry => entry.via.some(v => ['cited', 'root', 'changed'].includes(v.kind))

// Walk the existing graph from named blocks only. A requires edge is an obligation.
// A numbered delegation from a named block points to its immediate owner. Following
// another delegation, a whole-domain delegation or a section here would load hubs
// into every assignment. The assembler has already checked all of those edges.
function priority(brief) {
  const named = brief.decisions.filter(namedDecision)
  const direct = new Set([...brief.tasks, ...named].map(entry => entry.id))
  const children = new Map()
  for (const entry of brief.decisions) for (const { kind, from } of entry.via) {
    if (kind !== 'requires' && kind !== 'first') continue
    if (!children.has(from)) children.set(from, [])
    children.get(from).push(entry)
  }
  const seen = new Set(direct)
  // A later group only contains blocks that earlier groups didn't cover.
  const expand = seeds => {
    const group = []
    const pending = new Set(seeds)
    for (const id of pending) for (const entry of children.get(id) ?? []) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      pending.add(entry.id)
      group.push(entry)
    }
    return group
  }
  const required = expand(direct)
  const owners = new Set()
  for (const entry of [...named, ...brief.tasks]) for (const ref of references(entry.text ?? entry.content)) {
    if (ref.kind === 'canonical' && ref.number !== null) owners.add(refId(ref))
  }
  const canonical = brief.decisions.filter(entry => !seen.has(entry.id) && owners.has(entry.id) && entry.via.some(v => v.kind === 'canonical' && direct.has(v.from)))
  for (const entry of canonical) seen.add(entry.id)
  canonical.push(...expand(canonical.map(entry => entry.id)))
  return { named, required, canonical }
}

const counts = brief => Object.fromEntries(['tasks', 'decisions', 'sections', 'history', 'referrers', 'inbox', 'issues'].map(key => [key, brief[key].length]))
// A readable reason per block. Every incoming edge remains in the machine view.
export const primaryReason = entry => ({ ...entry, via: [entry.via[0]] })

// Deliver semantic groups, never an arbitrary prefix. All deferred groups have
// selectors into the original graph, including missing or rejected references.
export function deliveryBrief(full, { transportLimit } = {}) {
  if (full.paged) return full
  const force = transportLimit !== undefined
  const originalBytes = !force && (full.size?.chars ?? 0) <= BRIEF_BYTES ? bytes(renderBrief(full)) : Infinity
  // No off-task graph when every block was named or configured as a global rule.
  if (originalBytes <= BRIEF_BYTES && full.decisions.every(entry => namedDecision(entry) || entry.via.some(v => v.kind === 'always'))) return full
  const { named, required, canonical } = priority(full)
  const read = briefCommand(full)
  const totals = counts(full)
  const refs = Object.fromEntries(Object.keys(full.refs).map(key => [key, []]))
  const refCount = Object.values(full.refs).reduce((sum, list) => sum + list.length, 0)
  const domains = new Set([...named.map(entry => entry.domain), ...full.roots.filter(id => /^[A-Z]+$/.test(id))])
  const sections = full.sections.filter(entry => domains.has(entry.domain))
  const make = (decisions, extra = {}) => {
    // Keep prerequisites in the assembler's parent-first order inside each page.
    const first = new Set(decisions.filter(entry => entry.via.some(edge => edge.kind === 'first')))
    if (first.size) decisions = [...full.decisions.filter(entry => first.has(entry)), ...decisions.filter(entry => !first.has(entry))]
    const page = { ...full, decisions: decisions.map(primaryReason), sections: [], history: [], refs, referrers: [],
      complete: false, readingComplete: false, sourceComplete: full.complete, ...extra }
    const held = Object.fromEntries(Object.entries(totals).map(([key, n]) => [key, n - page[key].length]).filter(([, n]) => n))
    if (refCount) held.refs = refCount
    const here = new Set(decisions.map(entry => entry.id))
    const pending = list => list.filter(entry => !here.has(entry.id)).map(entry => entry.id)
    const citations = pending(named)
    const needed = [...citations, ...pending(required)]
    const owners = pending(canonical)
    const used = new Set([...decisions, ...page.sections, ...page.history].map(entry => entry.domain))
    page.domains = full.domains.filter(entry => used.has(entry.id))
    page.paged = { read, held, must: needed.length > 20 ? (citations.length ? 'required' : 'dependencies') : needed.join(','), owners: owners.length > 20 ? 'owners' : owners.join(',') }
    return page
  }
  // The header names a rule group only for blocks that are off the page: the keyword would
  // return the delivered ones again. Pages are chosen and compared with the full brief while
  // the header still carries every group, so what is named afterwards (IDs, no group, no
  // flow/constraints) never moves a block to another page.
  const advertise = page => {
    const here = new Set(page.decisions.map(entry => entry.id))
    for (const kind of ['always', 'referrer']) {
      const ids = full.decisions.filter(entry => !here.has(entry.id) && entry.via.some(v => v.kind === kind)).map(entry => entry.id)
      page.paged[kind] = ids.length > 20 ? kind : ids.join(',')
    }
    page.paged.sections = Boolean(page.paged.held.sections)
    return page
  }
  // Never tell an adapter to fetch an individually unsendable task or citation.
  if (force && [...full.tasks, ...named].some(entry => (entry.content ?? entry.text).length > transportLimit)) return advertise(make(named))
  const fits = page => bytes(renderBrief(page)) <= BRIEF_BYTES
  const dependencies = [...named, ...required]
  const direct = [...dependencies, ...canonical]
  const included = new Set(direct)
  // Explicit global rules have priority over implicit domain-wide defaults.
  const global = !force && full.always?.source === 'cfg'
    ? full.decisions.filter(entry => !included.has(entry) && entry.via.some(v => v.kind === 'always')) : []
  // A stale base must be checked before acting. Large histories have their own
  // required page, as do plans with more named decisions than fit together.
  let page = make(named)
  if (!fits(page)) {
    page = make([])
    if (!fits(page)) page = make([], { tasks: [] })
  } else {
    for (const decisions of [dependencies, direct, [...direct, ...global]]) {
      if (decisions.length === page.decisions.length) continue
      const candidate = make(decisions)
      if (!fits(candidate)) break
      page = candidate
    }
    if (full.history.length) {
      const withHistory = make(page.decisions, { history: full.history })
      if (fits(withHistory)) page = withHistory
    }
    if (sections.length) {
      const withSections = make(page.decisions, { sections, history: page.history })
      if (fits(withSections)) page = withSections
    }
  }
  // No additional lookup when the full reading costs less than paging it.
  return originalBytes <= bytes(renderBrief(page)) ? full : advertise(page)
}

export function decisionGroup(brief, only) {
  const { named, required, canonical } = priority(brief)
  if (only === 'owners') return canonical
  return only === 'dependencies' ? required : [...named, ...required]
}
