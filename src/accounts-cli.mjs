import { createInterface } from 'node:readline/promises'
import { signInTerminal } from './account-sign-in.mjs'
import { accounts, addAccount, DEFAULT_ACCOUNT, ownSignIn, removeAccount, signInPlace } from './accounts.mjs'
import { accountIdentity, accountSignIn } from './agent-catalog.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { limitsRuntime, readLimits, resetLabel, usageFigure } from './provider-limits.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { accountStatement, refreshUsage, shareUsage } from './usage-read.mjs'

const USAGE = 'Usage: gusta accounts [list] | add <tool> <label> | sign-in <tool> [label] | remove <tool> <label> | refresh [--json]'

// A file or parse error can quote a profile folder, so only its code is shown.
export const accountFailure = error => error instanceof SkillPackageError ? error.message
  : `Accounts could not be read or changed (${error?.code ?? 'error'}).`

export function accountStates({ entries, probe, identity }) {
  const rows = AGENT_TOOLS.flatMap(tool => [
    { tool, label: DEFAULT_ACCOUNT }, ...entries.filter(entry => entry.tool === tool),
  ])
  return Promise.all(rows.map(async ({ tool, label }) => {
    const [signedIn, identifier] = await Promise.all([probe(tool, label, { entries }), identity(tool, label, { entries })])
    return { tool, label, signedIn, identifier }
  }))
}

// Without a terminal nobody can answer, so nothing is offered.
async function askTerminal(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  const prompt = createInterface({ input: process.stdin, output: process.stdout }), closed = new AbortController()
  prompt.once('close', () => closed.abort()).once('SIGINT', () => prompt.close())
  try { return /^y(es)?$/i.test((await prompt.question(question, { signal: closed.signal })).trim()) }
  catch (error) { if (error.name === 'AbortError') return false; throw error }
  finally { prompt.close() }
}

// The sign-in of the project user for an account whose tool keeps one per user (ARCH-16), asked as that user.
// The identifier is read from the tool's status text and never stored. Unknown where no session can run as that user.
async function projectSignIn(tool, label, { identity }) {
  try {
    const [{ projectLauncher }, { projectAccess }] = await Promise.all([import('./host-launch.mjs'), import('./host-users.mjs')])
    const status = await projectLauncher({ users: await projectAccess(), env: { ...process.env, ...underBothNames({ [ENV.mark]: '1' }) } }).status(tool, label)
    return { signedIn: status.code === 0, identifier: status.code === 0 ? await identity(tool, label, { call: async () => status }) : null }
  } catch { return { signedIn: null, identifier: null } }
}

// The figures of this checkout's clone, as its sessions and reads recorded them. null outside Git.
async function recordedUsage() {
  const runtime = await limitsRuntime(process.cwd())
  return runtime ? readLimits(runtime) : null
}

// `gusta accounts record`: the entry the always-on server runs as the second user. Standard input is
// { "figures": [{ tool, account, percent, resetAt, at, windows }] }, at most RECORD_INPUT_MAX characters.
export const RECORD_INPUT_MAX = 1_000_000
async function standardInput() {
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    text += chunk
    if (text.length > RECORD_INPUT_MAX) break
  }
  return text
}
async function recordFigures({ input, share }) {
  const text = String(await input())
  if (text.length > RECORD_INPUT_MAX) throw new SkillPackageError('gusta accounts record: the input is too large.')
  let figures
  try { figures = JSON.parse(text)?.figures } catch { figures = null }
  if (!Array.isArray(figures) || !figures.every((figure) => usageFigure(figure))) throw new SkillPackageError('gusta accounts record: standard input must be JSON { "figures": [{ tool, account, percent, resetAt, at, windows }] }.')
  const { runtime, written } = await share({ cwd: process.cwd() }, figures)
  if (!runtime) throw new SkillPackageError('gusta accounts record: the working directory is not inside a Git folder, nothing written.')
  return { ok: true, written: written.length }
}

