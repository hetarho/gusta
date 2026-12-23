import { accounts, accountSignInCommand, addAccount, DEFAULT_ACCOUNT, removeAccount } from './accounts.mjs'
import { accountIdentity, accountSignIn } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'

export async function accountsCLI(args, { write = text => process.stdout.write(text), probe = accountSignIn, identity = accountIdentity } = {}) {
  const [action, tool, label] = args
  if (action === 'list' && args.length === 1) {
    const entries = accounts()
    const rows = AGENT_TOOLS.flatMap(tool => [
      { tool, label: DEFAULT_ACCOUNT }, ...entries.filter(entry => entry.tool === tool),
    ])
    const lines = await Promise.all(rows.map(async ({ tool, label }) => {
      const [signedIn, identifier] = await Promise.all([probe(tool, label, { entries }), identity(tool, label, { entries })])
      return [tool, label, signedIn === true ? 'signed in' : signedIn === false ? 'signed out' : 'unknown', identifier ?? ''].join('\t')
    }))
    write(lines.join('\n') + '\n')
    return
  }
  if (args.length === 3 && action === 'add') {
    const entry = await addAccount(tool, label)
    write(accountSignInCommand(entry) + '\n')
    return
  }
  if (args.length === 3 && action === 'remove') {
    await removeAccount(tool, label)
    write(`Unregistered ${tool}/${label}. Profile folder retained.\n`)
    return
  }
  throw new SkillPackageError('Usage: gusta agents accounts list | add <tool> <label> | remove <tool> <label>')
}
