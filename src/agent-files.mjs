import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { batchShow, git } from './workspace.mjs'
import { quoteFields, quoteLine, splitRefs, TASK_ID } from './spec-format.mjs'
import { primaryReason } from './brief-delivery.mjs'
import { assembleBrief, commitSource, renderBrief } from './spec-context.mjs'

const MAX_FILES = 64
export const MAX_INPUT = 192 * 1024
const fail = message => { throw new SkillPackageError(message) }
const names = output => output.split('\0').filter(Boolean)
const sensitive = /^(?:\.git|\.ssh|\.gnupg|\.aws|\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|jks))$/i
const checkPath = name => {
  if (typeof name !== 'string' || /[\\:\u0000-\u001f]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..' || sensitive.test(part))) {
    fail('저장소 안의 일반 파일 경로만 허용합니다. 비밀 파일은 제외하세요.')
  }
}
function textOnly(text) {
  if (text.includes('\0') || text.includes('\ufffd') || Buffer.byteLength(text) > MAX_INPUT) fail('작은 UTF-8 텍스트만 보낼 수 있습니다.')
  return text
}

// Resolve a single immutable tree. Never follow a tracked symlink or take a
// working copy of a file just because the user named it in a scout request.
export async function scoutFiles(root, paths, expectedHead) {
  if (!Array.isArray(paths) || paths.length > MAX_FILES) fail(`--context는 최대 ${MAX_FILES}개입니다.`)
  if (!paths.length) return []
  paths.forEach(checkPath)
  const commit = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim()
  if (expectedHead && commit !== expectedHead) fail('공유할 HEAD가 변경됐습니다. 다시 요청하세요.')
  const requested = [...new Set(paths)]
  const tree = await git(root, ['ls-tree', '-z', '-l', commit, '--', ...requested.map(name => `:(literal)${name}`)])
  // Validate the complete selection and its byte budget before reading any bodies.
  const blobs = new Map()
  for (const row of names(tree)) {
    const match = row.match(/^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/s)
    if (match) blobs.set(match[3], { id: match[1], size: Number(match[2]) })
  }
  let size = 0
  const ids = requested.map(name => {
    const blob = blobs.get(name)
    if (!blob) fail(`HEAD에 일반 파일이 없습니다: ${name}`)
    if (blob.size > MAX_INPUT) fail('작은 UTF-8 텍스트만 보낼 수 있습니다.')
    size += blob.size
    if (size > MAX_INPUT) fail('--context 범위를 줄이세요.')
    return blob.id
  })
  const contents = await batchShow(root, ids)
  return requested.map((name, index) => {
    const content = contents[index]
    if (typeof content !== 'string') fail(`HEAD 파일을 읽지 못했습니다: ${name}`)
    textOnly(content)
    if (Buffer.byteLength(content) !== blobs.get(name).size) fail(`HEAD 파일 크기가 다릅니다: ${name}`)
    return { path: name, content }
  })
}

export async function reviewContext({ workspace, review, tasks }) {
  const { baseCommit, commit } = review ?? {}
  if (![baseCommit, commit].every(id => typeof id === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) || !tasks?.length || !tasks.every(id => TASK_ID.test(id))) fail('고정 제출 커밋과 태스크가 필요합니다.')
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color']
  const range = [`${baseCommit}...${commit}`, '--']
  const changed = names(await git(workspace, [...args, '--name-only', '-z', ...range]))
  if (!changed.length || changed.length > MAX_FILES) fail('리뷰할 변경 범위를 확인하세요.')
  changed.forEach(checkPath)
  const diff = textOnly(await git(workspace, [...args, ...range]))
  if (/^(?:Binary files |GIT binary patch|(?:new file mode|deleted file mode|old mode|new mode) (?:120000|160000))/m.test(diff)) fail('바이너리·링크·서브모듈은 로컬에서 리뷰하세요.')
  const brief = await assembleBrief({ source: commitSource(workspace, commit), roots: tasks, referrers: false })
  if (!brief.complete) fail('리뷰할 태스크의 brief가 불완전합니다.')
  return { baseCommit, commit, brief: renderBrief({ ...brief, decisions: brief.decisions.map(primaryReason), inbox: [] }), diff }
}

