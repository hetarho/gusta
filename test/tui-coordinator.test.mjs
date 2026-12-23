import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addAccount } from '../src/accounts.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'

async function conversation(t, options = {}, extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env, calls } = await fakeCoordinator(root, 'claude')
  delete env.GUSTA_HYPER
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env: { ...env, ...extra }, ...options })
  for (const text of ['one', 'two']) await coordinator.ask(text, undefined, new AbortController().signal)
  return calls()
}

test('a coordinator under the hyper orchestrator learns the preview command once, on its first turn', async t => {
  const line = /^This conversation runs under the hyper orchestrator\..*`gusta hyper preview start --branch <branch> --command '<serve command using \$PORT>'`.*address it prints\.\n/m
  const [first, second] = await conversation(t, {}, { GUSTA_HYPER: '1' })
  assert.match(first.prompt, line)
  assert.equal(second.prompt, 'User: two')
  const [plain] = await conversation(t)
  const rights = /^This server gives the project no administrator rights\..*`gusta hyper request --kind <containers\|system-package\|network-port\|other> --reason "<why>"`.*exit 75 end the turn\.\n/m
  assert.match(first.prompt, rights)
  assert.equal(first.prompt.replace(line, '').replace(rights, ''), plain.prompt)
  assert.doesNotMatch(plain.prompt, /administrator|gusta hyper/)
})

test('role text replaces the project rules, and edit access still runs gusta hyper without a prompt', async t => {
  const allowed = ({ args }) => args[args.indexOf('--allowedTools') + 1]
  const [first] = await conversation(t, { access: 'acceptEdits', instructions: 'Only assign.' })
  assert.match(first.prompt, /^Only assign\.\n\nRun gusta as node ".*gusta\.mjs"\. .*permission-mode=bypass\.\nUser: one$/)
  assert.match(allowed(first), /^Read,Glob,Grep,Bash\(gusta hyper:\*\),Bash\(node ".*gusta\.mjs" hyper:\*\)$/)
  const [plain] = await conversation(t, { access: 'acceptEdits' })
  assert.equal(allowed(plain), 'Read,Glob,Grep')
})

test('a labeled agy account takes every chat turn under its own profile', async t => {
  const config = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-config-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(config, { recursive: true, force: true })
  })
  const { dir } = await addAccount('agy', 'team')
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env, calls } = await fakeCoordinator(root, 'agy')
  const coordinator = cliCoordinator({ root, provider: 'agy', account: 'team', language: 'en', progress() {}, env })
  for (const text of ['one', 'two']) await coordinator.ask(text, undefined, new AbortController().signal)
  const turns = await calls()
  assert.equal(turns.length, 2)
  for (const { args } of turns) assert.equal(args[0], `--gemini_dir=${dir}`)
  assert.ok(turns[1].args.includes('--conversation'))
})
