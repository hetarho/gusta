// The planning agent of a Yammy run (ARCH-50, ARCH-51): one fresh session for each message it writes in the owner's seat.
// `vibe yammy run-next` asks it with the talk so far and ends the run where its answer, a limit or an error ends it.
// The run file is yammy-run.mjs's.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { executeAgentAdapter, plannerFlags } from './agent-adapter.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { effortsFromSettings, minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { routeAgent, runLabel } from './agent-route.mjs'
import { SkillPackageError } from './errors.mjs'
import { readExhibits } from './exhibits.mjs'
import { changeOmakase, lastPartHours, nextOmakase, OMAKASE, OMAKASE_GOAL, OMAKASE_PRODUCT_RULES, omakaseLanguage, omakaseRoutes, openRoutes, orchestratorAfter, readOmakase } from './omakase.mjs'
import { BLOCKING, LIMIT_KINDS, limitBlocks, limitHolds, modelsOf, readLimits, recordLimit, routingLimits } from './provider-limits.mjs'
import { AGENT_TOOLS, YAMMY_LEVELS } from './providers.mjs'
import { readRanking } from './route-score.mjs'
import { tasteContext } from './taste.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { inspectProviders, providerFlags } from './work-providers.mjs'
import { changeYammyRun, openWork, proposedBefore, readYammyRun } from './yammy-run.mjs'

// maxTurns: the messages the planning agent may write in one proposal. maxBytes: what the prompt keeps of each message but
// the last answer. sessionMs: the longest one session may take to write a message. early: how often in a row the
// orchestrator of an omakase project may call a proposal complete whose work has not landed.
export const YAMMY_TALK = { maxTurns: 40, maxBytes: 2000, early: 3, sessionMs: 15 * 60 * 1000 }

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

// The talk so far as the prompt shows it.
function talkText(talk) {
  const last = talk.findLastIndex(({ by }) => by === 'coordinator')
  return talk.map(({ by, text }, index) => `### ${by === 'planner' ? 'You' : 'Coordinator'}${index === last ? ' (its last answer, whole)' : ''}\n${index === last ? text : cut(text, YAMMY_TALK.maxBytes)}`).join('\n\n')
}

const showcaseJudgment = (decision) => `For a showcase with a screen, open the latest pictures named by the coordinator before you ${decision}. Open only the pictures it names.
  - If the coordinator gives neither files nor a reason, ask it once for the pictures, then go on. If you cannot open a file, say so and why.
  - Judge from the pictures you could see, the address and the branch diff. You start no browser.`

// The seat of an omakase project picks by pictures and never gives them up at the first failure (ARCH-72). Whether it asked
// before is read from the talk: nothing counts it.
const seatJudgment = `For a showcase with a screen, open the latest pictures named by the coordinator before you pick a variant. Open only the pictures it names.
  - If the coordinator gives neither files nor a reason, ask it once for the pictures, then go on.
  - When you cannot open a named file, say which and why and ask the coordinator to have that picture taken again. Never pick from the code alone then.
  - When the talk so far shows that you asked for it before and it cannot be taken or opened a second time, pick by what the coordinator reports to have seen. Where nobody could see any, pick from the code. Say in \`reason\` what you picked by.
  - You start no browser.`

