// The planning agent of a Yammy run (ARCH-50, ARCH-51): one fresh session for each message it writes in the owner's seat.
// `vibe yammy run-next` asks it with the talk so far and ends the run where its answer, a limit or an error ends it.
// The run file is yammy-run.mjs's.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { executeAgentAdapter, plannerFlags } from './agent-adapter.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { effortsFromSettings, policyFromSettings } from './agent-policy.mjs'
import { routeAgent, runLabel } from './agent-route.mjs'
import { SkillPackageError } from './errors.mjs'
import { readExhibits } from './exhibits.mjs'
import { BLOCKING, LIMIT_KINDS, limitBlocks, limitHolds, modelsOf, readLimits, recordLimit, routingLimits } from './provider-limits.mjs'
import { AGENT_TOOLS, YAMMY_LEVELS } from './providers.mjs'
import { tasteContext } from './taste.mjs'
import { vibeSession } from './vibe-session.mjs'
import { inspectProviders, providerFlags } from './work-providers.mjs'
import { changeYammyRun, proposedBefore, readYammyRun } from './yammy-run.mjs'

// maxTurns: the messages the planning agent may write in one proposal. maxBytes: what the prompt keeps of each message but
// the last answer. sessionMs: the longest one session may take to write a message.
export const YAMMY_TALK = { maxTurns: 40, maxBytes: 2000, sessionMs: 15 * 60 * 1000 }

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

// What each level may look for, in one line. Each level holds the ones before it (YAMMY_LEVELS).
const LEVEL_LIMITS = {
  performance: 'speed and use of resources only. What the product does and how it looks stay as they are.',
  quality: 'performance, and the quality of the code: structure, tests, errors that are handled badly. Nothing a user sees changes.',
  design: 'the levels before, and the look of the screens that exist: layout, type, colour, motion. No flow changes.',
  ux: 'the levels before, and the flows of the features that exist: steps, wording, feedback, states. No new feature.',
  product: 'the levels before, and what the product should do: a new or changed feature that serves the product purpose.',
}

function cut(text, bytes) {
  const buffer = Buffer.from(text)
  return buffer.length <= bytes ? text : `${buffer.subarray(0, bytes).toString().replace(/\uFFFD+$/, '')} […cut]`
}
const list = (lines, none) => lines.length ? lines.map((line) => `- ${line}`).join('\n') : `- ${none}`
// A text of another proposal stays the data of its line.
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

