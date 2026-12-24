// What every hyper orchestrator module agrees on. The web client imports the same JSON.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @typedef {{id: number, at: string, stream: string, kind: string, data: any}} HyperEvent
 *   `at` is an ISO time. A `frame` event carries a Chat engine frame unchanged.
 *
 * @typedef {object} Journal
 * @property {(stream: string, kind: string, data?: any) => number} append returns the event id
 * @property {(id: number, streams?: string[]) => HyperEvent[]} since events after `id`; no `streams` = every stream
 * @property {(fn: (event: HyperEvent) => void) => (() => void)} subscribe returns unsubscribe
 *
 * @typedef {{id: string, name: string, root: string}} Project
 * @typedef {object} Projects
 * @property {() => Promise<Project[]>} list
 * @property {(idOrName: string) => Promise<Project | undefined>} find
 * @property {(source: {url: string} | {name: string}) => Promise<Project>} add
 * @property {(id: string) => Promise<void>} remove
 *
 * @typedef {'idle' | 'working' | 'question' | 'locked' | 'stopped'} RoomState
 * @typedef {object} Rooms
 * @property {() => Promise<{id: string, name: string, state: RoomState, status: string}[]>} list
 * @property {(id: string) => RoomState} state
 * @property {(id: string, text: string) => Promise<{ok: boolean, state: RoomState, status: string}>} send refuses unless `idle`
 * @property {(id: string, frame: object) => Promise<any>} receive takes a client frame
 * @property {(id: string, name: string) => Promise<{name: string, text: string}>} report one `spec/reports/*.md` of the project
 * @property {() => Promise<void>} resume opens the rooms whose conversation has a stored run.
 *   The server calls it once, after every service is created.
 * @property {(id: string) => Promise<void>} close
 *
 * @typedef {object} Previews
 * @property {(preview: {project: string, kind: 'branch' | 'variant' | 'sketch', name: string, port: number}) => Promise<{id: string, url: string}>} open
 * @property {(id: string) => Promise<void>} close
 * @property {(project?: string) => Promise<object[]>} list
 *
 * @typedef {object} HyperContext passed to every service module
 * @property {NodeJS.ProcessEnv} env
 * @property {string} root the folder that holds the project clones
 * @property {object} settings
 * @property {Journal} journal
 * @property {{projects?: Projects, rooms?: Rooms, previews?: Previews, [name: string]: any}} services
 *   filled in SERVICES order; a service whose module is absent stays undefined
 * @property {() => number} clock milliseconds, like Date.now
 * @property {object} deps injected outside world
 * @property {'prod' | 'dev'} instance `prod` unless the server was started as dev
 * @property {() => string[]} pairedDevices the ids of the devices paired now
 *
 * @typedef {object} HyperRequest
 * @property {{[name: string]: string}} params URL-decoded `:name` segments of the route path
 * @property {URLSearchParams} query
 * @property {any} body the parsed JSON body, undefined when the request has none
 * @property {string} [project] the project id of the token, on a `/project/` route only
 * @property {string} [device] the paired device's id, on an `/api/` route of the control listener only
 *
 * @typedef {(request: HyperRequest) => any} HyperHandler
 *   Returns the JSON value of a 200 answer, or a promise of it. undefined answers 204 without a body.
 *   To refuse, throw an Error with an integer `statusCode` from 400 to 499 and optional `data`, an object:
 *   `throw Object.assign(new Error('The room is working.'), { statusCode: 409, data: { state: 'working' } })`
 *   answers 409 with `{...data, error: message}`. Any other throw answers 500 with a fixed `{error}`
 *   that does not carry the thrown message.
 *   The server checks pairing, the local token, the host and the body size before it calls a handler.
 *
 * @typedef {object} HyperRoute
 * @property {'GET' | 'POST' | 'DELETE'} method a local route uses GET or POST, the two callLocal sends
 * @property {string} path one of CONTRACT.routes, CONTRACT.localRoutes or CONTRACT.projectRoutes
 * @property {boolean} [local] true for a `/local/` route
 * @property {boolean} [project] true for a `/project/` route, which only a project token opens.
 *   Its handler receives `request.project`.
 * @property {HyperHandler} handler
 *
 * A service module exports `create(context)`, which returns its service object or a promise of it, and
 * optionally `routes(context, service)`, which returns HyperRoute[].
 * A service that holds a listener, a timer or a child process also has `dispose()`. The server awaits it
 * once at shutdown, in reverse SERVICES order. It is not `close(id)`, which ends one room or preview.
 */

const packageRoot = fileURLToPath(new URL('../', import.meta.url))

