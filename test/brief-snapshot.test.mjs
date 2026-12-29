import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { briefCommand, briefSnapshot } from '../src/brief-delivery.mjs'
import { vibeBrief, renderBriefView } from '../src/vibe-brief.mjs'
import { vibeBeat } from '../src/vibe.mjs'
import { vibeInbox, vibeLog } from '../src/vibe-inbox.mjs'
import { said } from './helpers/inbox.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

// One task cites ARCH-1, which delegates to a domain of six rules, requires one decision, names a
// rejected one and is a revision ahead of the task's base: every collection but referrers has an entry.
async function project(t) {
  const { root, arch } = await fixture(t, 1)
  const put = (name, text) => writeFile(path.join(root, 'spec/ssot', `${name}.md`), text)
  await put('ARCH', arch.replace('> r1 |', '> r2 |').replace('runtime: node', 'runtime: node →=MORE →!SIDE-1 SIDE-2')
    .replace('- r1 261019 initial', '- r2 261020 ARCH-1 now delegates\n- r1 261019 initial'))
  await put('MORE', `# MORE\n> r1\n\n## decisions\n${Array.from({ length: 6 }, (_, i) => `- MORE-${i + 1} [o] Rule ${i + 1}`).join('\n')}\n\n## constraints\n- Only on request\n\n## chg\n- r1 261019 initial\n`)
  await put('SIDE', '# SIDE\n> r1\n\n## decisions\n- SIDE-1 [o] Needed\n- SIDE-2 [x] Dropped\n\n## chg\n- r1 261019 initial\n')
  await git(root, 'add', 'spec')
  await git(root, 'commit', '-qm', 'graph')
  const brief = (options) => vibeBrief({ targetRoot: root, task: 'T001', ...options })
  return { root, brief, head: await git(root, 'rev-parse', 'HEAD'),
    // The `next` line of a text page, and a printed command run the way a session runs it.
    next: async (options) => renderBriefView(await brief({ json: false, ...options })).match(/^next: (.+)$/m)[1],
    follow: async (command) => (await execute(process.execPath, [cli, ...command.split(' '), '--target', root])).stdout,
    edit: async (file, change) => writeFile(path.join(root, file), change(await readFile(path.join(root, file), 'utf8'))),
    code: async () => {
      await mkdir(path.join(root, 'src'), { recursive: true })
      await writeFile(path.join(root, 'src/unrelated.js'), `// ${await git(root, 'rev-parse', 'HEAD')}\n`)
      await git(root, 'add', 'src')
      await git(root, 'commit', '-qm', 'unrelated code')
    } }
}
const refused = (error) => /원본이 변경/.test(error.stdout ?? error.message)