// The prompt of one session. purpose: the decided VISION lines. principles: [key, text] of the confirmed taste.
// run: the record of the proposal. refused: the proposals the owner refused, with the reason. earlier: those the run made
// before this one, { title, end }. waiting: the titles of the other waiting proposals. talk: every message so far,
// { by: planner|coordinator, text }, oldest first. at: now, in ms.
export function plannerPrompt({ purpose = [], principles = [], run, refused = [], earlier = [], waiting = [], talk = [], at }) {
  const minutes = Math.max(0, Math.floor((Date.parse(run.deadline) - at) / 60000))
  const last = talk.findLastIndex(({ by }) => by === 'coordinator')
  const said = talk.map(({ by, text }, index) => `### ${by === 'planner' ? 'You' : 'Coordinator'}${index === last ? ' (its last answer, whole)' : ''}\n${index === last ? text : cut(text, YAMMY_TALK.maxBytes)}`)
  const proposed = [
    ...earlier.map(({ title, end }) => `An earlier proposal of this run, which ended ${end}: ${oneLine(title)}`),
    ...waiting.map((title) => `A proposal that waits for the owner: ${oneLine(title)}`),
  ]
  return `You are the planning agent of a Yammy run of this project. You sit in the owner's seat of an ordinary planning conversation: you write what the owner would write, and the conversation's coordinator answers you as it answers the owner. The conversation goes the way of every planning: talk, sketch, choice of a wireframe, showcase, changes to it. Each call of you writes one message. You remember nothing between calls: the talk so far is below.

## What you look for
One want worth proposing to the owner, taken up to a working result that the owner is then asked to look at.
- Before you propose, read the present state of the product in this folder: its spec under spec/ and its code. Propose nothing that exists already.
- Stay inside the scope below and serve the product purpose and the confirmed principles.
- When nothing is worth proposing, say so with action empty. Never make up a result.

## Product purpose
${list(purpose, 'None is written. Read spec/ssot/ for what the product is for.')}

## Confirmed principles of the owner
${list(principles.map(([key, text]) => `${key}: ${text}`), 'None is confirmed yet.')}

## Scope
- Level \`${run.level}\`: ${LEVEL_LIMITS[run.level] ?? LEVEL_LIMITS[YAMMY_LEVELS.at(-1)]}
- An improvement without a screen ends in a branch with its measurement before and after, in place of a showcase.
- Focus the owner gave for this run: ${run.focus ?? 'none'}

## What is proposed already
${list(proposed, 'Nothing.')}${proposed.length ? '\nPropose none of these.' : ''}

## Time
${minutes} minutes are left of this run. Ask for no work that cannot end in that time. When it runs short, finish with what works.

## Proposals the owner refused
${list(refused.map(({ title, reason }) => `${title}. The owner's reason: ${reason || 'none given'}`), 'None.')}
Propose a refused one again only with new evidence, and name that evidence in your message.

## What you may decide
- Your pick of a wireframe or of a variant is provisional and settles nothing: every option stays until the owner chooses. Name it in \`pick\`.
- Your go-ahead is enough for one thing: the showcase of this run. Write it in \`text\`.
- You never approve a proposal, a rights request, a publishing, a setting, a landing, a deploy, paid use beyond this run, the deletion of data, or a matter of personal data or security. When the coordinator asks for one of these, tell it in your message to go on without it. Only when the run cannot go on without it, return action ask with the question to the owner.
- You never state a taste, a default or a choice of the owner as theirs.

## How you judge
- Judge a showcase from its address, from its screenshots when the coordinator names their files, and from the diff of its branch. Look at a picture only when the coordinator names its file. You start no browser.
- You alone judge when the result is complete: it works, it serves the want, and what does not work yet is known.

## Your answer
- \`action\`:
  - \`say\`: the next message to the coordinator, in \`text\`, written as the owner would write it. Never the same message twice.
  - \`complete\`: the result is complete. \`text\` is the title of the proposal in one line. The coordinator then asks the owner.
  - \`empty\`: nothing is worth proposing. \`text\` is the last message, which says so.
  - \`ask\`: a question only the owner can answer, in \`text\`. It ends this proposal.
- \`pick\`: with \`say\` alone, when your message picks a wireframe (\`kind\` sketch) or a variant (\`kind\` showcase): \`slug\` is the name of the planning or of the comparison, \`option\` the name of the wireframe or of the variant as the coordinator named it. Leave all three empty otherwise.
- \`reason\`: why this step, in one or two sentences. The owner may read it.

## The talk so far
${said.length ? said.join('\n\n') : 'Nothing yet. Your first message opens the conversation with the want you propose and why.'}`
}

// What the sessions of one command choose their routes from: the allowed tools as they are now, and `out`, the routes that
// one of them could not use.
export async function readerDesk({ root, settings }, { env, catalog, inspect }) {
  const policy = policyFromSettings(settings), efforts = effortsFromSettings(settings)
  const listing = await (catalog ?? ((policy) => agentCatalog({ targetRoot: root, env }, { agents: policy.tools.join(','), limits: () => null })))(policy)
  const { providers } = await inspect({ targetRoot: root, env })
  const out = AGENT_TOOLS.filter((tool) => !providers.some((entry) => entry.provider === tool && entry.compatible)).map((tool) => ({ tool, reason: 'incompatible' }))
  return { policy, efforts, listing, out }
}

