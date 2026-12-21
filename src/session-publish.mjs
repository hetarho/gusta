import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { remoteEnv, REMOTE_TIMEOUT_MS } from './coord-branch.mjs'
import { heldSecrets, leakedCommits } from './secret-guard.mjs'
import { vibeSession } from './vibe-session.mjs'
import { SESSION_TAG } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'

const execute = promisify(execFile)
export const TRANSFER_TIMEOUT_MS = 30 * 60_000
// Remote calls get the short limit. A caller that sends work content of any size passes a longer one, and a
// dead connection still ends early: HTTP when the rate stays low (a server silently indexing a big pack sends
// only tiny keepalives, so the window is minutes, not one), ssh when the connection or its keepalives go unanswered.
export function remoteCall(args, env, timeoutMs = REMOTE_TIMEOUT_MS) {
  if (timeoutMs <= REMOTE_TIMEOUT_MS) return { args, timeout: timeoutMs, env }
  return { args: ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=300', ...args], timeout: timeoutMs,
    env: env.GIT_SSH_COMMAND ? { ...env, GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND} -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4` } : env }
}
export const runRemote = async (context, args, signal, { timeoutMs } = {}) => {
  const call = remoteCall(args, remoteEnv(process.env, (await git(context.root, ['config', '--get', 'core.sshCommand'], [1]))?.trim()), timeoutMs)
  return (await execute('git', ['-C', context.root, ...call.args], { encoding: 'utf8', timeout: call.timeout, signal, env: call.env })).stdout
}

// Why this checkout's branch carries no work copy, known before any remote call; null when it may.
export function workCopyRefusal(context) {
  const { branch, branches } = context
  if (!context.remote) return { pushed: false, reason: 'no-remote' }
  if (!(branches.sessionPush ?? (branches.push || branches.via === 'pr'))) return { pushed: false, reason: 'push-disabled' }
  const protectedRefs = [branches.land, branches.landTarget, branches.deploy, branches.plan, branches.coord, `${branches.coord}-integration`]
  return !branch || protectedRefs.includes(branch) ? { pushed: false, reason: 'not-a-session-branch', branch: branch ?? null } : null
}

// Ready submissions and the loop's closing report use the same non-forcing work-branch push.
// The participant's pinned commit may differ from HEAD by the time the remote answers.
// transferMs: the push's time limit (a work copy can be large); every other call keeps the short one.
export async function publishSessionBranch(context, injected = {}) {
  const { branch } = context, early = workCopyRefusal(context)
  if (early) return early
  const refused = { pushed: false, reason: 'not-a-session-branch', branch }
  const head = injected.head ?? (await git(context.root, ['rev-parse', 'HEAD'])).trim()
  const target = { remote: context.remote, branch, head }
  let limit = REMOTE_TIMEOUT_MS
  const remote = injected.remote ?? ((args, options) => runRemote(context, args, undefined, options))
  const run = (args, timeoutMs = REMOTE_TIMEOUT_MS) => { limit = timeoutMs; return remote(args, { timeoutMs }) }
  try {
    // Check the actual remote even for a managed-looking branch. A retry at
    // the same commit can reuse the advertised tip without a second push.
    const ref = `refs/heads/${branch}`
    const listed = (await run(['ls-remote', '--symref', context.remote, 'HEAD', ref])).split('\n')
    if (listed.includes(`ref: ${ref}\tHEAD`)) return refused
    if (!listed.includes(`${head}\t${ref}`)) {
      const secrets = await heldSecrets(context.root)
      if ((await leakedCommits(context.root, null, head, secrets, { remote: context.remote })).length) {
        return { pushed: false, reason: 'secret-leak', ...target }
      }
      await run(['push', '--quiet', '--no-follow-tags', context.remote, `${head}:${ref}`], injected.transferMs)
    }
  } catch (error) {
    // A killed Git leaves only "Command failed" and an empty stderr; name the timeout so the report shows the cause.
    const text = String(error.stderr || error.message).trim().slice(-400)
    return { pushed: false, reason: 'push-failed', ...target, error: error.killed ? `timed out after ${limit / 1000} s: ${text}` : text }
  }
  return { pushed: true, ...target }
}

// Retry only a recorded failure. A later edit, an interrupted run or a failed secret
// quarantine cannot turn this command into a way to publish arbitrary work in progress.
export async function retrySessionPush(options) {
  const { tag } = options
  if (!SESSION_TAG.test(tag ?? '')) throw new SkillPackageError('vibe session publish --tag <tag>')
  const context = await vibeSession(options)
  const file = path.join(context.runtime, 'loops', tag, 'loop.json')
  const state = await readFile(file, 'utf8').then(JSON.parse).catch(() => null)
  const copy = state?.sessionBranch
  if (!state || state.running !== false || state.secretLeak || state.tag !== tag || state.cwd !== context.root ||
      ![copy, copy?.record].some((part) => part?.reason === 'push-failed') || copy.remote !== context.remote || copy.branch !== context.branch || copy.head !== context.workspace.git.head) {
    throw new SkillPackageError('이 작업 공간과 현재 커밋에 일치하는 마감 업로드 실패 기록이 없습니다.')
  }
  // The loop's work copy is its branch, then its kept snapshots and ladder (loop-remote.mjs imports this module).
  const { withRecord, portable } = await import('./loop-remote.mjs')
  const sessionBranch = (await withRecord(context, await publishSessionBranch(context, { head: copy.head, transferMs: TRANSFER_TIMEOUT_MS }), { tag, record: portable(state, context.branch) })).receipt
  return { schemaVersion: 1, ok: sessionBranch.pushed && sessionBranch.record?.pushed !== false, sessionBranch }
}
