import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { controlTransaction } from './loop-control.mjs'
import { machineFile, savePrivate } from './project-registry.mjs'
import { AGENT_TOOLS } from './providers.mjs'

export const DEFAULT_ACCOUNT = 'default'
const PROFILE_VARIABLES = new Map([['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME'], ['agy', null]])
const LABEL = /^[a-z0-9-]{1,24}$/
const profileRoot = () => machineFile('account-profiles')

// On a hyper server the service user and the project user share the sign-in of an account and nothing else (ARCH-18).
// `profiles` belongs to the service user. `work` shows the same files as the project user's own, through a mapped mount.
// Each holds one folder per account, <tool>-<label>, with sign-in files only. src/hyper-users.mjs sets them up.
export const SHARED_SIGN_INS = '/var/lib/gusta-accounts'
// The sign-in file of each tool that can keep it apart from its profile. codex reaches it through a link in its profile.
const SIGN_IN_FILES = { claude: '.credentials.json', codex: 'auth.json' }
export const sharedSignIn = tool => Object.hasOwn(SIGN_IN_FILES, tool)
// GUSTA_SHARED_SIGN_INS names another location. The test suite names one that does not exist, so that on a server
// it reads its own fixtures and not the server's accounts (ARCH-5). It grants nothing: the folders keep their owners.
const sharedBase = () => process.env.GUSTA_SHARED_SIGN_INS || SHARED_SIGN_INS
const status = file => { try { return lstatSync(file) } catch (error) { if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return null; throw error } }

// Which of the two users this process is, or null: any other user, or a machine without the shared location.
// {role, folder, look, profiles}: the account folders as that user reaches them, where this process can look at them,
// and the root of that user's own profile folders.
export function signInPlace({ uid = process.getuid?.(), base = sharedBase(), stat = status } = {}) {
  if (!uid) return null
  for (const [role, name] of [['service', 'profiles'], ['project', 'work']]) {
    const folder = path.join(base, name), found = stat(folder)
    if (found?.isDirectory() && found.uid === uid) return { role, folder, look: folder, profiles: profileRoot() }
  }
  return null
}

// Where the project user keeps its own profiles, as the service user names them.
const projectProfiles = home => path.join(home, '.config', 'gusta', 'account-profiles')

// The same for the project user, for the service user who starts its sessions. null while the mount is missing.
export function projectSignInPlace({ uid, home }, { base = sharedBase(), stat = status } = {}) {
  const folder = path.join(base, 'work')
  if (stat(folder)?.uid !== uid) return null
  return { role: 'project', folder, look: path.join(base, 'profiles'), profiles: projectProfiles(home) }
}

// Whether each of the two users has a sign-in of its own for this tool's accounts: a server whose users cannot share it.
export const ownSignIn = (tool, place = signInPlace()) => place !== null && !sharedSignIn(tool)
// Which of the two sign-ins of such an account a session counts (ARCH-16). undefined where one sign-in serves both.
export const signInSide = (tool, inProject, place = signInPlace()) => AGENT_TOOLS.includes(tool) && ownSignIn(tool, place) ? (inProject ? 'rooms' : 'lobby') : undefined

// The project user's place for such a tool. It needs no shared location.
export const ownPlace = ({ home }) => ({ role: 'project', profiles: projectProfiles(home) })

// The labels of those accounts, which no shared folder names. The server hands them to each project session.
const OWN_ACCOUNTS = 'GUSTA_OWN_ACCOUNTS'
export function handOverAccounts() {
  const own = accounts(undefined, null).filter(({ tool }) => !sharedSignIn(tool))
  return own.length ? { [OWN_ACCOUNTS]: own.map(({ tool, label }) => `${tool}/${label}`).join(',') } : {}
}
const handedAccounts = ({ profiles }) => (process.env[OWN_ACCOUNTS] ?? '').split(',').flatMap(name => {
  const [tool, label] = name.split('/')
  return AGENT_TOOLS.includes(tool) && !sharedSignIn(tool) && label && LABEL.test(label) && label !== DEFAULT_ACCOUNT ? [{ tool, label, dir: path.join(profiles, `${tool}-${label}`) }] : []
})

