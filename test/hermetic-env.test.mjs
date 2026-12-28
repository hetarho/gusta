import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

// Runs `body` as a test file through the package's test script. What it gives `report` comes back.
async function runProbe(temporary, body, changes) {
  const probe = path.join(temporary, 'probe.test.mjs'), seen = path.join(temporary, 'seen.json')
  await writeFile(probe, `import { writeFileSync } from 'node:fs'\nconst report = value => writeFileSync(${JSON.stringify(seen)}, JSON.stringify(value))\n${body}\n`)
  const [command, ...args] = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).scripts.test.split(' ')
  assert.equal(command, 'node')
  const env = { ...process.env, ...changes }
  delete env.NODE_TEST_CONTEXT // else the nested runner takes itself for a test file and runs nothing
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key]
  await promisify(execFile)(process.execPath, [...args, probe], { cwd: root, env })
  return JSON.parse(await readFile(seen, 'utf8'))
}

async function folder(t) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-hermetic-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  return temporary
}

// A person's home with settings of their own, and a probe that reads and writes where the code under test would.
async function ownerHome(temporary) {
  const home = path.join(temporary, 'home'), settings = path.join(home, '.config/gusta/SETTINGS.md')
  await mkdir(path.dirname(settings), { recursive: true })
  await writeFile(settings, '# SETTINGS\n\n- lang: ko\n')
  return home
}
const readsAndWrites = `
import { mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { globalSettingsFile, readGlobalSettings } from ${JSON.stringify(new URL('../src/settings.mjs', import.meta.url).href)}
const { XDG_CONFIG_HOME: config, XDG_STATE_HOME: state } = process.env
const before = [config, state].map(at => readdirSync(at)), settings = await readGlobalSettings()
for (const at of [config, state]) { mkdirSync(path.join(at, 'gusta'), { recursive: true }); writeFileSync(path.join(at, 'gusta/written'), '') }
process.env.XDG_CONFIG_HOME = process.env.OWN_CONFIG
report({ config, state, before, settings, own: globalSettingsFile() })`

test('the test script starts each test file without the run scope of the gate that called it', async (t) => {
  const inside = await runProbe(await folder(t), 'report(process.env)',
    { GUSTA_TIER: 'batch', GUSTA_DIFF_BASE: 'f'.repeat(40), GUSTA_TASKS: 'T001', GUSTA_VIBE_UNIT: '1', GUSTA_NATIVE: '0', CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', PROBE_KEPT: 'yes' })
  for (const key of ['GUSTA_TIER', 'GUSTA_DIFF_BASE', 'GUSTA_TASKS', 'GUSTA_VIBE_UNIT', 'CLAUDE_CODE_PROMPT_CACHE_TTL']) assert.equal(inside[key], undefined, key)
  assert.equal(inside.GUSTA_NATIVE, '0')
  assert.equal(inside.PROBE_KEPT, 'yes')
})

test("a test file reads and writes nothing of the machine's owner, and its own empty folders go with it", async (t) => {
  const temporary = await folder(t), home = await ownerHome(temporary), own = path.join(temporary, 'own')
  const seen = await runProbe(temporary, readsAndWrites, { HOME: home, XDG_CONFIG_HOME: undefined, XDG_STATE_HOME: undefined, OWN_CONFIG: own })
  assert.deepEqual([seen.before, seen.settings], [[[], []], null])
  assert.deepEqual(await readdir(home, { recursive: true }).then(names => names.sort()), ['.config', '.config/gusta', '.config/gusta/SETTINGS.md'])
  for (const at of [seen.config, seen.state]) await assert.rejects(access(at), { code: 'ENOENT' }, at)
  await assert.rejects(access(path.dirname(seen.config)), { code: 'ENOENT' })
  assert.equal(seen.own, path.join(own, 'gusta/SETTINGS.md'), 'a test that names a folder of its own keeps it')
})

test('a folder that the caller of the run named stays in force, and only the other one is given', async (t) => {
  const temporary = await folder(t), home = await ownerHome(temporary), config = path.join(temporary, 'config')
  await mkdir(path.join(config, 'gusta'), { recursive: true })
  await writeFile(path.join(config, 'gusta/SETTINGS.md'), 'of the caller')
  const seen = await runProbe(temporary, readsAndWrites, { HOME: home, XDG_CONFIG_HOME: config, XDG_STATE_HOME: undefined, OWN_CONFIG: temporary })
  assert.deepEqual([seen.config, seen.settings, seen.before], [config, 'of the caller', [['gusta'], []]])
  assert.deepEqual((await readdir(path.join(config, 'gusta'))).sort(), ['SETTINGS.md', 'written'])
  await assert.rejects(access(seen.state), { code: 'ENOENT' })
})
