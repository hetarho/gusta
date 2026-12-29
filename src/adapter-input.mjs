import { deliveryBrief, BRIEF_BYTES } from './brief-delivery.mjs'
import { renderBrief } from './spec-context.mjs'

// The most the built-in adapter reads from stdin, as a JS string length (what JSON.stringify gives
// and what the adapter counts after decoding UTF-8), not bytes.
export const ADAPTER_INPUT_LIMIT = 1024 * 1024
// The words a job over the limit is refused with since the built-in adapter pages a brief: migrate
// tells a line parked with them from an old workaround.
export const INPUT_REFUSED = 'nothing was sent and no model ran'

// A command adapter is for a runner GUSTA does not ship. The host names a file in this variable for
// it; the built-in adapter refuses to run under one and writes why there, since a wrapper may drop
// its output.
export const COMMAND_ADAPTER_ENV = 'GUSTA_COMMAND_ADAPTER'
export const WRAPPED_ADAPTER = 'A command adapter handed its job to the built-in GUSTA adapter, so no model ran. Run again without the command adapter: the built-in route pages a brief over the input limit itself and keeps the task\'s run: route, usage-limit waits, sign-in checks and reviewer routing. A command adapter is only for a runner GUSTA does not ship.'

// Check the reading budget before the transport ceiling.
export function adapterInput(job, { end = '', limit = ADAPTER_INPUT_LIMIT } = {}) {
  const whole = `${JSON.stringify(job)}${end}`
  const over = whole.length > limit
  const source = job.brief?.decisions && job.brief.roots ? job.brief : null
  const brief = source ? deliveryBrief(source, { transportLimit: over ? limit : undefined }) : source
  if (!over && brief === source) return { input: whole, job }
  const smaller = brief?.paged ? { ...job, brief } : null
  let text = smaller ? `${JSON.stringify(smaller)}${end}` : null
  // If the optional selectors cost the last few characters, send the same blocks
  // with the original group instructions. Older pages already use that format.
  if (text && text.length > limit && brief.paged.always !== undefined) {
    const { always, referrer, sections, ...paged } = brief.paged
    smaller.brief = { ...brief, paged }
    text = `${JSON.stringify(smaller)}${end}`
  }
  if (text && text.length <= limit) {
    const bytes = Buffer.byteLength(renderBrief(smaller.brief))
    return { input: text, job: smaller, paged: { chars: whole.length, sent: text.length, limit, bytes, budget: BRIEF_BYTES } }
  }
  const subject = job.brief?.taskId ?? job.taskId ?? job.recovery?.taskId ?? null
  const chain = brief ? referenceChain(brief) : null
  const tooLarge = { chars: whole.length, ...(text ? { paged: text.length } : {}), limit, ...(chain ? { cited: chain.cited, chained: chain.chained, domains: chain.domains } : {}) }
  const [out, outKo] = recovery(subject, chain)
  const error = `adapter input${subject ? ` for ${subject}` : ''} is ${text ? `${text.length} chars even with its brief paged to the task's own part` : `${whole.length} chars`}, over the ${limit}-char limit: ${INPUT_REFUSED}. ${out}`
  const errorKo = `${subject ? `${subject}의 ` : ''}어댑터 입력이 ${text ? `brief를 태스크 자신의 부분만 싣게 나눠도 ${text.length}자다` : `${whole.length}자다`}. 한도 ${limit}자를 넘어 아무것도 보내지 않았고 모델도 실행하지 않았다. ${outKo}`
  // refusal: the same words as [English, Korean], for a line the owner reads.
  return { input: null, job, tooLarge, error, refusal: [error, errorKo] }
}

// The way out depends on what fills the task's own part. Mostly the decisions it names: split it.
// Mostly what their →! and →= references chain in: splitting does not shrink that, the references do.
// As [English, Korean].
function recovery(subject, chain) {
  if (!subject) return ['Shorten the request or the task it names, then run it again.', '요청이나 요청이 가리키는 태스크를 줄인 뒤 다시 실행한다.']
  if (!chain || chain.chainedChars <= chain.citedChars) return [`Split ${subject} so it cites fewer decisions (gusta-create-task 3), then run it again.`,
    `${subject}: 인용하는 결정이 줄도록 태스크를 나눈 뒤(gusta-create-task 3) 다시 실행한다.`]
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`
  return [`${subject} cites ${count(chain.cited, 'decision')}, but their →! and →= references chain in ${chain.chained} more across ${count(chain.domains, 'domain')}, so splitting ${subject} will not help. Inspect →! and →= with vibe brief ${subject} --summary and --only <decision>. Narrow only overly broad references, starting with whole domains such as →=ARCH. Keep every required rule.`,
    `${subject}: 이 태스크가 인용한 결정은 ${chain.cited}개지만 그 →!와 →= 참조가 ${chain.domains}개 도메인의 결정 ${chain.chained}개를 더 끌어온다. 그래서 태스크를 나눠도 줄지 않는다. vibe brief ${subject} --summary와 --only <decision>으로 →!와 →=를 확인한다. →=ARCH 같은 도메인 전체 참조부터, 지나치게 넓은 참조만 좁힌다. 필요한 규칙은 모두 남긴다.`]
}

function referenceChain(brief) {
  const named = (entry) => entry.via.some((via) => ['cited', 'root'].includes(via.kind))
  const cited = brief.decisions.filter(named), chained = brief.decisions.filter((entry) => !named(entry))
  const chars = (list) => list.reduce((sum, entry) => sum + entry.text.length, 0)
  return { cited: cited.length, chained: chained.length, domains: new Set(chained.map((entry) => entry.domain)).size, citedChars: chars(cited), chainedChars: chars(chained) }
}
