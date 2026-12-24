// Who GUSTA commits as where Git has nobody to name (ARCH-25). The identity travels in the environment of a
// process alone: nothing writes it to a Git configuration, so the owner's later setting takes effect by itself.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const IDENTITY = { name: 'GUSTA', email: 'noreply@gusta.haeram.me' }
const ROLES = ['AUTHOR', 'COMMITTER']
export const IDENTITY_VARIABLES = ROLES.flatMap(role => [`GIT_${role}_NAME`, `GIT_${role}_EMAIL`])
const execute = promisify(execFile)
const runGit = async (cwd, args, env) => (await execute('git', ['-C', cwd, ...args], { encoding: 'utf8', env })).stdout

// The variables that fill what Git refuses to name in `root`, or {}. A configured name or address is left alone,
// and so is a failure the identity does not cure. git(cwd, args, env) rejects when Git refuses.
export async function identityEnvironment(root, { git = runGit, env = process.env } = {}) {
  const missing = {}
  for (const role of ROLES) {
    const accepts = filled => git(root, ['var', `GIT_${role}_IDENT`], { ...env, ...filled }).then(() => true, () => false)
    if (await accepts({})) continue
    const name = [`GIT_${role}_NAME`, IDENTITY.name], email = [`GIT_${role}_EMAIL`, IDENTITY.email]
    // The smallest addition that Git accepts is what it lacks.
    for (const parts of [[name], [email], [name, email]]) {
      const filled = Object.fromEntries(parts)
      if (!await accepts(filled)) continue
      Object.assign(missing, filled)
      break
    }
  }
  return missing
}

// What a session that GUSTA starts in `root` adds to its environment. The command may have started elsewhere (a
// project chosen or made in the terminal), so this asks for that folder, with the `env` the session gets.
// `notify(filled)` is called the first time in this process that something is filled in.
let announced = false
export async function sessionIdentity(root, { git = runGit, env = process.env, notify } = {}) {
  const filled = await identityEnvironment(root, { git, env })
  if (notify && !announced && Object.keys(filled).length) {
    announced = true
    await notify(filled)
  }
  return filled
}

// All four variables of a commit made in `root`, for a caller whose Git does not see the owner's configuration.
export async function commitIdentity(root, { git = runGit, env = process.env } = {}) {
  const missing = await identityEnvironment(root, { git, env })
  const values = {}
  for (const role of ROLES) {
    const ident = await git(root, ['var', `GIT_${role}_IDENT`], { ...env, ...missing }).catch(() => '')
    const [, name, email] = ident.match(/^(.*) <(.*)> \d+ [+-]\d{4}$/m) ?? []
    if (email !== undefined) Object.assign(values, { [`GIT_${role}_NAME`]: name, [`GIT_${role}_EMAIL`]: email })
  }
  return values
}

// What a command says once when it fills `filled` in. `t(english, korean)` picks the CLI's language.
export function identityNotice(filled, t) {
  const parts = ['name', 'email'].filter(part => Object.keys(filled).some(key => key.endsWith(part.toUpperCase())))
  const used = parts.length === 2 ? `${IDENTITY.name} <${IDENTITY.email}>` : IDENTITY[parts[0]]
  const settings = parts.map(part => `git config --global user.${part} "<${part}>"`).join(' · ')
  return t(`Git has no author ${parts.join(' and ')} here, so GUSTA commits with ${used}. To use your own: ${settings}`,
    `Git에 커밋 작성자 ${parts.map(part => part === 'name' ? '이름' : '이메일').join('·')} 설정이 없어 GUSTA가 ${used}(으)로 커밋합니다. 직접 정하려면: ${settings}`)
}
