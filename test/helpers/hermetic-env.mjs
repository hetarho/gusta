// Preloaded into every test file's process by the package "test" script (`node --test --import`).
// A gate, loop unit or coordinator runs the suite with its own run scope in the environment
// (GUSTA_TIER, GUSTA_DIFF_BASE, GUSTA_TASK, GUSTA_VIBE_UNIT, ...); the code and CLI fixtures under
// test would take it as theirs. Each test file starts without it and sets what its children need.
// Only the developer's suite-wide switches stay. A Claude session may also carry the prompt-cache
// lifetime and the effort the CLI gave it.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const keep = new Set(['GUSTA_NATIVE', 'GUSTA_NO_UPDATE_CHECK', 'GUSTA_NO_AWAKE'])
for (const key of Object.keys(process.env)) {
  if (/^GUSTA_/i.test(key) && !keep.has(key.toUpperCase())) delete process.env[key]
}
delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL
delete process.env.CLAUDE_CODE_EFFORT_LEVEL
// The suite also runs on a host, as its project user: the accounts of that host's server are not its fixtures.
process.env.GUSTA_SHARED_SIGN_INS = path.join(import.meta.dirname, 'no-shared-sign-ins')
// Nor are the settings, language, taste and conversations of the machine's owner, which are read from their home where
// these are unset. Such a test file gets empty folders of its own. Folders that the caller of the run named stay.
const unnamed = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'].filter(key => !process.env[key])
if (unnamed.length) {
  const own = mkdtempSync(path.join(os.tmpdir(), 'gusta-suite-'))
  for (const key of unnamed) {
    process.env[key] = path.join(own, key)
    mkdirSync(process.env[key])
  }
  process.on('exit', () => {
    // A child that still writes there must not fail tests that passed.
    try { rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch {}
  })
}
