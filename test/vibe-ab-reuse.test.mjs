import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, machines, git, execute, signedIn } from './helpers/vibe-fixture.mjs'
import { abStart, abRun, abKeep, abStatus, abResume } from '../src/vibe-ab.mjs'
import { effectiveSettings, configEntries, parseSettings } from '../src/settings.mjs'

const host = fn => ({
  inspect: async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] }),
  catalog: signedIn,
  flags: async () => [],
  execute: async ({ job }) => {
    const name = job.workspace.slice(-1)
    const result = await fn(name, job.workspace, job.prompt)
    return { outcome: 'completed', summary: name, view: 'home', path: '', ...result }
  },
})
async function prepare(root, temporary, slug) {
  const promptDir = path.join(temporary, 'approaches')
  await mkdir(promptDir)
  for (const name of 'abcd') await writeFile(path.join(promptDir, name + '.md'), 'Approach ' + name)
  await writeFile(path.join(root, 'api.ts'), 'private line\nexport type Value = string\nend line\n')
  await writeFile(path.join(root, 'extra.ts'), 'export type Key = number\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'contracts')
  return { targetRoot: root, slug, all: true, promptDir }
}

test('comparison priorities inherit globally and override once. CLI selects exact lines at the pinned commit', async t => {
  const global = '# SETTINGS\n- ab-mode: tokens'
  assert.equal(effectiveSettings(null, null, global).settings.find(s => s.key === 'ab-mode').value, 'tokens')
  const entry = configEntries(effectiveSettings('# SETTINGS\n- ab-mode: speed', null, global), false).find(s => s.key === 'ab-mode')
  assert.deepEqual([entry.value, entry.choices], ['speed', ['speed', 'balanced', 'tokens']])
  assert.match(parseSettings('# SETTINGS\n- ab-mode: low').errors[0], /speed\|balanced\|tokens/)
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'ranges')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const start = await execute(process.execPath, [cli, 'vibe', 'ab', 'start', 'ranges', '--target', root,
    '--context', 'api.ts:2-2', '--context=extra.ts', '--context', 'api.ts:2-2', '--json'])
  assert.equal(JSON.parse(start.stdout).mode, 'balanced')
  await writeFile(path.join(root, 'api.ts'), 'newer checkout\n')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- ab-mode: tokens\n')
  const prompts = {}
  const ran = await abRun(opts, host(async (name, dir, prompt) => { prompts[name] = prompt }))
  assert.equal(ran.mode, 'balanced')
  for (const text of Object.values(prompts)) {
    assert.match(text, /export type Value = string[\s\S]+export type Key = number/)
    assert.equal(text.split('export type Value').length, 2)
    assert.doesNotMatch(text, /private line|end line|newer checkout/)
  }
  assert.equal(prompts.a.split('Variant a')[0], prompts.b.split('Variant b')[0])
  const followUpFile = path.join(opts.promptDir, 'a.md')
  await abRun({ targetRoot: root, slug: opts.slug, variant: 'a', followUpFile }, host(async (name, dir, prompt) => {
    assert.doesNotMatch(prompt, /export type/)
  }))
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'settings')
  assert.equal((await abStart({ targetRoot: root, slug: 'override', mode: 'speed' })).mode, 'speed')
  assert.equal((await abStart({ targetRoot: root, slug: 'next' })).mode, 'tokens')
})

