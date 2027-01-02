// The evidence of a trial and the owner's temporary address (ARCH-76, WEB-73).
import { randomUUID } from 'node:crypto'
import { SHOWCASE_STEPS } from './branch-serve.mjs'
import { processAlive } from './loop-control.mjs'
import { LOOK_SERVE } from './omakase-serve.mjs'
import { trialVerdicts, trialsHere } from './omakase-trial.mjs'
import { git } from './workspace.mjs'

const trying = t => t('Trying the core', '핵심 시험 중')
export const trialsEnded = t => t('No tried idea met its marks', '시험한 아이디어가 모두 기준에 못 미쳤습니다')
export const markOf = ({ question, mark }, t) => `${question} · ${t('Mark', '기준')}: ${mark}`
const tried = (record, proposal) => (record.trials ?? []).filter(trial => trial.cycle === proposal.cycle &&
  trial.discussion === proposal.discussion && trial.idea === proposal.idea)
const available = trial => Boolean(trial?.outcome === 'passed' && trial.open && trial.branch && trial.commit)

// Older versions share the evidence of the newest. A later cycle that needed no trial has none to show.
export function evidenceOf(record, proposal) {
  const attempts = tried(record, proposal), last = attempts.at(-1)
  if (last?.outcome !== 'passed') return { questions: [], objection: null, departure: null, beforeCore: false, canOpen: false }
  const earlier = attempts.find(trial => trial.outcome === 'changed')
  const passed = earlier && trialVerdicts(earlier)
  const questions = proposal.questions.map(({ question, mark }, index) => {
    const place = last.questions.indexOf(index), result = proposal.results[index]
    const changed = earlier && passed[earlier.questions.indexOf(index)] === false
    return { question, mark, state: place < 0 ? 'untried' : changed ? 'changed' : 'passed',
      value: result.value, how: result.how, limits: result.limits, judges: place < 0 ? [] : last.words.map(word => word.participant),
      missed: changed ? earlier.missed : null, change: changed ? earlier.change : null }
  })
  const { objection, departure } = proposal
  return { questions, objection: objection ? { text: objection.text, answer: objection.answer } : null,
    departure: departure ? { what: departure.what, why: departure.why, better: departure.better } : null,
    beforeCore: Boolean(proposal.beforeCore), canOpen: record.state === 'proposing' && available(last) }
}

export function trialHead(trial, t) {
  return { title: trying(t), text: [trial.plan.name, ...trial.questions.map(i => markOf(trial.plan.questions[i], t))].join('\n') }
}

function resultsOf(trial, t) {
  const passed = trialVerdicts(trial)
  return trial.results.map(({ question, value, how, limits, met }, i) => {
    const verdict = met === null ? t('Untried', '미시험') : passed[i] ? t('Passed', '통과') : t('Missed', '미달')
    return [markOf(trial.plan.questions[question], t), verdict, value, how, limits].filter(Boolean).join(' · ')
  })
}

export function missedTrials(record, t) {
  return trialsHere(record).flatMap(trial => {
    const passed = trialVerdicts(trial)
    return resultsOf(trial, t).flatMap((line, i) => passed[i] ? [] : [`${trial.plan.name} · ${line}`])
  })
}

// One review turn per attempt. The verdicts join each reviewer's words about the plan.
export function trialTurns(record, t, said, found, features) {
  const turns = []
  let round = 0
  for (const trial of record.trials ?? []) {
    if (trial.cycle !== record.cycle) continue
    if (trial.attempt === 1) round++
    if (!trial.outcome) continue
    const messages = new Map()
    if (trial.attempt === 1) for (const review of record.reviews) {
      if (review.kind === 'plan' && review.cycle === trial.cycle && review.round === round) {
        messages.set(review.participant, said(review.participant, t('Review of the plan', '계획 검토'), found(review.findings)))
      }
    }
    for (const { participant, holds, text } of trial.words) {
      const verdict = said(participant, t('Verdict', '판정'), [text, ...holds.map((held, i) =>
        `${trial.plan.questions[trial.questions[i]].question} · ${held ? t('Passed', '통과') : t('Missed', '미달')}`)].join('\n'))
      messages.set(participant, [messages.get(participant), verdict].filter(Boolean).join('\n\n'))
    }
    const { plan } = trial
    const heading = trial.outcome === 'passed' ? t(`The plan of "${plan.name}" is settled.`, `"${plan.name}"의 계획을 확정했습니다.`) : plan.name
    turns.push({ key: `verdict/${trial.id}`, messages: messages.size ? [...messages.values()] : [said(record.orchestrator, trying(t), trial.reason ?? plan.name)],
      answer: [heading, ...(plan.answers ?? []).map(({ answer }) => `- ${answer}`), features(plan),
        ...resultsOf(trial, t), trial.missed, trial.change].filter(Boolean).join('\n\n') })
  }
  return turns
}

