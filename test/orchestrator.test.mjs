import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixture, execute, withoutAuthor } from './helpers/vibe-fixture.mjs'
import { addAccount } from '../src/accounts.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'
import { terminalSession } from '../src/orchestrator.mjs'
import { installSkills } from '../src/installer.mjs'
import { vibeSettings } from '../src/settings.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
async function setup(t) {
  const { root, temporary } = await fixture(t, 0)
  const bin = path.join(temporary, 'tools')
  await mkdir(bin)
  const log = path.join(temporary, 'calls')
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(temporary, 'config'), PATH: bin + path.delimiter + process.env.PATH }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete env[key]
  for (const name of ['codex', 'claude', 'agy', 'copilot', 'gemini', 'opencode']) {
    await writeFile(path.join(bin, name), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify({provider:'${name}',args:process.argv.slice(2),cwd:process.cwd(),owner:process.env.GUSTA_ORCHESTRATOR})+'\\n')
process.exitCode=Number(process.env.TEST_CHILD_CODE ?? 0)
`, { mode: 0o755 })
  }
  const run = (args, overrides = {}) => execute(process.execPath, [cli, ...args], { cwd: root, env, ...overrides })
  return { root, run, env, log }
}

test('an unconfigured terminal keeps help and requires an explicit selection for run', async (t) => {
  const { root, run, log } = await setup(t)
  await vibeSettings({ root, set: ['agents=claude,codex'] })
  assert.equal((await run([])).stdout, (await run(['--help'])).stdout)
  await assert.rejects(run(['run']), /orchestrator=claude/)
  await assert.rejects(run(['run', '--agent', 'both']), /gusta run/)
  await assert.rejects(run(['run', '--json']), /gusta run/)
  await assert.rejects(vibeSettings({ root, set: ['orchestrator=codex,claude'] }), /orchestrator/)
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  await assert.rejects(run([]), /install --agent claude/)
  await assert.rejects(readFile(log), { code: 'ENOENT' })
})

for (const [provider, entry, other] of [['codex', '$gusta', 'claude'], ['claude', '/gusta', 'codex']]) {
  test(`${provider} coordinates one interactive session, without changing workers or spawning on subcommands`, async (t) => {
    const { root, run, env, log } = await setup(t)
    await installSkills({ targetRoot: root, agents: [provider] })
    await run(['vibe', 'settings', '--set', 'orchestrator=' + provider, '--set', 'agents=' + other])
    const { stdout } = await run(['run', '--target', root, '--dry-run', '--json'])
    const plan = JSON.parse(stdout)
    assert.deepEqual([plan.root, plan.entry, plan.orchestrator, plan.modelRequests], [root, entry, provider, 0])
    assert.match(await readFile(path.join(root, plan.skill), 'utf8'), /이 스킬을 부른 대화가 조정자/)
    await run(['--help'])
    await run(['board', '--json'])
    assert.equal(JSON.parse((await run(['vibe', 'settings', '--json'])).stdout).settings.find(s => s.key === 'agents').value, other)
    await assert.rejects(run(['run'], { env: { ...env, GUSTA_ORCHESTRATOR: other } }), /다시 열 수 없습니다/)
    await assert.rejects(run(['run'], { env: { ...env, GUSTA_VIBE_UNIT: '1' } }), /다시 열 수 없습니다/)
    await assert.rejects(readFile(log), { code: 'ENOENT' })
    await run([], { cwd: path.join(root, 'spec') })
    const request = '첫 줄\n$HOME "test" && echo --help'
    await assert.rejects(run(['run', '--', request], { env: { ...env, TEST_CHILD_CODE: '17' } }), { code: 17 })
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(calls, [entry, entry + ' ' + request].map(prompt => ({ provider, args: [prompt], cwd: root, owner: provider })))
    await run(['run', '--model', 'example-model', '--', request])
    assert.deepEqual(JSON.parse((await readFile(log, 'utf8')).trim().split('\n').at(-1)).args, ['--model', 'example-model', entry + ' ' + request])
    await assert.rejects(run(['run', '--model=--help']), /모델/)
  })
}

test('shared skill hosts use their own interactive CLI and never replace a skill session or select workers', async t => {
  const { root, run, log, env } = await setup(t)
  await run(['preference', '--global', '--set', 'orchestrator=agy', '--set', 'agents=codex'])
  await assert.rejects(run(['run', '--dry-run']), /install --agent agy/)
  await run(['install', '--agent', 'agy'])
  const read = file => readFile(path.join(root, file), 'utf8')
  const lock = await read('.gusta-lock.json')
  assert.deepEqual(JSON.parse(lock).agents, ['shared'])
  assert.deepEqual((await readdir(path.join(root, '.agents/skills'))).sort(), ['gusta', 'gusta-yammy'])
  assert.equal((await readdir(path.join(root, '.agents/gusta'))).length, 22)
  assert.match(await read('.agents/skills/gusta/SKILL.md'), /\.agents\/gusta\/gusta-<name>\/SKILL.md/)
  assert.match(await read('.agents/skills/gusta-yammy/SKILL.md'), /\.agents\/gusta\/gusta-self-improve\/SKILL.md/)
  assert.match(await read('.agents/skills/gusta/agents/openai.yaml'), /Gusta/)
  assert.doesNotMatch(await read('.agents/skills/gusta/SKILL.md'), /^argument-hint:/m)
  assert.doesNotMatch(await read('.agents/gusta/gusta-start/SKILL.md'), /^user-invocable:/m)
  await assert.rejects(read('spec/SETTINGS.md'), { code: 'ENOENT' })
  const prompt = await agentPrompt({ role: 'unit', workspace: root, tag: 'planning' }, 'codex')
  assert.match(prompt, /\.agents\/gusta\/gusta-start\/references/)
  for (const host of ['agy', 'cursor', 'copilot', 'gemini', 'opencode', 'shared']) await run(['check', '--agent', host])
  await run(['install'])
  assert.equal(await read('.gusta-lock.json'), lock)
  await assert.rejects(run([], { env: { ...env, GUSTA_ORCHESTRATOR: 'codex' } }), /다시 열 수 없습니다/)
  const args = '한 줄\n--help $(exit 3)'
  const calls = []
  for (const [name, flag] of [['agy', '--prompt-interactive'], ['copilot', '-i'], ['gemini', '--prompt-interactive'], ['opencode', '--prompt']]) {
    if (name !== 'agy') await run(['preference', '--set', 'orchestrator=' + name])
    const plan = JSON.parse((await run(['run', '--dry-run'])).stdout)
    assert.deepEqual([plan.orchestrator, plan.skill, plan.modelRequests], [name, path.join('.agents', 'skills', 'gusta', 'SKILL.md'), 0])
    if (name === 'agy') {
      assert.equal(plan.entry, '/gusta')
      await assert.rejects(readFile(log), { code: 'ENOENT' })
      await run([])
      calls.push({ provider: name, args: [flag, '/gusta'], cwd: root, owner: name })
    }
    await run(['run', '--', args], { cwd: path.join(root, 'spec') })
    calls.push({ provider: name, args: [flag, plan.entry + ' ' + args], cwd: root, owner: name })
  }
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line)), calls)
  await run(['preference', '--unset', 'orchestrator'])
  const values = JSON.parse((await run(['preference', '--json'])).stdout).settings
  assert.equal(values.find(s => s.key === 'agents').value, 'codex')
  assert.equal(values.find(s => s.key === 'orchestrator').value, 'agy')
  assert.match((await run(['preference'])).stdout, /^orchestrator\s+agy\s+global$/m)
  await run(['preference', '--set', 'orchestrator=codex'])
  assert.equal(JSON.parse((await run(['run', '--dry-run'])).stdout).skill, path.join('.agents', 'skills', 'gusta', 'SKILL.md'))
  await run(['preference', '--set', 'agents=agy'])
  await assert.rejects(run(['preference', '--set', 'agents=codex  # cut']))
  await run(['preference', '--set', 'agent-block=true'])
  const result = JSON.parse((await run(['agent-block', '--json'])).stdout)
  assert.deepEqual(result.files.map(file => file.path), ['AGENTS.md'])
  await run(['check'])
})

test('shared skills can be added to an existing installation without opting in other tools or replacing local edits', async t => {
  const { root, run } = await setup(t)
  await run(['install', '--agent', 'claude'])
  await run(['install'])
  const target = path.join(root, '.agents/skills/gusta/SKILL.md')
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  await run(['install', '--agent', 'shared', '--dry-run'])
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  await run(['install', '--agent', 'shared'])
  await run(['check'])
  const lock = JSON.parse(await readFile(path.join(root, '.gusta-lock.json'), 'utf8'))
  assert.deepEqual(lock.agents, ['claude', 'shared'])
  await writeFile(target, 'local entry')
  await assert.rejects(run(['install']), /충돌/)
  assert.equal(await readFile(target, 'utf8'), 'local entry')
})

test('a terminal session given a labeled agy account launches under its own profile', async t => {
  const { root, run, env } = await setup(t)
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  })
  await run(['install', '--agent', 'agy'])
  await vibeSettings({ root, set: ['orchestrator=agy'] })
  const { dir } = await addAccount('agy', 'team')
  const launched = []
  const launch = (command, args) => {
    launched.push([command, ...args])
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  for (const account of ['team', undefined]) await terminalSession({ targetRoot: root, account }, { env: {}, launch })
  assert.deepEqual(launched, [['agy', `--gemini_dir=${dir}`, '--prompt-interactive', '/gusta'], ['agy', '--prompt-interactive', '/gusta']])
})

test('a terminal session opened for a project without a Git author gets the GUSTA author, said once (ARCH-25)', async t => {
  // The command started elsewhere (gusta new, or gusta outside a repository), so nothing was filled in before.
  const { root, run, env } = await setup(t)
  await run(['install', '--agent', 'claude'])
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  const launched = [], notices = []
  const launch = (command, args, options) => {
    launched.push(options.env)
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const open = from => terminalSession({ targetRoot: root }, { env: from, launch, notify: filled => notices.push(filled) })
  await open(env)
  assert.equal(Object.keys(launched[0]).some(name => /^GIT_(AUTHOR|COMMITTER)_/.test(name)), false)

  const anonymous = await withoutAuthor(root, path.join(root, '..', 'home'), env)
  await open(anonymous)
  await open(anonymous)
  const identity = { GIT_AUTHOR_NAME: 'GUSTA', GIT_AUTHOR_EMAIL: 'noreply@gusta.haeram.me', GIT_COMMITTER_NAME: 'GUSTA', GIT_COMMITTER_EMAIL: 'noreply@gusta.haeram.me' }
  for (const sent of launched.slice(1)) assert.deepEqual(Object.fromEntries(Object.keys(identity).map(name => [name, sent[name]])), identity)
  assert.deepEqual(notices, [identity])
})

test('a terminal session starts claude, codex and agy at the coordinator effort and gives a client that takes none no argument', async t => {
  const { root, run, env } = await setup(t)
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  })
  for (const agent of ['claude', 'codex', 'agy']) await run(['install', '--agent', agent])
  const launched = [], warnings = []
  const levels = []
  const launch = (command, args, options) => {
    launched.push([command, ...args])
    levels.push(options.env.CLAUDE_CODE_EFFORT_LEVEL ?? null)
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const lists = { tools: [{ tool: 'claude', models: [{ model: 'opus', efforts: ['low', 'medium', 'high'] }] }, { tool: 'codex', models: [{ model: 'coder', efforts: ['low'] }] }] }
  const open = async (orchestrator, options = {}) => {
    await vibeSettings({ root, set: ['orchestrator=' + orchestrator] })
    const result = await terminalSession({ targetRoot: root, ...options }, { env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' }, launch, catalog: async () => lists, warn: text => warnings.push(text) })
    return options.dryRun ? result : launched.at(-1)
  }
  const plain = Object.keys(await open('claude', { dryRun: true }))
  assert.deepEqual(await open('claude'), ['claude', '/gusta'])
  await vibeSettings({ root, set: ['agents-efforts=coordinator:ultra'] })
  assert.deepEqual(await open('claude', { model: 'opus' }), ['claude', '--model', 'opus', '--effort', 'high', '/gusta'])
  // The terminal's own CLAUDE_CODE_EFFORT_LEVEL outranks --effort: it stays without a set effort and gives way to one.
  assert.deepEqual(levels, ['low', 'high'])
  // The tool's own setting and no model that takes it: left out, and the owner is told.
  assert.deepEqual([await open('codex'), warnings.length], [['codex', '$gusta'], 1])
  assert.match(warnings[0], /coordinator:ultra.*codex/)
  // agy's models were not read: as set, in the tool's own word.
  assert.deepEqual(await open('agy'), ['agy', '--effort', 'max', '--prompt-interactive', '/gusta'])
  await vibeSettings({ root, set: ['agents-efforts=coordinator:low'] })
  assert.deepEqual(await open('codex'), ['codex', '-c', 'model_reasoning_effort=low', '$gusta'])
  for (const [client, flag] of [['copilot', '-i'], ['gemini', '--prompt-interactive'], ['opencode', '--prompt']]) assert.deepEqual((await open(client)).slice(0, 2), [client, flag])
  assert.equal(launched.slice(-3).flat().some(arg => /effort/.test(arg)), false)
  assert.deepEqual(Object.keys(await open('claude', { dryRun: true })), plain)
  // Only Claude reads that variable: another tool's start keeps the terminal's.
  assert.deepEqual(levels.slice(2), levels.slice(2).map(() => 'low'))
  assert.equal(warnings.length, 1)
})
