import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { rm, writeFile, chmod, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { refusedGit } from './helpers/project-user.mjs'
import { leakedCommits } from '../src/secret-guard.mjs'
import { publishSessionBranch } from '../src/session-publish.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'

const secrets = [{ id: 'api', value: SECRET }]
const head = (root) => git(root, 'rev-parse', 'HEAD')
async function commit(root, files, message = 'change') {
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(root, file), content)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', message)
  return head(root)
}
const objectFile = (root, oid) => path.join(root, '.git/objects', oid.slice(0, 2), oid.slice(2))
// A commit of raw index entries, for what a working tree cannot hold everywhere.
async function commitEntry(root, mode, oid, name) {
  await new Promise((resolve, reject) => execFile('git', ['-C', root, 'update-index', '-z', '--index-info'], (error) => error ? reject(error) : resolve())
    .stdin.end(Buffer.concat([Buffer.from(`${mode} ${oid}\t`), Buffer.from(name), Buffer.from([0])])))
  await git(root, 'commit', '-qm', 'entry')
  return head(root)
}

for (const [state, damage] of [
  ['missing', (file) => rm(file, { force: true })],
  ['damaged', async (file) => { await chmod(file, 0o644); await writeFile(file, 'not an object') }],
]) test(`a ${state} blob ends the check with an error that names the commit and no value`, async (t) => {
  const { root } = await fixture(t, 1), from = await head(root)
  await commit(root, { 'clean.txt': 'clean\n' })
  const leaking = await commit(root, { [`${SECRET}.txt`]: `key=${SECRET}\n` })
  await commit(root, { 'later.txt': 'later\n' })
  assert.deepEqual((await leakedCommits(root, from, 'HEAD', secrets)).map((entry) => entry.commit), [leaking])
  await damage(objectFile(root, await git(root, 'rev-parse', `${leaking}:${SECRET}.txt`)))
  await assert.rejects(leakedCommits(root, from, 'HEAD', secrets), (error) => {
    assert.match(error.message, new RegExp(`${leaking.slice(0, 12)}.*\\[secret:api\\]\\.txt.*: .+`))
    assert.ok(!error.message.includes(SECRET))
    return true
  })
})

