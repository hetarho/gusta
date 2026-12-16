import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git, gitInput } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { heldSecrets, leakedCommits, refuseSecrets } from './secret-guard.mjs'
import { SkillPackageError } from './errors.mjs'

// The remote copy of a Yammy run in progress: what another device needs to go on from where this one stopped.
// It lives outside refs/heads, under refs/gusta/yammy/<tag>/: the run record as one parentless commit (record)
// and every candidate that is not reviewed yet as its commits (<item>). The catalog a person picks from
// (`vibe yammy list`) reads refs/heads/yammy/ alone, so nothing here is ever offered for selection, and no
// branch CI starts for unreviewed work. What only one device can use (worktree paths, the upload receipt,
// its local-only saves) stays on it.
const RECORD = 'record'
const space = (tag) => `refs/gusta/yammy/${tag}`
const take = (value, keys) => Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]))
const text = (value) => `${JSON.stringify(value, null, 2)}\n`
const reason = (error) => String(error.stderr || error.message).trim().slice(-400)
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
// older is newer or one of its ancestors. A commit this clone does not have is not known to be either.
const within = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1, 128])) !== null

// The part of a run every device shares.
export const portable = (run) => ({ schemaVersion: 1, ...take(run, ['tag', 'item', 'hours', 'deadline', 'level', 'base', 'saved', 'deferred', 'closed']) })

// { <ref>: <sha> } of the remote's refs under a pattern.
async function listRemote(context, pattern) {
  const listed = await runRemote(context, ['ls-remote', context.remote, pattern])
  return Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => line.split('\t').reverse()))
}
// One file as a tree of its own: a commit of it holds no project file.
async function fileTree(root, name, body) {
  const blob = String(await gitInput(root, ['hash-object', '-w', '--stdin'], body)).trim()
  return String(await gitInput(root, ['mktree'], `100644 blob ${blob}\t${name}\n`)).trim()
}
export const recordTree = (root, run) => fileTree(root, 'record.json', text(portable(run)))

// The remote's record commit, null when it has none, undefined when it does not answer.
export async function remoteRun(context, tag) {
  const name = `${space(tag)}/${RECORD}`
  return listRemote(context, name).then((refs) => refs[name] ?? null, () => undefined)
}

// Pushes what the remote lacks. items: Map of item → the commit its candidate stopped at here, null when it
// holds nothing to keep, undefined when its branch is another device's (the remote's copy stays as it is).
// Commits go up fast-forward only, the record only over the commit this device last saw there; a copy the
// record no longer names (reviewed since, or empty) is removed. A remote that moved on is not overwritten:
// open takes its record first. Returns { pushed: true, remote, state, tree, refs } or { pushed: false, reason, ... }; never throws.
export async function publishRun(context, run, items) {
  const { root, remote } = context, name = `${space(run.tag)}/${RECORD}`
  try {
    const theirs = await listRemote(context, `${space(run.tag)}/*`), seen = run.published?.remote === remote ? run.published.state : null
    const ahead = (theirs[name] ?? null) === seen ? [] : [name]
    const secrets = await heldSecrets(root), pushes = [], named = new Set([name])
    for (const [item, tip] of items) {
      const ref = `${space(run.tag)}/${item}`, there = theirs[ref]
      if (tip !== null) named.add(ref)
      if (!tip || there === tip || (there && await within(root, tip, there))) continue
      if (there && !(await within(root, there, tip))) { ahead.push(ref); continue }
      if ((await leakedCommits(root, null, tip, secrets, { remote })).length) return { pushed: false, reason: 'secret-leak', remote, ref }
      pushes.push(`${tip}:${ref}`)
    }
    if (ahead.length) return { pushed: false, reason: 'remote-ahead', remote, refs: ahead, next: `vibe yammy open --tag ${run.tag}` }
    const body = text(portable(run))
    if (await refuseSecrets(root, body, 'record').then(() => false, () => true)) return { pushed: false, reason: 'secret-leak', remote, ref: name }
    const tree = await fileTree(root, 'record.json', body)
    let state = theirs[name] ?? null
    if (!state || run.published?.tree !== tree) {
      state = (await git(root, ['commit-tree', tree, '-m', `yammy ${run.tag}: run record`])).trim()
      pushes.push(`${state}:${name}`)
    }
    for (const ref of Object.keys(theirs)) if (!named.has(ref)) pushes.push(`:${ref}`)
    if (pushes.length) await runRemote(context, ['push', '--quiet', '--no-follow-tags', `--force-with-lease=${name}:${theirs[name] ?? ''}`, remote, ...pushes])
    return { pushed: true, remote, state, tree, refs: pushes.filter((spec) => !spec.startsWith(':')).map((spec) => spec.slice(spec.indexOf(':') + 1)) }
  } catch (error) { return { pushed: false, reason: 'push-failed', remote, error: reason(error), next: `vibe yammy ${run.closed ? 'close' : 'open'} --tag ${run.tag}` } }
}

