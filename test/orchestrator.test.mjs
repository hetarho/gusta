import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixture, execute } from './helpers/vibe-fixture.mjs'
import { installSkills } from '../src/installer.mjs'
import { vibeSettings } from '../src/settings.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
async function setup(t) {
  const { root, temporary } = await fixture(t, 0)
  const bin = path.join(temporary, 'tools')
  await mkdir(bin)
  const log = path.join(temporary, 'calls')
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete env[key]
  for (const name of ['codex', 'claude']) {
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
  })
}
