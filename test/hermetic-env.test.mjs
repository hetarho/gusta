import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

test('the test script starts each test file without the run scope of the gate that called it', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-hermetic-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const probe = path.join(temporary, 'probe.test.mjs'), seen = path.join(temporary, 'env.json')
  await writeFile(probe, `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env))\n`)
  const [command, ...args] = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).scripts.test.split(' ')
  assert.equal(command, 'node')
  const env = { ...process.env, GUSTA_TIER: 'batch', GUSTA_DIFF_BASE: 'f'.repeat(40), GUSTA_TASKS: 'T001', GUSTA_VIBE_UNIT: '1', GUSTA_NATIVE: '0', CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', PROBE_KEPT: 'yes' }
  delete env.NODE_TEST_CONTEXT // else the nested runner takes itself for a test file and runs nothing
  await promisify(execFile)(process.execPath, [...args, probe], { cwd: root, env })
  const inside = JSON.parse(await readFile(seen, 'utf8'))
  for (const key of ['GUSTA_TIER', 'GUSTA_DIFF_BASE', 'GUSTA_TASKS', 'GUSTA_VIBE_UNIT', 'CLAUDE_CODE_PROMPT_CACHE_TTL']) assert.equal(inside[key], undefined, key)
  assert.equal(inside.GUSTA_NATIVE, '0')
  assert.equal(inside.PROBE_KEPT, 'yes')
})
