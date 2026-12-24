import { rm } from 'node:fs/promises'
import path from 'node:path'
import { git, inspectWorkspace } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { readJSON } from './loop-control.mjs'
import { openIntegration } from './integration-gate.mjs'
import { SkillPackageError } from './errors.mjs'
import { runtimeRoot } from './work-runtime.mjs'

const fail = text => { throw new SkillPackageError(text) }
const contains = async (root, old, ref) => await git(root, ['merge-base', '--is-ancestor', old, ref], [1, 128]) !== null

// Only retire the worktree created for this exact, reviewed item. Never
// force removal, including when ignored files or a second checkout remain.
async function retireLocal(ctx, option) {
  const { root, workspace } = ctx
  const tree = workspace.git.worktrees.find(t => t.branch === option.branch)
  if (!tree) return true
  if (tree.head !== option.id || tree.locked || tree.path === root || tree.bare || tree.prunable) return false
  const dir = (await git(tree.path, ['rev-parse', '--absolute-git-dir'])).trim()
  const marker = await readJSON(path.join(dir, 'gusta-session.json'))
  if (marker?.kind !== 'self-improve' || marker.branch !== tree.branch || marker.root !== tree.path) return false
  if (await git(tree.path, ['status', '--porcelain', '--ignored', '--untracked-files=all'])) return false
  if ((await git(tree.path, ['rev-parse', 'HEAD'])).trim() !== option.id) return false
  await git(root, ['worktree', 'remove', tree.path])
  await git(root, ['update-ref', '-d', 'refs/heads/' + tree.branch, option.id])
  return true
}

export async function finishChoices(ctx, { data, ref, tip, local }, file) {
  const { root, remote, t, branches } = ctx
  const review = await readJSON(file)
  const missing = t('Keep these copies until the selected work has passed integration and reached its destination.',
    '선택한 작업의 검증과 대상 브랜치 반영이 끝날 때까지 사본을 유지합니다.')
  if (!review || !tip || review.land !== branches.land || !branches.land ||
      JSON.stringify(review.selected) !== JSON.stringify(data.selected)) fail(missing)
  if (!ctx.settings.values['prune-branches']) fail(t('Cleanup is disabled in project settings.', '프로젝트에서 자동 정리를 껐습니다.'))
  const items = data.options.filter(o => data.selected.includes(o.id))
  const protectedBranches = [branches.land, branches.integration, branches.deploy, branches.plan, branches.coord, branches.coord + '-integration']
  if (items.some(o => protectedBranches.includes(o.branch))) fail(missing)
  const store = await openIntegration(ctx)
  const result = await store.read()
  const gate = result.state?.history?.find(g => g.phase === 'landed' && g.land === branches.land &&
    g.cohort.some(entry => entry.tag === review.tag && entry.branch === review.branch && entry.head === review.head))
  if (!result.ok || !gate || !await contains(root, review.head, gate.candidate)) fail(missing)
  let target = 'refs/heads/' + branches.land
  if (data.shared) {
    const dest = ctx.cache + '/landing'
    await runRemote(ctx, ['fetch', '--quiet', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--refmap=', remote, '+' + target + ':' + dest])
    target = dest
  }
  if (!await contains(root, gate.candidate, target)) fail(missing)
  if (data.shared) {
    const head = await runRemote(ctx, ['ls-remote', '--symref', remote, 'HEAD'])
    if (items.some(o => head.includes('ref: refs/heads/' + o.branch + '\tHEAD'))) fail(missing)
    // Either every selected tip and the choice record still match or none is deleted.
    const refs = [...items.map(o => ['refs/heads/' + o.branch, o.id]), [ref, tip]]
    await runRemote(ctx, ['push', '--quiet', '--atomic', '--no-follow-tags', ...refs.map(([r, sha]) => `--force-with-lease=${r}:${sha}`),
      remote, ...refs.map(([r]) => ':' + r)]).catch(() => fail(t('Remote cleanup refused. Refresh Choices.', '원격 정리가 거절됐습니다. 목록을 새로 고치세요.')))
  }
  const retained = []
  for (const item of items) if (!await retireLocal(ctx, item).catch(() => false)) retained.push(item.branch)
  await git(root, ['update-ref', '-d', local, tip], [1, 128])
  await rm(file, { force: true })
  await rm(path.join(ctx.runtime, 'choices', 'sessions', review.tag + '.json'), { force: true })
  return retained.length ? t('Kept local workspaces for inspection · ', '확인이 필요한 로컬 작업 폴더를 보존했습니다 · ') + retained.join(', ')
    : t('Cleaned up the landed candidates.', '반영을 마친 후보를 정리했습니다.')
}

// Called only on success. Cleanup failure must never reverse a landing,
// turn a blocked gate into success, or silently expand the selected set.
export async function afterChoiceLanding(options, result) {
  if (!result?.ok || !result.verified || !result.landed || !/^[a-z0-9]{8}$/.test(options.tag ?? '')) return result
  const workspace = await inspectWorkspace(options)
  if (!workspace.git) return result
  const link = await readJSON(path.join(runtimeRoot(workspace), 'choices', 'sessions', options.tag + '.json'))
  if (!link || link.branch !== workspace.git.branch) return result
  const { choices } = await import('./choices.mjs')
  try {
    const { notice } = await choices({ targetRoot: link.root, action: 'finish', id: link.id, revision: link.revision })
    return { ...result, choices: { cleaned: true, notice } }
  } catch (error) {
    return { ...result, choices: { cleaned: false, notice: error.message, retry: 'gusta choices finish ' + link.id + ' --revision ' + link.revision } }
  }
}
