import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import { FILE_LIMITS, labelOf, listFiles, removeFile, saveFile } from './chat-files.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { SkillPackageError } from './errors.mjs'

const fail = message => { throw new SkillPackageError(message) }

export async function vibeFiles({ step, value, targetRoot } = {}) {
  if (!['add', 'list', 'remove'].includes(step) || (step === 'list' ? value !== undefined : !value)) {
    fail('vibe files add <경로> | list | remove <id>')
  }
  const workspace = await inspectWorkspace({ targetRoot })
  if (!workspace.git) fail('files는 Git checkout에서만 씁니다.')
  const folder = path.join(runtimeRoot(workspace), 'files')
  try {
    if (step === 'add') {
      const file = path.resolve(process.cwd(), value)
      let handle
      try {
        if (!(await stat(file)).isFile()) fail('일반 파일만 첨부할 수 있습니다.')
        handle = await open(file, 'r')
        if (!(await handle.stat()).isFile()) fail('일반 파일만 첨부할 수 있습니다.')
        const saved = await saveFile({ folder, name: path.basename(file), stream: handle.createReadStream({ autoClose: false }) })
        return { schemaVersion: 1, ok: true, id: saved.id, name: saved.name, bytes: saved.bytes, label: labelOf(saved) }
      } catch (error) {
        if (error instanceof SkillPackageError) throw error
        fail(`파일을 읽을 수 없습니다: ${value}`)
      } finally { await handle?.close() }
    }
    const records = await listFiles({ folder })
    if (step === 'list') return { schemaVersion: 1, ok: true, files: records.map(record => ({
      id: record.id, name: record.name, bytes: record.bytes, conversation: record.conversation,
      removesAt: record.removedAt ? null : new Date(Date.parse(record.usedAt) + FILE_LIMITS.keepMs).toISOString(),
      removed: Boolean(record.removedAt), ...(!record.removedAt ? { path: record.path, label: labelOf(record) } : {}),
    })) }
    const record = records.find(file => file.id === value)
    if (record?.conversation !== null && record) fail('이미 보낸 파일은 삭제할 수 없습니다.')
    const result = await removeFile({ folder, id: value })
    return { schemaVersion: 1, ok: true, id: value, ...result }
  } catch (error) {
    if (!(error instanceof SkillPackageError)) throw error
    return { schemaVersion: 1, ok: false, error: error.message, ...(error.code ? { code: error.code } : {}) }
  }
}