// The remote's run, fetched into this clone: its record and the commit each unreviewed candidate stopped at
// ({ <item>: <sha> }). null when the remote has none (never published, or closed with nothing left).
export async function fetchRun(context, tag) {
  const { root, remote } = context, local = `refs/gusta/remotes/${remote}/yammy/${tag}`
  await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', remote, `+${space(tag)}/*:${local}/*`])
  const state = (await git(root, ['rev-parse', '--verify', '--quiet', `${local}/${RECORD}^{commit}`], [1]))?.trim()
  if (!state) return null
  const refs = (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', `${local}/`])).split('\n').filter(Boolean).map((line) => line.split(' '))
  return { state, tree: (await git(root, ['rev-parse', `${state}^{tree}`])).trim(), record: JSON.parse(await git(root, ['show', `${state}:record.json`])),
    tips: Object.fromEntries(refs.map(([sha, ref]) => [ref.slice(local.length + 1), sha])) }
}

// The runs the remote holds a copy of, for a device that does not know their tags: [{ tag, item, deadline, closed }].
export async function remoteRuns(context) {
  const { root, remote } = context, local = `refs/gusta/remotes/${remote}/yammy`
  await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', remote, `+refs/gusta/yammy/*/${RECORD}:${local}/*/${RECORD}`])
  const runs = []
  for (const ref of (await git(root, ['for-each-ref', '--format=%(refname)', `${local}/`])).split('\n').filter((name) => name.endsWith(`/${RECORD}`))) {
    const record = await git(root, ['show', `${ref}:record.json`]).then(JSON.parse, () => null)
    if (record) runs.push({ ...take(record, ['tag', 'item', 'deadline']), closed: Boolean(record.closed) })
  }
  return runs
}

// A closed run that left nothing unreviewed has nothing to go on from: its remote copy goes. A remote record
// this device has not seen is another device's newer work and stays. Returns what was removed, or null when
// this device never published.
export async function dropRun(context, run) {
  const { remote } = context
  if (!remote || run.published?.remote !== remote) return null
  try {
    const theirs = await listRemote(context, `${space(run.tag)}/*`), name = `${space(run.tag)}/${RECORD}`
    if (theirs[name] && theirs[name] !== run.published.state) return { removed: [], reason: 'remote-ahead' }
    const removed = Object.keys(theirs)
    if (removed.length) await runRemote(context, ['push', '--quiet', remote, '--delete', ...removed])
    return { removed }
  } catch (error) { return { removed: [], reason: 'push-failed', error: reason(error) } }
}

// The experiment journal of one improvement problem (skills/gusta-self-improve-remote/scripts/experiment.mjs):
// an append-only JSONL whose baseline chain the next attempt needs, on whichever device makes it. Its remote
// copy is refs/gusta/journal/<file name>, one parentless commit. The side that holds every line of the other
// and more is the newer one: this device's new lines go up, the remote's come down, and two files that each
// hold a line the other lacks are both left as they are. context.copy: SETTINGS session-push.
export async function syncJournal(context, file) {
  const { root, remote } = context, name = path.basename(file, '.jsonl')
  if (!file.endsWith('.jsonl') || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) fail('기록 파일 이름은 <영숫자·밑줄·하이픈>.jsonl로 지으세요: 원격 사본을 그 이름으로 찾습니다.', [file])
  const mine = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
  if (mine && !mine.endsWith('\n')) fail('기록의 마지막 줄이 끝나지 않았습니다. 쓰는 중이면 끝난 뒤 다시 실행하세요.', [file])
  if (!remote) return { pushed: false, reason: 'no-remote' }
  if (!context.copy) return { pushed: false, reason: 'push-disabled', remote }
  const ref = `refs/gusta/journal/${name}`, next = `vibe yammy journal --file ${file}`
  try {
    const there = (await listRemote(context, ref))[ref] ?? null
    let theirs = ''
    if (there) {
      await runRemote(context, ['fetch', '--quiet', '--no-tags', remote, `+${ref}:refs/gusta/remotes/${remote}/journal/${name}`])
      theirs = await git(root, ['show', `${there}:journal.jsonl`])
    }
    const rows = (body) => body.split('\n').length - 1
    if (theirs === mine) return there ? { pushed: true, remote, state: there, lines: rows(mine) } : { pushed: false, reason: 'no-journal', remote }
    if (theirs.startsWith(mine)) {
      // The recorder appends under this lock: a file replaced meanwhile would take its row out of the chain.
      if (await access(`${file}.lock`).then(() => true, () => false)) fail('기록을 쓰는 중입니다. 끝난 뒤 다시 실행하세요.', [`${file}.lock`])
      const temporary = `${file}.${process.pid}.tmp`
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(temporary, theirs)
      await rename(temporary, file)
      return { pushed: true, remote, state: there, lines: rows(theirs), restored: rows(theirs) - rows(mine) }
    }
    if (!mine.startsWith(theirs)) fail(`원격 ${remote}의 같은 이름 기록(${name})과 이 파일이 서로 다른 줄을 갖고 있어 어느 쪽도 바꾸지 않았습니다. 다른 문제의 기록이면 파일 이름을 바꾸세요. 같은 문제면 이 파일을 다른 이름으로 옮기고 다시 실행해 원격 기록을 받은 뒤, 빠진 시도를 그 기준선에서 다시 기록하세요.`, [file])
    await refuseSecrets(root, mine, '실험 기록')
    const state = (await git(root, ['commit-tree', await fileTree(root, 'journal.jsonl', mine), '-m', `journal ${name}: ${rows(mine)} attempts`])).trim()
    await runRemote(context, ['push', '--quiet', '--no-follow-tags', `--force-with-lease=${ref}:${there ?? ''}`, remote, `${state}:${ref}`])
    return { pushed: true, remote, state, lines: rows(mine) }
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    return { pushed: false, reason: 'push-failed', remote, error: reason(error), next }
  }
}