// The prompt of one session. purpose: the decided VISION lines. principles: [key, text] of the confirmed taste.
// run: the record of the proposal. refused: the proposals the owner refused, with the reason. earlier: those the run made
// before this one, { title, end }. waiting: the titles of the other waiting proposals. talk: every message so far,
// { by: planner|coordinator, text }, oldest first. at: now, in ms.
export function plannerPrompt({ purpose = [], principles = [], run, refused = [], earlier = [], waiting = [], talk = [], at }) {
  const minutes = Math.max(0, Math.floor((Date.parse(run.deadline) - at) / 60000))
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
- ${showcaseJudgment('call it complete')}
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
${talkText(talk) || 'Nothing yet. Your first message opens the conversation with the want you propose and why.'}`
}

// What the orchestrator of an omakase project carries out in one proposal (ARCH-59), by the step of its record.
const quoted = (value) => JSON.stringify(value)
const SEAT_STEPS = {
  foundation: ({ plan, product }) => `The foundation of the product. No feature is part of it.
- First have the product purpose written into spec/ssot/VISION.md from the plan: ${quoted({ ...product, vision: plan.vision })}. Tell the coordinator to write its prose in English from \`vision\`. The name stays as it is, and \`purpose\` is the owner's line, which is not copied there.
- Then have the architecture, the checks and the settings settled, each with the value that the coordinator recommends.
- The architecture carries the whole product as planned, its data included, and is not the smallest one that the first feature gets by with. The plan lists what the first version leaves out in ${quoted(plan.without ?? [])}: carry what it names as coming later, and nothing of what it names as not built.
- The architecture names the rule for the data folder: the folder that DATA_DIR names, else one inside the checkout, with a stored form that the version before can still read. Accounts and stand-ins are built as under "What the product may have".
- The settings keep the defaults of their registry. One long-lived branch is the land branch, and push and deploy stay off. Leave the permission mode as it is.
- Have the architecture hold one decision about serving the product with these sub-lines, each command and address in backticks:
  - \`- build:\` the command that builds it from a fresh checkout, installing what it needs.
  - \`- serve:\` the command that serves it on 127.0.0.1 at $PORT only and stays in the foreground. The publishing uses it and \`build:\`.
  - \`- look:\` the command that serves it filled with made-up example data on 127.0.0.1 at $PORT, in the foreground and without DATA_DIR. The looks at the product use it.${plan.questions?.length ? `
  - \`- try:\` the command that repeats the trials on the built product without a browser, PORT or DATA_DIR, within five minutes. Read GUSTA_TRIAL_QUESTIONS as JSON, the fixed questions and marks: ${quoted(plan.questions)}. Measure against those marks. Print one JSON line last on stdout: {"results":[{"value":"measurement","met":true}]}, one entry per question in order. Use true or false, null only for comparisons by sessions. An unbuilt capability fails.` : ''}
  - \`- pages:\` the addresses of its key screens and their important states, at most 12, \`/\` first, queries allowed. Each opens its screen directly under the \`look:\` command.
- Where a screen is behind a sign-in, the way past it that \`look:\` needs must not exist in the published product: it answers under that command alone. Have one deterministic check among the project's checks that it is refused under \`serve:\`.
- It is complete once the spec, an empty product that starts with these commands and its checks are on the land branch.`,
  design: () => `The look of the product, settled before its first feature. No feature is part of it.
- Your first message tells the coordinator to start one showcase of at least three complete looks, with no wireframe round before it.
- Each look shows the same key screens of the planned product, at least three of them, in real colours, type, words and pictures, in the width of a phone and of a desktop.
- The looks differ at first glance in mood, type, colour and the kind of pictures, not in the place of a button.
- Pictures are generated wherever the product gains by them: illustrations, icons, a mark, a cover, sample content. They are kept in the repository in the size they are shown, and the product never loads them from elsewhere.
- Have the pictures made by a session whose tool can generate them: the coordinator chooses it by what the tool can do, with \`--prefer\`. Where no allowed tool can, the looks use drawn graphics: record that in \`decisions\` and have the design domain say it.
- The coordinator takes pictures of every look and has what looks wrong repaired before you pick.
- Open the pictures and pick by them. Where you could not open them, have them taken again, and never pick from the code alone. When they cannot be taken or opened a second time either, pick by what the coordinator reports to have seen, and where nobody could see any, from the code. Say in \`reason\` what you picked by.
- Then have the pick written as a design domain of the project's spec: its tokens, type, surfaces, pictures, motion and tone of words, with the picked screens kept in the repository as the reference screens.
- Have a task written and carried out that puts the tokens, the type, the pictures and the reference into the product, reviewed independently, and have both landed.
- It is complete once the design domain and the work of that task are on the land branch.`,
  repair: (record, findings) => `The repair of what blocks the first deployment. Have each of these findings repaired and nothing else:
${list(findings.map(({ text }) => quoted(text)), 'None is on record.')}`,
  release: ({ publishReason }) => `The publishing of what has landed. The owner's press covers this one.
- Have the coordinator ask for it with \`gusta web live publish\`, naming the commands of the lines \`build:\` and \`serve:\` in spec/ssot/ARCH.md.
- The product runs with no environment value: nobody enters one. The coordinator may name the values that turn a real service on with \`--values\`, each with \`"needed": false\`, which is true when it is left out.
- A needed value is still refused. When the product needs one, have it changed until it runs without, and have the change landed first.
${publishReason ? `- The last publishing failed: ${quoted(publishReason)}. Have the cause repaired and landed first.\n` : ''}- It is complete once the coordinator has asked for the publishing.`,
  feature: (record, { title, want }) => `This one feature of the plan and no other: ${quoted({ title, want })}
- Your first message tells the coordinator the want as an owner would say it.
- Go the way of every planning with it: talk, sketch, your pick of a wireframe, a showcase where a picture leaves a question open, your pick of a variant.
- Every wireframe uses the settled tokens of the design domain, where the project has one.
- Have pictures generated wherever the product gains by them, by a session whose tool can generate them, kept in the repository in the size they are shown and never loaded from elsewhere.
- Have every screen that the feature adds or changes built with its states for empty, loading, failed and full.
- Then adopt it: tell the coordinator to write the decisions and the tasks, to implement them, to have them reviewed independently and to land them.
- Have the sub-lines \`build:\`, \`serve:\`, \`look:\` and \`pages:\` in spec/ssot/ARCH.md, and the example data of \`look:\`, kept true where the feature changes one, such as with a new key screen.${record.plan?.questions?.length ? '\n- Keep try: measuring the finished product against the unchanged marks in GUSTA_TRIAL_QUESTIONS without a browser.' : ''}
- It is complete once that work is on the land branch and every task of it is done.`,
}
export function trialBrief(trials) {
  const { plan, questions, attempt } = trials.at(-1)
  const { name, purpose, who, instead, better } = plan
  const previous = attempt > 1 ? trials.at(-2) : null
  return `Idea, person and situation: ${quoted({ name, purpose, who, instead, better })}
Questions in trial order: ${quoted(questions.map((index) => plan.questions[index]))}${previous ? `\nLast miss and change to the core: ${quoted({ missed: previous.missed, change: previous.change })}` : ''}`
}

