// The registry of open previews and the listener in front of them.
// Local route: GET /local/preview?project=<id> lists. POST takes one of
//   {open: {project, kind, name, port, stop?}}  stop = {pid} (a process group leader) or {command}
//   {close: {id} | {project, kind?, name?}}
//   {failed: {project, name, reason}}
// Events on stream `system`, kind `previews`: {opened: preview}, {failed: {project, name, reason}} and
// {closed: {id, project, kind, name, reason}} with reason `closed`, `limit` or `gone`.
import { exec } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { createPreviewServer, previewAddress } from './hyper-preview-server.mjs'
import { atomicJSON, readJSON } from './loop-control.mjs'

export const PREVIEW = { touchMs: 60_000, connectMs: 1000, stopMs: 2000, commandMs: 30_000, maxLabel: 63 }

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const isText = value => typeof value === 'string' && value.trim() !== '' && value.length <= 300
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

// Only a refused connection proves that nobody listens. A busy server can be slow to accept.
const connects = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1')
  const done = answer => { socket.destroy(); resolve(answer) }
  socket.once('connect', () => done(true)).once('error', () => done(false)).setTimeout(PREVIEW.connectMs, () => done(true))
})

const DEFAULTS = { connects, kill: (pid, signal) => process.kill(pid, signal), run: promisify(exec) }

