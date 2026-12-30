import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const stage = await mkdtemp(path.join(tmpdir(), 'gusta-vsix-'))
try {
  // Only editor-side parsers ship in the extension. The CLI is installed globally.
  for (const file of ['package.json', 'README.md', 'extension.cjs', 'remote.cjs', 'gusta.svg', 'gusta.png']) {
    await cp(path.join(root, 'vscode', file), path.join(stage, file))
  }
  await cp(path.join(root, 'vscode/chat'), path.join(stage, 'chat'), { recursive: true })
  await cp(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'))
  const readers = ['agent-policy', 'chat-frames', 'document-headers', 'errors', 'install-lock', 'native', 'providers', 'read-in-order', 'settings',
    'spec-format', 'task-board', 'task-graph', 'work-policy', 'work-ranking', 'workspace']
  for (const name of readers) {
    await cp(path.join(root, 'src', name + '.mjs'), path.join(stage, 'cli/src', name + '.mjs'))
  }
  await mkdir(path.join(root, 'dist'), { recursive: true })
  execFileSync(process.execPath, [process.env.npm_execpath, 'exec', '--yes', '--package=@vscode/vsce@4.1.1',
    '--', 'vsce', 'package', '--no-dependencies', '--out', path.join(root, 'dist/gusta.vsix')], { cwd: stage, stdio: 'inherit' })
} finally {
  await rm(stage, { recursive: true, force: true })
}
