import { writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { git, archiveTask } from './vibe-fixture.mjs'

export const passed = async () => ({ ok: true, checks: [] })
export const opts = (root, extra = {}) => ({ targetRoot: root, tag: 'rev01', provider: 'claude', maxUnits: 6, ...extra })
export async function completeTask(root, id, file = 'app.js') {
  await archiveTask(root, id)
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), `// ${id}\n`)
  await git(root, 'add', 'spec', file)
  await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
export const review = (verdict, findings = []) => ({ exitCode: 0, result: { verdict, summary: `${verdict} by the test reviewer`, findings } })
export const quiet = { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }) }