// The project user cannot read the registry, so the account folders name its accounts, oldest first.
function sharedAccounts({ look, profiles }) {
  return readdirSync(look).flatMap(name => {
    const [, tool, label] = name.match(/^([a-z]+)-([a-z0-9-]{1,24})$/) ?? []
    const found = sharedSignIn(tool) && label !== DEFAULT_ACCOUNT ? status(path.join(look, name)) : null
    return found?.isDirectory() ? [{ created: found.birthtimeMs, tool, label, dir: path.join(profiles, name) }] : []
  }).sort((a, b) => a.created - b.created).map(({ created, ...entry }) => entry)
}

export function accounts(tool, place = signInPlace()) {
  let entries
  if (place?.role === 'project') entries = [...sharedAccounts(place), ...handedAccounts(place)]
  else {
    try { entries = JSON.parse(readFileSync(machineFile('accounts'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  return tool === undefined ? entries : entries.filter(entry => entry.tool === tool)
}

const UNSAFE = 'unsafe-sign-in'
// Whether accountEnvironment refused this one account: it counts as signed out, and the others go on.
export const unsafeSignIn = error => error instanceof SkillPackageError && error.details.some(({ code }) => code === UNSAFE)

// The shared folder of an account, or null when it has none and signs in through its own profile.
function sharedFolder(tool, label, place) {
  if (!place || !sharedSignIn(tool)) return null
  const name = `${tool}-${label}`, folder = status(path.join(place.look, name))
  if (!folder) return null
  // The project user can write here. A link could lead the tool of the service user to another file.
  if (!folder.isDirectory() || status(path.join(place.look, name, SIGN_IN_FILES[tool]))?.isSymbolicLink()) throw new SkillPackageError(`The shared sign-in of ${tool}/${label} holds a link and is not used. Run gusta hyper doctor.`, [{ code: UNSAFE }])
  return path.join(place.folder, name)
}

function validate(tool, label) {
  if (!AGENT_TOOLS.includes(tool)) throw new SkillPackageError('Unknown agent tool.')
  if (typeof label !== 'string' || !LABEL.test(label)) throw new SkillPackageError('Use 1–24 lower-case letters, digits or hyphens in the account label.')
  if (label === DEFAULT_ACCOUNT) throw new SkillPackageError('The default account uses the tool’s regular sign-in and cannot be registered or removed.')
}

async function update(run, place) {
  if (place?.role === 'project') throw new SkillPackageError('Accounts are added and removed by the owner, in the lobby or the web client.')
  const file = machineFile('accounts')
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  return controlTransaction(file, () => run(file, accounts(undefined, place)))
}

async function shareSignIns() {
  const { ensureProfiles } = await import('./hyper-users.mjs')
  const { failed } = await ensureProfiles()
  // The account works in the lobby either way, and the check names what is missing.
  if (failed) process.emitWarning(`Project sessions cannot use the new account yet: ${failed}`)
}

export async function addAccount(tool, label, { place = signInPlace(), share = shareSignIns } = {}) {
  validate(tool, label)
  if (!PROFILE_VARIABLES.has(tool)) throw new SkillPackageError(`${tool} has no supported isolated profile selector and uses one account.`)
  const added = await update(async (file, entries) => {
    if (entries.some(entry => entry.tool === tool && entry.label === label)) throw new SkillPackageError(`Account already registered: ${tool}/${label}`)
    const root = profileRoot()
    await mkdir(root, { recursive: true, mode: 0o700 })
    const dir = await mkdtemp(path.join(root, `${tool}-${label}-`))
    const entry = { tool, label, dir }
    try { await savePrivate(file, [...entries, entry]) }
    catch (error) { await rmdir(dir).catch(() => {}); throw error }
    return entry
  }, place)
  if (place && sharedSignIn(tool)) await share()
  return added
}

// Takes a sign-in back into the service user's own profile, where project sessions cannot reach it.
async function unshare({ tool, label, dir }, place) {
  if (!place || !sharedSignIn(tool)) return
  const folder = path.join(place.folder, `${tool}-${label}`), shared = path.join(folder, SIGN_IN_FILES[tool]), own = path.join(dir, SIGN_IN_FILES[tool])
  const kept = status(own)
  if (kept?.isSymbolicLink()) await rm(own)
  // A codex file that is no link is a newer sign-in than the shared one.
  if (status(folder)?.isDirectory() && status(shared)?.isFile() && !(tool === 'codex' && kept?.isFile())) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // mv also works between two file systems.
    await promisify(execFile)('mv', ['-f', '--', shared, own])
  }
  await rm(folder, { recursive: true, force: true })
}

export async function removeAccount(tool, label, { place = signInPlace() } = {}) {
  validate(tool, label)
  return update(async (file, entries) => {
    const entry = entries.find(item => item.tool === tool && item.label === label)
    if (!entry) throw new SkillPackageError(`Account is not registered: ${tool}/${label}`)
    await unshare(entry, place)
    await savePrivate(file, entries.filter(item => item !== entry))
    return entry
  }, place)
}

export function accountEnvironment(tool, label = DEFAULT_ACCOUNT, env = process.env, entries = accounts(), place = signInPlace()) {
  const child = { ...env }
  for (const variable of PROFILE_VARIABLES.values()) {
    if (!variable) continue
    const value = child[variable]
    if (label !== DEFAULT_ACCOUNT) {
      delete child[variable]
    } else if (value) {
      // Managed folders remain isolated after unregistering.
      const relative = path.relative(profileRoot(), value)
      if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) delete child[variable]
    }
  }
  if (label !== DEFAULT_ACCOUNT) {
    const entry = entries.find(item => item.tool === tool && item.label === label)
    const variable = PROFILE_VARIABLES.get(tool)
    if (!entry || !PROFILE_VARIABLES.has(tool)) throw new SkillPackageError(`Account is not registered: ${tool}/${label}`)
    if (variable) child[variable] = place?.role === 'project' ? path.join(place.profiles, `${tool}-${label}`) : entry.dir
    for (const key of tool === 'claude' ? ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] : tool === 'codex' ? ['CODEX_ACCESS_TOKEN', 'CODEX_API_KEY'] : []) delete child[key]
  }
  // The project user signs in without a keyring, its default account included.
  if (tool === 'agy' && (label !== DEFAULT_ACCOUNT || place?.role === 'project')) child.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
  const shared = sharedFolder(tool, label, place)
  // Inherited from the session that started this one, it would select that session's account.
  if (place || label !== DEFAULT_ACCOUNT) delete child.CLAUDE_SECURESTORAGE_CONFIG_DIR
  if (shared && tool === 'claude') child.CLAUDE_SECURESTORAGE_CONFIG_DIR = shared
  return child
}

export function accountArguments(tool, label = DEFAULT_ACCOUNT, entries = accounts(), place = signInPlace()) {
  if (tool !== 'agy' || label === DEFAULT_ACCOUNT) return []
  const entry = entries.find(item => item.tool === tool && item.label === label)
  if (!entry) throw new SkillPackageError(`Account is not registered: ${tool}/${label}`)
  return [`--gemini_dir=${place?.role === 'project' ? path.join(place.profiles, `${tool}-${label}`) : entry.dir}`]
}

// `args` start a tool's own sign-in. `remote` makes it work without a browser on this machine.
export const SIGN_IN_ARGUMENTS = Object.freeze({
  claude: { args: ['auth', 'login'], remote: [] },
  codex: { args: ['login'], remote: ['--device-auth'] },
  agy: { args: ['login', '--no-browser'], remote: [] },
})

export function accountSignInCommand({ tool, dir }, platform = process.platform) {
  const windows = platform === 'win32'
  const folder = `'${dir.replaceAll("'", windows ? "''" : "'\\''")}'`
  const set = (name, value) => windows ? `$env:${name} = ${value}; ` : `${name}=${value} `
  const args = SIGN_IN_ARGUMENTS[tool].args.join(' ')
  if (tool === 'agy') return `${set('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', windows ? "'1'" : '1')}agy --gemini_dir=${folder} ${args}`
  return `${set(PROFILE_VARIABLES.get(tool), folder)}${tool} ${args}`
}
