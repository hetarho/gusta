// `gusta hyper preview`: serves a branch from a worktree of its own and opens its address.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, open, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { serverFile } from './hyper-contract.mjs'
import { announce, announceFailure, mainRoot, previewsOf, withdraw } from './hyper-preview-sources.mjs'
import { atomicJSON, controlTransaction, processAlive, readJSON } from './loop-control.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { probeView } from './vibe-ab.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'

const READY_MS = 120_000
const STOP_MS = 2000
const OPTIONS = {
  branch: { type: 'string' },
  command: { type: 'string' },
  'ready-timeout-ms': { type: 'string' },
  target: { type: 'string' },
  json: { type: 'boolean' },
}

const fail = (message, details) => { throw new SkillPackageError(message, details) }
const fileName = branch => `${branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${createHash('sha256').update(branch).digest('hex').slice(0, 8)}`

// The branch here, or the copy of it a remote has.
async function tipOf(root, branch) {
  if (await git(root, ['check-ref-format', '--branch', branch]).then(() => false, () => true)) return null
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`, `refs/remotes/*/${branch}`])).split('\n')
  const ref = refs.find(name => name === `refs/heads/${branch}`) ?? refs.find(name => name.startsWith('refs/remotes/'))
  return ref ? (await git(root, ['rev-parse', `${ref}^{commit}`])).trim() : null
}

// Detached, so the branch can stay checked out where it is. Returns the worktree it serves from.
async function checkOut(root, base, tip, previous) {
  const { markTree, reusableTree } = await import('./hyper-previews.mjs')
  const there = tree => access(tree).then(() => true, () => false)
  // The open preview's own worktree. Forced: installers and dev servers rewrite tracked files there, and nobody else works in it.
  if (previous?.path && path.dirname(previous.path) === path.dirname(base) && await there(path.join(previous.path, '.git'))) {
    await git(previous.path, ['checkout', '--quiet', '--force', '--detach', tip])
    return previous.path
  }
  await git(root, ['worktree', 'prune'])
  // A worktree a closed preview left is kept for the files it holds, or is someone else's: the next free name beside it serves.
  for (let slot = 1; ; slot++) {
    const tree = slot === 1 ? base : `${base}.${slot}`
    if (await there(tree)) {
      if (!(await reusableTree(tree))) continue
      await git(tree, ['checkout', '--quiet', '--detach', tip])
      return tree
    }
    await mkdir(path.dirname(tree), { recursive: true })
    await git(root, ['worktree', 'add', '--quiet', '--detach', tree, tip])
    // Without its record, only a marked worktree is removed as a preview's.
    await markTree(tree)
    return tree
  }
}

export async function freePort(env) {
  const server = await readJSON(serverFile(env))
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
        const { port } = probe.address()
        probe.close(() => resolve(port))
      })
    })
    // The orchestrator may hold these on another address, which leaves them free here.
    if (![server?.control?.port, server?.preview?.port].includes(port)) return port
  }
}

// The command runs in a shell that leads its own process group.
async function stopGroup(pid) {
  const signal = name => { try { process.kill(-pid, name); return true } catch { return false } }
  if (!signal('SIGTERM')) return
  for (const until = Date.now() + STOP_MS; Date.now() < until && signal(0);) await sleep(50)
  signal('SIGKILL')
}

async function launch(command, { cwd, port, log, env }) {
  const file = await open(log, 'w', 0o600)
  try {
    const child = spawn(command, { cwd, shell: true, detached: true, env: { ...env, PORT: String(port) }, stdio: ['ignore', file.fd, file.fd] })
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject))
    child.unref()
    return child.pid
  } finally { await file.close() }
}

async function start({ values, root, workspace, env, t, removeTree }) {
  const { branch, command } = values
  if (!branch) fail(t('--branch is required.', '--branch가 필요합니다.'))
  if (!command?.trim()) fail(t(
    '--command is required: the project\'s coordinator supplies the command that serves the screen. It runs in a new worktree with tracked files only and supplies its environment values and API; the address is public HTTPS, so it calls an API on its own origin or over HTTPS, never localhost; /api/ and /local/ paths are not answered; it binds to 127.0.0.1 on $PORT only. A project without one has no branch preview.',
    '--command가 필요합니다. 화면을 서빙하는 명령은 프로젝트의 조정자가 정합니다. 명령은 추적 파일만 있는 새 worktree에서 돌며 환경 값과 API를 스스로 마련합니다. 주소는 공개 HTTPS이므로 API는 같은 origin이나 HTTPS로 부르고 localhost는 쓰지 않습니다. /api/·/local/ 경로는 응답하지 않습니다. 127.0.0.1의 $PORT에만 바인드합니다. 그런 명령이 없는 프로젝트에는 브랜치 미리보기가 없습니다.'))
  const readyMs = Number(values['ready-timeout-ms'] ?? READY_MS)
  if (!Number.isSafeInteger(readyMs) || readyMs < 1) fail(t('--ready-timeout-ms is a positive integer.', '--ready-timeout-ms는 양의 정수입니다.'))
  await previewsOf(root, { env }) // Refuses here when no orchestrator runs, before anything starts.

  const records = path.join(runtimeRoot(workspace), 'previews')
  const name = fileName(branch), record = path.join(records, `${name}.json`), log = path.join(records, `${name}.log`)
  // Vite and others refuse files under .git, so the worktree is not in the runtime folder.
  const base = path.join(worktreeHome(workspace), `preview-${name}`)

  return controlTransaction(`${record}.lock`, async () => {
    let pid, tree, replaced = false
    try {
      const tip = await tipOf(root, branch)
      if (!tip) fail(t(`There is no branch ${branch}.`, `브랜치 ${branch}가 없습니다.`))
      const previous = await readJSON(record)
      // When nothing listens on its port, the recorded pid may belong to someone else by now.
      if (previous && (await probeView(`http://127.0.0.1:${previous.port}/`, 1000)).error !== 'ECONNREFUSED') await stopGroup(previous.pid)
      replaced = true
      tree = await checkOut(root, base, tip, previous)
      await rm(log, { force: true })
      const port = await freePort(env)
      pid = await launch(command, { cwd: tree, port, log, env })
      await atomicJSON(record, { branch, path: tree, port, pid, log, startedAt: new Date().toISOString() })

      let answer
      for (const until = Date.now() + readyMs; !answer?.ok;) {
        if (!processAlive(pid)) fail(t('The server command ended before the screen answered.', '화면이 응답하기 전에 서버 명령이 끝났습니다.'))
        const left = until - Date.now()
        if (left <= 0) fail(t(
          `The screen did not answer on 127.0.0.1:$PORT within ${readyMs} ms${answer?.status ? ` (last status ${answer.status})` : ''}.`,
          `화면이 ${readyMs}ms 안에 127.0.0.1:$PORT에서 응답하지 않았습니다${answer?.status ? `(마지막 상태 ${answer.status})` : ''}.`))
        answer = await probeView(`http://127.0.0.1:${port}/`, left)
        if (!answer.ok) await sleep(Math.min(200, left))
      }
      const preview = await announce({ root, kind: 'branch', name: branch, port, stop: { pid } }, { env })
      if (!preview) fail(t('The hyper orchestrator stopped meanwhile.', '그 사이 hyper orchestrator가 멈췄습니다.'))
      return preview
    } catch (error) {
      if (pid) await stopGroup(pid)
      // The notice carries the reason alone: a server log can hold secrets.
      const tail = pid ? (await readFile(log, 'utf8').catch(() => '')).trimEnd().split('\n').slice(-8) : []
      if (replaced) {
        // Nothing is left to look at: the worktree goes with its record and log. This start holds their lock.
        await (removeTree ?? (await import('./hyper-previews.mjs')).dropTree)(root, { file: record, tree })
          .then(left => { if (left?.kept) tail.push(t(`The worktree stays at ${tree}: ${left.kept}.`, `worktree를 ${tree}에 남겼습니다: ${left.kept}.`)) })
          .catch(failure => tail.push(t(`The worktree was not removed (${failure.code ?? failure.message}).`, `worktree를 지우지 못했습니다(${failure.code ?? failure.message}).`)))
        await withdraw({ root, kind: 'branch', name: branch }, { env })
      }
      const told = await announceFailure({ root, name: branch, reason: error.message }, { env }).then(() => true, () => false)
      fail(t(`The preview of ${branch} did not start: ${error.message}`, `${branch} 미리보기를 시작하지 못했습니다: ${error.message}`),
        [...tail, ...(told ? [] : [t('The room was not told.', '방에 알리지 못했습니다.')])])
    }
  })
}

async function stop({ positionals: [wanted], root, env, t }) {
  if (!wanted) fail(t('Name a preview: gusta hyper preview stop <id|branch>', '미리보기를 지정하세요: gusta hyper preview stop <id|branch>'))
  const previews = await previewsOf(root, { env })
  const found = previews.find(({ id }) => id === wanted) ?? previews.find(({ kind, name }) => kind === 'branch' && name === wanted)
  if (!found) fail(t(`This project has no open preview ${wanted}.`, `이 프로젝트에 열린 미리보기 ${wanted}가 없습니다.`))
  if (!(await withdraw({ root, id: found.id }, { env }))) fail(t(`The hyper orchestrator did not close ${wanted}.`, `hyper orchestrator가 ${wanted}를 닫지 못했습니다.`))
  return found
}

const COMMANDS = {
  start: { run: start, text: ({ url }) => url },
  stop: { run: stop, text: ({ name }, t) => t(`Closed: ${name}`, `닫음: ${name}`) },
  list: {
    run: ({ root, env }) => previewsOf(root, { env }),
    text: (previews, t) => previews.map(({ id, kind, name, url }) => `${id}  ${kind}  ${name}  ${url}`).join('\n') || t('No open previews.', '열린 미리보기가 없습니다.'),
  },
}

// `removeTree` stands in for the removal of a failed start's worktree.
export async function previewCLI(_command, [step, ...args], { env = process.env, stdout = process.stdout, removeTree } = {}) {
  const t = translator(await readUiLanguage())
  if (!Object.hasOwn(COMMANDS, step ?? '')) fail(t('Use: gusta hyper preview <start|stop|list>', '사용법: gusta hyper preview <start|stop|list>'))
  let parsed
  try { parsed = parseArgs({ args, options: OPTIONS, allowPositionals: step === 'stop' }) }
  catch (error) { fail(error.message) }
  const { values, positionals } = parsed
  const workspace = await inspectWorkspace({ targetRoot: values.target })
  if (!workspace.git?.head) fail(t('Run this in a project folder with a commit.', '커밋이 있는 프로젝트 폴더에서 실행하세요.'))
  const result = await COMMANDS[step].run({ values, positionals, workspace, root: mainRoot(workspace), env, t, removeTree })
  stdout.write(`${values.json ? JSON.stringify(result) : COMMANDS[step].text(result, t)}\n`)
}
