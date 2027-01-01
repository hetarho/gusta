// `gusta web preview`: a branch served at an address of its own. The core serves it (src/branch-serve.mjs), and this adds what
// only a host has: the registry of the running server, the address, and the record by which the server removes what is left.
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { BRANCH_SERVE, freePort as portBeside, nameOf, serveSteps } from './branch-serve.mjs'
import { SkillPackageError } from './errors.mjs'
import { serverFile } from './web-contract.mjs'
import { announce, announceFailure, mainRoot, previewList, previewsOf, stopLanded, withdraw } from './publish-preview-sources.mjs'
import { atomicJSON, controlTransaction, processAlive, readJSON } from './loop-control.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { probeView } from './vibe-ab.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'

const OPTIONS = {
  branch: { type: 'string' },
  command: { type: 'string' },
  'keep-previous': { type: 'boolean' },
  'ready-timeout-ms': { type: 'string' },
  target: { type: 'string' },
  json: { type: 'boolean' },
}

const fail = (message, details) => { throw new SkillPackageError(message, details) }

// A free port that is none of the server's: it may hold these on another address, which leaves them free here.
export async function freePort(env) {
  const server = await readJSON(serverFile(env))
  return portBeside([server?.control?.port, server?.preview?.port])
}

async function start({ values, root, workspace, env, t, removeTree, steps: { tipOf, checkOut, launch, answered, stopGroup } }) {
  const { branch, command } = values
  if (!branch) fail(t('--branch is required.', '--branch가 필요합니다.'))
  if (!command?.trim()) fail(t(
    '--command is required: the project\'s coordinator supplies the command that serves the screen. It runs in a new worktree with tracked files only and supplies its environment values and API; the address is public HTTPS, so it calls an API on its own origin or over HTTPS, never localhost; /api/ and /local/ paths are not answered; it binds to 127.0.0.1 on $PORT only. A project without one has no branch preview.',
    '--command가 필요합니다. 화면을 서빙하는 명령은 프로젝트의 조정자가 정합니다. 명령은 추적 파일만 있는 새 worktree에서 돌며 환경 값과 API를 스스로 마련합니다. 주소는 공개 HTTPS이므로 API는 같은 origin이나 HTTPS로 부르고 localhost는 쓰지 않습니다. /api/·/local/ 경로는 응답하지 않습니다. 127.0.0.1의 $PORT에만 바인드합니다. 그런 명령이 없는 프로젝트에는 브랜치 미리보기가 없습니다.'))
  const readyMs = Number(values['ready-timeout-ms'] ?? BRANCH_SERVE.readyMs)
  if (!Number.isSafeInteger(readyMs) || readyMs < 1) fail(t('--ready-timeout-ms is a positive integer.', '--ready-timeout-ms는 양의 정수입니다.'))
  await previewsOf(root, { env }) // Refuses here when the always-on server does not run, before anything starts.

  const { dropTree, PREVIEW_TREES } = await import('./publish-previews.mjs')
  const records = path.join(runtimeRoot(workspace), 'previews')
  const name = nameOf(branch), record = path.join(records, `${name}.json`), log = path.join(records, `${name}.log`)

  return controlTransaction(`${record}.lock`, async () => {
    let pid, tree, replaced = false
    try {
      const tip = await tipOf(root, branch)
      if (!tip) fail(t(`There is no branch ${branch}.`, `브랜치 ${branch}가 없습니다.`))
      const previous = await readJSON(record)
      // When nothing listens on its port, the recorded pid may belong to someone else by now.
      if (previous && (await probeView(`http://127.0.0.1:${previous.port}/`, 1000)).error !== 'ECONNREFUSED') await stopGroup(previous.pid)
      replaced = true
      // Forced in the open preview's own worktree: installers and dev servers rewrite tracked files there, and nobody else works
      // in it. One that a closed preview left is kept for the files it holds.
      tree = (await checkOut({ root, home: worktreeHome(workspace), ...PREVIEW_TREES }, branch, tip, { last: previous?.path, force: true })).tree
      await rm(log, { force: true })
      const port = await freePort(env)
      pid = await launch(command, { cwd: tree, port, log, env })
      await atomicJSON(record, { branch, path: tree, port, pid, log, startedAt: new Date().toISOString() })

      // The server knows a session's preview by the process that leads its group, and stops no other (`startedBy` in
      // src/publish-previews.mjs). So a command that goes to the background has ended here.
      const missed = await answered({ pid, port }, readyMs, { alive: processAlive })
      if (missed) fail(missed.ended
        ? t('The server command ended before the screen answered.', '화면이 응답하기 전에 서버 명령이 끝났습니다.')
        : t(`The screen did not answer on 127.0.0.1:$PORT within ${readyMs} ms${missed.status ? ` (last status ${missed.status})` : ''}.`,
          `화면이 ${readyMs}ms 안에 127.0.0.1:$PORT에서 응답하지 않았습니다${missed.status ? `(마지막 상태 ${missed.status})` : ''}.`))
      const preview = await announce({ root, kind: 'branch', name: branch, port, stop: { pid }, keepPrevious: values['keep-previous'] }, { env })
      if (!preview) fail(t('The always-on server stopped meanwhile.', '그 사이 상시 서버가 멈췄습니다.'))
      return preview
    } catch (error) {
      if (pid) await stopGroup(pid)
      // The notice carries the reason alone: a server log can hold secrets.
      const tail = pid ? (await readFile(log, 'utf8').catch(() => '')).trimEnd().split('\n').slice(-8) : []
      if (replaced) {
        // Nothing is left to look at: the worktree goes with its record and log. This start holds their lock.
        await (removeTree ?? dropTree)(root, { file: record, tree })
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

async function stop({ values, positionals: [wanted], root, env, t }) {
  if (values.landed) return stopLanded(root, [wanted, values.branch], t, { env })
  if (!wanted) fail(t('Name a preview: gusta web preview stop <id|branch|--landed>', '미리보기를 지정하세요: gusta web preview stop <id|branch|--landed>'))
  const previews = await previewsOf(root, { env })
  const found = previews.find(({ id }) => id === wanted) ?? previews.find(({ kind, name }) => kind === 'branch' && name === wanted)
  if (!found) fail(t(`This project has no open preview ${wanted}.`, `이 프로젝트에 열린 미리보기 ${wanted}가 없습니다.`))
  if (!(await withdraw({ root, id: found.id }, { env }))) fail(t(`The server did not close ${wanted}.`, `서버가 ${wanted}를 닫지 못했습니다.`))
  return found
}

// `json`: what --json prints, where it is not the result itself.
const COMMANDS = {
  start: { run: start, text: ({ url }) => url },
  stop: { run: stop, json: ({ text, ...result }) => result, text: ({ text, name }, t) => text ?? t(`Closed: ${name}`, `닫음: ${name}`) },
  list: {
    run: async ({ root, env, t, now }) => previewList(await previewsOf(root, { env }), t, now),
    json: ({ previews }) => previews,
    text: ({ text }) => text,
  },
}

// `check` is the answer of `previewRoute` (src/web-cli.mjs) on who may start one. `removeTree` stands in for the removal of a
// failed start's worktree, and `now` for the time the list counts from.
export async function previewCLI(_command, [step, ...args], { env = process.env, stdout = process.stdout, removeTree, check, now } = {}) {
  const t = translator(await readUiLanguage())
  if (!Object.hasOwn(COMMANDS, step ?? '')) fail(t('Use: gusta web preview <start|stop|list>', '사용법: gusta web preview <start|stop|list>'))
  let parsed
  try { parsed = parseArgs({ args, options: { ...OPTIONS, ...(step === 'stop' && { landed: { type: 'boolean' } }) }, allowPositionals: step === 'stop' }) }
  catch (error) { fail(error.message) }
  const { values, positionals } = parsed
  // A start alone serves, and it needs the answer before Git runs in the project. The others only ask the registry.
  const steps = step === 'start' ? serveSteps(check) : undefined
  const workspace = await inspectWorkspace({ targetRoot: values.target })
  if (!workspace.git?.head) fail(t('Run this in a project folder with a commit.', '커밋이 있는 프로젝트 폴더에서 실행하세요.'))
  const { run, text, json = result => result } = COMMANDS[step]
  const result = await run({ values, positionals, workspace, root: mainRoot(workspace), env, t, removeTree, steps, now })
  stdout.write(`${values.json ? JSON.stringify(json(result)) : text(result, t)}\n`)
}