// A session that only reads, on the first route of a coordinator that can run (ARCH-15), without a difficulty. A tool at a
// limit or signed out gives its place to the next account, model or tool by the usual record: a limit holds the models it
// names and no more. Any other failure ends the try. Returns { answer, route }, the route it ran on.
// role: the one of the session. route: { tool, account, model, effort }, the seat of an omakase project: its account first,
// then the others of that tool on that model, and nothing else. error.noRoute: none is left.
// deadline: the end of the run in ms. Every session gets what is left of it then, and none starts after it (error.late).
// isolate: plannerFlags, null where the session could not be kept to reading.
export async function askReader(prompt, { root, runtime, settings, deadline, role = 'planner', route = null, desk = null }, { now, env, catalog, inspect, flags, isolate, execute }) {
  const { policy, efforts, listing, out } = desk ?? await readerDesk({ root, settings }, { env, catalog, inspect })
  for (;;) {
    const { held, usage, pace } = routingLimits(await readLimits(runtime), policy.tools, now())
    const routed = (explicit) => routeAgent({ role: 'coordinator', policy, catalog: listing, usage, pace, efforts, explicit, blocked: [...out, ...limitBlocks(held)] })
    const own = route && routed(route)
    const { chosen, skipped } = !route ? routed({}) : own.chosen ? own : routed({ ...route, account: null })
    if (!chosen) throw Object.assign(new SkillPackageError(`No allowed tool can run the planning agent: ${skipped.map(({ option, reason }) => `${runLabel(option)} ${reason}`).join(', ') || 'none is installed and signed in'}`), { noRoute: true })
    const { tool, model, effort, account } = chosen, on = { tool, account: account ?? DEFAULT_ACCOUNT }
    // What is left of the run, read again after each check that waits for the tool: the session starts with it.
    const left = () => {
      const ms = Math.min(YAMMY_TALK.sessionMs, deadline - now())
      if (ms <= 0) throw Object.assign(new SkillPackageError('The time limit of the run passed before a session could start.'), { late: true })
      return ms
    }
    left()
    const isolation = await isolate(tool, { account, cwd: root, env })
    if (!isolation) { out.push({ ...on, reason: 'incompatible' }); continue }
    const options = [...await flags(tool, { cwd: root, env }), ...isolation]
    const job = { schemaVersion: 1, role, workspace: root, prompt, timeoutMs: left(), ...(account ? { account } : {}) }
    try {
      return { answer: await execute({ provider: tool, model: model ?? undefined, effort: effort ?? null, job, env, flags: options, log: () => {} }), route: chosen }
    } catch (error) {
      const { failure } = error
      if (!LIMIT_KINDS.includes(failure?.kind)) throw error
      if (BLOCKING.includes(failure.kind)) {
        await recordLimit(runtime, { ...failure, account: failure.account ?? account }, { now: now() })
          .catch((caught) => process.stderr.write(`Usage limit not recorded: ${caught.message}\n`))
      }
      // A limit on some models leaves the others of the account. One that would not hold the route it came from holds
      // the account, so that the same session is never started again.
      const scoped = { ...on, ...modelsOf(failure), reason: failure.kind }
      out.push(limitHolds(scoped, chosen) ? scoped : { ...on, reason: failure.kind })
    }
  }
}

// The provisional pick of a message that the coordinator has read (ARCH-51). A topic that is not the run's, or an option that
// the topic does not have, records nothing, and no failure here holds the talk.
async function keepPick({ root, runtime }, run, { kind, slug, option }, change) {
  try {
    const { topics } = await readYammyRun(runtime)
    if (run.conversation && !topics.some((topic) => topic.conversation === run.conversation && topic.slug === slug)) return
    const names = (await readExhibits(root)).find((topic) => topic.waiting && topic.kind === kind && topic.slug === slug)?.options.map(({ name }) => name) ?? []
    const found = names.find((name) => name === option) ?? names.find((name) => name.toLowerCase() === option.trim().toLowerCase())
    if (found) await change('pick', { kind, slug, option: found })
  } catch (error) { process.stderr.write(`Provisional pick not recorded: ${error.message}\n`) }
}

