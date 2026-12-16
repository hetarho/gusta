import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, rm, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { machines, fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { vibeDesign } from '../src/vibe-design.mjs'
import { vibeStatus } from '../src/vibe.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const exists = (file) => access(file).then(() => true, () => false)
const design = (root, step, options = {}) => vibeDesign({ targetRoot: root, step, ...options })
const refs = async (root, prefix) => (await git(root, 'for-each-ref', '--format=%(refname)', prefix)).split('\n').filter(Boolean)
const status = async (root) => (await git(root, 'status', '--porcelain', '--untracked-files=all')).split('\n').sort()
const record = async (root, ref) => JSON.parse((await git(root, 'log', '-1', '--format=%B', ref)).split('\n').find((line) => line.startsWith('gusta-design: ')).slice('gusta-design: '.length))
const REF = 'refs/gusta/design/k3f9'

test('a design stopped on one device goes on from another: same tag, same uncommitted edits, design open — and no commit on a code branch', async (t) => {
  const { a, b, remote } = await machines(t)
  const main = await git(a, 'rev-parse', 'HEAD')
  const started = await design(a, 'start', { tag: 'k3f9', scope: 'landing hero' })
  assert.deepEqual([started.resumed, started.switched.to, started.published.pushed, started.design.published], [false, 'design/k3f9', true, 'origin'])
  // One round: a tracked file edited, one deleted, two new ones.
  await writeFile(path.join(a, 'spec/FORMAT.md'), '# FORMAT\nedited\n')
  await rm(path.join(a, 'spec/tasks/T002.second.md'))
  await writeFile(path.join(a, 'app.css'), 'h1 { color: tomato }\n')
  await writeFile(path.join(a, 'old.css'), 'h2 {}\n')
  const saved = await design(a, 'save')
  assert.deepEqual([saved.ok, saved.changed, saved.published.pushed, saved.published.ref], [true, true, true, REF])
  assert.equal(await git(remote, 'rev-parse', REF), saved.commit)
  // The edits stay uncommitted, and nothing but the snapshot ref reached the remote.
  assert.equal(await git(a, 'rev-parse', 'HEAD'), main)
  assert.equal((await status(a)).length, 4)
  assert.deepEqual(await refs(remote, 'refs/heads'), ['refs/heads/main'])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/main'), main)
  // A save with nothing new is the same snapshot.
  assert.deepEqual(await design(a, 'save').then((again) => [again.changed, again.commit, again.published.pushed]), [false, saved.commit, true])

  // The other device: a new design is not started over the stopped one, and its tag brings it here.
  const refused = await design(b, 'start', { tag: 'zz99', scope: 'pricing' }).catch((error) => error)
  assert.match(refused.message, /다른 기기에서 멈춘 디자인이 원격 origin에 있습니다.*vibe design start --tag/)
  assert.match(refused.details.join('\n'), /^k3f9 {2}landing hero {2}\(/)
  assert.equal((await design(b, 'status')).design, null)
  const resumed = await design(b, 'start', { tag: 'k3f9' })
  assert.deepEqual([resumed.resumed, resumed.restored.branch, resumed.restored.commit, resumed.restored.files, resumed.restored.remote], [true, 'design/k3f9', saved.commit, 4, 'origin'])
  assert.deepEqual([resumed.design.tag, resumed.design.scope, resumed.design.since], ['k3f9', 'landing hero', started.design.since])
  assert.deepEqual([await git(b, 'rev-parse', 'HEAD'), await git(b, 'symbolic-ref', '--short', 'HEAD')], [main, 'design/k3f9'])
  assert.deepEqual(await status(b), await status(a))
  assert.equal(await readFile(path.join(b, 'app.css'), 'utf8'), 'h1 { color: tomato }\n')
  assert.equal(await readFile(path.join(b, 'spec/FORMAT.md'), 'utf8'), '# FORMAT\nedited\n')
  assert.equal(await exists(path.join(b, 'spec/tasks/T002.second.md')), false)
  assert.equal((await vibeStatus({ targetRoot: b, fetch: false })).route, 'design')
  // It goes on there: an edit, a new file dropped again.
  await writeFile(path.join(b, 'app.css'), 'h1 { color: teal }\n')
  await rm(path.join(b, 'old.css'))
  const next = await design(b, 'save')
  assert.deepEqual([next.published.pushed, await git(remote, 'rev-parse', REF)], [true, next.commit])

  // Back on the first device: its own newer edit is not pushed over the other device's work...
  await writeFile(path.join(a, 'mine.css'), 'p {}\n')
  await assert.rejects(design(a, 'save'), /다른 기기가 이 디자인을 이어 갔습니다.*vibe design start --tag k3f9로 받아서/)
  assert.equal(await git(remote, 'rev-parse', REF), next.commit)
  const both = await design(a, 'start', { tag: 'k3f9' }).catch((error) => error)
  assert.match(both.message, /원격에 없는 디자인 편집이 있고.*자동으로 합치지 않습니다/)
  assert.ok(both.details.includes('mine.css'))
  assert.equal(await readFile(path.join(a, 'app.css'), 'utf8'), 'h1 { color: tomato }\n')
  // ...and once this checkout is back at its last save, it follows.
  await rm(path.join(a, 'mine.css'))
  const followed = await design(a, 'start', { tag: 'k3f9' })
  assert.deepEqual([followed.resumed, followed.restored.commit], [true, next.commit])
  assert.equal(await readFile(path.join(a, 'app.css'), 'utf8'), 'h1 { color: teal }\n')
  assert.equal(await exists(path.join(a, 'old.css')), false)
  assert.deepEqual(await status(a), await status(b))
  assert.deepEqual((await design(a, 'start', { tag: 'k3f9' })).restored, undefined)

  // Ended on one device, it is ended for the other; the last snapshot stays, no longer an open design.
  const ended = await design(a, 'end')
  assert.deepEqual([ended.ended, ended.published.pushed], [true, true])
  assert.equal((await record(remote, REF)).ended, true)
  assert.deepEqual(await refs(a, 'refs/gusta/design'), [])
  await assert.rejects(design(b, 'save'), /이 디자인은 다른 기기에서 끝났습니다.*vibe design end/)
  await assert.rejects(design(b, 'start', { tag: 'k3f9' }), /이 디자인은 다른 기기에서 끝났습니다/)
  assert.deepEqual(await design(b, 'end').then((result) => [result.ended, result.published.reason]), [true, 'ended-elsewhere'])
  await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'design landing hero')
  await git(a, 'switch', '-q', 'main')
  assert.equal((await design(a, 'start', { tag: 'ab12', scope: 'pricing' })).resumed, false)
  await assert.rejects(design(b, 'start', { tag: 'k3f9' }), /끝난 디자인입니다/)
})

test('without a remote, or with session-push off, the design stays on this device and the result says so', async (t) => {
  const { root } = await fixture(t, 1)
  await design(root, 'start', { tag: 'k3f9' })
  await writeFile(path.join(root, 'app.css'), 'h1 {}\n')
  const local = await design(root, 'save')
  assert.deepEqual([local.ok, local.published, local.next], [true, { pushed: false, reason: 'no-remote' }, undefined])
  await assert.rejects(design(root, 'save', { remote: 'nowhere' }), /원격이 없습니다/)
  await design(root, 'end')
  await assert.rejects(design(root, 'save'), /열린 디자인이 없어 저장할 것이 없습니다/)

  const { a, remote } = await machines(t)
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- push: false\n- session-push: false\n'); await git(a, 'add', 'spec/SETTINGS.md'); await git(a, 'commit', '-q', '-m', 'local only')
  const off = await design(a, 'start', { tag: 'k3f9' })
  assert.deepEqual(off.published, { pushed: false, reason: 'push-disabled', remote: 'origin' })
  assert.deepEqual((await design(a, 'save')).published.reason, 'push-disabled')
  assert.deepEqual(await refs(remote, 'refs/gusta'), [])
  assert.deepEqual((await design(a, 'end')).published, undefined)
})

test('a remote that does not answer leaves the snapshot here, says so, and the next save sends it', async (t) => {
  const { a, remote, temporary } = await machines(t)
  await design(a, 'start', { tag: 'k3f9' })
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'gone.git'))
  await writeFile(path.join(a, 'app.css'), 'h1 {}\n')
  const failed = await design(a, 'save')
  assert.deepEqual([failed.ok, failed.published.pushed, failed.published.reason], [true, false, 'push-failed'])
  assert.match(failed.next, /이 기기에만 있다고 사용자에게 알린다/)
  assert.equal((await design(a, 'start', { tag: 'k3f9' })).resumed, true)
  await git(a, 'remote', 'set-url', 'origin', remote)
  const sent = await design(a, 'save')
  assert.deepEqual([sent.changed, sent.published.pushed, await git(remote, 'rev-parse', REF)], [false, true, failed.commit])
})

