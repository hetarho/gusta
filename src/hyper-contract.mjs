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
 *
 * A service module exports `create(context)`, which returns its service object, and optionally
 * `routes(context, service)`, which returns `{method, path, local?, handler}[]`.
 * A local route answers JSON. A refusal is a non-2xx status with `{error: string}`.
 */

const packageRoot = fileURLToPath(new URL('../', import.meta.url))

export const CONTRACT = JSON.parse(readFileSync(new URL('./hyper-contract.json', import.meta.url), 'utf8'))
export const CLIENT_DIST = path.join(packageRoot, 'hyper', 'dist')
export const LOCAL_TOKEN_HEADER = 'x-gusta-local'

// In creation order. Load each with loadModule: a module that is not in this build is skipped.
export const SERVICES = {
  projects: './hyper-projects.mjs',
  rooms: './hyper-rooms.mjs',
  notices: './hyper-notices.mjs',
  lobby: './hyper-lobby.mjs',
  previews: './hyper-previews.mjs',
  accounts: './hyper-accounts-view.mjs',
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
}

// null = the file is not in this build. A module that exists and fails to load still throws.
export async function loadModule(specifier) {
  const url = new URL(specifier, import.meta.url)
  return existsSync(url) ? import(url.href) : null
}

export function hyperStateDir(env = process.env) {
  const base = env.XDG_STATE_HOME
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.local/state'), 'gusta', 'hyper')
}

// The running server writes this file with mode 0600:
// {pid, root, control: {host, port}, preview: {port}, localToken, startedAt}
// control is the address the listener is bound to. An IP literal from server.address() is exact; the
// hyper-bind host name also works. callLocal sends the token there and nowhere else.
export const serverFile = (env = process.env) => path.join(hyperStateDir(env), 'server.json')

export const projectId = root => createHash('sha256').update(realpathSync(root)).digest('hex').slice(0, 12)
