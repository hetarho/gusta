// The sketches and showcases of a room's project as its views show them (WEB-53): what the project has
// (src/exhibits.mjs) with the room's open previews. It reads: no model and no session. The one thing it starts is the
// preview of a saved sketch that no open preview answers, which the preview service opens (WEB-6).
import { dayOf, readExhibits } from './exhibits.mjs'
import { CONTRACT } from './web-contract.mjs'
import { projectAccess } from './host-users.mjs'

// `readMs`: how long a read may take.
export const EXHIBITS = { readMs: 20_000 }
const REASON_CHARS = 300
// The preview kind that serves the options of a comparison kind.
const PREVIEW_KIND = { sketch: 'sketch', showcase: 'variant' }

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Newest first. One without a day stands last, and the same day is told apart by name.
const newestFirst = (a, b) => (b.day ?? '').localeCompare(a.day ?? '') || a.slug.localeCompare(b.slug)

const reasonOf = error => String(error.message).split('\n')[0].slice(0, REASON_CHARS)

// The waiting sketches with a saved wireframe: a preview can be opened for each.
const savedSketches = topics => topics.filter(({ kind, waiting, options }) => kind === 'sketch' && waiting && options.some(({ id }) => id.endsWith('.html')))
  .map(({ slug }) => slug)

// A branch's working screen is a showcase of one option (WEB-6): it waits while its preview is open and is never past.
const branchTopic = ({ name, url, openedAt, conversation }) =>
  ({ slug: name, title: name, day: dayOf(openedAt), options: [{ name, address: url }], single: true, ...(conversation && { conversation }) })

// The open sketch previews whose sketch is no topic, waiting or past: nothing of them is saved yet (WEB-53).
const unsavedSketches = (previews, saved) => previews.filter(({ kind, name }) => kind === 'sketch' && !saved.has(name))
  .map(({ name, url, openedAt, conversation }) => ({ slug: name, address: url, day: dayOf(openedAt), ...(conversation && { conversation }) }))

// Pure: the answer from what the project has and the room's open previews. A sketch has one preview that serves every
// wireframe, a showcase one for each variant. Planning without a wireframe is no topic (ARCH-38). `unshown`: the slug of
// each sketch that no preview answers yet → why it could not be opened, or null while it opens.
export function exhibitParts(topics, previews, previewName, unshown = new Map()) {
  // A preview of such a sketch is one whose server ended: it gives no address.
  const open = new Map(previews.filter(({ kind, name }) => kind !== 'sketch' || !unshown.has(name)).map(preview => [`${preview.kind}:${preview.name}`, preview]))
  const showcases = new Set(topics.filter(({ kind }) => kind === 'showcase').map(({ slug }) => slug))
  const view = kind => {
    const own = topics.filter(topic => topic.kind === kind)
      .map(topic => kind === 'sketch' && topic.waiting ? { ...topic, options: topic.options.filter(({ id }) => id.endsWith('.html')) } : topic)
    const waiting = own.filter(topic => topic.waiting && topic.options.length).map(({ slug, title, day, options, pick }) => {
      const previewOf = id => open.get(`${PREVIEW_KIND[kind]}:${kind === 'sketch' ? slug : previewName(slug, id)}`)
      const first = options.map(({ id }) => previewOf(id)).find(Boolean)
      // The day it was made, or else the day its preview opened.
      const unserved = kind === 'sketch' ? unshown.get(slug) : null
      const topic = { slug, title, day: day ?? dayOf(first?.openedAt), ...(options.some(({ name }) => name === pick) && { pick }), ...(unserved && { unserved }), options: options.map(({ id, ...said }) => {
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
  async function read({ root }) {
    const users = await (deps.projectAccess ?? projectAccess)({ env })
    const [topics, { previewName }] = await Promise.all([
      // As the project's user on a server with the two users (ARCH-18).
      users ? users.invoke('./exhibits.mjs', 'readExhibits', root) : (deps.readExhibits ?? readExhibits)(root),
      deps.previewNames ?? import('./vibe-ab.mjs')])
    return { topics, previewName }
  }

  // Has the saved sketches opened that no preview answers, until the read's time is `over`. An open that takes longer
  // goes on. Answers the sketches without one, as `unshown` of exhibitParts.
  async function openSketches(project, topics, over) {
    const slugs = services.previews ? savedSketches(topics) : []
    const unshown = new Map(slugs.map(slug => [slug, null]))
    await Promise.race([over, Promise.all(slugs.map(slug => services.previews.openSaved(project, slug)
      .then(() => { unshown.delete(slug) }, error => { unshown.set(slug, reasonOf(error)) })))])
    return new Map(unshown)
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').RoomExhibits>} */
    async exhibits(id) {
      const entry = await services.projects.find(id)
      if (!entry) throw refuse(404, 'There is no such room.')
      let timer
      const over = new Promise(resolve => { timer = setTimeout(resolve, deps.readMs ?? EXHIBITS.readMs) })
      const late = over.then(() => { throw refuse(424, 'Reading the sketches and showcases took too long. Try again.', { reason: 'timeout' }) })
      try {
        const { topics, previewName } = await Promise.race([read(entry), late])
        // The read is done: opening takes what is left of its time and fails no read.
        const unshown = await openSketches(entry.id, topics, over)
        return exhibitParts(topics, await (services.previews?.standing(entry.id) ?? []), previewName, unshown)
      } catch (error) {
        if (error.data?.reason) throw error
        throw refuse(424, `The sketches and showcases could not be read: ${reasonOf(error)}`, { reason: 'failed' })
      } finally { clearTimeout(timer) }
    },
  }
}

export function routes(context, service) {
  return [{ ...CONTRACT.routes.roomExhibits, handler: ({ params }) => service.exhibits(params.id) }]
}