// Check each component, including absent parents of explicitly named new files.
// A file that changed while the model was responding cannot be overwritten.
async function snapshot(root, name) {
  checkPath(name)
  let file = root
  const parts = name.split('/')
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part)
    const stat = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!stat) return { path: name, content: null, mode: null }
    if (index + 1 < parts.length) {
      if (!stat.isDirectory()) fail('상위 경로가 일반 디렉터리가 아닙니다.')
    } else {
      if (!stat.isFile() || stat.size > MAX_INPUT || stat.nlink > 1) fail('작은 일반 파일만 수정할 수 있습니다.')
      return { path: name, content: textOnly(await readFile(file, 'utf8')), mode: stat.mode & 0o777 }
    }
  }
}

export async function workerContext(job) {
  const { workspace, taskId, brief, touches } = job
  const task = brief?.tasks?.find(item => item.id === taskId)
  if (!brief?.complete || brief.tasks?.length !== 1 || !TASK_ID.test(taskId) || !task?.file?.startsWith(`spec/tasks/${taskId}.`) || !task.file.endsWith('.md')) fail('현재 태스크의 완전한 brief가 필요합니다.')
  // A lane can contain several tasks. Use only the current one's declared
  // paths, bounded by the claim the runner acquired before dispatch.
  const declared = splitRefs(quoteFields(quoteLine(task.content) ?? '').get('touches'))
  if (!declared.length || !declared.every(file => touches?.includes(file))) fail('현재 태스크에 승인된 touches 경로가 필요합니다.')
  const allowed = new Set([task.file])
  for (const item of declared) {
    const dir = item.endsWith('/')
    const name = dir ? item.slice(0, -1) : item
    checkPath(name)
    if (/^spec(?:\/|$)/i.test(name)) fail('현재 태스크 밖의 spec 문서는 수정할 수 없습니다.')
    const tracked = names(await git(workspace, ['ls-files', '-z', '--cached', '--', `:(literal)${name}`]))
    if (dir || tracked.some(file => file.startsWith(name + '/'))) {
      for (const file of tracked) allowed.add(file)
    } else {
      if (!tracked.length && (await snapshot(workspace, name)).content !== null) fail('추적되지 않은 기존 파일은 전송하지 않습니다.')
      allowed.add(name)
    }
    if (allowed.size > MAX_FILES) fail('touches 범위를 줄이세요.')
  }
  const originals = new Map()
  let bytes = 0
  for (const name of allowed) {
    const file = await snapshot(workspace, name)
    bytes += Buffer.byteLength(file.content ?? '')
    if (bytes > MAX_INPUT) fail('touches 범위를 줄이세요.')
    originals.set(name, file)
  }
  // The editable file already carries the task. If the worktree differs from
  // the pinned task, the worker needs both the contract and the current text.
  const tasks = originals.get(task.file).content === task.content ? [] : brief.tasks
  const data = {
    taskId, brief: renderBrief({ ...brief, tasks, decisions: brief.decisions.map(primaryReason), inbox: [], verify: undefined, diffBase: undefined }), correction: job.correction?.findings ?? null, directive: job.directive?.note ?? null,
    ...(job.workerNote ? { workerNote: job.workerNote } : {}),
    files: [...originals.values()].map(({ path, content }) => ({ path, content })),
  }
  return { data, originals }
}

async function put(root, file) {
  const target = path.join(root, file.path)
  if (file.content === null) return rm(target)
  await mkdir(path.dirname(target), { recursive: true })
  const staged = path.join(path.dirname(target), `.gusta-${randomUUID()}`)
  try {
    await writeFile(staged, file.content, { flag: 'wx', mode: 0o600 })
    await chmod(staged, file.mode ?? 0o644)
    await rename(staged, target)
  } finally { await rm(staged, { force: true }) }
}

export async function applyReplacements(root, originals, replacements) {
  if (!Array.isArray(replacements) || !replacements.length) fail('완료된 워커 결과에 교체할 파일이 없습니다.')
  const seen = new Set()
  const changes = replacements.map(item => {
    const file = originals.get(item?.path)
    if (!file || seen.has(file.path) || typeof item.content !== 'string') fail('범위 밖이거나 중복된 교체안입니다.')
    seen.add(file.path)
    return { ...file, content: textOnly(item.content) }
  })
  const assertFresh = async file => {
    const current = await snapshot(root, file.path)
    const original = originals.get(file.path)
    if (current.content !== original.content || current.mode !== original.mode) fail('응답 대기 중 파일이 변경됐습니다. 다시 배정하세요.')
  }
  for (const file of changes) await assertFresh(file)
  const written = []
  try {
    for (const file of changes) {
      await assertFresh(file)
      await put(root, file)
      written.push(file)
    }
  } catch (error) {
    for (const file of written.reverse()) {
      if ((await snapshot(root, file.path)).content === file.content) await put(root, originals.get(file.path))
    }
    throw error
  }
}
