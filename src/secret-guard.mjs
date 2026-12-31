// What keeps a toolkit's secret values on the device that holds them. Sessions get the values in
// their environment only; everything that leaves a session — commits, uncommitted files, inbox and
// log lines, planning pushes, the host's own logs and report — is checked or redacted against those
// values here. A value is recognised as written and in its usual encodings (secretForms), not after
// any other transformation.
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git, gitStream } from './workspace.mjs'
import { readKitSecrets, findSecretLeaks, redactSecrets, secretSpans, settledText, spendStatus, secretForms, viewedForms, formSpans, settledForms } from './toolkit-secrets.mjs'
import { SkillPackageError } from './errors.mjs'

// One line in a unit's prompt, only when its environment carries secrets (no kit, no cost).
export const secretHint = (names) => `Toolkit secrets are in this session's environment (${names.join(', ')}): use them only through those variables — never print, log, write into a repository file, put in an inbox line or commit a value. The host checks every commit and file a unit leaves: work that holds a value is set aside and its task parked.`

// A private key block in letters without blanks. It goes on to its end line, or to the end of the text when that is still to come.
const KEY_BLOCK = /-----BEGIN[A-Z]*PRIVATEKEY-----.*?(?:(-----END[A-Z]*PRIVATEKEY-----)|$)/gis
const KEY_BEGIN = '-----BEGIN', KEY_BEGINS = new RegExp(KEY_BEGIN, 'i')

// A check for text that crosses to or from an agent outside the host's own logs: a held kit secret,
// a provider key from the environment or a private key block stops the step.
// `find(letters, view)`: where secrets are in the letters of a text, without its blanks. `view` makes them of a text.
// `whole`: [from, to) of each. `begun`: where one may have begun that is not whole yet, or the length.
// `refuse()`: throws as the check does.
// `reader(view)`: `find` for letters that are still being written, without reading the earlier ones again.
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
  // `next(state, more)`: the state behind `more` letters, with the `whole` values up to there. `begun(state)`: as `find` gives it.
  // Both give undefined where the end of the text cannot tell: the caller then reads all of it with `find`. A private key
  // block has no longest length, so its first line is such a case.
  function reader(view) {
    const forms = viewedForms(secrets, view), longest = Math.max(KEY_BEGIN.length, ...forms.map(({ form }) => form.length))
    return {
      next({ length, tail, whole }, more) {
        const text = tail + more, start = length - tail.length
        if (KEY_BEGINS.test(text)) return undefined
        const found = formSpans(text, forms, tail.length).map(([from, to]) => [start + from, start + to])
        return { length: length + more.length, tail: text.slice(-4 * longest), whole: found.length ? [...whole, ...found] : whole }
      },
      begun({ length, tail }) {
        let begun = tail.length, end
        do {
          end = begun
          if (end < longest && tail.length < length) return undefined
          begun = settledForms(tail.slice(0, end), forms).length
        } while (begun < end)
        return length - tail.length + begun
      },
    }
  }
  return Object.assign(guard, { find, refuse, reader })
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

// Collects in `found` the ids whose value is in the chunks given to `add`, of content of any size: chunks overlap by the longest value.
function idScanner(needles) {
  const keep = Math.max(0, ...needles.map((needle) => needle.bytes.length)) - 1, found = new Set()
  let tail = Buffer.alloc(0)
  return {
    found,
    add(chunk) {
      const window = tail.length ? Buffer.concat([tail, chunk]) : chunk
      for (const needle of needles) if (!found.has(needle.id) && window.includes(needle.bytes)) found.add(needle.id)
      tail = keep > 0 ? window.subarray(Math.max(0, window.length - keep)) : Buffer.alloc(0)
    },
  }
}
function streamIds(stream, needles) {
  const { found, add } = idScanner(needles)
  return new Promise((resolve) => {
    stream.on('data', add)
    stream.on('error', () => resolve([...found]))
    stream.on('close', () => resolve([...found]))
  })
}
const names = (text) => text.split('\0').filter(Boolean)

