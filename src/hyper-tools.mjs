// The server's agent tools (HYPER-51): which version each user's copy has, the newest one its vendor publishes,
// whether the tool stayed behind, and its update the vendor's own way. No model is called, and nothing here knows
// when it is asked: the caller sets the hour and holds an update back while work goes on.
import fs from 'node:fs/promises'
import path from 'node:path'
import { accounts, DEFAULT_ACCOUNT, ownSignIn } from './accounts.mjs'
import { accountSignIn } from './agent-catalog.mjs'
import { newer, registry, requestOptions } from './cli-update.mjs'
import { hyperStateDir } from './hyper-contract.mjs'
import { UPDATE } from './hyper-prepare.mjs'
import { writeRecord } from './hyper-upgrade.mjs'
import { run } from './hyper-users.mjs'

// behindHours: how long a tool's own update gets before the server's. noticeDays: after how long a tool that is
// still behind is told to the owner. checkMinutes: how often the server looks.
export const TOOLS_UPDATE = { behindHours: 24, noticeDays: 3, checkMinutes: 60 }
export const TOOLS = Object.keys(UPDATE)
// A tool has a copy for each of the server's users (ARCH-18).
export const COPIES = ['service', 'project']
export const RESULTS = ['updated', 'current', 'failed', 'not-working']
// The whole registry document of a package can be tens of megabytes: it gets its own bound.
const TIMEOUT = { version: 20000, request: 10000, document: 60000, update: 10 * 60000 }

export const toolsRecordFile = env => path.join(hyperStateDir(env), 'tools-update.json')

const stable = version => version === '0.0.0' || newer(version, '0.0.0')
// The version in what `<tool> --version` prints, e.g. "2.1.0 (Claude Code)" or "codex-cli 0.180.0".
export function toolVersion(text) {
  const version = /\d+\.\d+\.\d+/.exec(String(text ?? ''))?.[0]
  return version && stable(version) ? version : null
}
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
// Why an update failed, as it is kept and told: what a command printed can name an account or carry a credential,
// so only its exit code is said.
const ended = ({ code }) => `the update command ended with exit code ${Number.isInteger(code) ? code : 1}`
const NOT_RUN = 'the update command could not be run', NOT_CHECKED = 'the update could not be checked'

// {present, version} of one user's copy. A copy that is there and does not answer has no version.
async function readCopy(shell, tool) {
  if (!shell) return { present: false, version: null }
  const result = await shell(`command -v ${tool} >/dev/null 2>&1 || exit 127; ${tool} --version`, { timeout: TIMEOUT.version }).catch(() => ({ code: 1 }))
  return { present: result.code !== 127 && !result.missing, version: result.code === 0 ? toolVersion(result.stdout) : null }
}
const readCopies = async (tool, { shell }) => Object.fromEntries(await Promise.all(COPIES.map(async copy => [copy, await readCopy(shell[copy], tool)])))

// {newest, published} from the vendor, or null when it cannot be read. A prerelease is never the newest version.
// `known` is the tool's record: the publish time of a version already read is not asked again.
async function newestOf(tool, known, { request, platform }) {
  const source = UPDATE[tool]
  const json = async (url, timeout) => {
    const response = await request(url, requestOptions(undefined, timeout))
    if (!response.ok) throw new Error('refused')
    return response.json()
  }
  try {
    if (source.manifest) {
      const { version } = await json(source.manifest(platform), TIMEOUT.request)
      return stable(version) ? { newest: version, published: null } : null
    }
    const name = source.package.replace('/', '%2f')
    const latest = await json(`${registry}/${name}/latest`, TIMEOUT.request)
    if (latest.name !== source.package || !stable(latest.version)) return null
    if (known?.newest === latest.version && known.published) return { newest: latest.version, published: known.published }
    const published = await json(`${registry}/${name}`, TIMEOUT.document).then(document => instant(document.time?.[latest.version]), () => null)
    return { newest: latest.version, published }
  } catch { return null }
}