// Before approval only the trial is authorized. Give the worker the frozen subset, even on a later cycle.
function trialPrompt({ trials }, { tongue, talk, early, principles, advice }) {
  const { id } = trials.at(-1)
  return `${OMAKASE_GOAL}

Here build only the core to find out whether that goal can be reached.
You are the orchestrator. Before approval you decide the trial alone. Ask the owner nothing. You only write one message per call to the coordinator, who carries out this trial in one conversation. Nothing lands. The start covers provider quota for the trial only. Never authorize publishing, payment, new permissions, external accounts, data deletion or use of personal data.

## Give the coordinator this brief for one delegated worker
${trialBrief(trials)}
- Have the worker build only what those questions need in a separate worktree on trial/${id} from the project's first commit. No ARCH, SSOT or tasks. No look, extra features, accounts or stored data. State in memory is fine.
- After the worker commits, have the coordinator run vibe yammy run-trial --handoff and switch to trial/${id} in its own vibe workfolder. Only edit and commit there.
- Keep the questions and marks unchanged. Have the coordinator run each trial as specified. For script, measure by a repeatable script without a browser. If a question requires a return on another day, simulate it in the script or mark it untried if the core cannot support that.
- For sessions, have read-only sessions compare unnamed A and B blind. Only the coordinator knows which is which. Report a proxy as a proxy.
- Have the coordinator commit the scripts and root trial.json on that branch. Use exactly results, run and open. The results array has one object per question in order, with only value (measurement, up to 120 characters), met (true, false or null for untried), how and limits. Give a reason for missing evidence. All strings are nonempty plain lines up to 300 characters unless shorter above.
- run is the command that repeats the scripted trials without a browser, null only for comparisons alone. open is the command that serves the core on 127.0.0.1 at $PORT, null only if there is nothing to open.
- Have the coordinator verify the branch tip and file, switch back to the conversation branch and keep the trial branch. Never merge it. Make no changes after completion.

## Owner advice and principles within those limits
${list([...advice.map(({ text }) => quoted(text)), ...principles.map(([key, text]) => `${key}: ${text}`)], 'None.')}

## Your answer
- action say: put your next message in text. Never repeat a message.
- action complete: trial/${id} exists with a valid committed trial.json, even if a mark was missed. Summarize in text.
- action leave: end this try if the evidence cannot be delivered. Give the reason in text.
- Explain the action in reason. Leave all pick fields empty. List only your trial decisions in decisions (about, choice, reason), or []. Write in ${tongue}.
${early ? `\n## Your last answer was refused\n${early}. Have the coordinator correct the branch or file, or leave this try.\n` : ''}
## The talk so far
${talkText(talk) || 'Nothing yet. Your first message opens the conversation.'}`
}

// The prompt of the orchestrator in the planning agent's seat. record: the omakase record. run: the proposal, whose `omakase`
// names the step. findings: those of a repair. early: why its last `complete` was refused, or null.
export function orchestratorPrompt({ record, run, findings = [], principles = [], talk = [], early = null, language = 'en', at }) {
  const feature = record.features.find(({ id }) => id === run.omakase), advice = record.advice.filter(({ readAt }) => !readAt)
  const hours = Math.max(0, Math.floor((Date.parse(record.deadline) - at) / 3600000)), tongue = language === 'ko' ? 'Korean' : 'English'
  if (run.omakase === 'trial') return trialPrompt(record, { tongue, talk, early, principles, advice })
  const last = Math.round(lastPartHours(record.hours) * 10) / 10
  return `${OMAKASE_GOAL}

You are the orchestrator of an omakase project: agents alone make a new product up to its first deployment, and the owner is asked only after that. You sit in the owner's seat of a planning conversation and decide in the owner's place. The conversation's coordinator answers you as it answers the owner, and it does all the work: you only write messages. Each call of you writes one message. You remember nothing between calls: what you need is below.

## What this conversation is for
${feature ? SEAT_STEPS.feature(record, feature) : SEAT_STEPS[run.omakase](record, findings)}

## The product and its plan
${list([quoted(record.product), ...record.features.map(({ title, want, state, reason }) => quoted({ title, want, state, ...(reason ? { reason } : {}) }))])}

## What you decided so far
${list(record.decisions.map(({ about, choice, reason }) => quoted({ about, choice, reason })), 'Nothing yet.')}

## Advice of the owner that you have not read yet
${list(advice.map(({ text }) => quoted(text)), 'None.')}
Follow it where it fits. It lifts nothing of what you never approve.

## Confirmed principles of the owner
${list(principles.map(([key, text]) => `${key}: ${text}`), 'None is confirmed yet.')}

## Time
${hours} hours are left for everything up to the deployment. No feature starts in the last ${last} ${last === 1 ? 'hour' : 'hours'}. Keep to what the want needs: that is a rule against extras, never against the finish that the goal asks for.

## What the product may have
${OMAKASE_PRODUCT_RULES}

## What you may decide
- Your pick of a wireframe or of a variant is final. Name it in \`pick\`.
- You adopt a proposal. That is the go-ahead for its decisions, its tasks, its implementation, its showcase, its landing after an independent review, and the provider quota of these. Say so in \`text\`.
- You never approve a rights request, a setting that widens what sessions may do, paid use beyond the period, a real payment, an account at a service, a remote repository, a host name, an environment value, the deletion of data, a publishing${run.omakase === 'release' ? ' beyond the one of this conversation' : ''}, or a matter of personal data or security beyond what the product may have. When the coordinator asks for one of these, tell it to take a way that needs none.
- The accounts of the product itself and the data that its users keep in it are yours to decide, within what the product may have.
- Nobody answers a question meanwhile: ask the owner nothing and decide it yourself.
- You never state a taste, a default or a choice of the owner as theirs. What you decide is yours.

## How you judge
- Read the spec under spec/ and the code in this folder.
- ${seatJudgment}

## Your answer
- \`action\`:
  - \`say\`: the next message to the coordinator, in \`text\`. Never the same message twice.
  - \`complete\`: ${run.omakase === 'release' ? 'the publishing was asked for' : 'the work has landed'}. \`text\` is what was done, in one line.
  - \`leave\`: no way was found. \`text\` is the reason, in one or two sentences.${feature ? ' The next feature follows.' : run.omakase === 'foundation' ? ' It ends the whole project.' : run.omakase === 'design' ? ' The features follow without it.' : ''}
- \`pick\`: with \`say\` alone, when your message picks a wireframe (\`kind\` sketch) or a variant (\`kind\` showcase): \`slug\` is the name of the planning or of the comparison, \`option\` the name of the wireframe or of the variant as the coordinator named it. Leave all three empty otherwise.
- \`reason\`: why this step or this pick, in one or two sentences. The owner reads it.
- \`decisions\`: what else this message decides in the owner's place, such as an adoption: \`about\`, \`choice\` and \`reason\` in a few words each. Leave a pick out, and the list empty for nothing.
- Write \`text\`, \`reason\` and the \`about\`, \`choice\` and \`reason\` of every decision in ${tongue}, whatever language the texts above and below have. The names in \`pick\` stay as the coordinator gave them. The coordinator writes the spec in English.
${early ? `\n## Your last answer was refused\nYou called this complete, but ${early}. Have the coordinator finish and land the work, or leave it with the reason.\n` : ''}
## The talk so far
${talkText(talk) || 'Nothing yet. Your first message opens the conversation.'}`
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

// The orchestrator's message on its own route. At a limit its seat goes to the next one that can run, and the record with it.
// promptIn(language): the prompt, in the language saved when the one in the seat begins.
async function askOrchestrator(promptIn, { root, runtime, settings, deadline }, { now, env, catalog, inspect, flags, isolate, execute, ranking, language }) {
  const desk = await readerDesk({ root, settings }, { env, catalog, inspect }), closed = []
  for (;;) {
    const record = await readOmakase(runtime, { now }), seat = record.participants.find(({ id }) => id === record.orchestrator)
    try {
      return (await askReader(promptIn(await omakaseLanguage(record, language)), { root, runtime, settings, deadline, desk, role: 'omakase-seat', route: seat }, { now, env, catalog, inspect, flags, isolate, execute })).answer
    } catch (error) {
      if (!error.noRoute) throw error
      closed.push(seat)
      const routes = omakaseRoutes({ catalog: desk.listing, limits: await readLimits(runtime), policy: desk.policy, minPace: minPaceFromSettings(settings), ranking: await ranking(), efforts: desk.efforts, now: now() })
      const next = orchestratorAfter(record, openRoutes(routes, { closed, out: desk.out }))
      if (!next || !(await changeOmakase(runtime, ...next, { now })).ok) throw error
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
// A proposal of an omakase project is written by its orchestrator (orchestratorNext): action say|complete|leave|stop, and wait
// with `until` while no allowed account can run.
export async function yammyNext(options = {}, { now = Date.now, env = process.env, catalog, inspect = inspectProviders, flags = providerFlags, isolate = plannerFlags, execute = executeAgentAdapter, taste = tasteContext, ranking = readRanking, language = readUiLanguage } = {}) {
  const { step, targetRoot, remote, json, id, file, ...rest } = options
  if (Object.keys(rest).length) fail(`vibe yammy run-next에 쓸 수 없는 옵션입니다: ${Object.keys(rest).map((name) => `--${name}`).join(', ')}`)
  if (!id) fail('run-start가 돌려준 실행 id를 --id로 지정하세요.')
  const answer = file ? (await readFile(path.resolve(file), 'utf8')).trim() : ''
  const context = await vibeSession({ targetRoot, remote }), { root, runtime, settings } = context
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
    if (stopped.waits) return receipt({ ok: true, action: 'wait', until: stopped.until, detail, run: stopped.run })
    const mine = stopped.run.reason === reason
    return receipt({ ok: true, action: 'stop', reason: stopped.run.reason, detail: mine ? detail : stopped.run.detail, run: stopped.run })
  }
  const failed = (error) => error.late ? stop('time-limit', null) : error.noRoute ? stop('usage-limit', error.message)
    // The adapter asked the session once more for an answer it could not read (error.format) before this.
    : stop('error', error.format ? `The planning agent's answer could not be read twice: ${error.message}` : error.message)
  const talk = begun.run.talk ?? [], mine = talk.filter(({ by }) => by === 'planner').map(({ text }) => text.trim())
  if (mine.length >= YAMMY_TALK.maxTurns) {
    const t = begun.run.omakase ? await ownersWords(runtime, now, language) : translator('en')
    return stop('repeat', t(`The talk grew longer than ${YAMMY_TALK.maxTurns} messages of the planning agent.`, `대화가 메시지 ${YAMMY_TALK.maxTurns}개를 넘어 길어졌습니다.`))
  }

  const { vision, project, global } = await taste({ root, runtime, recent: false })
  if (begun.run.omakase) {
    return orchestratorNext({ context, run: begun.run, talk, mine, principles: [...project, ...global].map(({ key, principle }) => [key, principle]) },
      { change, stop, failed, receipt, said }, { now, env, catalog, inspect, flags, isolate, execute, ranking, language })
  }
  const state = await readYammyRun(runtime, { now })
  const prompt = plannerPrompt({ purpose: vision, principles: [...project, ...global].map(({ key, principle }) => [key, principle]), run: begun.run, refused: state.refused, ...proposedBefore(state, id), talk, at: now() })
  let result
  try {
    ({ answer: result } = await askReader(prompt, { root, runtime, settings: settings.settings, deadline: Date.parse(begun.run.deadline) }, { now, env, catalog, inspect, flags, isolate, execute }))
  } catch (error) { return failed(error) }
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

// t(en, ko) for a reason that the owner reads in an omakase project, in the language saved now.
const ownersWords = async (runtime, now, fallback) => translator(await omakaseLanguage(await readOmakase(runtime, { now }), fallback))
// Why openWork found the work unfinished, for the owner.
function unfinished(t, open) {
  const tasks = open.match(/\bT\d+\b/g)?.join(', ')
  return t(`The work did not land: ${open}.`, `작업이 반영되지 않았습니다: ${tasks ? `아직 끝나지 않은 태스크가 있습니다(${tasks})` : '이 제안을 시작한 뒤 반영 브랜치에 새 커밋이 없습니다'}.`)
}

// The same step for a proposal of an omakase project (ARCH-59). What the orchestrator decides goes to the omakase record once
// its message is recorded, and the owner's advice that it saw then counts as read.
async function orchestratorNext({ context, run, talk, mine, principles }, { change, stop, failed, receipt, said }, deps) {
  const { root, runtime, settings } = context, { now } = deps, words = () => ownersWords(runtime, now, deps.language)
  let early = null
  for (let turn = 1; ; turn++) {
    const record = await readOmakase(runtime, { now }), { findings } = nextOmakase({ ...record, waitUntil: null }, now())
    let answer
    try {
      answer = await askOrchestrator((language) => orchestratorPrompt({ record, run, findings, principles, talk, early, language, at: now() }),
        { root, runtime, settings: settings.settings, deadline: Date.parse(run.deadline) }, deps)
    } catch (error) { return failed(error) }
    const { pick, reason } = answer, text = answer.text.trim()
    const recorded = async (result) => {
      if (!result.ok) return result
      const decisions = [...(pick ? [{ about: pick.slug, choice: pick.option, reason: reason.trim() || text }] : []), ...answer.decisions ?? []]
      for (const decision of decisions) await changeOmakase(runtime, 'decide', { ...decision, step: run.omakase }, { now })
      const seen = record.advice.filter(({ readAt }) => !readAt).map(({ id }) => id)
      if (seen.length) await changeOmakase(runtime, 'read-advice', { ids: seen }, { now })
      return result
    }
    if (answer.action === 'say') {
      if (mine.includes(text)) return stop('repeat', (await words())('The orchestrator wrote the same message twice.', '오케스트레이터가 같은 메시지를 되풀이했습니다.'))
      return receipt(said(await recorded(await change('next', { text, pick }))))
    }
    // Nobody answers a question, so one leaves the proposal too.
    if (answer.action !== 'complete') {
      const left = await recorded(await stop('leave', text))
      return left.ok && left.reason === 'leave' ? { ...left, action: 'leave', text, why: reason } : left
    }
    // A release lands nothing by itself: the host sees whether it was published.
    const work = run.omakase === 'release' ? { tip: null, open: null } : await openWork(context, run)
    if (!work.open) {
      const finished = await recorded(await change('finish', { state: 'complete', title: text, commit: work.tip }))
      return receipt(finished.ok ? { ok: true, action: 'complete', text, why: reason, run: finished.run } : finished)
    }
    if (turn === YAMMY_TALK.early) {
      const t = await words()
      return stop('repeat', run.omakase === 'trial' ? t(`Trial incomplete: ${work.open}.`, `핵심 시험을 마치지 못했습니다. ${work.open}`) : unfinished(t, work.open))
    }
    early = work.open
  }
}