// Reads the blobs of `wanted` ([{ oid, commit, file }]) through one Git process and puts the ids each holds into
// `read` (oid → ids). A blob that cannot be read to its end is an error: unread content is not clean content.
async function readBlobs(root, wanted, needles, secrets, read) {
  let index
  const open = () => {
    let header = [], scanner = null, left = 0
    index = 0
    return (chunk) => {
      for (let at = 0; at < chunk.length;) {
        if (!scanner) {
          const end = chunk.indexOf(10, at)
          header.push(chunk.subarray(at, end < 0 ? chunk.length : end))
          if (end < 0) return
          const line = Buffer.concat(header).toString(), size = line.match(/^[0-9a-f]{40,64} blob (\d+)$/)?.[1]
          if (!size) throw new Error(line)
          // A line feed follows the content.
          header = []; scanner = idScanner(needles); left = Number(size) + 1; at = end + 1
          continue
        }
        const part = chunk.subarray(at, at + left), content = part.length === left ? part.subarray(0, -1) : part
        if (content.length) scanner.add(content)
        at += part.length; left -= part.length
        if (left) return
        read.set(wanted[index].oid, [...scanner.found])
        scanner = null; index += 1
      }
    }
  }
  try {
    await gitStream(root, ['cat-file', '--batch'], wanted.map(({ oid }) => `${oid}\n`).join(''), open)
    if (index < wanted.length) throw new Error('git cat-file ended early')
  } catch (error) {
    // Answers come in order: the first one that is not whole is the one that failed.
    const { commit, file } = wanted[Math.min(index, wanted.length - 1)], shown = redactSecrets(file, secrets)
    throw new SkillPackageError(`커밋 ${commit.slice(0, 12)}의 파일 ${JSON.stringify(shown.length > 120 ? `…${shown.slice(-120)}` : shown)}을 읽지 못해 secret 값 검사를 끝내지 못했습니다: ${redactSecrets(error.message, secrets).slice(0, 200)}`)
  }
}

// What Git prints for `commits` on its input, in fields that end with NUL.
async function fieldsOf(root, args, commits) {
  let chunks
  await gitStream(root, args, commits.map((commit) => `${commit}\n`).join(''), () => { chunks = []; return (chunk) => { chunks.push(chunk) } })
  return Buffer.concat(chunks).toString().split('\0').slice(0, -1)
}
// The message of each commit and the paths it changed, with the blob there: Map of commit → { message, files: [{ file, oid }] }.
// `oid` is null where the mode says there is no blob: a submodule, or a path a merge deleted.
async function changesOf(root, commits) {
  const [messages, fields] = await Promise.all([
    fieldsOf(root, ['log', '--stdin', '--no-walk=unsorted', '--no-show-signature', '-z', '--format=tformat:%H%n%B'], commits),
    fieldsOf(root, ['diff-tree', '--stdin', '--always', '-r', '-c', '--root', '--no-renames', '--diff-filter=d', '--raw', '--no-abbrev', '-z'], commits),
  ])
  const texts = new Map(messages.map((text) => [text.slice(0, text.indexOf('\n')), text.slice(text.indexOf('\n') + 1)])), changes = new Map()
  let files
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    if (!field.startsWith(':')) { changes.set(field, { message: texts.get(field), files: files = [] }); continue }
    // One colon, old mode and old object per parent, then the commit's own mode and object.
    const parents = field.match(/^:+/)[0].length, parts = field.slice(parents).split(' '), mode = parts[parents]
    files.push({ file: fields[index += 1], oid: ['000000', '160000'].includes(mode) ? null : parts[2 * parents + 1] })
  }
  const unread = commits.find((commit) => changes.get(commit)?.message === undefined)
  if (unread) throw new SkillPackageError(`커밋 ${unread.slice(0, 12)}을 읽지 못해 secret 값 검사를 끝내지 못했습니다.`)
  return changes
}

// Commits read together: a long history is never held in memory whole.
const COMMITS_AT_ONCE = 500

// Commits of from..to that carry a value in their message or in a file they changed: [{ commit, ids, files }].
// A merge is read by what it changed against every parent's version (its own resolution).
export async function leakedCommits(root, from, to, secrets, { remote } = {}) {
  const needles = needlesOf(secrets)
  if (!needles.length || from === to) return []
  const found = [], read = new Map()
  // Session publication may include older local commits. Skip history already on that remote.
  const range = from ? [`${from}..${to}`] : remote ? [to, '--not', `--remotes=${remote}`] : [to]
  const all = (await git(root, ['rev-list', '--reverse', ...range])).split('\n').filter(Boolean)
  for (let start = 0; start < all.length; start += COMMITS_AT_ONCE) {
    const commits = all.slice(start, start + COMMITS_AT_ONCE), changes = await changesOf(root, commits), wanted = new Map()
    for (const commit of commits) {
      for (const { file, oid } of changes.get(commit).files) if (oid && !read.has(oid) && !wanted.has(oid)) wanted.set(oid, { oid, commit, file })
    }
    if (wanted.size) await readBlobs(root, [...wanted.values()], needles, secrets, read)
    for (const commit of commits) {
      const { message, files: changed } = changes.get(commit), ids = new Set(findSecretLeaks(message, secrets)), files = []
      for (const { file, oid } of changed) {
        const pathIds = findSecretLeaks(file, secrets), hit = oid ? read.get(oid) : []
        if (pathIds.length || hit.length) {
          files.push(pathIds.length ? redactSecrets(file, secrets) : file)
          for (const id of [...pathIds, ...hit]) ids.add(id)
        }
      }
      if (ids.size) found.push({ commit, ids: [...ids], files })
    }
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
