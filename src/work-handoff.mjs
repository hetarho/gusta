import { TASK_ID, quoteLine, quoteFields, splitRefs, sections } from './spec-format.mjs'
import { unitTasks } from './work-policy.mjs'
import { commitSource } from './spec-context.mjs'
import { git } from './workspace.mjs'
import { agentGuard } from './structured-agent.mjs'

const summary = (lines, key) => {
  const prefix = '- ' + key + ': '
  const line = lines.find(text => text.startsWith(prefix))
  return line?.slice(prefix.length).trim().slice(0, 400)
}

// Handoffs supplement the authoritative brief. Only the committed result of
// a direct predecessor integrated on this group's branch qualifies. A skipped
// note never relaxes the scheduler's own dependency or verification checks.
export async function workerHandoffs({ root, state, brief, env }) {
  const task = brief?.tasks?.find(t => t.id === brief.taskId)
  if (!task || !brief.commit || !brief.group) return []
  const ids = new Set(splitRefs(quoteFields(quoteLine(task.content) ?? '').get('dep')).filter(id => TASK_ID.test(id)))
  if (!ids.size) return []
  const predecessors = Object.values(state.attempts).filter(entry => entry.group === brief.group && entry.status === 'integrated' && entry.integratedCommit)
  const map = new Map(predecessors.flatMap(entry => unitTasks(entry).map(id => [id, entry])))
  const wanted = [...ids].filter(id => map.has(id)).slice(0, 8)
  if (!wanted.length) return []
  const guard = await agentGuard(root, env)
  const source = commitSource(root, brief.commit)
  const directory = 'spec/tasks/done'
  const files = await source.list(directory)
  const results = []
  for (const id of wanted) {
    const entry = map.get(id)
    const commit = entry.integratedCommit
    if (!/^[a-f0-9]{40,64}$/.test(commit) || await git(root, ['merge-base', '--is-ancestor', commit, brief.commit], [1, 128]) === null) continue
    const matches = files.filter(name => name.startsWith(id + '.') && name.endsWith('.md'))
    if (matches.length !== 1) continue
    const file = directory + '/' + matches[0]
    const document = await source.read(file)
    if (!document || document !== await commitSource(root, commit).read(file)) continue
    const lines = sections(document).get('result') ?? []
    const note = { id, commit, file, worker: entry.workerRoute?.tool, review: entry.review?.verdict,
      checks: entry.integrationVerification?.length ?? 0, outcome: summary(lines, 'outcome'), limits: summary(lines, 'limits') }
    if (!note.outcome) continue
    try { guard(JSON.stringify(note)); results.push(note) } catch { /* A sensitive note is never forwarded. */ }
  }
  return results
}