export const CONTRACT = JSON.parse(readFileSync(new URL('./hyper-contract.json', import.meta.url), 'utf8'))
// The states a rights request ends in. `interrupted`: a server restart cut the administrator's turn (HYPER-18).
export const RIGHTS_FINISHED = new Set(['refused', 'done', 'failed', 'interrupted'])
export const CLIENT_DIST = path.join(packageRoot, 'hyper', 'dist')
export const LOCAL_TOKEN_HEADER = 'x-gusta-local'
export const PROJECT_TOKEN_HEADER = 'x-gusta-project'
// What a project session finds in its environment to reach its own project channel.
export const PROJECT_ENV = { token: 'GUSTA_HYPER_PROJECT_TOKEN', control: 'GUSTA_HYPER_CONTROL', project: 'GUSTA_HYPER_PROJECT' }
// Holds one of CONTRACT.instances.
export const INSTANCE_ENV = 'GUSTA_HYPER_INSTANCE'

// In creation order. Load each with loadModule: a module that is not in this build is skipped.
export const SERVICES = {
  projects: './hyper-projects.mjs',
  rooms: './hyper-rooms.mjs',
  notices: './hyper-notices.mjs',
  push: './hyper-push.mjs',
  lobby: './hyper-lobby.mjs',
  previews: './hyper-previews.mjs',
  accounts: './hyper-accounts-view.mjs',
  rights: './hyper-rights.mjs',
  external: './hyper-external.mjs',
  externalHost: './hyper-external-host.mjs',
  domain: './hyper-domain.mjs',
  owner: './hyper-owner-view.mjs',
  memory: './hyper-memory.mjs',
  upgrade: './hyper-upgrade.mjs',
}

// `gusta hyper <command>` calls the named export as run(command, args, deps).
export const HYPER_COMMANDS = {
  serve: { module: './hyper-server.mjs', run: 'serveCLI' },
  pair: { module: './hyper-pairing.mjs', run: 'pairingCLI' },
  devices: { module: './hyper-pairing.mjs', run: 'pairingCLI' },
  doctor: { module: './hyper-doctor.mjs', run: 'doctorCLI' },
  start: { module: './hyper-service.mjs', run: 'serviceCLI' },
  stop: { module: './hyper-service.mjs', run: 'serviceCLI' },
  status: { module: './hyper-service.mjs', run: 'serviceCLI' },
  projects: { module: './hyper-projects.mjs', run: 'projectsCLI' },
  add: { module: './hyper-projects.mjs', run: 'projectsCLI' },
  remove: { module: './hyper-projects.mjs', run: 'projectsCLI' },
  rooms: { module: './hyper-handover.mjs', run: 'handoverCLI' },
  handover: { module: './hyper-handover.mjs', run: 'handoverCLI' },
  preview: { module: './hyper-preview-cli.mjs', run: 'previewCLI' },
  setup: { module: './hyper-first-run.mjs', run: 'firstRunCLI' },
  request: { module: './hyper-request-cli.mjs', run: 'requestCLI' },
  rights: { module: './hyper-rights-cli.mjs', run: 'rightsCLI' },
  containers: { module: './hyper-containers.mjs', run: 'containersCLI' },
  domain: { module: './hyper-domain.mjs', run: 'domainCLI' },
  external: { module: './hyper-external-host.mjs', run: 'externalCLI' },
  screens: { module: './hyper-screens.mjs', run: 'screensCLI' },
  owner: { module: './hyper-promote.mjs', run: 'ownerCLI' },
  upgrade: { module: './hyper-upgrade.mjs', run: 'upgradeCLI' },
  memory: { module: './hyper-memory.mjs', run: 'memoryCLI' },
}

// null = the file is not in this build. A module that exists and fails to load still throws.
export async function loadModule(specifier) {
  const url = new URL(specifier, import.meta.url)
  return existsSync(url) ? import(url.href) : null
}

const hyperDir = (base, fallback) => path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), fallback), 'gusta', 'hyper')

export const hyperStateDir = (env = process.env) => hyperDir(env.XDG_STATE_HOME, '.local/state')

// The owner's theme, screens and additions. Data, not state: the owner's work lives here.
export const ownerDir = (env = process.env) => path.join(hyperDir(env.XDG_DATA_HOME, '.local/share'), 'owner')

// The running server writes this file with mode 0600:
// {pid, root, control: {host, port}, preview: {port}, localToken, startedAt}
// control is what server.address() returned after listen: an IP literal, never the hyper-bind setting.
// callLocal sends the token there and nowhere else.
export const serverFile = (env = process.env) => path.join(hyperStateDir(env), 'server.json')

export const projectId = root => createHash('sha256').update(realpathSync(root)).digest('hex').slice(0, 12)