test('a pinned page survives commits that only move the coordination branch and is refused once a served inbox line changes', async (t) => {
  const { root, head, brief, next, follow } = await project(t)
  const session = { targetRoot: root, tag: 'aaaa' }
  await vibeBeat({ ...session, mode: 'autopilot' })
  const first = await brief({ ref: head })
  const page = await next({ ref: head, only: 'MORE', limit: 2 })
  const summary = await next({ ref: head, summary: true })
  assert.ok(page.includes(`--ref ${head} --snapshot ${briefSnapshot(first)} `))

  // The unit's own log line, another session's beat, an inbox line this brief does not serve.
  await vibeLog({ ...session, text: 'half-way' })
  await vibeBeat({ targetRoot: root, tag: 'bbbb', mode: 'pair' })
  await vibeInbox({ ...session, step: 'add', kind: 'suggest', ...said('consider a follow-up') })
  const moved = await brief({ ref: head })
  assert.notEqual(moved.source.inbox.commit, first.source.inbox.commit)
  assert.deepEqual(moved.inbox, first.inbox)
  assert.equal(briefSnapshot(moved), briefSnapshot(first))
  const second = await follow(page)
  assert.match(second, /decisions: 2 of 6 at 2\n## MORE-3 /)
  assert.match(second, /^next: .* --only MORE --offset 4 --limit 2$/m)
  assert.match(await follow(summary), /view:page .* at 0\n/)

  await vibeInbox({ ...session, step: 'add', kind: 'parked', ref: ['ARCH-1'], ...said('hold for the owner') })
  const held = await brief({ ref: head })
  assert.equal(held.inbox.length, 1)
  assert.notEqual(briefSnapshot(held), briefSnapshot(first))
  await assert.rejects(follow(page), refused)
  await assert.rejects(brief({ ref: head, summary: true, snapshot: briefSnapshot(first) }), refused)
})

test('a working-tree snapshot survives a commit outside spec that a --ref snapshot does not, and is refused after a spec edit', async (t) => {
  const { brief, next, follow, edit, code, root } = await project(t)
  const first = await brief(), snapshot = briefSnapshot(first)
  const page = await next({ only: 'MORE', limit: 2 })
  assert.ok(page.includes(` --snapshot ${snapshot} `) && !page.includes('--ref'))
  await code()
  const moved = await brief()
  assert.notEqual(moved.source.head, first.source.head)
  assert.notEqual(moved.commit, first.commit)
  assert.equal(briefSnapshot(moved), snapshot)
  assert.match(await follow(page), /decisions: 2 of 6 at 2\n## MORE-3 /)
  // A --ref read stays bound to its commit: the same spec bytes at the next commit are another snapshot.
  const pinned = (await brief({ ref: first.source.head, summary: true })).snapshot
  await assert.rejects(brief({ ref: moved.source.head, summary: true, snapshot: pinned }), refused)

  // One byte of a decision, then of the task. The same bytes give the same snapshot again.
  await edit('spec/ssot/MORE.md', (text) => text.replace('Rule 3', 'Rule 3.'))
  await assert.rejects(follow(page), refused)
  await git(root, 'checkout', '--', 'spec')
  assert.equal((await brief({ snapshot, only: 'MORE', offset: 2, limit: 2 })).entries[0].id, 'MORE-3')
  await edit('spec/tasks/T001.example.md', (text) => text.replace('Fix example.', 'Fix example!'))
  await assert.rejects(brief({ snapshot, only: 'MORE' }), refused)

  // A dirty spec tree has no commit to read from: the snapshot is its only read command.
  const dirty = briefCommand(await brief())
  assert.match(dirty, /^vibe brief T001 --snapshot [0-9a-f]{64}$/)
  await code()
  assert.match(await follow(`${dirty} --only MORE-1`), /## MORE-1 /)
  await edit('spec/tasks/T001.example.md', (text) => `${text}\n`)
  await assert.rejects(brief({ snapshot: dirty.split(' ').at(-1), only: 'MORE-1' }), refused)
})

// Every leaf of a brief; an empty collection counts as one (gaining an entry is its change).
function* leaves(value, at = []) {
  const keys = value !== null && typeof value === 'object' ? Object.keys(value) : null
  if (!keys?.length) yield at
  else for (const key of keys) yield* leaves(value[key], [...at, key])
}
function changedAt(brief, at) {
  const copy = structuredClone(brief)
  const holder = at.slice(0, -1).reduce((value, key) => value[key], copy), key = at.at(-1), value = holder[key]
  holder[key] = Array.isArray(value) ? ['added'] : typeof value === 'string' ? `${value}x` : typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? !value : 'set'
  return copy
}

test('the snapshot covers every served field and leaves out only the coordination commit and a working tree HEAD', async (t) => {
  const { head, brief: read, edit } = await project(t)
  // A line only the working tree's STATE still holds: that read counts it in source.inbox.state.
  await edit('spec/STATE.md', (text) => `${text}\n## inbox\n- 261019 suggest T001: an older line\n`)
  const coordination = { branch: 'shared', commit: 'c'.repeat(40), inbox: ['- 261019 parked ARCH-1: hold for the owner'] }
  for (const [brief, unhashed] of [
    [await read({ coordination, ref: head }), ['source.inbox.commit']],
    [await read({ coordination }), ['commit', 'source.head', 'source.inbox.commit']],
  ]) {
    for (const key of ['tasks', 'decisions', 'sections', 'domains', 'history', 'inbox', 'issues']) assert.ok(brief[key].length, key)
    assert.ok(brief.refs.rejected.length && brief.verify.task.length && brief.scope && brief.always && brief.freshness[0].stale)
    assert.equal(brief.source.inbox.state, brief.source.commit ? undefined : 1)
    const snapshot = briefSnapshot(brief), paths = [...leaves(brief)]
    for (const key of ['referrers', 'refs', 'verify', 'scope', 'always', 'task', 'size']) assert.ok(paths.some((at) => at[0] === key), key)
    assert.deepEqual(paths.filter((at) => briefSnapshot(changedAt(brief, at)) === snapshot).map((at) => at.join('.')).sort(), unhashed)
    // The page a session reads names the same snapshot whichever branch commit the inbox came from.
    const view = await read({ ref: brief.source.commit ?? undefined, summary: true, coordination: { ...coordination, commit: 'd'.repeat(40) } })
    assert.equal(view.snapshot, snapshot)
  }
})