test('tokens launches independent variants together, only the recipient waits. keep drops mock and unrelated code', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'subset')
  const scaffoldPrompt = path.join(opts.promptDir, 'a.md')
  const start = await abStart({ ...opts, mode: 'tokens', variants: 4, scaffoldPrompt },
    host((name, dir) => writeFile(path.join(dir, 'mock.json'), '[]')))
  const active = [], prompts = {}
  let release
  const allIndependent = new Promise(resolve => { release = resolve })
  const timer = setTimeout(release, 10000)
  t.after(() => clearTimeout(timer))
  const result = await abRun({ ...opts, share: ['a:c:lib/value.ts'] }, host(async (name, dir, prompt) => {
    active.push(name)
    prompts[name] = prompt
    if (active.length === 3) release()
    if (name === 'a') {
      await allIndependent
      await mkdir(path.join(dir, 'lib'))
      await writeFile(path.join(dir, 'lib/value.ts'), 'export const value = 1\n')
    } else if (name === 'c') {
      assert.equal(await readFile(path.join(dir, 'lib/value.ts'), 'utf8'), 'export const value = 1\n')
      await assert.rejects(access(path.join(dir, 'a.ts')))
    } else await assert.rejects(access(path.join(dir, 'lib/value.ts')))
    await writeFile(path.join(dir, name + '.ts'), name)
  }))
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(active.length, 4)
  assert.deepEqual(active.slice(0, 3).sort(), ['a', 'b', 'd'])
  assert.match(prompts.a, /independent new files.*lib\/value.ts/)
  assert.match(prompts.c, /Already copied.*lib\/value.ts/)
  assert.doesNotMatch(prompts.b + prompts.d, /value\.ts/)
  const [a, , c] = result.variants
  assert.deepEqual(c.transfers, [{ from: 'a', file: 'lib/value.ts', commit: a.commit }])
  assert.equal(await git(root, 'rev-parse', a.commit + ':lib/value.ts'), await git(root, 'rev-parse', c.commit + ':lib/value.ts'))
  await writeFile(path.join(start.variants[0].path, 'lib/value.ts'), 'changed')
  await git(start.variants[0].path, 'commit', '-qam', 'later')
  const kept = await abKeep({ targetRoot: root, slug: opts.slug, variant: 'c' })
  assert.equal(await git(root, 'diff', '--name-only', kept.base, kept.commit), 'c.ts\nlib/value.ts')
  assert.equal(await git(root, 'show', kept.commit + ':lib/value.ts'), 'export const value = 1')
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('invalid selectors and plans are rejected before model work or unsafe file writes', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'plan')
  await writeFile(path.join(root, 'large.ts'), 'x'.repeat(8193))
  await writeFile(path.join(root, 'binary'), Buffer.from([0, 1, 2]))
  await symlink('api.ts', path.join(root, 'link'))
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'edge cases')
  for (const file of ['../file', '/tmp/other', '.env', 'link', 'large.ts', 'binary', 'api.ts:2-1', 'api.ts:2-4', 'missing']) {
    await assert.rejects(abStart({ ...opts, context: [file] }))
  }
  await assert.rejects(abStart({ ...opts, mode: 'speed', context: ['api.ts'] }), /--context/)
  await assert.rejects(abStart({ ...opts, mode: 'other' }), /--mode/)
  await abStart({ ...opts, mode: 'tokens', variants: 4 })
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  await assert.rejects(execute(process.execPath, [cli, 'vibe', 'ab', 'run', opts.slug, '--target', root,
    '--all', '--prompt-dir', opts.promptDir, '--share', 'a:c:shared.ts', '--share', 'b:c:shared.ts', '--json']),
    error => /겹칩니다/.test(error.stdout + error.stderr))
  let runs = 0
  const deps = host(async () => { runs++ })
  for (const share of [['a:b:api.ts'], ['a:c:../outside'], ['a:c:.git/config'], ['a:c:spec/file'], ['a:a:name'], ['e:a:name'],
    ['a:c:p', 'b:c:p'], ['a:c:p', 'b:c:p/file'], ['a:b:p', 'b:a:q'], ['a:b:p', 'b:c:q']]) {
    await assert.rejects(abRun({ ...opts, share }, deps), /--share/)
  }
  for (const mode of ['balanced', 'speed']) {
    const slug = mode
    await abStart({ ...opts, slug, mode })
    await assert.rejects(abRun({ ...opts, slug, share: ['a:b:module.js'] }, deps), /tokens/)
  }
  assert.equal(runs, 0)
})

test('only a completed regular file is reused. missing, blocked and symlink donors leave recipients independent', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'partial')
  await abStart({ ...opts, mode: 'tokens', variants: 4 })
  const share = ['a:c:item.js', 'b:c:missing.js', 'b:c:link.js', 'b:d:ok.js', 'b:c:ok.js']
  const ran = await abRun({ ...opts, share }, host(async (name, dir, prompt) => {
    if (name === 'a') {
      await writeFile(path.join(dir, 'item.js'), 'unfinished')
      return { outcome: 'blocked' }
    }
    if (name === 'b') {
      await symlink('api.ts', path.join(dir, 'link.js'))
      await writeFile(path.join(dir, 'ok.js'), 'complete')
    } else {
      if (name === 'c') assert.match(prompt, /Implement independently/)
      for (const file of ['item.js', 'link.js', 'missing.js']) await assert.rejects(access(path.join(dir, file)))
      assert.equal(await readFile(path.join(dir, 'ok.js'), 'utf8'), 'complete')
    }
  }))
  assert.deepEqual(ran.variants.map(v => v.ok), [false, true, true, true])
  assert.deepEqual(ran.variants[2].transfers.map(t => t.skipped), ['source-unavailable', 'source-not-text-or-missing', 'source-not-text-or-missing', undefined])
  await assert.rejects(abRun({ ...opts, share }, host(async () => {})), /첫 구현/)
})

