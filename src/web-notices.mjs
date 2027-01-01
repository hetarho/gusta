import { DEFAULT_ACCOUNT, signInPlace, signInSide } from './accounts.mjs'
import { CONTRACT } from './web-contract.mjs'
import { COPIES, fileRecord, TOOLS_UPDATE } from './host-tools.mjs'

export const NOTICE = { summaryChars: 240, factChars: 600, signInCheckMs: 10 * 60_000 }

function summary(value) {
  const text = (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value)).trim()
  if (text.length <= NOTICE.summaryChars) return text
  const cut = text.slice(0, NOTICE.summaryChars)
  const end = Math.max(cut.lastIndexOf('\n'), ...[...cut.matchAll(/[.!?](?:\s|$)/g)].map(m => m.index + 1))
  return (end > 0 ? cut.slice(0, end) : cut).trim()
}

function runText(value) {
  if (!value || typeof value !== 'object') return value
  const saved = value.saved ?? [], held = value.held ?? []
  return `Saved: ${saved.length}${saved.length ? ` (${saved.map(item => item.title).filter(Boolean).join(', ')})` : ''}. Held: ${held.length}.${value.unavailable ? ' Candidate list unavailable.' : ''}${value.limit ? ` Usage limit until ${value.limit}.` : ''}`
}

const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string')
const count = value => Number.isSafeInteger(value) && value >= 0
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// The five facts a `vibe loop` run ends with (ARCH-47). `inbox` is null when the run could not read it, `next` when there is none.
const isEnd = facts => isObject(facts) && strings(facts.finished) && strings(facts.leftParked) &&
  (facts.inbox === null || (isObject(facts.inbox) && Object.values(facts.inbox).every(count))) &&
  isObject(facts.checks) && strings(facts.checks.items) && count(facts.checks.more) && (facts.next === null || typeof facts.next === 'string')
const fact = value => { const text = value.replace(/\s+/g, ' ').trim(); return text.length > NOTICE.factChars ? `${text.slice(0, NOTICE.factChars - 1)}…` : text }
// A line or a list for each fact.
function endText({ finished, inbox, leftParked, checks, next }) {
  const names = values => values.map(fact).join(', ') || 'none'
  const added = inbox ? names(Object.entries(inbox).filter(([, lines]) => lines).map(([kind, lines]) => `${lines} ${kind}`)) : 'unknown'
  const open = [...checks.items.map(fact), ...(checks.more ? [`and ${checks.more} more`] : [])].map(item => `\n- ${item}`).join('')
  return [`Tasks finished: ${names(finished)}`, `Inbox lines added: ${added}`, `Left parked: ${names(leftParked)}`,
    `Checks not run or not passed:${open || ' none'}`, `Next step: ${next ? fact(next) : 'none'}`].join('\n')
}

// `side` is named for an account with two sign-ins, so the owner knows which one to renew.
const signInText = ({ tool, account, side }) => `${tool}: ${label(account)}${side ? ` (${side})` : ''} — sign in again from the accounts view`
const rightsText = ({ kind, reason }) => summary(`${kind}: ${reason.trim().split(/[\r\n]/, 1)[0]}`)
const letterText = ({ from, what }) => summary(`${from.name}: ${what.trim().split(/[\r\n]/, 1)[0]}`)
// Their texts come masked from the live service. The commands of a request are never put in a notice.
const publishText = ({ commit, subject }) => summary(`Waits for your press: ${commit.slice(0, 12)} ${subject ?? ''}`)
const failedText = (commit, reason) => summary(`Publishing ${commit ? `${commit.slice(0, 12)} ` : ''}failed: ${reason}`)
// The installed versions of a tool, one when both copies have the same.
const installedText = tool => [...new Set(COPIES.map(copy => tool[copy]).filter(Boolean))].join(' / ') || '-'
const behindText = ({ name, newest, reason, ...tool }) => `${name} is still at ${installedText(tool)}, the newest version is ${newest}.${reason ? ` The last update failed: ${reason}` : ''}`
// No account is named: only whose copy it is and whether the copy or a sign-in broke.
const NOT_WORKING = { copy: 'copy does not start', account: 'account is signed out' }
const notWorkingText = ({ name, newest, notWorking }) => `${name} does not work after its update to ${newest}: ${notWorking.map(({ copy, what }) => `${copy} ${NOT_WORKING[what]}`).join(', ')}.`
const label = value => typeof value === 'string' ? value : value?.label ?? ''
const roomLink = id => id ? `/rooms/${encodeURIComponent(id)}` : null
// An earlier version posted a notice for an ordinary answer too. A run's end has an alert.
// Neither the list nor an event stream shows such a one (WEB-4).
export const isHiddenNotice = ({ stream, kind, data }) => stream === 'lobby' && kind === 'notice' && data?.kind === 'done' && !data.alert
// The journal of an earlier version has notices that link a report. It stays as it is, and what goes out leaves the link out.
export function withoutReport(event) {
  if (!event.data?.links?.report) return event
  const { report, ...links } = event.data.links
  return { ...event, data: { ...event.data, links } }
}

