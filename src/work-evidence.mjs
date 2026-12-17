import { git } from './workspace.mjs'
import { commitSource } from './spec-context.mjs'
import { sections, TASK_ID } from './spec-format.mjs'
import { unitTasks } from './work-policy.mjs'
import { SkillPackageError } from './errors.mjs'
import { translator } from './ui-language.mjs'
import { agentGuard } from './structured-agent.mjs'

const limit = (text, n = 400) => String(text ?? '').trim().slice(0, n)
const sha = /^[0-9a-f]{40,64}$/
const short = commit => commit.slice(0, 12)

// A review covers the submission. An integration covers the newer base and
// its merged candidate. Never use the caller's current checkout as a diff base.
async function changed(root, attempt) {
  const merged = attempt?.status === 'integrated'
  const base = merged ? attempt.targetCommit : attempt?.submittedBase
  const commit = merged ? attempt.integratedCommit : attempt?.verifiedCommit
  if (!sha.test(base ?? '') || !sha.test(commit ?? '')) return null
  const output = await git(root, ['diff', '--name-only', '--no-ext-diff', '--no-textconv', '-z', base, commit, '--'], [128])
  if (output === null) return null
  const files = output.split('\0').filter(Boolean)
  return { kind: merged ? 'integration' : 'submission', base, commit, count: files.length, files: files.slice(0, 32).map(name => limit(name, 240)) }
}

export function integratedTasks(board) {
  const done = new Set(board.doneIds)
  const integrated = board.attempts.filter(a => a.status === 'integrated').sort((a, b) => String(b.integratedAt).localeCompare(String(a.integratedAt)))
  return integrated.flatMap(entry => unitTasks(entry).filter(id => done.has(id)).map(id => ({
    id, at: entry.integratedAt, commit: entry.integratedCommit, worker: entry.workerRoute?.tool, verdict: entry.review?.verdict,
  })))
}

export async function taskEvidence(root, board, id) {
  if (!TASK_ID.test(id)) throw new SkillPackageError('태스크 ID를 확인하세요.')
  const task = board.tasks.find(t => t.id === id)
  const entry = task ? (task.attempt?.group === board.group.id ? task.attempt : null) :
    board.attempts.find(a => a.status === 'integrated' && unitTasks(a).includes(id) && board.doneIds.includes(id))
  if (!task && !entry) throw new SkillPackageError('이 묶음의 활성 또는 통합된 태스크만 볼 수 있습니다.')
  const source = commitSource(root, board.commit)
  const file = task?.file ?? (await source.list('spec/tasks/done')).filter(name => name.startsWith(id + '.') && name.endsWith('.md')).map(name => 'spec/tasks/done/' + name)[0]
  const body = file && await source.read(file)
  if (!body) throw new SkillPackageError('커밋된 태스크 문서를 확인하세요.')
  const parts = sections(body)
  const reviews = [...(entry?.reviewHistory ?? []), ...(entry?.review ? [entry.review] : [])].slice(-3)
  const result = {
    schemaVersion: 1, work: board.group.id, id, file, commit: board.commit, status: entry?.status ?? task.st,
    title: limit(body.split('\n')[0].replace(/^# /, '')), goal: limit(parts.get('goal')?.join('\n'), 1000),
    acceptance: limit(parts.get('acceptance')?.join('\n'), 2000),
    unit: entry ? unitTasks(entry) : [id], worker: entry?.workerRoute?.tool, taskChecks: entry?.verification?.length ?? 0,
    integrationChecks: entry?.integrationVerification?.length ?? 0, changes: await changed(root, entry),
    reviews: reviews.map(review => ({ verdict: review.verdict ?? review.status, summary: limit(review.summary), historical: review !== entry.review,
      findings: (review.findings ?? []).slice(0, 6).map(item => ({ priority: item.priority, where: limit(item.where, 160), message: limit(item.message) })) })),
  }
  const guard = await agentGuard(root)
  guard(JSON.stringify(result))
  return result
}

export function evidenceText(item, language = 'en') {
  const t = translator(language)
  const diff = item.changes
  const lines = [item.title + ' · ' + item.status, item.file + ' @ ' + short(item.commit), item.goal, item.acceptance,
    t('Tasks  ', '작업 단위  ') + item.unit.join(' ') + (item.worker ? ' · ' + item.worker : ''),
    t('Checks  Task ', '검사 기록  태스크 ') + item.taskChecks + t(' · Integration ', ' · 통합 ') + item.integrationChecks]
  for (const review of item.reviews) {
    lines.push([review.historical ? t('Previous review', '이전 검토') : t('Review', '검토'), review.verdict, review.summary].filter(Boolean).join(' · '))
    for (const f of review.findings) lines.push('  ' + [f.priority, f.where, f.message].join(' · '))
  }
  if (diff) lines.push((diff.kind === 'integration' ? t('Integration', '통합') : t('Submission', '제출')) + '  ' + short(diff.base) + ' → ' + short(diff.commit) + t(' · Changed files ', ' · 변경 파일 ') + diff.count,
    ...diff.files.map(name => '  ' + name), ...(diff.count > diff.files.length ? ['  …'] : []))
  else lines.push(t('No file changes recorded for this task.', '제출·통합 커밋의 파일 변경 기록이 없습니다.'))
  return lines.filter(Boolean).join('\n')
}
