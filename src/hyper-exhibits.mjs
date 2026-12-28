// The sketches and showcases of a room's project: which wait for the owner's choice with what each option says, and
// which were chosen (HYPER-53). It only reads: no model, no session and no write.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { openProposals } from './hyper-progress.mjs'
import { projectAccess } from './hyper-users.mjs'
import { quoteFields, quoteLine } from './spec-format.mjs'

// `readMs`: how long a read may take.
export const EXHIBITS = { readMs: 20_000, kinds: ['sketch', 'showcase'] }
const REASON_CHARS = 300
// The preview kind that serves the options of a comparison kind.
const PREVIEW_KIND = { sketch: 'sketch', showcase: 'variant' }

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
// The day of a time in ms or of a date string. null when it is neither.
function dayOf(value) {
  const time = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null
}
// What a command says about something the project lacks is an answer. Any other failure of a read is thrown, so the
// route answers it with its reason.
const lacking = fallback => error => { if (error instanceof SkillPackageError) return fallback; throw error }
const slugOf = id => id.slice(id.indexOf(':') + 1)
// A wireframe is named by its file without `.html`.
const optionName = (kind, id) => kind === 'sketch' ? id.replace(/\.html$/, '') : id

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

// A comparison records one line on the approach of each variant and nothing else of the description.
function showcaseDescriptions(options) {
  return new Map(options.filter(({ id, title }) => title && title !== id.toUpperCase()).map(({ id, title }) => [id, { approach: title }]))
}

// Runs in the project, as its user on a server with the two users (ARCH-18). Every comparison of the two kinds as the
// project's files and its coordination record have it: {kind, slug, title, day, waiting, options, chosen, dropped}.
// `options`: {id, name, ...what was written}. `day`: when it was made, and for one with a choice when that was: the
// recorded choice, or else what the hub of a showcase noted in the feedback that names its choice, published or local.
export async function readExhibits(root) {
  const [{ choices, recordedChoice }, { abStatus }] = await Promise.all([import('./choices.mjs'), import('./vibe-ab.mjs')])
  const { groups } = await choices({ targetRoot: root, action: 'list', localOnly: true, archived: true })
  const shown = groups.filter(({ kind }) => EXHIBITS.kinds.includes(kind))
  const waiting = new Set(openProposals(shown).map(({ id }) => id))
  const comparison = slug => abStatus({ targetRoot: root, slug }).catch(lacking(null))
  return Promise.all(shown.map(async ({ kind, id, title, options, selected, discarded, chosenAt }) => {
    const slug = slugOf(id)
    if (!waiting.has(id)) {
      const choice = await recordedChoice(root, kind, slug)
      const at = choice ? choice.at : chosenAt
      return { kind, slug, title, day: dayOf(at), waiting: false, options: [], chosen: selected[0] ? optionName(kind, selected[0]) : null, dropped: Boolean(discarded) }
    }
    const [day, said] = kind === 'sketch'
      ? await Promise.all([sketchDay(root, slug), sketchDescriptions(root, slug)])
      : [dayOf((await comparison(slug))?.createdAt), showcaseDescriptions(options)]
    const named = options.map(({ id }) => ({ id, name: optionName(kind, id), ...said.get(optionName(kind, id)) }))
    return { kind, slug, title, day, waiting: true, options: named, chosen: null, dropped: false }
  }))
}

// Newest first. One without a day stands last, and the same day is told apart by name.
const newestFirst = (a, b) => (b.day ?? '').localeCompare(a.day ?? '') || a.slug.localeCompare(b.slug)

// A branch's working screen is a showcase of one option (HYPER-6): it waits while its preview is open and is never past.
const branchTopic = ({ name, url, openedAt, conversation }) =>
  ({ slug: name, title: name, day: dayOf(openedAt), options: [{ name, address: url }], single: true, ...(conversation && { conversation }) })