// What is known of a tool. `behindSince` is when its newer version was published, or when the server first saw
// that version where the vendor tells no time. Only a copy that is there counts: a user who never had the tool does
// not make it behind.
function judge(tool, copies, found, known, now) {
  const versions = Object.fromEntries(COPIES.map(copy => [copy, copies[copy].version]))
  const present = Object.fromEntries(COPIES.map(copy => [copy, copies[copy].present]))
  if (!COPIES.some(copy => present[copy])) return { tool, installed: false, present, ...versions, newest: null, published: null, seen: null, behind: false, behindSince: null }
  const seen = found && (known?.newest === found.newest && instant(known.seen) || new Date(now).toISOString())
  const behind = Boolean(found) && COPIES.some(copy => present[copy] && newer(found.newest, versions[copy]))
  return { tool, installed: true, present, ...versions, newest: found?.newest ?? null, published: found?.published ?? null, seen: seen || null, behind, behindSince: behind ? found.published ?? seen : null }
}

async function readTool(tool, known, deps) {
  const copies = await readCopies(tool, deps)
  // A tool that is not installed is not asked about.
  const found = COPIES.some(copy => copies[copy].present) ? await newestOf(tool, known, deps) : null
  return judge(tool, copies, found, known, deps.now())
}

const readRecord = async deps => { const record = await deps.record.read(); return record && typeof record === 'object' ? record : {} }
// Fields another module keeps for a tool stay.
async function save(deps, record, states, lasts = {}) {
  const next = { ...record }
  for (const { tool, ...state } of states) next[tool] = { ...record[tool], ...state, ...(lasts[tool] ? { last: lasts[tool] } : {}) }
  if (JSON.stringify(next) !== JSON.stringify(record)) await deps.record.write(next)
}

// The state of every tool: {tool, installed, present, service, project, newest, published, behind, behindSince}.
// `deps`: shell {service, project} (script, {timeout}) → {code, stdout, stderr}, request, now() in ms, platform,
// record {read, write} and signIns(tool) → [{copy, account, signedIn}].
export async function readTools(deps) {
  const record = await readRecord(deps)
  const states = await Promise.all(TOOLS.map(tool => readTool(tool, record[tool], deps)))
  await save(deps, record, states)
  return states.map(state => ({ ...state, last: record[state.tool]?.last ?? null }))
}

// Whether the server acts on it now: by hand at once, else after the tool's own update had its hours.
export const due = (state, mode, now) => state.behind && (mode === 'hand' || now - Date.parse(state.behindSince) > TOOLS_UPDATE.behindHours * 3600000)

// Updates the copies that are older than `state.newest`, reads the versions again and checks that the tool still
// works: every copy that was there when this update began answers. A copy a user never had is not installed, not
// checked and not reported. Resolves to {state, last, notWorking}; notWorking names an account, `last` does not.
async function updateTool(state, known, deps) {
  const { tool, newest } = state, at = new Date(deps.now()).toISOString()
  const versions = from => Object.fromEntries(COPIES.map(copy => [copy, from[copy]]))
  const signedIn = async () => (await deps.signIns(tool)).filter(entry => entry.signedIn === true)
  const before = await signedIn(), failures = []
  for (const copy of COPIES) {
    if (!state.present[copy] || !newer(newest, state[copy])) continue
    const result = await deps.shell[copy](UPDATE[tool].command(newest), { timeout: TIMEOUT.update }).catch(() => null)
    if (result?.code !== 0) failures.push(`${copy}: ${result ? ended(result) : NOT_RUN}`)
  }
  const copies = await readCopies(tool, deps)
  const after = judge(tool, copies, { newest, published: state.published }, known, deps.now())
  const still = await signedIn()
  const notWorking = [
    ...COPIES.filter(copy => state.present[copy] && !after[copy]).map(copy => ({ copy })),
    ...before.filter(was => !still.some(is => is.copy === was.copy && is.account === was.account)).map(({ copy, account }) => ({ copy, account })),
  ]
  const earlier = COPIES.filter(copy => newer(state[copy], after[copy])).map(copy => `${copy}: an earlier version was installed`)
  const reasons = [...failures, ...earlier, ...(after.behind && !failures.length ? ['the tool is still behind after its update'] : [])]
  const result = notWorking.length ? 'not-working' : reasons.length ? 'failed' : 'updated'
  const last = { at, result, newest, before: versions(state), after: versions(after), ...(reasons.length ? { reason: reasons.join('; ') } : {}),
    ...(notWorking.length ? { notWorking: notWorking.map(({ copy, account }) => ({ copy, what: account === undefined ? 'copy' : 'account' })) } : {}) }
  return { state: after, last, notWorking }
}