test('a Git that cannot start or stops half way ends the check with an error', { skip: process.platform === 'win32' }, async (t) => {
  const { root, temporary } = await fixture(t, 1), from = await head(root)
  await commit(root, { 'one.txt': 'one\n', 'two.txt': `key=${SECRET}\n` })
  const bin = path.join(temporary, 'bin'), saved = process.env.PATH
  const real = (await execute('sh', ['-c', 'command -v git'])).stdout.trim()
  await mkdir(bin)
  t.after(() => { process.env.PATH = saved })
  for (const answer of ['exit 0', 'exit 3', `"${real}" "$@" | head -c 60; exit 0`]) {
    await writeFile(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *cat-file*) ${answer};; *) exec "${real}" "$@";; esac\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${saved}`
    await assert.rejects(leakedCommits(root, from, 'HEAD', secrets), /secret 값 검사를 끝내지 못했습니다/, answer)
    process.env.PATH = saved
  }
})

test('an unreadable blob publishes nothing', async (t) => {
  const { root, temporary } = await fixture(t, 1), remote = path.join(temporary, 'origin.git'), saved = process.env.GUSTA_SECRETS_HOME
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'main')
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  t.after(() => { if (saved === undefined) delete process.env.GUSTA_SECRETS_HOME; else process.env.GUSTA_SECRETS_HOME = saved })
  await toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  await git(root, 'switch', '-qc', 'work')
  await commit(root, { 'key.txt': `key=${SECRET}\n` })
  await rm(objectFile(root, await git(root, 'rev-parse', 'HEAD:key.txt')), { force: true })
  const pushes = []
  const result = await publishSessionBranch({ root, remote: 'origin', branch: 'work', branches: { sessionPush: true } },
    { remote: async (args) => { pushes.push(args[0]); return '' } })
  assert.equal(result.pushed, false)
  assert.match(result.error, /secret 값 검사를 끝내지 못했습니다/)
  assert.deepEqual(pushes, ['ls-remote'])
})

test('a submodule has no content and passes; a path deleted in a merge does too', async (t) => {
  const { root } = await fixture(t, 1), from = await head(root)
  await commitEntry(root, '160000', '1234567890123456789012345678901234567890', 'module')
  await git(root, 'reset', '-q', '--hard')
  await commit(root, { 'gone.txt': 'base\n' })
  await git(root, 'switch', '-qc', 'side'); await commit(root, { 'gone.txt': 'side\n' })
  await git(root, 'switch', '-q', 'main'); await commit(root, { 'gone.txt': 'main\n' })
  await git(root, 'merge', '-q', '--no-commit', 'side').catch(() => {})
  await git(root, 'rm', '-qf', 'gone.txt'); await git(root, 'commit', '-qm', 'merge')
  assert.deepEqual(await leakedCommits(root, from, 'HEAD', secrets), [])
})

test('a merge is read by its own resolution', async (t) => {
  const { root } = await fixture(t, 1), base = await commit(root, { 'same.txt': 'base\n' })
  await git(root, 'switch', '-qc', 'side'); await commit(root, { 'same.txt': 'side\n', 'side.txt': 'side\n' })
  await git(root, 'switch', '-q', 'main'); await commit(root, { 'same.txt': 'main\n' })
  await git(root, 'merge', '-q', '--no-commit', 'side').catch(() => {})
  const merge = await commit(root, { 'same.txt': `key=${SECRET}\n` })
  assert.deepEqual(await leakedCommits(root, base, 'HEAD', secrets), [{ commit: merge, ids: ['api'], files: ['same.txt'] }])
})

test('a value is found wherever the pieces that are read divide it, and only in the file that holds it', async (t) => {
  const { root } = await fixture(t, 1), from = await head(root), half = Math.floor(SECRET.length / 2), files = {}
  // Around the usual sizes of a piece: 4, 8, 64 and 128 KiB.
  for (const size of [4096, 8192, 65536, 131072]) for (const shift of [-SECRET.length, -half, -1, 0]) {
    const content = Buffer.alloc(size * 2 + 100, 0x41); content.write(SECRET, size + shift)
    files[`at-${size}${shift}.bin`] = content
  }
  // The first half ends one file and the second half begins the next one that is read.
  Object.assign(files, { 'z-1.txt': SECRET.slice(0, half), 'z-2.txt': SECRET.slice(half), 'z-empty.txt': '', 'z-last.txt': SECRET })
  const made = await commit(root, files), [entry] = await leakedCommits(root, from, made, secrets)
  assert.deepEqual([...entry.files].sort(), Object.keys(files).filter((file) => file.startsWith('at-') || file === 'z-last.txt').sort())
})

test('names with line feeds or bytes that are no UTF-8 are read, and one blob counts for every commit and name', async (t) => {
  const { root } = await fixture(t, 1), from = await head(root)
  await writeFile(path.join(root, 'value.tmp'), `key=${SECRET}\n`)
  const oid = await git(root, 'hash-object', '-w', 'value.tmp')
  const first = await commitEntry(root, '100644', oid, 'line\nfeed\n:000000.txt'), second = await commitEntry(root, '100644', oid, Buffer.from([0x61, 0xe9, 0x62]))
  assert.deepEqual(await leakedCommits(root, from, 'HEAD', secrets), [
    { commit: first, ids: ['api'], files: ['line\nfeed\n:000000.txt'] },
    { commit: second, ids: ['api'], files: ['a\ufffdb'] },
  ])
})

test('in a folder of the project user the content is read as that user', { skip: process.platform !== 'linux' }, async (t) => {
  const { root } = await fixture(t, 1), from = await head(root), leaking = await commit(root, { 'key.txt': `key=${SECRET}\n` })
  const received = refusedGit(t)
  assert.deepEqual(await leakedCommits(root, from, leaking, secrets), [{ commit: leaking, ids: ['api'], files: ['key.txt'] }])
  assert.ok(received().some((line) => line.endsWith('cat-file --batch')))
})