test('a resumed comparison retains the priority, selectors and transfer provenance but never embeds source excerpts', async t => {
  const { a, b, temporary, remote } = await machines(t)
  const opts = await prepare(a, temporary, 'remote')
  await abStart({ ...opts, mode: 'tokens', context: ['api.ts:2-2'] })
  const other = { ...opts, targetRoot: b }
  const resumed = await abResume(other)
  assert.deepEqual([resumed.mode, resumed.context], ['tokens', ['api.ts:2-2']])
  const result = await abRun({ ...other, share: ['b:a:partial.ts'] }, host(async (name, dir, prompt) => {
    assert.match(prompt, /export type Value/)
    if (name === 'b') await writeFile(path.join(dir, 'partial.ts'), 'stable')
  }))
  assert.ok(result.ok && result.published.pushed)
  assert.doesNotMatch(await git(remote, 'show', 'ab/remote/record:record.json'), /export type Value|stable|private line/)
  await abResume(opts)
  const status = await abStatus(opts)
  assert.equal(status.mode, 'tokens')
  assert.deepEqual(status.variants[0].transfers, result.variants[0].transfers)
  assert.equal(await readFile(path.join(status.variants[0].path, 'partial.ts'), 'utf8'), 'stable')
})

test('pre-existing edits stop a share before any session. edits made during the wait also survive', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'protect')
  const { variants } = await abStart({ ...opts, mode: 'tokens' })
  const share = ['a:b:common.js']
  const file = path.join(variants[1].path, 'api.ts')
  await writeFile(file, 'early')
  await assert.rejects(abRun({ ...opts, share }, host(async () => assert.fail())), /변형 b의 기준/)
  assert.equal(await readFile(file, 'utf8'), 'early')
  await git(variants[1].path, 'restore', '--', 'api.ts')
  const ran = await abRun({ ...opts, share }, host(async (name, dir) => {
    assert.equal(name, 'a')
    await writeFile(file, 'late')
    await writeFile(path.join(dir, 'common.js'), 'shared')
  }))
  assert.match(ran.variants[1].error, /변형 b의 기준/)
  assert.equal(await readFile(file, 'utf8'), 'late')
  await assert.rejects(access(path.join(variants[1].path, 'common.js')))
})

test('refuses to copy into an ignored file or through an ignored symlink in the receiving worktree', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'ignored')
  const { variants } = await abStart({ ...opts, mode: 'tokens' })
  const target = variants[1].path
  await writeFile(path.join(root, '.git/info/exclude'), '/existing.js\n/linked\n')
  await writeFile(path.join(target, 'existing.js'), 'preserve')
  await symlink(temporary, path.join(target, 'linked'))
  const result = await abRun({ ...opts, share: ['a:b:existing.js', 'a:b:linked/other.js'] }, host(async (name, dir) => {
    if (name !== 'a') return
    await mkdir(path.join(dir, 'linked'))
    await writeFile(path.join(dir, 'linked/other.js'), 'outside')
    await writeFile(path.join(dir, 'existing.js'), 'overwrite')
    // The fake provider stages ignored sources only in its own worktree.
    await git(dir, 'add', '-f', '--', 'linked/other.js', 'existing.js')
  }))
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(result.variants[1].transfers.map(t => t.skipped), ['destination-unavailable', 'destination-unavailable'])
  assert.equal(await readFile(path.join(target, 'existing.js'), 'utf8'), 'preserve')
  await assert.rejects(access(path.join(temporary, 'other.js')))
})

test('sharing refuses detached HEAD and rechecks the recipient branch after the producer finishes', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'switch')
  const { variants: [, receiver] } = await abStart({ ...opts, mode: 'tokens' })
  const share = { ...opts, share: ['a:b:shared.ts'] }
  const before = await git(receiver.path, 'rev-parse', 'HEAD')
  await git(receiver.path, 'switch', '--detach')
  await assert.rejects(abRun(share, host(() => assert.fail())), /브랜치가 바뀌었습니다/)
  await git(receiver.path, 'switch', receiver.branch)
  const called = []
  const result = await abRun(share, host(async (name, dir) => {
    called.push(name)
    await git(receiver.path, 'switch', '-qc', 'unrelated')
    await writeFile(path.join(dir, 'shared.ts'), 'export const shared = true')
  }))
  assert.deepEqual(called, ['a'])
  assert.match(result.variants[1].error, /브랜치가 바뀌었습니다/)
  assert.equal(await git(receiver.path, 'rev-parse', 'HEAD'), before)
  await assert.rejects(access(path.join(receiver.path, 'shared.ts')), { code: 'ENOENT' })
})

test('normal and interrupted sessions leave edits uncommitted on an unexpected branch', async t => {
  const { root, temporary } = await fixture(t)
  const opts = await prepare(root, temporary, 'other')
  const { variants } = await abStart(opts)
  const before = await git(root, 'rev-parse', 'HEAD')
  const result = await abRun(opts, host(async (name, dir) => {
    await git(dir, 'switch', '-qc', 'other-' + name)
    await writeFile(path.join(dir, 'pending.txt'), 'keep')
    if (name === 'b') throw new Error('interrupted')
  }))
  assert.match(result.variants[0].error, /브랜치가 바뀌었습니다/)
  assert.match(result.variants[1].error, /interrupted/)
  for (const variant of variants) {
    assert.equal(await git(variant.path, 'rev-parse', 'HEAD'), before)
    assert.equal(await git(variant.path, 'status', '--porcelain'), '?? pending.txt')
  }
})