// Only invoked as the project user. The showcase watcher enforces the time limit even after a crash.
export async function trialBranch(root, branch, action, options = {}) {
  const check = { refused: null }, target = { targetRoot: root, branch }
  if (action === 'stop') return SHOWCASE_STEPS.stop(target, { check })
  const tip = await git(root, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]).catch(() => '')
  if (!tip.trim() || tip.trim() !== options.commit) return { reason: 'moved' }
  if (action === 'check') return {}
  if (options.searchPath) process.env.PATH = options.searchPath
  try {
    const run = await SHOWCASE_STEPS.serve({ ...target, command: `unset DATA_DIR\n${options.open}`, readyTimeoutMs: LOOK_SERVE.readyMs },
      { check, takenPorts: options.takenPorts })
    if (run.commit === options.commit) return run
    await SHOWCASE_STEPS.stop(target, { check })
    return { reason: 'moved' }
  } catch (error) {
    return { reason: /did not answer|응답하지 않았/.test(error.message) ? 'not-ready' : 'failed' }
  }
}

export function createTrialHost({ access, services, settings = {}, clock, read, run = trialBranch }) {
  const entries = new Map()
  const takenPorts = ['web-port', 'host-dev-port', 'publish-preview-port', 'publish-external-port'].map(key => Number(settings[key])).filter(Boolean)
  const usable = entry => entry && clock() < Date.parse(entry.endsAt) && processAlive(entry.pid) &&
    Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535 && !takenPorts.includes(entry.port) && !services.live?.holdsPort?.(entry.port)
  const address = label => services.previews?.productAddress?.(label)
  async function call(root, branch, action, options) {
    const users = await access()
    if (!users) return run(root, branch, action, options)
    if (action === 'serve') options.searchPath = await users.path()
    return users.invoke('./web-omakase-trial.mjs', 'trialBranch', root, branch, action, options)
  }
  async function close(id) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    entry.stopping = call(entry.root, entry.branch, 'stop').then(() => true, () => false)
    if (!await entry.stopping && entry.pid) process.emitWarning('The trial address closed but its showcase could not be stopped.')
  }
  return {
    // The preview listener alone sees these, never the registry of exhibits.
    route(label) {
      for (const entry of entries.values()) if (entry.label === label && usable(entry)) return { id: label, port: entry.port }
    },
    async sync(id, record) {
      const entry = entries.get(id)
      if (entry && (record?.state !== 'proposing' || record.trials?.at(-1)?.id !== entry.trial)) await close(id)
    },
    async open({ id, root }, record, version) {
      if (record?.state !== 'proposing' || record.proposals.at(-1)?.version !== version) return { reason: 'old-version' }
      const trial = trialsHere(record).at(-1)
      if (!available(trial)) return { reason: 'no-core' }
      const { branch, commit, open } = trial, current = entries.get(id)
      const reuse = usable(current) && current.trial === trial.id && current.commit === commit
      const label = reuse ? current.label : `trial-${randomUUID()}`
      if (!address(label)) return { reason: 'not-ready' }
      // Register before waiting for readiness so an answer can stop startup. No port is routable yet.
      const entry = reuse ? current : { root, branch, commit, trial: trial.id, label }
      entries.set(id, entry)
      let result
      try {
        result = await call(root, branch, reuse ? 'check' : 'serve', { commit, open, takenPorts })
      } finally {
        if (!reuse && (!result || result.reason) && entries.get(id) === entry) entries.delete(id)
      }
      if (result.reason) return result
      if (entries.get(id) !== entry) {
        // A stop can arrive before the branch has registered its process.
        if (!reuse && !await entry.stopping) await call(root, branch, 'stop')
        return { reason: 'old-version' }
      }
      // The owner or orchestrator may have answered while the command was starting.
      const after = await read({ id, root }).catch(() => null)
      if (after?.state !== 'proposing' || after.proposals.at(-1)?.version !== version || after.trials.at(-1)?.id !== trial.id) {
        if (!reuse) await close(id)
        return { reason: after ? 'old-version' : 'failed' }
      }
      if (entries.get(id) !== entry) return { reason: 'old-version' }
      if (!reuse) Object.assign(entry, { pid: result.pid, port: result.port, endsAt: result.endsAt })
      if (!usable(entry) || !address(label)) {
        await close(id)
        return { reason: 'not-ready' }
      }
      return { address: address(label) }
    },
    close,
    dispose: () => Promise.all([...entries.keys()].map(close)),
  }
}
