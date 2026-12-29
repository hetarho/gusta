// What keeps a toolkit's secret values on the device that holds them. Sessions get the values in
// their environment only; everything that leaves a session — commits, uncommitted files, inbox and
// log lines, planning pushes, the host's own logs and report — is checked or redacted against those
// values here. A value is recognised as written and in its usual encodings (secretForms), not after
// any other transformation.
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { readKitSecrets, findSecretLeaks, redactSecrets, secretSpans, settledText, spendStatus, secretForms } from './toolkit-secrets.mjs'
import { SkillPackageError } from './errors.mjs'

// One line in a unit's prompt, only when its environment carries secrets (no kit, no cost).
export const secretHint = (names) => `Toolkit secrets are in this session's environment (${names.join(', ')}): use them only through those variables — never print, log, write into a repository file, put in an inbox line or commit a value. The host checks every commit and file a unit leaves: work that holds a value is set aside and its task parked.`

// A private key block in letters without blanks. It goes on to its end line, or to the end of the text when that is still to come.
const KEY_BLOCK = /-----BEGIN[A-Z]*PRIVATEKEY-----.*?(?:(-----END[A-Z]*PRIVATEKEY-----)|$)/gis

// A check for text that crosses to or from an agent outside the host's own logs: a held kit secret,
// a provider key from the environment or a private key block stops the step.
// `find(letters, view)`: where secrets are in the letters of a text, without its blanks. `view` makes them of a text.
// `whole`: [from, to) of each. `begun`: where one may have begun that is not whole yet, or the length.
// `refuse()`: throws as the check does.
// `roots`: a folder, or all folders a step belongs to. A branch can lack a kit that its project has.
export async function agentGuard(roots, env = process.env) {
  const secrets = (await Promise.all([...new Set([roots].flat())].map(root => heldSecrets(root, { env })))).flat()
  for (const id of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
    if (env[id]?.trim()) secrets.push({ id, value: env[id].trim() })
  }
  const refuse = () => { throw new SkillPackageError('비밀 값이 감지되어 처리를 중단했습니다.') }
  const guard = text => {
    if (findSecretLeaks(text, secrets).length || /-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) refuse()
  }
  function find(letters, view) {
    const whole = secretSpans(letters, secrets, view)
    // What stands before one beginning can be another one.
    let begun = letters.length, end
    do {
      end = begun
      begun = settledText(letters.slice(0, end), secrets, view).length
    } while (begun < end)
    for (const { 0: block, 1: closed, index } of letters.matchAll(KEY_BLOCK)) {
      if (closed) whole.push([index, index + block.length])
      else begun = Math.min(begun, index)
    }
    return { whole, begun }
  }
  return Object.assign(guard, { find, refuse })
}

// The check of a conversation, for all that a turn sends or keeps: its answer, its progress and its proposals.
// `project`: the folder it belongs to, when its coordinator opened in another one, `root`.
// `guarded()`: further folders whose kits can hold a secret, as its work folder (WEB-41).
export const conversationGuard = async ({ root, project = root, guarded, env }) => agentGuard([project, root, ...await guarded?.() ?? []], env)

// The secrets of the installed kits whose value this device holds ([] without kits).
export async function heldSecrets(root, options = {}) {
  return (await readKitSecrets(root, options)).filter((secret) => typeof secret.value === 'string' && secret.value)
}

const refusal = (what, ids) => new SkillPackageError(`${what}에 secret 값이 들어 있어 내보내지 않았습니다 — 값 대신 환경변수 이름으로 쓰세요.`, ids.map((id) => `secret ${id}`))

// Refuses text about to leave the session (an inbox or log line, a sketch) that holds a value.
export async function refuseSecrets(root, text, what, options = {}) {
  const leaked = findSecretLeaks(text, await heldSecrets(root, options))
  if (leaked.length) throw refusal(what, leaked)
}

// Check the message, paths and streamed blobs without buffering a planning diff.
export async function refuseCommitSecrets(root, parent, commit, what, options = {}) {
  const leaked = await leakedCommits(root, parent, commit, await heldSecrets(root, options))
  if (leaked.length) throw refusal(what, [...new Set(leaked.flatMap((entry) => entry.ids))])
}

const needlesOf = (secrets) => secrets.flatMap((secret) => secretForms(secret.value).map((form) => ({ id: secret.id, bytes: Buffer.from(form) })))

