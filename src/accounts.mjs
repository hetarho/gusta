import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { controlTransaction } from './loop-control.mjs'
import { machineFile, savePrivate } from './project-registry.mjs'
import { AGENT_TOOLS } from './providers.mjs'

export const DEFAULT_ACCOUNT = 'default'
const PROFILE_VARIABLES = new Map([['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME'], ['agy', null]])
const LABEL = /^[a-z0-9-]{1,24}$/
const profileRoot = () => machineFile('account-profiles')

export function accounts(tool) {
  let entries
  try { entries = JSON.parse(readFileSync(machineFile('accounts'), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
  return tool === undefined ? entries : entries.filter(entry => entry.tool === tool)
}

function validate(tool, label) {
  if (!AGENT_TOOLS.includes(tool)) throw new SkillPackageError('Unknown agent tool.')
  if (typeof label !== 'string' || !LABEL.test(label)) throw new SkillPackageError('Use 1–24 lower-case letters, digits or hyphens in the account label.')
  if (label === DEFAULT_ACCOUNT) throw new SkillPackageError('The default account uses the tool’s regular sign-in and cannot be registered or removed.')
}

async function update(run) {
  const file = machineFile('accounts')
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  return controlTransaction(file, () => run(file, accounts()))
}

export async function addAccount(tool, label) {
  validate(tool, label)
  if (!PROFILE_VARIABLES.has(tool)) throw new SkillPackageError(`${tool} has no supported isolated profile selector and uses one account.`)
  return update(async (file, entries) => {
    if (entries.some(entry => entry.tool === tool && entry.label === label)) throw new SkillPackageError(`Account already registered: ${tool}/${label}`)
    const root = profileRoot()
    await mkdir(root, { recursive: true, mode: 0o700 })
    const dir = await mkdtemp(path.join(root, `${tool}-${label}-`))
    const entry = { tool, label, dir }
    try { await savePrivate(file, [...entries, entry]) }
    catch (error) { await rmdir(dir).catch(() => {}); throw error }
    return entry
  })
}

export async function removeAccount(tool, label) {
  validate(tool, label)
  return update(async (file, entries) => {
    const entry = entries.find(item => item.tool === tool && item.label === label)
    if (!entry) throw new SkillPackageError(`Account is not registered: ${tool}/${label}`)
    await savePrivate(file, entries.filter(item => item !== entry))
    return entry
  })
}

export function accountEnvironment(tool, label = DEFAULT_ACCOUNT, env = process.env, entries = accounts()) {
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
    if (variable) child[variable] = entry.dir
    if (tool === 'agy') child.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
    for (const key of tool === 'claude' ? ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] : tool === 'codex' ? ['CODEX_ACCESS_TOKEN', 'CODEX_API_KEY'] : []) delete child[key]
  }
  return child
}

export function accountArguments(tool, label = DEFAULT_ACCOUNT, entries = accounts()) {
  if (tool !== 'agy' || label === DEFAULT_ACCOUNT) return []
  const entry = entries.find(item => item.tool === tool && item.label === label)
  if (!entry) throw new SkillPackageError(`Account is not registered: ${tool}/${label}`)
  return [`--gemini_dir=${entry.dir}`]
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