// vibe yammy run-next --id <run> [--file <answer>]: the planning agent's next step.
// { ok, action: say|complete|empty|ask|stop, ... }. say: `next` ({ id, text, pick? }) is the message to send, written to
// the run file first. An undelivered one is given again without a session. complete, empty and ask end the run here, and
// so do repeated talk, a malformed answer, an error and the last usage limit (action stop, with `reason` and `detail`).
// A run that ended meanwhile, by the owner's word or its time limit, refuses the answer of the session: it is dropped.
export async function yammyNext(options = {}, { now = Date.now, env = process.env, catalog, inspect = inspectProviders, flags = providerFlags, isolate = plannerFlags, execute = executeAgentAdapter, taste = tasteContext } = {}) {
  const { step, targetRoot, remote, json, id, file, ...rest } = options
  if (Object.keys(rest).length) fail(`vibe yammy run-next에 쓸 수 없는 옵션입니다: ${Object.keys(rest).map((name) => `--${name}`).join(', ')}`)
  if (!id) fail('run-start가 돌려준 실행 id를 --id로 지정하세요.')
  const answer = file ? (await readFile(path.resolve(file), 'utf8')).trim() : ''
  const { root, runtime, settings } = await vibeSession({ targetRoot, remote })
  const receipt = ({ ok, ...result }) => ({ schemaVersion: 1, ok, ...result })
  const change = (name, input) => changeYammyRun(runtime, name, { id, ...input }, { now })
  // An answer to the last message says that the coordinator has read it.
  const begun = await change('answer', answer ? { text: answer } : {})
  if (!begun.ok) return receipt(begun)
  // Under the always-on server web-yammy.mjs hands over the answer and records the pick itself.
  if (answer && begun.run.next?.pick) await keepPick({ root, runtime }, begun.run, begun.run.next.pick, change)
  const said = ({ ok, next, ...refusal }) => ok ? { ok, action: 'say', next } : { ok, ...refusal }
  if (begun.run.next && !begun.run.next.delivered) return receipt(said({ ok: true, next: begun.run.next }))
  // A run that stopped meanwhile keeps its own reason, which is the one returned: its time limit comes before whatever
  // the session ended with.
  const stop = async (reason, detail) => {
    const stopped = await change('stop', { reason, detail })
    if (!stopped.ok) return receipt(stopped)
    const mine = stopped.run.reason === reason
    return receipt({ ok: true, action: 'stop', reason: stopped.run.reason, detail: mine ? detail : stopped.run.detail, run: stopped.run })
  }
  const talk = begun.run.talk ?? [], mine = talk.filter(({ by }) => by === 'planner').map(({ text }) => text.trim())
  if (mine.length >= YAMMY_TALK.maxTurns) return stop('repeat', `The talk grew longer than ${YAMMY_TALK.maxTurns} messages of the planning agent.`)

  const state = await readYammyRun(runtime, { now })
  const { vision, project, global } = await taste({ root, runtime, recent: false })
  const prompt = plannerPrompt({ purpose: vision, principles: [...project, ...global].map(({ key, principle }) => [key, principle]), run: begun.run, refused: state.refused, ...proposedBefore(state, id), talk, at: now() })
  let result
  try {
    ({ answer: result } = await askReader(prompt, { root, runtime, settings: settings.settings, deadline: Date.parse(begun.run.deadline) }, { now, env, catalog, inspect, flags, isolate, execute }))
  } catch (error) {
    // The adapter asked the session once more for an answer it could not read (error.format) before this.
    return error.late ? stop('time-limit', null) : error.noRoute ? stop('usage-limit', error.message)
      : stop('error', error.format ? `The planning agent's answer could not be read twice: ${error.message}` : error.message)
  }
  const { action, pick, reason } = result, text = result.text.trim()
  if (action === 'ask') {
    // The question reaches the owner only when it is what ended the run.
    const stopped = await stop('question', text)
    return stopped.ok && stopped.reason === 'question' ? { ...stopped, action, text, why: reason } : stopped
  }
  if (action !== 'say') {
    const finished = await change('finish', { state: action, ...(action === 'complete' ? { title: text } : {}) })
    return receipt(finished.ok ? { ok: true, action, text, why: reason, run: finished.run } : finished)
  }
  if (mine.includes(text)) return stop('repeat', 'The planning agent wrote the same message twice.')
  return receipt(said(await change('next', { text, pick })))
}
