// Preloaded into every test file's process by the package "test" script (`node --test --import`).
// A gate, loop unit or coordinator runs the suite with its own run scope in the environment
// (GUSTA_TIER, GUSTA_DIFF_BASE, GUSTA_TASK, GUSTA_VIBE_UNIT, ...); the code and CLI fixtures under
// test would take it as theirs. Each test file starts without it and sets what its children need.
// Only the developer's suite-wide switches stay. A Claude session may also carry the prompt-cache
// lifetime the CLI gave it.
import path from 'node:path'

const keep = new Set(['GUSTA_NATIVE', 'GUSTA_NO_UPDATE_CHECK', 'GUSTA_NO_AWAKE'])
for (const key of Object.keys(process.env)) {
  if (/^GUSTA_/i.test(key) && !keep.has(key.toUpperCase())) delete process.env[key]
}
delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL
// The suite also runs on a hyper server, as its project user: that server's accounts are not its fixtures.
process.env.GUSTA_SHARED_SIGN_INS = path.join(import.meta.dirname, 'no-shared-sign-ins')