function labelFor(name, project, taken) {
  const full = `${name}--${project}`
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`
    const label = full.slice(0, PREVIEW.maxLabel - suffix.length).replace(/-+$/, '') + suffix
    if (!taken.has(label)) return label
  }
}

function checkInput({ project, kind, name, port, stop } = {}) {
  if (!isText(project) || !isText(name)) throw refusal(400, 'A preview needs a project and a name.')
  if (!CONTRACT.previewKinds.includes(kind)) throw refusal(400, `A preview kind is one of: ${CONTRACT.previewKinds.join(', ')}.`)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw refusal(400, 'A preview port is an integer from 1024 to 65535.')
  if (stop === undefined || stop === null) return { project, kind, name, port }
  if (Number.isSafeInteger(stop.pid) && stop.pid > 1 && stop.pid !== process.pid) return { project, kind, name, port, stop: { pid: stop.pid } }
  if (stop.pid === undefined && typeof stop.command === 'string' && stop.command.trim()) return { project, kind, name, port, stop: { command: stop.command } }
  throw refusal(400, 'A preview stops by {pid} or {command}.')
}

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export async function create({ env, root, settings, journal, services, clock, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.previews }
  const file = path.join(hyperStateDir(env), 'previews.json')
  const entries = new Map((await readJSON(file) ?? []).map(entry => [entry.id, entry]))
  const limit = Number(settings['hyper-preview-limit'])
  const now = () => new Date(clock()).toISOString()
  let listenPort
  let saving = Promise.resolve()

  function save() {
    const saved = saving.then(() => atomicJSON(file, [...entries.values()]))
    saving = saved.catch(() => {})
    return saved
  }

  const isOwnPort = port => port === listenPort || ['hyper-port', 'hyper-preview-port'].some(key => port === Number(settings[key]))
  // The group when `pid` leads one, else the process. null = neither runs, or it is not ours to signal.
  function processOf(pid) {
    for (const id of [-pid, pid]) try { deps.kill(id, 0); return id } catch { /* Try the next. */ }
    return null
  }
  // Another program can take the port of a server that ended, and must not become public.
  const usable = entry => !isOwnPort(entry.port) && (!entry.stop?.pid || processOf(entry.stop.pid) !== null)

  const view = ({ id, project, kind, name, port, label, openedAt, lastSeenAt }) =>
    ({ id, project, kind, name, url: previewAddress(settings, label, listenPort), port, openedAt, lastSeenAt })

  function remove(entry, reason) {
    entries.delete(entry.id)
    server.drop(entry.id)
    const { id, project, kind, name } = entry
    journal.append('system', 'previews', { closed: { id, project, kind, name, reason } })
  }

  // Never signals a pid whose preview no longer answers: the number may belong to someone else by now.
  async function stopProcess({ project, label, port, stop }) {
    if (!stop || !(await deps.connects(port))) return
    if (stop.command) {
      const cwd = (await services.projects?.find(project))?.root ?? root
      try { await deps.run(stop.command, { cwd, env, timeout: PREVIEW.commandMs }) }
      catch (error) { process.emitWarning(`The stop command of preview ${label} failed (${error.code ?? error.signal}).`) }
      return
    }
    const signal = name => {
      const target = processOf(stop.pid)
      if (target !== null) try { deps.kill(target, name) } catch { /* It ended by itself. */ }
    }
    signal('SIGTERM')
    for (const until = Date.now() + PREVIEW.stopMs; Date.now() < until && processOf(stop.pid) !== null;) await sleep(50)
    signal('SIGKILL')
  }

  async function prune(keep = () => false) {
    const checked = await Promise.all([...entries.values()].filter(entry => !keep(entry)).map(async entry => ({ entry, ok: usable(entry) && await deps.connects(entry.port) })))
    // An entry opened again during the check is a new object.
    const gone = checked.filter(({ entry, ok }) => !ok && entries.get(entry.id) === entry)
    for (const { entry } of gone) remove(entry, 'gone')
    if (gone.length) await save()
  }

  const service = {
    get port() { return listenPort },

    async open(input) {
      const preview = checkInput(input ?? undefined)
      if (isOwnPort(preview.port)) throw refusal(400, `Port ${preview.port} belongs to the hyper orchestrator.`)
      if (!previewAddress(settings, 'preview', listenPort)) throw refusal(409, 'Previews need a host name. Set hyper-preview-base or hyper-hosts: gusta config --global')
      const project = services.projects ? await services.projects.find(preview.project) : { id: preview.project, name: preview.project }
      if (!project) throw refusal(404, `This server has no project ${preview.project}.`)
      if (!(await deps.connects(preview.port))) throw refusal(409, `Nothing answers on 127.0.0.1:${preview.port}.`)
      // A restarted server leaves its entry behind. Keeping it keeps the address.
      const isSame = entry => entry.project === project.id && entry.kind === preview.kind && entry.name === preview.name
      await prune(isSame)

      // No await until the new entry is set, so calls at the same time cannot pass the limit together.
      const others = [...entries.values()]
      const same = others.findIndex(isSame)
      const [known] = same < 0 ? [] : others.splice(same, 1)
      // The port answers for this preview now, so the server registered there before is gone.
      for (const entry of others.filter(entry => entry.port === preview.port)) remove(others.splice(others.indexOf(entry), 1)[0], 'gone')
      others.sort((a, b) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt))
      const evicted = others.splice(0, Math.max(0, others.length + 1 - limit))
      for (const entry of evicted) remove(entry, 'limit')
      const entry = {
        id: known?.id ?? randomBytes(6).toString('hex'),
        ...preview,
        project: project.id,
        label: known?.label ?? labelFor(slug(preview.name) || preview.kind, slug(project.name) || project.id, new Set(others.map(other => other.label))),
        openedAt: known?.openedAt ?? now(),
        lastSeenAt: now(),
      }
      entries.set(entry.id, entry)
      if (known && known.port !== entry.port) server.drop(entry.id)
      journal.append('system', 'previews', { opened: view(entry) })
      await Promise.all([save(), ...evicted.map(stopProcess)])
      return view(entry)
    },

    async close(id) {
      const entry = entries.get(id)
      if (!entry) return
      remove(entry, 'closed')
      await Promise.all([save(), stopProcess(entry)])
    },

    async list(project) {
      await prune()
      return [...entries.values()].filter(entry => !project || entry.project === project).map(view)
    },

    // Reads the registry as it is: a stop command that calls back must not wait for this service.
    async closeMatching({ id, project, kind, name } = {}) {
      if (!isText(id) && !isText(project)) throw refusal(400, 'Name the preview to close by id or by project.')
      const wanted = Object.entries({ id, project, kind, name }).filter(([, value]) => value !== undefined)
      const found = [...entries.values()].filter(entry => wanted.every(([key, value]) => entry[key] === value))
      await Promise.all(found.map(entry => service.close(entry.id)))
      return { closed: found.map(entry => entry.id) }
    },

    async failed({ project, name, reason } = {}) {
      if (![project, name].every(isText) || typeof reason !== 'string') throw refusal(400, 'A failed preview needs a project, a name and a reason.')
      // No room would show it.
      if (services.projects && !(await services.projects.find(project))) throw refusal(404, `This server has no project ${project}.`)
      journal.append('system', 'previews', { failed: { project, name, reason } })
    },

    // For the listener: the preview behind a host label.
    route(label) {
      for (const entry of entries.values()) if (entry.label === label) return usable(entry) ? { id: entry.id, port: entry.port } : undefined
    },

    touch(id) {
      const entry = entries.get(id)
      if (!entry || clock() - Date.parse(entry.lastSeenAt) < PREVIEW.touchMs) return
      entry.lastSeenAt = now()
      save().catch(error => process.emitWarning(`The preview registry was not saved (${error.code}).`))
    },

    // Preview processes keep running: their addresses come back with the next start.
    async dispose() {
      await server.close()
      await saving
    },
  }

  const server = createPreviewServer({ previews: service, settings, deps })
  listenPort = await server.listen()
  return service
}

/** @returns {import('./hyper-contract.mjs').HyperRoute[]} */
export function routes(context, service) {
  const { previews, openPreview, closePreview } = CONTRACT.routes
  const list = ({ query }) => service.list(query.get('project') ?? undefined)
  const local = { path: CONTRACT.localRoutes.preview, local: true }
  return [
    { ...previews, handler: list },
    // A stop descriptor runs or signals something on this machine, so only the local route takes one.
    { ...openPreview, handler: ({ body }) => service.open({ ...body, stop: undefined }) },
    { ...closePreview, handler: ({ params }) => service.close(params.id) },
    { ...local, method: 'GET', handler: list },
    { ...local, method: 'POST', handler: ({ body }) => {
      if (body?.open) return service.open(body.open)
      if (body?.close) return service.closeMatching(body.close)
      if (body?.failed) return service.failed(body.failed)
      throw refusal(400, 'Send one of open, close or failed.')
    } },
  ]
}
