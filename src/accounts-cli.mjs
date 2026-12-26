import { createInterface } from 'node:readline/promises'
import { signInTerminal } from './account-sign-in.mjs'
import { accounts, addAccount, DEFAULT_ACCOUNT, ownSignIn, removeAccount } from './accounts.mjs'
import { accountIdentity, accountSignIn } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'

const USAGE = 'Usage: gusta agents accounts list | add <tool> <label> | sign-in <tool> [label] | remove <tool> <label>'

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

async function run(args, { write, probe, identity, signIn, confirm, place }) {
  const [action, tool, label] = args
  async function enter(name) {
    if (!await signIn({ tool, label: name }, { probe })) throw new SkillPackageError(`${tool}/${name} is not signed in.`)
    write(`${tool}/${name}: signed in\n`)
  }
  if (action === 'list' && args.length === 1) {
    const states = await accountStates({ entries: accounts(), probe, identity })
    const lines = states.map(({ tool, label, signedIn, identifier }) =>
      [tool, label, signedIn === true ? 'signed in' : signedIn === false ? 'signed out' : 'unknown', identifier ?? '', ...(ownSignIn(tool, place) ? ['lobby only: project sessions cannot use it'] : [])].join('\t'))
    write(lines.join('\n') + '\n')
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
  identity = accountIdentity, signIn = signInTerminal, confirm = askTerminal, place } = {}) {
  try { await run(args, { write, probe, identity, signIn, confirm, place }) }
  catch (error) { throw new SkillPackageError(accountFailure(error), error.details) }
}
