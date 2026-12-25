import { existsSync } from 'node:fs'
import { nativeExecutable } from '../src/native.mjs'
import { checkEngines, releaseEngines } from './native-pack.mjs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { discoverSkills } from '../src/skill-set.mjs'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  cwd: projectRoot,
  encoding: 'utf8',
})

if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout)
  process.exit(result.status ?? 1)
}

const report = JSON.parse(result.stdout)
const packedFiles = new Set(report[0].files.map((file) => file.path))
const requiredCoreFiles = [
  'hyper/dist/index.html',
  'hyper/dist/build.json',
  'bin/gusta.mjs',
  'bin/gusta-maintain.mjs',
  'src/project-registry.mjs',
  'src/project-updates.mjs',
  'src/project-git.mjs',
  'src/project-cli.mjs',
  'src/new-project.mjs',
  'src/onboarding.mjs',
  'src/document-index.mjs',
  'src/frontmatter.mjs',
  'src/taste.mjs',
  'src/taste-doc.mjs',
  'src/taste-cli.mjs',
  'bin/gusta-agent-adapter.mjs',
  'bin/gusta-vibe-loop.mjs',
  'bin/gusta-vibe-watch.mjs',
  'bin/gusta-work-run.mjs',
  'bin/gusta-ab-hub.mjs',
  'bin/gusta-sketch-serve.mjs',
  'bin/gusta-choices.mjs',
  'src/choices.mjs',
  'src/choice-cli.mjs',
  'src/choice-finish.mjs',
  'src/choice-catalog.mjs',
  'src/choice-server.mjs',
  'src/choice-gallery/index.html',
  'src/choice-gallery/gallery.css',
  'src/choice-gallery/gallery.js',
  'src/conversations.mjs',
  'src/cli-update.mjs',
  'src/ui-language.mjs',
  'src/tui-choices.mjs',
  'src/tui-conversations.mjs',
  'src/tui-update.mjs',
  'src/native.mjs',
  'src/cli-json.mjs',
  'src/work-cli.mjs',
  'src/work-status.mjs',
  'src/read-in-order.mjs',
  'src/document-headers.mjs',
  'src/start-preview.mjs',
  'src/vibe-format.mjs',
  'src/providers.mjs',
  'src/orchestrator.mjs',
  'src/config-cli.mjs',
  'src/tui.mjs',
  'src/tui-model.mjs',
  'src/tui-projects.mjs',
  'src/tui-view.mjs',
  'src/tui-chat.mjs',
  'src/tui-coordinator.mjs',
  'src/chat-actions.mjs',
  'src/chat.mjs',
  'src/embedded-chat.mjs',
  'src/chat-frames.mjs',
  'src/editor-chat.mjs',
  'src/chat-stdio.mjs',
  'src/agy.mjs',
  'src/work-scout.mjs',
  'src/vibe-loop.mjs',
  'src/loop-control.mjs',
  'src/loop-metadata.mjs',
  'src/agent-adapter.mjs',
  'src/provider-limits.mjs',
  'src/work-providers.mjs',
  'src/work-progress.mjs',
  'src/vibe.mjs',
  'src/vibe-coord.mjs',
  'src/vibe-session.mjs',
  'src/vibe-inbox.mjs',
  'src/coord-branch.mjs',
  'src/coord-doc.mjs',
  'src/state-doc.mjs',
  'src/index.mjs',
  'package.json',
  'README.md',
  'LICENSE',
]
if (process.argv.includes('--release')) {
  checkEngines(report[0].files, releaseEngines, { release: true })
} else if (existsSync(nativeExecutable)) {
  const local = path.relative(projectRoot, nativeExecutable).split(path.sep).join('/')
  checkEngines(report[0].files, [local])
}
const missing = requiredCoreFiles.filter((file) => !packedFiles.has(file))

const skills = await discoverSkills({ allowEmpty: true })
for (const skill of skills) {
  for (const file of skill.files) {
    const relativePath = path
      .relative(projectRoot, file.absolutePath)
      .split(path.sep)
      .join('/')
    if (!packedFiles.has(relativePath)) missing.push(relativePath)
  }
}

if (missing.length > 0) {
  process.stderr.write(`npm 패키지에 빠진 파일:\n${missing.map((file) => `  - ${file}`).join('\n')}\n`)
  process.exit(1)
}

const forbidden = [...packedFiles].filter((file) => file.startsWith('hyper/src/') || file.startsWith('hyper/node_modules/'))
if (forbidden.length > 0) {
  process.stderr.write(`npm 패키지에 포함되면 안 되는 파일:\n${forbidden.map((file) => `  - ${file}`).join('\n')}\n`)
  process.exit(1)
}

const totalBytes = report[0].unpackedSize
process.stdout.write(
  `npm 패키지 검증 완료: ${packedFiles.size}개 파일, ${totalBytes.toLocaleString()} bytes\n`,
)