// Updates the tools that are behind, one after another. `mode`: 'scheduled' waits for a tool's own update
// (TOOLS_UPDATE.behindHours), 'hand' takes every tool that is behind. Each tool's state comes back with `result`:
// one of RESULTS, or null for a tool that is not installed or still waits; `reason` and `notWorking` go with it.
export async function updateTools({ mode = 'scheduled' } = {}, deps) {
  const record = await readRecord(deps), states = [], lasts = {}, results = []
  for (const tool of TOOLS) {
    let state = await readTool(tool, record[tool], deps), answer = { result: state.installed && !state.behind ? 'current' : null }
    if (due(state, mode, deps.now())) {
      const failed = () => ({ state, notWorking: [], last: { at: new Date(deps.now()).toISOString(), result: 'failed', newest: state.newest, reason: NOT_CHECKED } })
      const { state: after, last, notWorking } = await updateTool(state, record[tool], deps).catch(failed)
      state = after
      lasts[tool] = last
      answer = { result: last.result, ...(last.reason ? { reason: last.reason } : {}), ...(notWorking.length ? { notWorking } : {}) }
    }
    states.push(state)
    results.push({ ...state, last: lasts[tool] ?? record[tool]?.last ?? null, ...answer })
  }
  await save(deps, record, states, lasts)
  return results
}

// The record beside the upgrade's: for each tool its versions, the newest one, since when it is behind and the last
// update with the versions before and after, the time and the result. No account is named in it.
export function fileRecord(env = process.env, files = fs) {
  const file = toolsRecordFile(env)
  return {
    async read() {
      try { return JSON.parse(await files.readFile(file, 'utf8')) }
      catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error }
    },
    async write(value) {
      await files.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await writeRecord(file, value, files)
    },
  }
}

// Whether an account of the tool is signed in, asked in a process of the project user. `programs` is that user's
// PATH: sudo hands on its own, which lacks the folder a tool is installed in.
export const projectSignIn = (tool, account, programs, options = {}) => accountSignIn(tool, account, { ...options, env: { ...options.env ?? process.env, PATH: programs } })

// The platform name of agy's manifest.
const PLATFORM = `${process.platform === 'darwin' ? 'darwin' : 'linux'}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}`

// The server's own `deps`. `users` is what projectAccess returned and `launcher` its projectLauncher: without the
// two users there is one copy, the caller's. A sign-in that cannot be asked about is unknown, never signed in.
export function serverDeps({ users, launcher, env = process.env, call = run, request = fetch, now = Date.now, files = fs, platform = PLATFORM }) {
  const outside = hyperStateDir(env)
  const asked = promise => promise.then(value => value === true ? true : value === false ? false : null, () => null)
  const project = users ? async (script, options) => users.as(['env', `PATH=${await users.path()}`, 'sh', '-c', script], options) : null
  return {
    request, now, platform, record: fileRecord(env, files),
    shell: { service: (script, options) => call('sh', ['-c', script], { env, ...options }), project },
    async signIns(tool) {
      const labels = [DEFAULT_ACCOUNT, ...accounts(tool).map(({ label }) => label)]
      const ask = {
        service: account => accountSignIn(tool, account, { env, cwd: outside }),
        // A tool with a sign-in of the project user's own is asked by the launcher (ARCH-16), another one in a
        // process of the project user, which reads the shared sign-in.
        project: users && (account => ownSignIn(tool) ? launcher.signedIn(tool, account) : users.path().then(programs => users.invoke('./hyper-tools.mjs', 'projectSignIn', tool, account, programs))),
      }
      return Promise.all(COPIES.filter(copy => ask[copy]).flatMap(copy => labels.map(async account => ({ copy, account, signedIn: await asked(Promise.resolve().then(() => ask[copy](account))) }))))
    },
  }
}
