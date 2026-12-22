import { cp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execute } from './vibe-fixture.mjs'

export const KIT = fileURLToPath(new URL('../fixtures/sample-kit', import.meta.url))
// Long and distinctive: a test greps for it in the repository, in results and in CLI output.
export const SECRET = 'fixture-secret-0123456789-abcdef'
export const ANSWERS = { label: 'weekly digest' }

// A private copy of the fixture kit: edit(manifest) changes toolkit.json, files adds or replaces package files.
export async function kitCopy(temporary, name, edit = () => {}, files = {}) {
  const root = path.join(temporary, name)
  await cp(KIT, root, { recursive: true })
  const manifest = JSON.parse(await readFile(path.join(root, 'toolkit.json'), 'utf8'))
  await writeFile(path.join(root, 'toolkit.json'), JSON.stringify(edit(manifest) ?? manifest, null, 2))
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), text)
  }
  return root
}

export const template = (title, { goal = 'Do the work.', acceptance = '- [ ] It works. Method: deterministic check at the task stage.', notes = '- -' } = {}) =>
  `# ${title}\n\n## goal\n${goal}\n\n## acceptance\n${acceptance}\n\n## impl notes\n${notes}\n\n## result\n`

// What the toolkit commands take from outside, without this device's config home, catalog or package version.
export const injected = (temporary, extra = {}) => ({ env: { ...process.env, GUSTA_SECRETS_HOME: path.join(temporary, 'config-home'), SAMPLE_KIT_API_KEY: '', SAMPLE_KIT_EXTRA: '' }, packageVersion: async () => '0.18.1', catalog: async () => CATALOG, ...extra })

// Two tools; codex is cheaper, claude scores higher. One unknown model and one tool that is not logged in must never be picked.
export const CATALOG = {
  tools: [{ tool: 'claude', installed: true, loggedIn: true, status: 'ok' }, { tool: 'codex', installed: true, loggedIn: true, status: 'ok' }],
  options: [
    { tool: 'codex', model: 'small', effort: 'low', score: 20, cost: 1, allowed: true },
    { tool: 'claude', model: 'mid', effort: 'medium', score: 60, cost: 4, allowed: true },
    { tool: 'codex', model: 'large', effort: 'high', score: 80, cost: 9, allowed: true },
    { tool: 'claude', model: 'top', effort: 'high', score: 95, cost: 20, allowed: true },
    { tool: 'claude', model: 'unlisted', effort: 'max', score: 99, cost: 30, allowed: true, known: false },
  ],
}

// Every tracked or untracked file of a checkout that contains the text (the secret must be in none).
export async function grepRepo(root, text) {
  const hits = []
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath ?? entry.path, entry.name)
    // Git's background maintenance removes its lock files between the listing and the read.
    const content = await readFile(file, 'latin1').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
    if (content.includes(text)) hits.push(path.relative(root, file))
  }
  return hits
}

export const cli = (args, options = {}) => execute(process.execPath, [fileURLToPath(new URL('../../bin/gusta.mjs', import.meta.url)), 'toolkit', ...args], { encoding: 'utf8', ...options })
  .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (error) => ({ code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }))