// The open sketch previews whose sketch is no topic, waiting or past: nothing of them is saved yet (HYPER-53).
const unsavedSketches = (previews, saved) => previews.filter(({ kind, name }) => kind === 'sketch' && !saved.has(name))
  .map(({ name, url, openedAt, conversation }) => ({ slug: name, address: url, day: dayOf(openedAt), ...(conversation && { conversation }) }))

// Pure: the answer from what the project has and the room's open previews. A sketch has one preview that serves every
// wireframe, a showcase one for each variant. Planning without a wireframe is no topic (ARCH-38).
export function exhibitParts(topics, previews, previewName) {
  const open = new Map(previews.map(preview => [`${preview.kind}:${preview.name}`, preview]))
  const showcases = new Set(topics.filter(({ kind }) => kind === 'showcase').map(({ slug }) => slug))
  const view = kind => {
    const own = topics.filter(topic => topic.kind === kind)
      .map(topic => kind === 'sketch' && topic.waiting ? { ...topic, options: topic.options.filter(({ id }) => id.endsWith('.html')) } : topic)
    const waiting = own.filter(topic => topic.waiting && topic.options.length).map(({ slug, title, day, options }) => {
      const previewOf = id => open.get(`${PREVIEW_KIND[kind]}:${kind === 'sketch' ? slug : previewName(slug, id)}`)
      const first = options.map(({ id }) => previewOf(id)).find(Boolean)
      // The day it was made, or else the day its preview opened.
      const topic = { slug, title, day: day ?? dayOf(first?.openedAt), options: options.map(({ id, ...said }) => {
        const url = previewOf(id)?.url
        const address = !url ? null : kind === 'showcase' ? url : `${url}/${id}`
        return { ...said, ...(address && { address }) }
      }) }
      const conversation = options.map(({ id }) => previewOf(id)?.conversation).find(Boolean)
      return conversation ? { ...topic, conversation } : topic
    })
    const past = own.filter(topic => !topic.waiting).map(({ slug, title, day, chosen, dropped }) =>
      ({ slug, title, day, chosen, dropped, ...(kind === 'sketch' && chosen && { showcase: showcases.has(slug) }) }))
    if (kind === 'showcase') waiting.push(...previews.filter(preview => preview.kind === 'branch').map(branchTopic))
    const parts = { waiting: waiting.sort(newestFirst), past: past.sort(newestFirst) }
    if (kind === 'showcase') return parts
    return { ...parts, unsaved: unsavedSketches(previews, new Set([...waiting, ...past].map(({ slug }) => slug))).sort(newestFirst) }
  }
  return { sketch: view('sketch'), showcase: view('showcase') }
}

export function create({ env, services, deps = {} }) {
  async function read({ id, root }) {
    const users = await (deps.projectAccess ?? projectAccess)({ env })
    const [topics, previews, { previewName }] = await Promise.all([
      users ? users.invoke('./hyper-exhibits.mjs', 'readExhibits', root) : (deps.readExhibits ?? readExhibits)(root),
      services.previews?.standing(id) ?? [], deps.previewNames ?? import('./vibe-ab.mjs')])
    return exhibitParts(topics, previews, previewName)
  }

  return {
    /** @returns {Promise<import('./hyper-contract.mjs').RoomExhibits>} */
    async exhibits(id) {
      const entry = await services.projects.find(id)
      if (!entry) throw refuse(404, 'There is no such room.')
      let timer
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(refuse(424, 'Reading the sketches and showcases took too long. Try again.', { reason: 'timeout' })), deps.readMs ?? EXHIBITS.readMs)
      })
      try { return await Promise.race([read(entry), late]) } catch (error) {
        if (error.data?.reason) throw error
        throw refuse(424, `The sketches and showcases could not be read: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, { reason: 'failed' })
      } finally { clearTimeout(timer) }
    },
  }
}

export function routes(context, service) {
  return [{ ...CONTRACT.routes.roomExhibits, handler: ({ params }) => service.exhibits(params.id) }]
}