export function create(context) {
  const { journal, services } = context
  const states = new Map()
  // Sign-ins whose notice still stands, by tool, label and side. `id` and `at` are those of the last rejection.
  // An account with two sign-ins (ARCH-16) names its `side`, and each side stands and ends apart.
  const rejected = new Map()
  const accountOf = ({ tool, account, side }) => `${tool}/${label(account)}/${side ?? ''}`
  // The lobby's and a room's own engine report without a side: a project is the rooms' side.
  const place = context.deps?.signInPlace ?? signInPlace
  const sideOf = ({ tool, side, project }) => side ?? signInSide(tool, Boolean(project), place())
  // The accounts view's events that end a rejection by themselves: its relay signed that side in, or the
  // account is gone, which ends every side. A `signedIn` with `after` answers one rejection only and is this service's own.
  function endRejected({ signedIn, removed }) {
    if (removed) {
      const account = `${removed.tool}/${label(removed.label)}/`
      for (const key of [...rejected.keys()]) if (key.startsWith(account)) rejected.delete(key)
    } else if (signedIn && signedIn.after === undefined) rejected.delete(accountOf(signedIn))
  }
  const newState = () => ({ run: null, turnNotice: false, active: false, questionCount: 0, questionWork: null, ended: new Set() })
  // Each conversation of a room has its own (WEB-39). An earlier version named none in its events: it had the one in
  // the project folder.
  function stateOf({ stream, conversation }) {
    const key = `${stream}/${conversation ?? services.conversations?.folder(stream) ?? ''}`
    if (!states.has(key)) states.set(key, newState())
    return states.get(key)
  }
  // Publish requests seen so far: a refused press lets one wait again, which is not told twice.
  const asked = new Set()
  // Project id → the request whose press is publishing now. A failure of that publishing belongs to its conversation.
  const pressed = new Map()
  // True when the event is the first of a request that waits.
  function follow({ stream, data, conversation }) {
    const { id, state } = data ?? {}
    if (!id) return false
    const project = stream.slice(5)
    if (state === 'publishing') pressed.set(project, { id, conversation })
    else if (pressed.get(project)?.id === id) pressed.delete(project)
    const starts = state === 'waiting' && !asked.has(id)
    asked.add(id)
    return starts
  }
  // `<stream>/<letter id>` of the letters seen so far: one that the room could not take waits again, which is not told twice.
  const letters = new Set()
  // The letter of another project that now waits for the owner of this room (WEB-75), or null.
  function arrived({ stream, data }) {
    const key = `${stream}/${data?.id}`
    if (!data?.id || letters.has(key)) return null
    letters.add(key)
    const project = stream.slice(5), letter = services.letters?.get(project, data.id)
    return letter?.state === 'waiting' && letter.to.project === project ? letter : null
  }
  // `<project id>/<run id>` of each loop run and each Yammy run whose end was told.
  const endedRuns = new Set()
  for (const event of journal.since(0)) {
    if (event.stream === 'lobby' && event.kind === 'notice' && event.data?.run) endedRuns.add(`${event.data.project?.id}/${event.data.run}`)
    if (event.stream === 'system' && event.kind === 'accounts') {
      const { signedIn } = event.data ?? {}
      const signIn = event.data?.signIn && { ...event.data.signIn, side: sideOf(event.data.signIn) }
      endRejected(event.data ?? {})
      // The owner can have signed in while the server was down, so the next good status counts as a new sign-in.
      if (signIn) {
        rejected.set(accountOf(signIn), { tool: signIn.tool, account: label(signIn.account), side: signIn.side, id: event.id, at: event.at, signedOut: true, told: rejected.get(accountOf(signIn))?.told })
      }
      if (signedIn?.after !== undefined) {
        const entry = rejected.get(accountOf(signedIn))
        if (entry?.id === signedIn.after) rejected.delete(accountOf(signedIn))
        // A rejection newer than the sign-in needs a notice of its own.
        else if (entry) entry.told = false
      }
    }
    if (event.kind === 'notice' && event.data?.kind === 'sign-in') {
      for (const entry of rejected.values()) if (event.data.at === entry.at && event.data.summary === signInText(entry)) entry.told = true
    }
    if (event.stream.startsWith('room:') && event.kind === 'publish') follow(event)
    if (event.kind === 'letter' && event.data?.id) letters.add(`${event.stream}/${event.data.id}`)
    if (event.stream.startsWith('room:') && event.kind === 'frame') {
      const state = stateOf(event)
      const frame = event.data ?? {}
      if (frame.type === 'run') {
        state.run = frame.state
        if (frame.state === 'ended' && frame.summary?.choice) state.ended.add(frame.summary.choice)
      } else if (frame.type === 'questions') {
        state.questionCount = frame.questions?.count ?? 0
        state.questionWork = frame.questions?.work ?? null
      }
    }
  }
  // The server stopped before it posted the notice.
  for (const [key, { told }] of rejected) if (!told) rejected.delete(key)
  let queue = Promise.resolve()
  let disposed = false
  // The version each tool was told at, by notice kind. The tools' record keeps it over a restart (WEB-51).
  const toolsRecord = context.deps?.toolsRecord ?? fileRecord(context.env)
  const toldTools = new Map()

  // What a notice says of the conversation it comes from: its id and the title its lists show, '' when that is unread.
  async function about(project, id) {
    if (!project?.id || !id) return {}
    const listed = await services.conversations?.list(`room:${project.id}`, { limit: Infinity }).catch(() => null)
    return { conversation: { id, title: listed?.conversations.find(entry => entry.id === id)?.title ?? '' } }
  }

  // `run`: the id of a loop run that ended. Its text holds every fact and is not shortened.
  // `alert` marks what a device is notified of (WEB-34). A notice without it stays in the lobby only.
  // `language`: that of the notification in place of each device's own.
  async function post(project, kind, text, at, { conversation, alert, failed = false, accounts = false, run, language, omakase = false } = {}) {
    const id = project?.id
    const links = { room: roomLink(id), ...(accounts && { accounts }) }
    if (id && !failed && services.previews) {
      const previews = await services.previews.list(id)
      const urls = previews.map(preview => preview.url).filter(Boolean)
      if (urls.length) links.previews = urls
    }
    journal.append('lobby', 'notice', { project: project ? { id: project.id, name: project.name } : null, ...await about(project, conversation), kind, summary: run ? text : summary(text), links, at, ...(alert && { alert }), ...(run && { run }), ...(language && { language }), ...(omakase && { omakase }) })
  }

  // A notice of what a room waits for or what its hosted product did: it links to the room alone.
  async function postRoom(id, kind, text, at, { conversation, alert } = {}) {
    const project = await services.projects?.find(id)
    if (project) journal.append('lobby', 'notice', { project: { id: project.id, name: project.name }, ...await about(project, conversation), kind, summary: text, links: { room: roomLink(id) }, at, ...(alert && { alert }) })
  }

  // A tool that stayed behind or stopped working after an update (WEB-51): once for each version, and none with
  // the setting off. It belongs to no project and links to the lobby's Settings. No device is notified of it.
  async function tellTools(event) {
    const { setting, tools } = event.data ?? {}
    if (setting !== 'on' || !Array.isArray(tools)) return
    const now = Number.isFinite(Date.parse(event.at)) ? Date.parse(event.at) : (context.clock ?? Date.now)()
    const due = []
    for (const { tool: name, newest, behind, behindSince, last, ...state } of tools) {
      if (behind && newest && now - Date.parse(behindSince) > TOOLS_UPDATE.noticeDays * 86400000) {
        const reason = last?.result === 'failed' && last.newest === newest ? last.reason : undefined
        const tool = { name, ...Object.fromEntries(COPIES.map(copy => [copy, state[copy] ?? null])), newest, ...(reason && { reason }) }
        due.push({ name, kind: 'tool-behind', mark: 'behind', version: newest, tool, text: behindText(tool) })
      }
      if (last?.result === 'not-working' && last.newest && last.notWorking?.length) {
        const notWorking = last.notWorking.filter((entry, index, all) => all.findIndex(other => other.copy === entry.copy && other.what === entry.what) === index).map(({ copy, what }) => ({ copy, what }))
        const tool = { name, newest: last.newest, notWorking }
        due.push({ name, kind: 'tool-not-working', mark: 'notWorking', version: last.newest, tool, text: notWorkingText(tool) })
      }
    }
    if (!due.length) return
    const read = await toolsRecord.read().catch(() => null), record = read && typeof read === 'object' ? read : {}
    const told = (name, mark) => toldTools.get(name)?.[mark] ?? record[name]?.notified?.[mark]
    // One notice for a tool and version: not working says more than behind, now and at a later check.
    const broken = ({ name, version }) => told(name, 'notWorking') === version || due.some(other => other.mark === 'notWorking' && other.name === name && other.version === version)
    const fresh = due.filter(entry => told(entry.name, entry.mark) !== entry.version && !(entry.mark === 'behind' && broken(entry)))
    if (!fresh.length) return
    for (const { name, kind, mark, version, tool, text } of fresh) {
      journal.append('lobby', 'notice', { project: null, kind, summary: summary(text), tool, links: { settings: true }, at: event.at })
      toldTools.set(name, { ...toldTools.get(name), [mark]: version })
    }
    const next = { ...record }
    for (const [name, versions] of toldTools) next[name] = { ...record[name], notified: { ...record[name]?.notified, ...versions } }
    await toolsRecord.write(next)
  }

  function endRejection({ tool, account, side, id }) {
    rejected.delete(accountOf({ tool, account, side }))
    journal.append('system', 'accounts', { signedIn: { tool, account, after: id, ...(side && { side }) } })
  }

  // A tool can call a rejected sign-in valid, so only a status that was signed out before, or usage reported
  // since the rejection, shows a new one. A session that worked since then shows it too: see `worked`.
  async function signedInAgain(entry) {
    const { tool, account, side, at } = entry
    const { loggedIn, usedAt } = await services.accounts.signInState(tool, account, side)
    if (loggedIn === false) entry.signedOut = true
    if (!(loggedIn === true && entry.signedOut) && !(usedAt > Date.parse(at))) return false
    endRejection(entry)
    return true
  }

  // Whether the event belongs to an omakase project at work, which tells its owner nothing before its request (WEB-68).
  function quiet({ stream, data }) {
    const project = stream.startsWith('room:') ? stream.slice(5) : (data?.switch ?? data?.signIn ?? data?.failed)?.project
    return Boolean(project && services.omakase?.works(project.id ?? project))
  }
  // `planned`: the event is `quiet`, or belongs to a Yammy run, which has one notice of its own at its end (WEB-64).
  // `letter`: what `arrived` gave for the event. An omakase project tells of it too: only the owner can answer it.
  async function handle(event, planned, letter) {
    if (event.stream === 'system') {
      const data = event.data ?? {}
      if (event.kind === 'accounts') endRejected(data)
      if (event.kind === 'tools') return tellTools(event)
      if (planned) return
      if (event.kind === 'accounts' && data.switch) {
        const { project, tool, from, to } = data.switch
        await post(project, 'account-switch', `${tool}: ${label(from)} → ${label(to)}`, event.at, { conversation: event.conversation })
      } else if (event.kind === 'accounts' && data.signIn) {
        const { project, tool, account } = data.signIn, side = sideOf(data.signIn)
        const key = accountOf({ tool, account, side }), standing = rejected.get(key)
        // Without the accounts service nothing shows a new sign-in, so every rejection is posted.
        if (standing && services.accounts && !await signedInAgain(standing)) return void Object.assign(standing, { id: event.id, at: event.at })
        const entry = { tool, account: label(account), side, id: event.id, at: event.at, signedOut: false }
        // Kept only once the notice is out: after a failed post the next rejection posts it.
        await post(project, 'sign-in', signInText(entry), event.at, { accounts: true, conversation: event.conversation })
        rejected.set(key, entry)
        if (services.accounts) await signedInAgain(entry)
      } else if (event.kind === 'previews' && data.failed) {
        const { project, name, reason } = data.failed
        const resolved = typeof project === 'string' ? await services.projects?.find(project) : project
        await post(resolved, 'preview-failed', `${name}: ${reason}`, event.at, { failed: true })
      }
      return
    }
    if (!event.stream.startsWith('room:')) return
    const id = event.stream.slice(5)
    if (event.kind === 'rights') {
      // An always-allowed request never waits.
      if (event.data?.state !== 'waiting' || planned) return
      await postRoom(id, 'rights', rightsText(event.data), event.at, { conversation: event.conversation, alert: 'rights' })
      return
    }
    if (letter) return postRoom(id, 'letter', letterText(letter), event.at, { conversation: letter.to.conversation, alert: 'letter' })
    // The publish notices carry no alert: WEB-34 names what a device is notified of.
    if (event.kind === 'publish') {
      if (follow(event) && !planned) await postRoom(id, 'publish-request', publishText(event.data), event.at, { conversation: event.conversation })
      return
    }
    if (event.kind === 'live') {
      if (planned) return
      const { change, commit, reason } = event.data ?? {}
      // One started in Live, and a product that keeps ending, come from no conversation.
      if (change === 'failed') await postRoom(id, 'publish-failed', failedText(commit, reason), event.at, { conversation: pressed.get(id)?.conversation })
      else if (change === 'keeps-ending') await postRoom(id, 'keeps-ending', summary(reason), event.at)
      return
    }
    if (event.kind !== 'frame') return
    const frame = event.data ?? {}
    const state = stateOf(event)
    if (frame.type === 'start') { state.turnNotice = false; state.active = true; return }
    let kind, text, alert
    if (frame.type === 'answer') {
      kind = frame.error === true ? 'stopped' : frame.approval && !frame.completed ? 'question' : 'done'
      if (kind === 'question' || (kind === 'done' && frame.choices?.length)) alert = 'question'
      else if (kind === 'stopped' && !frame.stopped) alert = 'failed'
      state.active = false
      if (state.turnNotice) return
      state.turnNotice = true
      // The owner has nothing to act on: the answer stays an unread result of its room (WEB-4).
      if (!alert) return
      text = frame.text
    } else if (frame.type === 'questions') {
      const count = frame.questions?.count ?? 0
      const previous = state.questionCount
      const work = frame.questions?.work ?? null
      const changedWork = work !== state.questionWork
      state.questionCount = count
      state.questionWork = work
      if (!count || count < previous || (count === previous && !changedWork)) return
      text = `${count} pending question${count === 1 ? '' : 's'}${frame.questions.work ? ` in ${frame.questions.work}` : ''}.`
      kind = alert = 'question'
    } else if (frame.type === 'run') {
      const previous = state.run
      state.run = frame.state
      if (frame.state !== 'ended') return
      const choice = frame.summary?.choice
      if (choice ? state.ended.has(choice) : previous !== 'working') return
      if (choice) state.ended.add(choice)
      kind = 'done'
      text = runText(frame.summary)
      alert = 'ended'
    } else if (frame.type === 'fatal') {
      if (state.active && state.turnNotice) return
      // Without an open turn the engine failed, not a turn.
      if (state.active) { state.turnNotice = true; alert = 'failed' }
      kind = 'stopped'; text = frame.text
    } else return
    if (planned) return
    const project = await services.projects?.find(id)
    if (project) await post(project, kind, text, event.at, { conversation: event.conversation, alert })
  }
  const enqueue = task => { queue = queue.then(task).catch(error => { process.emitWarning(`Notice processing failed: ${error.message}`) }) }
  // Asked at the event: when its turn in the queue comes, the run can have ended.
  const unsubscribe = journal.subscribe(event => {
    const planned = quiet(event) || event.kind === 'frame' && event.stream.startsWith('room:') && Boolean(services.yammy?.speaks(event.stream.slice(5), event.conversation))
    // Read at the event too: the owner can have answered it since.
    const letter = event.kind === 'letter' ? arrived(event) : null
    enqueue(() => handle(event, planned, letter))
  })
  const signInCheck = setInterval(() => {
    if (services.accounts && rejected.size) enqueue(async () => { for (const entry of [...rejected.values()]) await signedInAgain(entry) })
  }, NOTICE.signInCheckMs)
  signInCheck.unref()
  return {
    // A session worked on this account, on the `side` it names or that of its `project`. One that began before the rejection ran on the old sign-in and shows nothing.
    worked({ tool, account = DEFAULT_ACCOUNT, side, project, startedAt }) {
      enqueue(() => {
        const standing = rejected.get(accountOf({ tool, account, side: sideOf({ tool, side, project }) }))
        if (standing && startedAt >= Date.parse(standing.at)) endRejection(standing)
      })
    },
    // A loop run that a conversation of `project`, the one of the sender's token, started has ended. Sent again it posts nothing.
    async ended(project, { run, conversation, summary: facts } = {}) {
      if (typeof run !== 'string' || !/^[\w.:-]{1,100}$/.test(run) || typeof conversation !== 'string' || !isEnd(facts)) {
        throw Object.assign(new Error('Invalid run report.'), { statusCode: 400 })
      }
      const room = await services.projects?.find(project)
      if (!room || !services.conversations) throw Object.assign(new Error('There is no such conversation.'), { statusCode: 404 })
      // Refuses a conversation that is not one of this project.
      await services.conversations.resolve(`room:${room.id}`, conversation)
      if (services.omakase?.works(room.id)) return
      const key = `${room.id}/${run}`, at = new Date((context.clock ?? Date.now)()).toISOString()
      enqueue(async () => {
        if (endedRuns.has(key)) return
        await post(room, 'done', endText(facts), at, { conversation, alert: 'ended', run })
        endedRuns.add(key)
      })
      await queue
    },
    // A Yammy run ended (WEB-64), told once for each run. `asks`: it is complete and `text` is its request to the owner, a
    // question of the room. Otherwise it stopped. An omakase project asks the same way about each proposal (WEB-73), with an
    // `alert` of its own, and at the end of each cycle (WEB-70), with the recorded `language` of the project where it has one.
    // `name`: the words in place of the name of a project that has none yet. Throws when the notice could not be posted.
    async yammy(project, { run, conversation, text, asks = false, alert = 'question', language, name }) {
      const room = await services.projects?.find(project), key = `${room?.id}/${run}`
      if (!room) return
      enqueue(async () => {
        if (endedRuns.has(key)) return
        await post(name ? { ...room, name } : room, asks ? 'question' : 'done', summary(text), new Date((context.clock ?? Date.now)()).toISOString(), { conversation, alert: asks ? alert : 'ended', run, ...(asks && { language }), omakase: Boolean(services.omakase?.now(room.id)) })
        endedRuns.add(key)
      })
      await queue
      if (!endedRuns.has(key)) throw new Error('The notice of the Yammy run was not posted.')
    },
    async list(after = 0) { await queue; return journal.since(after, ['lobby']).filter(event => event.kind === 'notice' && !isHiddenNotice(event)).map(withoutReport) },
    async dispose() { if (!disposed) { disposed = true; clearInterval(signInCheck); unsubscribe(); await queue } },
  }
}

export function routes(context, service) {
  return [
    { method: 'GET', path: '/api/notices', handler: ({ query }) => service.list(Math.max(0, Number(query.get('after')) || 0)) },
    { method: 'POST', path: CONTRACT.projectRoutes.runs, project: true, handler: ({ project, body }) => service.ended(project, body ?? {}) },
  ]
}
