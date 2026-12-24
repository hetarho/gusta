import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addAccount } from '../src/accounts.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { git, withoutAuthor } from './helpers/vibe-fixture.mjs'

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

test('a coordinator that may start sessions delegates through the CLI and names what it started', async t => {
  const named = /name each in your answer: loop, scout, worker or reviewer, its task or question, and its tool and model once known\./
  const [bypass] = await conversation(t)
  assert.match(bypass.prompt, /Delegate scouting .* via work scout\. Delegate implementation and independent review via the loop or work run .*Never launch subagents directly\./)
  assert.match(bypass.prompt, named)
  assert.match(bypass.prompt, /One work scout at a time needs no go-ahead\. Before starting more scouts, implementation or review agents, .*wait for the user's go-ahead/)
  const [edits] = await conversation(t, { access: 'acceptEdits' })
  assert.doesNotMatch(edits.prompt, named)
  // ARCH-14: both kinds of writing coordinator may change the model choices on the owner's ask.
  for (const { prompt } of [bypass, edits]) assert.match(prompt, /only when the user asks in this chat: .*`agents-models` .*Report the old and new values\./)
})

test('role text replaces the project rules, and edit access still runs gusta hyper without a prompt', async t => {
  const allowed = ({ args }) => args[args.indexOf('--allowedTools') + 1]
  const [first] = await conversation(t, { access: 'acceptEdits', instructions: 'Only assign.' })
  assert.match(first.prompt, /^Only assign\.\n\nRun gusta as node ".*gusta\.mjs"\. .*permission-mode=bypass\.\nUser: one$/)
  assert.match(allowed(first), /^Read,Glob,Grep,Bash\(gusta hyper:\*\),Bash\(node ".*gusta\.mjs" hyper:\*\)$/)
  const [plain] = await conversation(t, { access: 'acceptEdits' })
  assert.equal(allowed(plain), 'Read,Glob,Grep')
})

test('under a launcher every CLI path is the copy the project user reads, not the server\'s own package', async t => {
  const cli = '/opt/gusta-hyper-running/gusta/bin/gusta.mjs'
  // Starts the tool as the caller would, so only the path differs.
  const launcher = env => ({ cli, prepare: async ({ tool, args }) => ({ command: tool, args, env, release() {} }) })
  const turn = async options => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { env, calls } = await fakeCoordinator(root, 'claude')
    delete env.GUSTA_HYPER
    await cliCoordinator({ root, provider: 'claude', language: 'en', progress() {}, env, launcher: launcher(env), ...options }).ask('one', undefined, new AbortController().signal)
    return (await calls())[0]
  }
  const paths = text => text.match(/node "[^"]*"/g)
  const bypass = await turn({ access: 'bypass' })
  assert.deepEqual(paths(bypass.prompt), [`node "${cli}"`])
  assert.match(bypass.prompt, /Use the bundled GUSTA CLI \(node "/)
  assert.deepEqual(paths((await turn({ access: 'acceptEdits' })).prompt), [`node "${cli}"`])
  const role = await turn({ access: 'acceptEdits', instructions: 'Only assign.' })
  assert.deepEqual(paths(role.prompt), [`node "${cli}"`])
  assert.deepEqual(paths(role.args[role.args.indexOf('--allowedTools') + 1]), [`node "${cli}"`])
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

test('a turn in a project without a Git author runs with the GUSTA author, and with the configured one once it is set (ARCH-25)', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'project')
  await git(temporary, 'init', '-q', root)
  const env = await withoutAuthor(root, path.join(temporary, 'home'), (await fakeCoordinator(root, 'claude')).env)
  const sent = []
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env,
    spawn: (command, args, options) => { sent.push(Object.fromEntries(Object.entries(options.env).filter(([name]) => /^GIT_(AUTHOR|COMMITTER)_/.test(name)))); return spawn(command, args, options) } })
  await coordinator.ask('one', undefined, new AbortController().signal)
  await git(root, 'config', 'user.name', 'Owner')
  await git(root, 'config', 'user.email', 'owner@example.invalid')
  await coordinator.ask('two', undefined, new AbortController().signal)
  assert.deepEqual(sent, [{ GIT_AUTHOR_NAME: 'GUSTA', GIT_AUTHOR_EMAIL: 'noreply@gusta.haeram.me', GIT_COMMITTER_NAME: 'GUSTA', GIT_COMMITTER_EMAIL: 'noreply@gusta.haeram.me' }, {}])
})