test('vibe CLI: design save prints the published result; start --new opens beside a design stopped elsewhere', async (t) => {
  const { a, b } = await machines(t)
  const run = (root, ...args) => execute(process.execPath, [cli, 'vibe', 'design', ...args, '--target', root], { encoding: 'utf8' })
  JSON.parse((await run(a, 'start', '--tag', 'k3f9', '--scope', 'hero')).stdout)
  assert.equal(JSON.parse((await run(a, 'save')).stdout).published.pushed, true)
  const refused = await run(b, 'start', '--tag', 'zz99').catch((error) => error)
  assert.equal(refused.code, 1)
  assert.match(JSON.parse(refused.stdout).details[0], /^k3f9 {2}hero/)
  const opened = JSON.parse((await run(b, 'start', '--tag', 'zz99', '--new')).stdout)
  assert.deepEqual([opened.resumed, opened.design.tag, opened.published.pushed], [false, 'zz99', true])
})

test('a toolkit secret never leaves in a design snapshot: an uncommitted file or a scope holding its value is refused', async (t) => {
  const { a, remote, temporary } = await machines(t)
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  await toolkitAdd({ path: KIT, targetRoot: a, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  if (await git(a, 'status', '--porcelain')) { await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'kit') }
  await assert.rejects(design(a, 'start', { tag: 'k3f9', scope: `hero ${SECRET}` }), /디자인 scope에 secret 값이 들어 있어 내보내지 않았습니다/)
  assert.equal((await design(a, 'status')).design, null)
  const started = await design(a, 'start', { tag: 'k3f9', scope: 'hero' })
  assert.equal(started.published.pushed, true)
  await writeFile(path.join(a, 'scratch.txt'), `KEY=${SECRET}\n`)
  await assert.rejects(design(a, 'save'), (error) => { assert.match(error.message, /커밋하지 않은 파일에 secret 값이 있어 디자인을 저장하지 않았습니다/); assert.deepEqual(error.details, ['scratch.txt (secret api)']); return true })
  assert.equal(await git(remote, 'rev-parse', `${REF}^{tree}`), await git(a, 'rev-parse', 'HEAD^{tree}'))
  // Ending still works; the last snapshot it leaves is the one before the value appeared.
  const ended = await design(a, 'end')
  assert.deepEqual([ended.ended, ended.published.pushed], [true, true])
  assert.equal(await git(remote, 'rev-parse', `${REF}^{tree}`), await git(a, 'rev-parse', 'HEAD^{tree}'))
  assert.equal((await record(remote, REF)).ended, true)
})
