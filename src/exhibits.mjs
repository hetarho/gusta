// The sketches and showcases of a project: which wait for the owner's choice with what each option says, and which were
// chosen (ARCH-43). `gusta choices list` and the web client's backend read them here. It only reads: no model, no session,
// no remote and no write. How long a read may take is the caller's to limit.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { quoteFields, quoteLine } from './spec-format.mjs'

const KINDS = ['sketch', 'showcase']

// The day of a time in ms or of a date string. null when it is neither.
export function dayOf(value) {
  const time = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null
}
// What a command says about something the project lacks is an answer. Any other failure of a read is thrown, so the
// caller can say why.
const lacking = fallback => error => { if (error instanceof SkillPackageError) return fallback; throw error }
const slugOf = id => id.slice(id.indexOf(':') + 1)
// A wireframe is named by its file without `.html`.
export const optionName = (kind, id) => kind === 'sketch' ? id.replace(/\.html$/, '') : id

const waits = ({ selected, discarded }) => !selected.length && !discarded
// Pure: the sets of the catalog without a choice, of every kind.
export const openProposals = groups => groups.filter(waits).map(({ kind, id, title }) => ({ kind, id, title }))

// The day a sketch was opened, as its document in the project folder says. null when it does not.
async function sketchDay(root, slug) {
  const text = await readFile(path.join(root, 'spec', 'ideation', `${slug}.md`), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
  const [, yy, mm, dd] = quoteFields(quoteLine(text) ?? '').get('st')?.match(/^open@(\d\d)(\d\d)(\d\d)$/) ?? []
  return yy ? dayOf(`20${yy}-${mm}-${dd}`) : null
}

// name → what the session that drew the sketch wrote. A sketch without the file, or with one that is not the form,
// has no description: `vibe sketch serve` and `save` are where a wrong file is refused.
async function sketchDescriptions(root, slug) {
  const { readSketchOptions, sketchDir, sketchStatus } = await import('./vibe-sketch.mjs')
  const { sketches } = await sketchStatus({ targetRoot: root, slug }).catch(lacking({ sketches: [] }))
  for (const dir of new Set([...sketches.map(({ dir }) => dir), sketchDir(root, slug)])) {
    const options = await readSketchOptions(dir).catch(lacking(null))
    if (options) return new Map(options.map(({ name, ...said }) => [name, said]))
  }
  return new Map()
}

// The day a comparison was made, as its record on this machine says. null for one that only another machine holds.
async function showcaseDay(runtime, slug) {
  const { readJSON } = await import('./loop-control.mjs')
  const record = await readJSON(path.join(runtime, 'ab', `${slug}.json`)).catch(error => { if (error instanceof SyntaxError) return null; throw error })
  return dayOf(record?.createdAt)
}

// A comparison records one line on the approach of each variant and nothing else of the description.
function showcaseDescriptions(options) {
  return new Map(options.filter(({ id, title }) => title && title !== id.toUpperCase()).map(({ id, title }) => [id, { approach: title }]))
}

// The topics that wait for a choice among `groups`, which `choices` (src/choices.mjs) lists: group id →
// {kind, slug, title, day, waiting, options, chosen, dropped, pick}. `options`: {id, name, ...what was written}. `day`: when
// it was made. `pick`: the name of the option that the planning agent of a Yammy run picked, provisionally (ARCH-51); absent
// without one. `targetRoot` is any folder of the checkout.
export async function waitingExhibits(targetRoot, groups) {
  const open = groups.filter(group => KINDS.includes(group.kind) && waits(group))
  if (!open.length) return new Map()
  const [{ inspectWorkspace }, { runtimeRoot }, { readYammyRun }] = await Promise.all([import('./workspace.mjs'), import('./work-runtime.mjs'), import('./yammy-run.mjs')])
  const workspace = await inspectWorkspace({ targetRoot }), { root } = workspace.git, runtime = runtimeRoot(workspace)
  // A pick is a mark beside the owner's choice: a damaged run file leaves it out and takes no topic away.
  const { picks } = await readYammyRun(runtime).catch(lacking({ picks: [] }))
  return new Map(await Promise.all(open.map(async ({ kind, id, title, options }) => {
    const slug = slugOf(id)
    const [day, said] = await Promise.all(kind === 'sketch'
      ? [sketchDay(root, slug), sketchDescriptions(root, slug)]
      : [showcaseDay(runtime, slug), showcaseDescriptions(options)])
    const named = options.map(({ id }) => ({ id, name: optionName(kind, id), ...said.get(optionName(kind, id)) }))
    const picked = picks.find(pick => pick.kind === kind && pick.slug === slug)?.option
    const pick = named.find(option => option.id === picked || option.name === picked)?.name
    return [id, { kind, slug, title, day, waiting: true, options: named, chosen: null, dropped: false, ...(pick && { pick }) }]
  })))
}

// Every comparison of the two kinds as the project's files and its coordination record have it, the past ones included.
// The `day` of one with a choice is when that was: the recorded choice, or else what the hub of a showcase noted in the
// feedback that names its choice, published or local.
export async function readExhibits(root) {
  const { choices, recordedChoice } = await import('./choices.mjs')
  const { groups } = await choices({ targetRoot: root, action: 'list', localOnly: true, archived: true })
  const waiting = await waitingExhibits(root, groups)
  return Promise.all(groups.filter(({ kind }) => KINDS.includes(kind)).map(async ({ kind, id, title, selected, discarded, chosenAt }) => {
    if (waiting.has(id)) return waiting.get(id)
    const slug = slugOf(id), choice = await recordedChoice(root, kind, slug)
    const at = choice ? choice.at : chosenAt
    return { kind, slug, title, day: dayOf(at), waiting: false, options: [], chosen: selected[0] ? optionName(kind, selected[0]) : null, dropped: Boolean(discarded) }
  }))
}