// An account's usage and the time it resets, or why there is none, in words.
const NO_FIGURE = { 'no-report-yet': 'no figure reported since sign-in', 'tool-reports-none': 'the tool reports no usage' }
const NOT_READ = { failed: 'read failed', 'signed-out': 'signed out', 'at-limit': 'not read at a limit', excluded: 'not read, excluded by agents' }
export function usageColumns({ usage, usageResetAt, usageReason, state }, now = Date.now()) {
  const known = usage !== null && usage !== undefined
  const figure = known ? usageResetAt ? `resets ${resetLabel(usageResetAt, now)}` : 'reset unknown' : NO_FIGURE[usageReason] ?? '-'
  const note = state === 'failed' && known ? `${NOT_READ.failed}, earlier figure kept` : NOT_READ[state]
  return [known ? `${usage}%` : '-', note ? known ? `${figure}, ${note}` : note : figure]
}

// A line for each group of models with windows of its own, under the line of its account.
const groupLines = ({ tool, label, groups = [] }) => groups.map(({ families, ...figure }) =>
  [tool, label, `only its ${families.join(', ')} models`, ...usageColumns(figure)].join('\t'))

async function run(args, { write, probe, identity, signIn, confirm, place, rooms, usage, refresh, input, share }) {
  const [action = 'list', tool, label] = args
  async function enter(name) {
    if (!await signIn({ tool, label: name }, { probe })) throw new SkillPackageError(`${tool}/${name} is not signed in.`)
    write(`${tool}/${name}: signed in\n`)
  }
  if (action === 'list' && args.length <= 1) {
    const [states, limits] = await Promise.all([accountStates({ entries: accounts(), probe, identity }), usage().catch(() => null)])
    const statement = (tool, label) => accountStatement(limits, tool, label, Date.now())
    const line = ({ tool, label, signedIn, identifier }, side) =>
      [tool, label, signedIn === true ? 'signed in' : signedIn === false ? 'signed out' : 'unknown', identifier ?? '', ...usageColumns(statement(tool, label)), ...side].join('\t')
    // The service user sees both sign-ins of such an account. Any other user sees its own.
    const lines = await Promise.all(states.map(async state => place?.role === 'service' && ownSignIn(state.tool, place)
      ? [line(state, ['lobby']), line({ ...state, ...await rooms(state.tool, state.label, { identity }) }, ['project sessions'])] : [line(state, []), ...groupLines({ ...state, ...statement(state.tool, state.label) })]))
    write(lines.flat().join('\n') + '\n')
    return
  }
  if (action === 'refresh' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
    const rows = await refresh()
    write(args.length === 2 ? `${JSON.stringify(rows, null, 2)}\n` : rows.flatMap(row => [[row.tool, row.label, ...usageColumns(row)].join('\t'), ...groupLines(row)]).map(line => line + '\n').join(''))
    return
  }
  if (action === 'record' && args.length === 1) {
    write(`${JSON.stringify(await recordFigures({ input, share }))}\n`)
    return
  }
  if (args.length === 3 && action === 'add') {
    await addAccount(tool, label)
    write(`Added ${tool}/${label}.\n`)
    if (await confirm(`Sign in to ${tool}/${label} now? [y/N] `)) return enter(label)
    write(`Sign in with: gusta agents accounts sign-in ${tool} ${label}\n`)
    return
  }
  if ((args.length === 2 || args.length === 3) && action === 'sign-in') return enter(label ?? DEFAULT_ACCOUNT)
  if (args.length === 3 && action === 'remove') {
    await removeAccount(tool, label)
    write(`Unregistered ${tool}/${label}. Profile folder retained.\n`)
    return
  }
  throw new SkillPackageError(USAGE)
}

export async function accountsCLI(args, { write = text => process.stdout.write(text), probe = accountSignIn,
  identity = accountIdentity, signIn = signInTerminal, confirm = askTerminal, place = signInPlace(), rooms = projectSignIn, usage = recordedUsage, refresh = refreshUsage, input = standardInput, share = shareUsage } = {}) {
  try { await run(args, { write, probe, identity, signIn, confirm, place, rooms, usage, refresh, input, share }) }
  catch (error) { throw new SkillPackageError(accountFailure(error), error.details) }
}