// The ids whose value is in a byte stream of any size (a blob, a file): chunks overlap by the longest value.
function streamIds(stream, needles) {
  const keep = Math.max(0, ...needles.map((needle) => needle.bytes.length)) - 1, found = new Set()
  let tail = Buffer.alloc(0)
  return new Promise((resolve) => {
    stream.on('data', (chunk) => {
      const window = tail.length ? Buffer.concat([tail, chunk]) : chunk
      for (const needle of needles) if (!found.has(needle.id) && window.includes(needle.bytes)) found.add(needle.id)
      tail = keep > 0 ? window.subarray(Math.max(0, window.length - keep)) : Buffer.alloc(0)
    })
    stream.on('error', () => resolve([...found]))
    stream.on('close', () => resolve([...found]))
  })
}
// A path of a commit that is not a blob (deleted there, a submodule) has no content to hold a value.
function blobIds(root, spec, needles) {
  const child = spawn('git', ['-C', root, 'cat-file', 'blob', spec], { stdio: ['ignore', 'pipe', 'ignore'] })
  child.on('error', () => {})
  return streamIds(child.stdout, needles)
}
const names = (text) => text.split('\0').filter(Boolean)

// Commits of from..to that carry a value in their message or in a file they changed: [{ commit, ids, files }].
// A merge is read by what it changed against every parent's version (its own resolution).
export async function leakedCommits(root, from, to, secrets, { remote } = {}) {
  const needles = needlesOf(secrets)
  if (!needles.length || from === to) return []
  const found = []
  // Session publication may include older local commits. Skip history already on that remote.
  const range = from ? [`${from}..${to}`] : remote ? [to, '--not', `--remotes=${remote}`] : [to]
  for (const commit of (await git(root, ['rev-list', '--reverse', ...range])).split('\n').filter(Boolean)) {
    const ids = new Set(findSecretLeaks(await git(root, ['log', '-1', '--format=%B', commit]), secrets)), files = []
    for (const file of names(await git(root, ['diff-tree', '-r', '-c', '--root', '--no-commit-id', '--no-renames', '--diff-filter=d', '--name-only', '-z', commit]))) {
      const pathIds = findSecretLeaks(file, secrets)
      const hit = await blobIds(root, `${commit}:${file}`, needles)
      if (pathIds.length || hit.length) {
        files.push(pathIds.length ? redactSecrets(file, secrets) : file)
        for (const id of [...pathIds, ...hit]) ids.add(id)
      }
    }
    if (ids.size) found.push({ commit, ids: [...ids], files })
  }
  return found
}

// Uncommitted files of the working tree (tracked or not, never ignored ones) that hold a value: [{ file, ids }].
export async function leakedFiles(root, secrets) {
  const needles = needlesOf(secrets)
  if (!needles.length) return []
  const found = []
  const entries = names(await git(root, ['status', '--porcelain', '-z', '--untracked-files=all']))
  for (let index = 0; index < entries.length; index += 1) {
    const status = entries[index].slice(0, 2)
    const file = entries[index].slice(3)
    // A rename's old path follows as its own entry: it is gone from the tree.
    if (/^[RC]/.test(status)) index += 1
    if (status.includes('D')) continue
    const pathIds = findSecretLeaks(file, secrets)
    const ids = await streamIds(createReadStream(path.join(root, file)), needles)
    if (pathIds.length || ids.length) found.push({ file: pathIds.length ? redactSecrets(file, secrets) : file, ids: [...new Set([...pathIds, ...ids])] })
  }
  return found
}

// The host's guard for one run. env: what a unit's environment adds; the rest reads what a unit left.
export async function openSecretGuard(root, options = {}) {
  const secrets = await heldSecrets(root, options)
  const redact = (text) => secrets.length ? redactSecrets(text, secrets) : text
  return {
    names: secrets.map((secret) => secret.env), env: Object.fromEntries(secrets.map((secret) => [secret.env, secret.value])), redact,
    // A JSON value a unit returned (its result, a failure text), with every value replaced.
    scrub: (value) => secrets.length && value !== undefined ? JSON.parse(redact(JSON.stringify(value))) : value,
    commits: (from, to) => leakedCommits(root, from, to, secrets),
    files: () => leakedFiles(root, secrets),
    async redactFile(file) {
      if (!secrets.length || !file) return false
      const text = await readFile(file, 'utf8').catch(() => null)
      if (text === null) return false
      const clean = redact(text)
      if (clean !== text) await writeFile(file, clean)
      return clean !== text
    },
    // Capped secrets whose kit has spent its cap (or whose meter cannot be read): [{ kit, id, cap, meter, spent }].
    exceeded: async () => (await spendStatus(root, options)).filter((entry) => entry.exceeded),
  }
}
