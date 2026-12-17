import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixture, execute } from './helpers/vibe-fixture.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'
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
  for (const name of ['codex', 'claude', 'agy', 'copilot', 'gemini', 'opencode', 'pi']) {
    await writeFile(path.join(bin, name), `#!/usr/bin/env node
if (process.argv.includes('--list-models')) {
  console.log('provider model context max-out')
  console.log('vendor owner/model 32K 8K')
  process.exit()
}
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
  assert.equal((await readdir(path.join(root, '.agents/gusta'))).length, 21)
  assert.match(await read('.agents/skills/gusta/SKILL.md'), /\.agents\/gusta\/gusta-<name>\/SKILL.md/)
  assert.match(await read('.agents/skills/gusta-yammy/SKILL.md'), /\.agents\/gusta\/gusta-self-improve\/SKILL.md/)
  assert.match(await read('.agents/skills/gusta/agents/openai.yaml'), /Gusta/)
  assert.doesNotMatch(await read('.agents/skills/gusta/SKILL.md'), /^argument-hint:/m)
  assert.doesNotMatch(await read('.agents/gusta/gusta-start/SKILL.md'), /^user-invocable:/m)
  await assert.rejects(read('spec/SETTINGS.md'), { code: 'ENOENT' })
  const prompt = await agentPrompt({ role: 'unit', workspace: root, tag: 'planning' }, 'codex')
  assert.match(prompt, /\.agents\/gusta\/gusta-start\/references/)
  for (const host of ['google', 'cursor', 'copilot', 'gemini', 'opencode', 'shared']) await run(['check', '--agent', host])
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
  await assert.rejects(run(['preference', '--set', 'agents=agy']))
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

test('Pi opens the shared skill with a provider and model as separate literal arguments', async t => {
  const { root, run, log } = await setup(t)
  await run(['install', '--agent', 'pi'])
  await vibeSettings({ root, set: ['orchestrator=pi'] })
  await run(['run', '--model', 'vendor/owner/model', '--', 'one && two'])
  assert.deepEqual(JSON.parse(await readFile(log, 'utf8')), {
    provider: 'pi', args: ['--provider', 'vendor', '--model', 'owner/model', '/skill:gusta one && two'], cwd: root, owner: 'pi',
  })
})
