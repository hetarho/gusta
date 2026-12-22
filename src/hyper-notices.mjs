import fs from 'node:fs/promises'
import path from 'node:path'

export const NOTICE = { summaryChars: 240 }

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
  return `Saved: ${saved.length}${saved.length ? ` (${saved.map(item => item.title).filter(Boolean).join(', ')})` : ''}. Held: ${held.length}.${value.unavailable ? ' Candidate list unavailable.' : ''}`
}

const label = value => typeof value === 'string' ? value : value?.label ?? ''
const roomLink = id => id ? `/rooms/${encodeURIComponent(id)}` : null

export function create(context) {
  const { journal, services } = context
  const files = context.deps?.fs ?? fs
  const states = new Map()
  const newState = () => ({ run: null, turnNotice: false, active: false, questionCount: 0, questionWork: null, snapshot: false, ended: new Set() })
  for (const event of journal.since(0)) {
    if (event.stream.startsWith('room:') && event.kind === 'frame') {
      const id = event.stream.slice(5)
      const state = states.get(id) ?? newState()
      states.set(id, state)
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
  let queue = Promise.resolve()
  let disposed = false

  async function report(project) {
    if (!project?.root) return undefined
    const dir = path.join(project.root, 'spec', 'reports')
    try {
      const names = (await files.readdir(dir)).filter(name => name.endsWith('.md'))
      const stats = await Promise.all(names.map(async name => ({ name, stat: await files.stat(path.join(dir, name)) })))
      stats.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name))
      return stats[0] ? `spec/reports/${stats[0].name}` : undefined
    } catch { return undefined }
  }

  async function post(project, kind, text, at, { ended = false, failed = false } = {}) {
    const id = project?.id
    const links = { room: roomLink(id) }
    if (ended) {
      const found = await report(project)
      if (found) links.report = found
    }
    if (id && !failed && services.previews) {
      const previews = await services.previews.list(id)
      const urls = previews.map(preview => preview.url).filter(Boolean)
      if (urls.length) links.previews = urls
    }
    journal.append('lobby', 'notice', { project: project ? { id: project.id, name: project.name } : null, kind, summary: summary(text), links, at })
  }

  async function handle(event) {
    if (event.stream === 'system') {
      const data = event.data ?? {}
      if (event.kind === 'accounts' && data.switch) {
        const { project, tool, from, to } = data.switch
        await post(project, 'account-switch', `${tool}: ${label(from)} → ${label(to)}`, event.at)
      } else if (event.kind === 'accounts' && data.signIn) {
        const { project, tool, account } = data.signIn
        await post(project, 'sign-in', `${tool}: ${label(account)} — sign in on the server`, event.at)
      } else if (event.kind === 'previews' && data.failed) {
        const { project, name, reason } = data.failed
        const resolved = typeof project === 'string' ? await services.projects?.find(project) : project
        await post(resolved, 'preview-failed', `${name}: ${reason}`, event.at, { failed: true })
      }
      return
    }
    if (!event.stream.startsWith('room:') || event.kind !== 'frame') return
    const id = event.stream.slice(5), frame = event.data ?? {}
    const state = states.get(id) ?? newState()
    states.set(id, state)
    if (frame.type === 'ready') { state.snapshot = true; return }
    if (frame.type === 'start') { state.turnNotice = false; state.active = true; return }
    let kind, text, ended = false
    if (frame.type === 'answer') {
      kind = frame.error === true ? 'stopped' : frame.approval && !frame.completed ? 'question' : 'done'
      state.active = false
      if (state.turnNotice) return
      state.turnNotice = true
      text = frame.text
    } else if (frame.type === 'questions') {
      const count = frame.questions?.count ?? 0
      const previous = state.questionCount
      const work = frame.questions?.work ?? null
      const changedWork = work !== state.questionWork
      const snapshot = state.snapshot
      state.snapshot = false
      state.questionCount = count
      state.questionWork = work
      if (!count || (!changedWork && (snapshot ? count === previous : count <= previous))) return
      text = `${count} pending question${count === 1 ? '' : 's'}${frame.questions.work ? ` in ${frame.questions.work}` : ''}.`
      kind = 'question'
    } else if (frame.type === 'run') {
      const previous = state.run
      state.run = frame.state
      if (frame.state !== 'ended') return
      const choice = frame.summary?.choice
      if (choice ? state.ended.has(choice) : previous !== 'working') return
      if (choice) state.ended.add(choice)
      kind = 'done'
      text = runText(frame.summary)
      ended = true
    } else if (frame.type === 'fatal') {
      if (state.active && state.turnNotice) return
      if (state.active) state.turnNotice = true
      kind = 'stopped'; text = frame.text
    } else return
    const project = await services.projects?.find(id)
    if (project) await post(project, kind, text, event.at, { ended })
  }
  const unsubscribe = journal.subscribe(event => {
    queue = queue.then(() => handle(event)).catch(error => { process.emitWarning(`Notice processing failed: ${error.message}`) })
  })
  return {
    async list(after = 0) { await queue; return journal.since(after, ['lobby']).filter(event => event.kind === 'notice') },
    async dispose() { if (!disposed) { disposed = true; unsubscribe(); await queue } },
  }
}

export function routes(context, service) {
  return [{ method: 'GET', path: '/api/notices', handler: ({ query }) => service.list(Math.max(0, Number(query.get('after')) || 0)) }]
}
