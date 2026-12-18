import { taskPulled } from './spec-context.mjs'

// The most the built-in adapter reads from stdin, as a JS string length (what JSON.stringify gives
// and what the adapter counts after decoding UTF-8), not bytes.
export const ADAPTER_INPUT_LIMIT = 1024 * 1024

// What a host writes to an adapter's stdin, measured as the exact string it writes. A job over the
// limit sends its brief paged: the task files, the decisions the task pulls itself and the
// verification ride along, and the rest is held back (not removed) for the session to read page by
// page from the same source. A job that does not fit even then is not sent: no model runs, and the
// caller gets the sizes and the way out instead of a failed attempt.
export function adapterInput(job, { end = '', limit = ADAPTER_INPUT_LIMIT } = {}) {
  const whole = `${JSON.stringify(job)}${end}`
  if (whole.length <= limit) return { input: whole, job }
  const brief = job.brief?.decisions && job.brief.roots ? pagedBrief(job.brief, { input: whole.length, limit }) : null
  const smaller = brief ? { ...job, brief } : null
  const text = smaller ? `${JSON.stringify(smaller)}${end}` : null
  if (text && text.length <= limit) return { input: text, job: smaller, paged: { chars: whole.length, sent: text.length, limit } }
  const subject = job.brief?.taskId ?? job.taskId ?? job.recovery?.taskId ?? null
  const chain = brief ? referenceChain(brief) : null
  const tooLarge = { chars: whole.length, ...(text ? { paged: text.length } : {}), limit, ...(chain ? { cited: chain.cited, chained: chain.chained, domains: chain.domains } : {}) }
  const error = `adapter input${subject ? ` for ${subject}` : ''} is ${text ? `${text.length} chars even with its brief paged to the task's own part` : `${whole.length} chars`}, over the ${limit}-char limit: nothing was sent and no model ran. ${recovery(subject, chain)}`
  return { input: null, job, tooLarge, error }
}

// The way out depends on what fills the task's own part. Mostly the decisions it names: split it.
// Mostly what their →! and →= references chain in: splitting does not shrink that, the references do.
function recovery(subject, chain) {
  if (!subject) return 'Shorten the request or the task it names, then run it again.'
  if (!chain || chain.chainedChars <= chain.citedChars) return `Split ${subject} so it cites fewer decisions (gusta-create-task 3), then run it again.`
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`
  return `${subject} cites ${count(chain.cited, 'decision')}, but their →! and →= references chain in ${chain.chained} more across ${count(chain.domains, 'domain')}, so splitting ${subject} will not help. Narrow the →= references that chain them in (whole domains such as →=ARCH first) to the decisions each one means; the why section of vibe brief ${subject} shows what pulled each one in.`
}

function referenceChain(brief) {
  const named = (entry) => entry.via.some((via) => ['cited', 'root'].includes(via.kind))
  const cited = brief.decisions.filter(named), chained = brief.decisions.filter((entry) => !named(entry))
  const chars = (list) => list.reduce((sum, entry) => sum + entry.text.length, 0)
  return { cited: cited.length, chained: chained.length, domains: new Set(chained.map((entry) => entry.domain)).size, citedChars: chars(cited), chainedChars: chars(chained) }
}

function pagedBrief(brief, { input, limit }) {
  const own = taskPulled(brief)
  const held = { decisions: brief.decisions.filter((entry) => !own.has(entry.id)).length, sections: brief.sections?.length ?? 0, history: brief.history?.length ?? 0, referrers: brief.referrers?.length ?? 0 }
  const ref = brief.source?.commit ? ` --ref ${brief.source.commit}` : ''
  return { ...brief, decisions: brief.decisions.filter((entry) => own.has(entry.id)), sections: [], history: [], referrers: [],
    paged: { input, limit, held, read: `vibe brief ${brief.roots.join(' ')}${ref} --summary` } }
}
