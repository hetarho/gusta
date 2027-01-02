import assert from 'node:assert/strict'
import { OMAKASE, changeOmakase, nextOmakase } from '../../src/omakase.mjs'

export const PARTICIPANTS = [['claude', 'opus'], ['codex', 'gpt-sol']].map(([tool, model]) => ({ tool, account: 'default', model, effort: null }))

export const known = [
  { product: 'A', fate: 'succeeded', why: 'Immediate result', sure: true },
  { product: 'B', fate: 'failed', why: 'Long setup', sure: false },
]
export const questions = [
  { question: 'Fast?', trial: 'Measure duration', mark: 'Under ten seconds', by: 'script' },
  { question: 'Worth returning?', trial: 'Blind choice', mark: 'Chosen twice', by: 'sessions' },
]
export const objection = { text: 'Too slow', objection: true }
export const answers = [{ finding: '1', answer: 'Removed setup' }]
export const measured = (question) => ({ question, value: '2', met: true, how: 'Two runs', limits: 'Small sample' })

export async function passTrial(change, record) {
  if (record.state === 'proposing') return record
  const { id, questions } = record.trials.at(-1)
  await change('trial', { id, state: 'working' })
  record = await change('trial', { id, state: 'done', branch: `trial/${id}`, commit: 'abc', results: questions.map(measured) })
  for (const participant of nextOmakase(record, Date.parse(record.changedAt)).missing) {
    await change('trial-review', { id, participant, holds: questions.map(() => true), text: 'Verified' })
  }
  return change('settle-trial', { id, action: 'propose' })
}

// The record of an omakase project whose proposal of `features` is approved, or still waits with `approved` false, without a session. Without `language` it is an
// older record, which has none. Returns change(step, input).
export async function plannedOmakase(runtime, now, { features = 2, participants = PARTICIPANTS, language, approved = true } = {}) {
  const change = async (step, input) => {
    const result = await changeOmakase(runtime, step, input, { now })
    assert.equal(result.ok, true, `${step}: ${result.reason}`)
    return result.record
  }
  let record = await change('start', { hours: 24, participants, language })
  while (record.state === 'discussing') {
    const { discussion, round, missing: [participant] } = nextOmakase(record, now())
    record = await change('message', { participant, discussion, round, line: 'line', text: 'text', ...(round === 1 ? { ideas: [{ known, name: `idea of ${participant}`, who: 'who', instead: 'instead', better: 'better' }] } : {}) })
  }
  await change('plan', { questions, name: 'Tea Timer', purpose: 'Times tea', vision: ['People forget their tea.'], features: Array.from({ length: features }, (_, index) => ({ title: `Title ${index + 1}`, want: `want ${index + 1}` })) })
  await change('plan-review', { participant: 'p2', findings: [objection] })
  const { proposals } = await passTrial(change, await change('settle-plan', { answers }))
  if (approved) await change('approve', { version: proposals.at(-1).version })
  return change
}
// The look `id` after a landed feature, without a session: it fails until the work goes on without it.
export async function skipLook(change, id) { await change('look', { id }); await leaveLook(change, id) }
// The same for one that has begun.
export async function leaveLook(change, id) { for (let time = 0; time < OMAKASE.lookFailures; time++) await change('look-failed', { id }) }
// The foundation and the look of the product, so that the first feature is due.
export const builtFoundation = async (change) => {
  for (const step of ['foundation', 'design']) for (const state of ['working', 'landed']) await change(step, { state })
}
