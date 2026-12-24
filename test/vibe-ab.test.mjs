import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, access, mkdtemp, mkdir, rm, lstat, readlink, symlink, realpath, stat, readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fixture, git, signedIn } from './helpers/vibe-fixture.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { processAlive } from '../src/loop-control.mjs'
import { projectId } from '../src/hyper-contract.mjs'
import { fakeHyper } from './helpers/fake-hyper.mjs'
import { abStart, abRun, abServe, abExec, abStatus, abKeep, abStop, copyTree, scaffoldWarnings } from '../src/vibe-ab.mjs'
import { renderHub, hubModel, viewPath, createHub, readFeedback, hubMain, refusesFrame } from '../src/vibe-ab-hub.mjs'

const exists = (file) => access(file).then(() => true, () => false)
const providers = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] })
// A fake variant session: edits only its own worktree, streams a transcript and reports what to look at.
const session = (text, viewAt = '') => async ({ job, log }) => {
  log(`{"type":"system","variant":"${text}"}\n`)
  await writeFile(path.join(job.workspace, 'app.js'), `module.exports = ${JSON.stringify(text)}\n`)
  return { outcome: 'completed', summary: `${text} variant`, view: 'home', path: viewAt, usage: { input_tokens: 1, output_tokens: 2 } }
}
const post = (url, body, type = 'application/json') => fetch(url, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) })
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
// A tiny server that answers with the variant's app.js, listening on $PORT.
const SERVER = `node -e "require('http').createServer((q,s)=>s.end(require('./app.js'))).listen(process.env.PORT)"`
const PLAIN = `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT)"`
// A fake scaffold session: fixtures in a new file, wired into the existing data module.
const scaffolding = async ({ job, log }) => {
  log('{"type":"system","scaffold":true}\n')
  await writeFile(path.join(job.workspace, 'fixtures.json'), '{"user":"Ada"}\n')
  await writeFile(path.join(job.workspace, 'data.js'), "module.exports = require('./fixtures.json')\n")
  return { outcome: 'completed', summary: 'fixtures for the profile screen', view: 'profile', path: '/profile', usage: { input_tokens: 1, output_tokens: 1 } }
}
const capture = (jobs, fake) => async (input) => { jobs.push(input.job); return fake(input) }
const noFlags = async () => []
// After hooks run in registration order: the stop goes in before the fixture's cleanup removes the
// record, so a failed assertion cannot leak servers or the hub.
async function project(t, ...slugs) {
  let root = null
  t.after(async () => { for (const slug of root ? slugs : []) await abStop({ targetRoot: root, slug }).catch(() => {}) })
  const made = await fixture(t)
  root = made.root
  return made
}

test('variants get their own branch, worktree, port and host-made commit, then serve side by side', async (t) => {
  const { root, temporary } = await project(t, 'hero')
  await writeFile(path.join(root, '.env.local'), 'SECRET=1\n')
  await writeFile(path.join(root, '.gitignore'), '.env.local\n'); await git(root, 'add', '.gitignore'); await git(root, 'commit', '-q', '-m', 'ignore env')
  const started = await abStart({ targetRoot: root, slug: 'hero', variants: 2, basePort: 4731, copy: ['.env.local'], setup: 'node -e "require(\'fs\').writeFileSync(\'installed\',\'1\')"' })
  assert.equal(started.ok, true); assert.deepEqual(started.variants.map((entry) => entry.variant), ['a', 'b'])
  assert.notEqual(started.variants[0].port, started.variants[1].port)
  for (const entry of started.variants) {
    assert.ok(entry.path.startsWith(path.join(temporary, '.gusta-worktrees')))
    assert.equal(await readFile(path.join(entry.path, '.env.local'), 'utf8'), 'SECRET=1\n')
    assert.ok(await exists(path.join(entry.path, 'installed')))
  }
  await assert.rejects(abStart({ targetRoot: root, slug: 'hero' }), /이미/)
  for (const [variant, text, viewAt] of [['a', 'alpha', ''], ['b', 'beta', 'b-screen']]) {
    const promptFile = path.join(temporary, `${variant}.md`); await writeFile(promptFile, `Make it ${text}.`)
    let job
    const run = await abRun({ targetRoot: root, slug: 'hero', variant, promptFile }, { inspect: providers, catalog: signedIn, execute: async (input) => { job = input.job; return session(text, viewAt)(input) } })
    assert.equal(run.ok, true); assert.equal(run.changed, true); assert.equal(job.role, 'variant'); assert.match(job.prompt, /Make it/)
    assert.equal(await git(root, 'log', '-1', '--format=%s', `ab/hero/${variant}`), `ab hero/${variant}: ${text} variant`)
    // Usage is kept; the transcript lives in a runtime file and the result names only its path.
    assert.deepEqual(run.usage, { input: 1, cacheWrite: 0, cacheRead: 0, output: 2 })
    assert.match(await readFile(run.log, 'utf8'), new RegExp(`"variant":"${text}"`))
    assert.ok(!JSON.stringify(run).includes('"type":"system"'))
    assert.equal(run.url, `http://localhost:${started.variants.find((entry) => entry.variant === variant).port}${viewAt ? `/${viewAt}` : ''}`)
  }
  assert.equal(await git(root, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'main'))
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const served = await abServe({ targetRoot: root, slug: 'hero', command: SERVER, readyTimeoutMs: 20000 })
  assert.equal(served.ok, true, JSON.stringify(served))
  assert.deepEqual(served.variants.map((entry) => entry.http.status), [200, 200])
  const bodies = await Promise.all(served.variants.map(async (entry) => (await fetch(entry.url)).text()))
  assert.deepEqual(bodies, ['alpha', 'beta'])
  // One hub page frames every variant at its view path; notes and the choice come back in status.
  const page = await (await fetch(served.hub)).text()
  for (const entry of served.variants) assert.ok(page.includes(`<iframe data-src="${entry.url}"`), entry.url)
  assert.equal((await post(`${served.hub}/note`, { variant: 'a', note: 'bigger title' })).status, 200)
  assert.equal((await post(`${served.hub}/choose`, { variant: 'b' })).status, 200)
  const status = await abStatus({ targetRoot: root, slug: 'hero' })
  assert.deepEqual(status.variants.map((entry) => [entry.serving, entry.commits]), [[true, 1], [true, 1]])
  assert.equal(status.hub, served.hub)
  assert.equal(status.feedback.notes.a.note, 'bigger title'); assert.equal(status.feedback.chosen.variant, 'b')
  const measured = await abExec({ targetRoot: root, slug: 'hero', command: 'node -e "console.log(require(\'./app.js\'))"', repeat: 2 })
  assert.equal(measured.ok, true); assert.deepEqual(measured.variants.map((entry) => entry.tail.at(-1)), ['alpha', 'beta'])
  assert.equal(measured.variants[0].exitCodes.length, 2); assert.ok(measured.variants[0].medianMs >= measured.variants[0].minMs)
  // The hub shows each variant's latest measurement next to its frame.
  const measuredPage = await (await fetch(served.hub)).text()
  for (const entry of measured.variants) assert.ok(measuredPage.includes(`median ${entry.medianMs} ms · exit 0,0 · <code>${entry.tail.at(-1)}</code>`), entry.variant)
  // Keep names the variant and runs from the checkout that started the comparison.
  const before = await git(root, 'rev-parse', 'HEAD'), b = started.variants[1].path
  await assert.rejects(abKeep({ targetRoot: root, slug: 'hero' }), /--variant/)
  await assert.rejects(abKeep({ targetRoot: b, slug: 'hero', variant: 'b' }), /비교를 시작한 checkout/)
  await assert.rejects(abKeep({ targetRoot: root, slug: 'hero', variant: 'b', branch: 'bad..name' }), /올바르지 않습니다/)
  // b's edits left in its worktree are committed to its branch and the reference is b's tip; this checkout stays as it was.
  await writeFile(path.join(b, 'app.js'), 'module.exports = "beta, with a\'s title"\n')
  const kept = await abKeep({ targetRoot: root, slug: 'hero', variant: 'b' })
  assert.deepEqual([kept.ok, kept.kept, kept.branch, kept.base, kept.pushed, kept.remote, kept.pushError], [true, 'b', 'sketch/hero', before, false, null, undefined])
  assert.equal(await git(root, 'rev-parse', 'sketch/hero'), kept.commit); assert.equal(await git(root, 'log', '-1', '--format=%s', kept.commit), 'ab hero/b: pending edits')
  assert.equal(await git(root, 'show', 'sketch/hero:app.js'), 'module.exports = "beta, with a\'s title"')
  assert.equal(await git(root, 'rev-parse', 'HEAD'), before); assert.equal(await git(root, 'branch', '--show-current'), 'main'); assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(kept.scaffoldIncluded, undefined); assert.match(kept.next, /## prototype/); assert.match(kept.next, /ref:sketch\/hero/)
  // The keep is logged on the coordination branch.
  assert.match(kept.logLine, /^- \d{6} ab hero: keep b as sketch\/hero — Make it beta\.$/)
  assert.deepEqual(readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).log, [kept.logLine])
  for (const entry of started.variants) assert.equal(await exists(entry.path), false)
  // The emptied sibling worktree folders go; with pruning, so do the comparison's logs, feedback and prompts.
  assert.equal(await exists(path.join(temporary, '.gusta-worktrees')), false)
  assert.equal(await exists(path.dirname(measured.variants[0].log)), false)
  // prune-branches defaults to true: no variant branch outlives the keep, only the reference.
  assert.deepEqual(kept.branches, [])
  assert.equal(await git(root, 'branch', '--list', 'ab/hero/*'), '')
  await settle()
  await assert.rejects(fetch(served.variants[0].url))
  await assert.rejects(fetch(served.hub))
  await assert.rejects(abStatus({ targetRoot: root, slug: 'hero' }), /없습니다/)
})

// A bare repository as this checkout's remote, as another device would fetch from.
async function withRemote(root, temporary, name = 'origin') {
  const bare = path.join(temporary, `${name}.git`)
  await git(temporary, 'init', '-q', '--bare', bare)
  await git(root, 'remote', 'add', name, bare)
  return bare
}

test('keep refuses a branch taken here or on the remote and pushes the reference whatever SETTINGS push says', async (t) => {
  const { root, temporary } = await project(t, 'ref')
  const bare = await withRemote(root, temporary)
  const started = await abStart({ targetRoot: root, slug: 'ref', variants: 2, basePort: 5101 })
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Make it a.')
  await abRun({ targetRoot: root, slug: 'ref', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: session('a') })
  await git(root, 'branch', 'sketch/ref')
  await assert.rejects(abKeep({ targetRoot: root, slug: 'ref', variant: 'a' }), /브랜치 sketch\/ref가 이미 있습니다\. --branch/)
  await git(root, 'branch', '-D', 'sketch/ref'); await git(root, 'push', '-q', 'origin', 'HEAD:refs/heads/sketch/ref')
  await assert.rejects(abKeep({ targetRoot: root, slug: 'ref', variant: 'a' }), /원격 origin에 브랜치 sketch\/ref가 이미 있습니다\. --branch/)
  await assert.rejects(abKeep({ targetRoot: root, slug: 'ref', variant: 'a', remote: 'nowhere' }), /원격이 없습니다: nowhere/)
  // Every refusal came first: the comparison and its worktrees are as they were.
  assert.equal((await abStatus({ targetRoot: root, slug: 'ref' })).variants.length, 2)
  const kept = await abKeep({ targetRoot: root, slug: 'ref', variant: 'a', branch: 'sketch/ref-a' })
  assert.deepEqual([kept.branch, kept.pushed, kept.remote, kept.pushError], ['sketch/ref-a', true, 'origin', undefined])
  assert.equal(await git(bare, 'rev-parse', 'refs/heads/sketch/ref-a'), kept.commit); assert.equal(await git(root, 'rev-parse', 'sketch/ref-a'), kept.commit)
  for (const entry of started.variants) assert.equal(await exists(entry.path), false)
  await assert.rejects(abStatus({ targetRoot: root, slug: 'ref' }), /없습니다/)
})

test('a push that fails is reported and does not undo the keep', async (t) => {
  const { root, temporary } = await project(t, 'offline')
  await git(root, 'remote', 'add', 'gone', path.join(temporary, 'missing.git'))
  await abStart({ targetRoot: root, slug: 'offline', variants: 2, basePort: 5111 })
  const promptFile = path.join(temporary, 'b.md'); await writeFile(promptFile, 'Make it b.')
  await abRun({ targetRoot: root, slug: 'offline', variant: 'b', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: session('b') })
  const kept = await abKeep({ targetRoot: root, slug: 'offline', variant: 'b' })
  assert.deepEqual([kept.ok, kept.pushed, kept.remote], [true, false, 'gone']); assert.ok(kept.pushError)
  assert.equal(await git(root, 'rev-parse', 'sketch/offline'), kept.commit); assert.equal(await git(root, 'show', 'sketch/offline:app.js'), 'module.exports = "b"')
  await assert.rejects(abStatus({ targetRoot: root, slug: 'offline' }), /없습니다/)
})

// A checkout with an ignored install matching the root lockfile at HEAD (the lockfile changed once before).
async function installed(root) {
  await writeFile(path.join(root, '.gitignore'), 'node_modules\n'); await writeFile(path.join(root, 'package-lock.json'), '{"lock":1}\n')
  await git(root, 'add', '.gitignore', 'package-lock.json'); await git(root, 'commit', '-q', '-m', 'lock 1')
  await writeFile(path.join(root, 'package-lock.json'), '{"lock":2}\n'); await git(root, 'commit', '-q', '-am', 'lock 2')
  await mkdir(path.join(root, 'node_modules/pkg'), { recursive: true }); await mkdir(path.join(root, 'node_modules/.bin'))
  await writeFile(path.join(root, 'node_modules/pkg/index.js'), 'module.exports = 2\n'); await symlink('../pkg/index.js', path.join(root, 'node_modules/.bin/pkg'))
  // A workspace package's install: no lockfile of its own, so the root one governs it.
  await mkdir(path.join(root, 'apps/web/node_modules'), { recursive: true }); await writeFile(path.join(root, 'apps/web/node_modules/web.js'), 'web\n')
}
const INSTALL = 'node -e "require(\'fs\').writeFileSync(\'installed\',\'1\')"'
const dirsOf = (entries) => entries.map((entry) => [entry.dir, entry.reused, entry.reason])

test('--reuse clones ignored dependency dirs whose lockfiles are unchanged at the base, and installs otherwise', async (t) => {
  const { root } = await project(t, 'deps', 'stale', 'mixed', 'broken')
  await installed(root)
  await assert.rejects(abStart({ targetRoot: root, slug: 'deps', reuse: ['../node_modules'] }), /--reuse/)
  // A tracked dir is never overwritten by a copy.
  await assert.rejects(abStart({ targetRoot: root, slug: 'deps', reuse: ['spec'] }), /무시하는.*spec/)
  const started = await abStart({ targetRoot: root, slug: 'deps', variants: 2, basePort: 4951, reuse: ['node_modules/', 'apps/web/node_modules'] })
  assert.equal(started.ok, true, JSON.stringify(started)); assert.equal(started.setup, undefined)
  for (const entry of started.variants) {
    assert.deepEqual(dirsOf(started.reuse[entry.variant]), [['node_modules', true, undefined], ['apps/web/node_modules', true, undefined]])
    // A real copy, never a link into this checkout: an install in the variant must not reach it.
    const copied = path.join(entry.path, 'node_modules')
    assert.ok((await lstat(copied)).isDirectory()); assert.equal(await readlink(path.join(copied, '.bin/pkg')), '../pkg/index.js')
    assert.equal(await readFile(path.join(entry.path, 'apps/web/node_modules/web.js'), 'utf8'), 'web\n')
    await writeFile(path.join(copied, 'pkg/index.js'), 'module.exports = "variant"\n')
  }
  assert.equal(await readFile(path.join(root, 'node_modules/pkg/index.js'), 'utf8'), 'module.exports = 2\n')
  // Started from the commit before the lockfile changed, the copy would be the wrong install: setup runs.
  const old = await abStart({ targetRoot: root, slug: 'stale', variants: 2, basePort: 4961, setup: INSTALL, reuse: ['node_modules'], base: 'HEAD~1' })
  assert.deepEqual(old.reuse.a, [{ dir: 'node_modules', reused: false, reason: 'package-lock.json differs at base' }]); assert.equal(old.setup.a.ok, true)
  for (const entry of old.variants) { assert.ok(await exists(path.join(entry.path, 'installed'))); assert.equal(await exists(path.join(entry.path, 'node_modules')), false) }
  // With --setup, one dir that cannot be reused sends the worktree to setup without copying the others.
  const copies = []
  const counted = async (source, destination) => { copies.push(destination); return copyTree(source, destination) }
  const mixed = await abStart({ targetRoot: root, slug: 'mixed', variants: 2, basePort: 4971, setup: INSTALL, reuse: ['node_modules', 'missing/node_modules'] }, { copy: counted })
  assert.deepEqual(dirsOf(mixed.reuse.b), [['node_modules', false, 'setup instead'], ['missing/node_modules', false, 'not in this checkout']])
  assert.deepEqual(copies, []); assert.equal(mixed.setup.b.ok, true)
  // A copy that fails falls back to setup for that worktree.
  const failing = async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) }
  const broken = await abStart({ targetRoot: root, slug: 'broken', variants: 2, basePort: 4981, setup: INSTALL, reuse: ['node_modules'] }, { copy: failing })
  assert.deepEqual(dirsOf(broken.reuse.a), [['node_modules', false, 'copy failed: ENOSPC']]); assert.equal(broken.setup.a.ok, true)
  assert.ok(await exists(path.join(broken.variants[0].path, 'installed')))
})

test('copyTree clones natively and falls back to fs.cp when the platform cp fails or is missing', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-ab-copy-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'node_modules')
  await mkdir(path.join(source, 'pkg'), { recursive: true }); await mkdir(path.join(source, '.bin'))
  await writeFile(path.join(source, 'pkg/index.js'), 'x\n'); await symlink('../pkg/index.js', path.join(source, '.bin/pkg'))
  const calls = []
  const broken = async (command, args) => { calls.push([command, ...args]); throw new Error('cp failed') }
  for (const [name, options] of [['native', {}], ['fallback', { platform: 'darwin', run: broken }], ['other', { platform: 'win32', run: broken }]]) {
    const destination = path.join(directory, name, 'node_modules')
    await copyTree(source, destination, options)
    assert.equal(await readFile(path.join(destination, 'pkg/index.js'), 'utf8'), 'x\n'); assert.equal(await readlink(path.join(destination, '.bin/pkg')), '../pkg/index.js')
    assert.ok(!(await lstat(destination)).isSymbolicLink())
  }
  // Only darwin tried the platform cp, and only into a destination that did not exist yet.
  assert.deepEqual(calls, [['/bin/cp', '-c', '-R', source, path.join(directory, 'fallback', 'node_modules')]])
})

test('--reuse refuses a dir git cannot judge (beyond a symlinked dir) with the same message', async (t) => {
  const { root } = await fixture(t)
  await mkdir(path.join(root, 'apps')); await writeFile(path.join(root, 'apps/keep'), ''); await symlink('apps', path.join(root, 'linked'))
  await git(root, 'add', 'apps', 'linked'); await git(root, 'commit', '-q', '-m', 'linked')
  await assert.rejects(abStart({ targetRoot: root, slug: 'linked', reuse: ['linked/node_modules'] }), (error) => error.name === 'SkillPackageError' && /무시하는.*linked\/node_modules/.test(error.message))
})

test('start refuses uncommitted user changes; stop --remove keeps branches when prune-branches is false unless forced', async (t) => {
  const { root } = await fixture(t)
  await writeFile(path.join(root, 'dirty.txt'), 'x')
  await assert.rejects(abStart({ targetRoot: root, slug: 'nav' }), /미커밋/)
  await git(root, 'add', 'dirty.txt'); await git(root, 'commit', '-q', '-m', 'dirty')
  await assert.rejects(abStart({ targetRoot: root, slug: 'Bad Slug' }), /slug/)
  await assert.rejects(abStart({ targetRoot: root, slug: 'nav', variants: 7 }), /variants/)
  // A copy that fails after `git worktree add` takes that worktree and branch away again.
  await assert.rejects(abStart({ targetRoot: root, slug: 'nav', copy: ['spec'] }))
  assert.equal(await git(root, 'branch', '--list', 'ab/nav/*'), ''); assert.equal((await git(root, 'worktree', 'list')).includes('ab-nav-'), false)
  const started = await abStart({ targetRoot: root, slug: 'nav', variants: 3, basePort: 4761 })
  assert.equal(started.variants.length, 3)
  await writeFile(path.join(started.variants[0].path, 'pending.txt'), 'unfinished')
  await assert.rejects(abStop({ targetRoot: root, slug: 'nav', remove: true }), /커밋되지 않은 변경/)
  await git(started.variants[0].path, 'add', 'pending.txt'); await git(started.variants[0].path, 'commit', '-q', '-m', 'wip')
  await assert.rejects(abKeep({ targetRoot: root, slug: 'nav', variant: 'b' }), /커밋이 없습니다/)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- prune-branches: false\n'); await git(root, 'add', 'spec/SETTINGS.md'); await git(root, 'commit', '-q', '-m', 'keep branches')
  const logs = path.dirname((await abExec({ targetRoot: root, slug: 'nav', variant: 'a', command: 'node -e 1' })).variants[0].log)
  const stopped = await abStop({ targetRoot: root, slug: 'nav', remove: true })
  assert.deepEqual(stopped.branches, ['ab/nav/a', 'ab/nav/b', 'ab/nav/c'])
  assert.match(await git(root, 'branch', '--list', 'ab/nav/*'), /ab\/nav\/a/)
  // Without pruning the logs stay; the emptied worktree folder goes either way.
  assert.ok(await exists(logs)); assert.equal(await exists(path.dirname(started.variants[0].path)), false)
  const again = await abStart({ targetRoot: root, slug: 'nav2', variants: 2, basePort: 4771 })
  const logs2 = path.dirname((await abExec({ targetRoot: root, slug: 'nav2', variant: 'a', command: 'node -e 1' })).variants[0].log)
  await abStop({ targetRoot: root, slug: 'nav2', remove: true, pruneBranches: true })
  assert.equal(await git(root, 'branch', '--list', 'ab/nav2/*'), ''); assert.equal(await exists(logs2), false)
  assert.equal(again.ok, true)
})

test('run --all runs every variant with a prompt in --prompt-dir at once, saves each and keeps going past a failure', async (t) => {
  const { root, temporary } = await project(t, 'all')
  await abStart({ targetRoot: root, slug: 'all', variants: 4, basePort: 4981 })
  const promptDir = path.join(temporary, 'prompts'); await mkdir(promptDir)
  for (const name of ['a', 'b', 'c']) await writeFile(path.join(promptDir, `${name}.md`), `Approach ${name}.`)
  await assert.rejects(abRun({ targetRoot: root, slug: 'all', all: true }), /--prompt-dir/)
  await assert.rejects(abRun({ targetRoot: root, slug: 'all', all: true, promptDir, followUpFile: path.join(promptDir, 'a.md') }), /--all/)
  await assert.rejects(abRun({ targetRoot: root, slug: 'all', all: true, promptDir: temporary }), /a\.md, b\.md, c\.md/)
  const finished = []
  const delays = { a: 400, b: 50 }
  const execute = async (input) => {
    const name = input.job.workspace.slice(-1)
    if (name === 'c') throw new Error('provider crashed')
    await new Promise((resolve) => setTimeout(resolve, delays[name]))
    const result = await session(`v${name}`)(input)
    finished.push(name)
    return result
  }
  const ran = await abRun({ targetRoot: root, slug: 'all', all: true, promptDir }, { inspect: providers, catalog: signedIn, flags: noFlags, execute })
  assert.deepEqual(finished, ['b', 'a'])
  assert.equal(ran.ok, false); assert.deepEqual(ran.variants.map((entry) => [entry.variant, entry.ok]), [['a', true], ['b', true], ['c', false]])
  assert.equal(ran.variants[2].error, 'provider crashed'); assert.deepEqual(ran.skipped, ['d'])
  const status = await abStatus({ targetRoot: root, slug: 'all' })
  assert.deepEqual(status.variants.map((entry) => entry.last?.summary ?? null), ['va variant', 'vb variant', null, null])
})

test('variant and scaffold sessions get the optional provider flags the installed CLI supports', async (t) => {
  const { root, temporary } = await project(t, 'flags')
  const flags = async (provider) => provider === 'claude' ? ['--exclude-dynamic-system-prompt-sections'] : []
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: /profile.')
  const seen = []
  const record = (fake) => async (input) => { seen.push([input.job.role, input.flags]); return fake(input) }
  await abStart({ targetRoot: root, slug: 'flags', variants: 2, basePort: 4801, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags, execute: record(scaffolding) })
  const promptFile = path.join(temporary, 'flags.md'); await writeFile(promptFile, 'Make it plain.')
  await abRun({ targetRoot: root, slug: 'flags', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags, execute: record(session('plain')) })
  assert.deepEqual(seen, [['scaffold', ['--exclude-dynamic-system-prompt-sections']], ['variant', ['--exclude-dynamic-system-prompt-sections']]])
})

// The CLI assigns the variants' tool·model·effort: routeAgent's variant default within SETTINGS agents (the
// first tool at a balanced model with high effort, past one at a usage limit), the same for every variant; --provider only
// when the person names one. The scout takes the same rule.
test('변형과 탐색 세션의 도구는 CLI가 SETTINGS agents 안에서 배정하고 변형끼리 같다 (한도에 걸린 도구는 건너뜀)', async (t) => {
  const { buildCatalog } = await import('../src/agent-catalog.mjs')
  const { recordLimit } = await import('../src/provider-limits.mjs')
  const { workScout } = await import('../src/work-scout.mjs')
  const { inspectWorkspace } = await import('../src/workspace.mjs')
  const { runtimeRoot } = await import('../src/work-runtime.mjs')
  const { root, temporary } = await project(t, 'routed')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: codex,claude\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'agents')
  const both = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }, { provider: 'codex', compatible: true }] })
  const tool = { installed: true, loggedIn: true, models: [{ model: 'sonnet', efforts: ['low', 'high'], context: null }, { model: 'terra', efforts: ['low', 'high'], context: null }] }
  const catalog = () => buildCatalog({ claude: tool, codex: tool }, ['codex', 'claude'])
  await abStart({ targetRoot: root, slug: 'routed', variants: 2, basePort: 4861 })
  const promptDir = path.join(temporary, 'routed'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  const seen = []
  const execute = async (input) => { seen.push([input.provider, input.model ?? null, input.effort]); return session(`r${input.job.workspace.slice(-1)}`)(input) }
  await abRun({ targetRoot: root, slug: 'routed', all: true, promptDir }, { inspect: both, flags: noFlags, catalog, execute })
  assert.deepEqual(seen, [['codex', 'terra', 'high'], ['codex', 'terra', 'high']])
  // Codex at its usage limit (the clone's limits.json): the comparison stops, a scout takes the next allowed tool.
  await recordLimit(runtimeRoot(await inspectWorkspace({ targetRoot: root })), { kind: 'usage-limit', tool: 'codex', resetAt: new Date(Date.now() + 3600000).toISOString() })
  seen.length = 0
  await assert.rejects(abRun({ targetRoot: root, slug: 'routed', variant: 'a', followUpFile: path.join(promptDir, 'a.md') }, { inspect: both, flags: noFlags, catalog, execute }), /codex\/terra@high.*사용량 한도 — codex /)
  const promptFile = path.join(temporary, 'scout.md'); await writeFile(promptFile, 'Assigned area: src/')
  const scouted = await workScout({ targetRoot: root, promptFile }, { inspect: both, flags: noFlags, catalog, execute: async (input) => { seen.push([input.provider, input.model ?? null, input.effort]); return { summary: 'none', proposals: [] } } })
  assert.deepEqual([seen, scouted.provider], [[['claude', 'sonnet', 'low']], 'claude'])
  // A tool the person names runs at the same start, past its limit.
  seen.length = 0
  await abRun({ targetRoot: root, slug: 'routed', variant: 'b', followUpFile: path.join(promptDir, 'b.md'), provider: 'codex' }, { inspect: both, flags: noFlags, catalog, execute })
  assert.deepEqual(seen, [['codex', 'terra', 'high']])
})

test('a server that never listens is reported with its log tail instead of a URL claim', async (t) => {
  const { root } = await project(t, 'crash')
  await abStart({ targetRoot: root, slug: 'crash', variants: 2, basePort: 4791 })
  const served = await abServe({ targetRoot: root, slug: 'crash', command: 'node -e "console.error(\'boom\'); process.exit(3)"', readyTimeoutMs: 5000 })
  assert.equal(served.ok, false)
  assert.ok(served.variants.every((entry) => !entry.ready && entry.exited && entry.tail.includes('boom')))
})

// /broken answers 500 (and logs why), /private redirects to sign-in, anything else answers its pid.
const PROBED = `node -e "require('http').createServer((q,s)=>{if(q.url==='/broken'){console.error('render failed');s.statusCode=500;return s.end('boom')}if(q.url==='/private'){s.writeHead(302,{location:'/login'});return s.end()}s.end(String(process.pid))}).listen(process.env.PORT)"`

test('serve is ready only when the view answers, keeps a live server unless --restart, and stop closes the hub', async (t) => {
  const { root, temporary } = await project(t, 'probe')
  await abStart({ targetRoot: root, slug: 'probe', variants: 2, basePort: 4811 })
  for (const [variant, viewAt] of [['a', '/broken'], ['b', '/private']]) {
    const promptFile = path.join(temporary, `${variant}.md`); await writeFile(promptFile, 'Build it.')
    await abRun({ targetRoot: root, slug: 'probe', variant, promptFile }, { inspect: providers, catalog: signedIn, execute: session(variant, viewAt) })
  }
  const served = await abServe({ targetRoot: root, slug: 'probe', command: PROBED, readyTimeoutMs: 20000 })
  const [broken, redirected] = served.variants
  assert.equal(served.ok, false)
  assert.equal(broken.ready, false); assert.equal(broken.http.status, 500); assert.equal(broken.exited, false); assert.ok(broken.tail.includes('render failed'))
  assert.equal(redirected.ready, true); assert.equal(redirected.http.status, 302); assert.equal(redirected.http.location, '/login')
  assert.match(served.hub, /^http:\/\/localhost:\d+$/)
  const origin = new URL(broken.url).origin, pid = async () => (await fetch(origin)).text()
  const first = await pid()
  const kept = await abServe({ targetRoot: root, slug: 'probe', variant: 'a', command: PROBED, readyTimeoutMs: 20000 })
  assert.equal(kept.variants[0].kept, true); assert.equal(await pid(), first); assert.equal(kept.hub, served.hub)
  const restarted = await abServe({ targetRoot: root, slug: 'probe', variant: 'a', command: PROBED, restart: true, readyTimeoutMs: 20000 })
  assert.equal(restarted.variants[0].kept, undefined); assert.notEqual(await pid(), first)
  await abStop({ targetRoot: root, slug: 'probe' })
  await settle()
  await assert.rejects(fetch(served.hub)); await assert.rejects(fetch(origin))
  assert.equal((await abStatus({ targetRoot: root, slug: 'probe' })).hub, null)
})

test('with a hyper orchestrator each served variant gets a preview address, and stop and keep close them', async (t) => {
  const { root, temporary } = await project(t, 'shown')
  const { env, open, bodies } = await fakeHyper(t)
  await abStart({ targetRoot: root, slug: 'shown', variants: 2, basePort: 4841 })
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Build it.')
  await abRun({ targetRoot: root, slug: 'shown', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: session('a') })
  const serve = () => abServe({ targetRoot: root, slug: 'shown', command: PLAIN, readyTimeoutMs: 20000, env })
  const served = await serve()
  assert.equal(served.ok, true, JSON.stringify(served))
  assert.deepEqual(served.variants.map((entry) => entry.preview), ['http://shown-a.localhost', 'http://shown-b.localhost'])
  assert.deepEqual([...open.values()].map(({ project, kind, name, port }) => [project, kind, name, port]).sort(),
    served.variants.map((entry) => [projectId(root), 'variant', `shown-${entry.variant}`, Number(new URL(entry.url).port)]))
  assert.ok(bodies.every(({ open: { stop } }) => processAlive(stop.pid)))
  await abStop({ targetRoot: root, slug: 'shown', env })
  assert.equal(open.size, 0)
  await settle()
  await serve()
  assert.equal(open.size, 2)
  await abKeep({ targetRoot: root, slug: 'shown', variant: 'a', env })
  assert.equal(open.size, 0)
})

test('with a hyper orchestrator a variant that never becomes ready reports its reason without the log, and a refused report changes nothing', async (t) => {
  const { root } = await project(t, 'unready')
  const { env, open, bodies } = await fakeHyper(t)
  await abStart({ targetRoot: root, slug: 'unready', variants: 2, basePort: 4851 })
  // a ends at once, b answers with an error page.
  const command = `node -e "console.error('private detail'); if (process.env.GUSTA_AB_VARIANT === 'a') process.exit(3); require('http').createServer((q, s) => { s.statusCode = 500; s.end() }).listen(process.env.PORT)"`
  const serve = (env) => abServe({ targetRoot: root, slug: 'unready', command, readyTimeoutMs: 20000, env })
  const served = await serve(env)
  assert.deepEqual(served.variants.map(({ ready, exited }) => [ready, exited]), [[false, true], [false, false]])
  assert.ok(served.variants.every((entry) => !('preview' in entry)))
  const failed = (name, reason) => ({ failed: { project: projectId(root), name, reason } })
  assert.deepEqual([...bodies].sort((a, b) => a.failed.name.localeCompare(b.failed.name)),
    [failed('unready-a', 'The server command ended before the screen answered.'), failed('unready-b', 'The screen answered with status 500.')])
  assert.equal(open.size, 0)
  // No orchestrator runs under this state folder.
  const alone = await serve({ ...env, XDG_STATE_HOME: path.join(root, 'no-hyper') })
  assert.deepEqual(alone.variants.map(({ ready }) => ready), [false, false])
  assert.equal(bodies.length, 2)
  await abStop({ targetRoot: root, slug: 'unready', env })
})

test('hub page escapes session text and frames each variant at URL plus view path', () => {
  assert.deepEqual(['', '/', 'settings', '/a/b', 'http://localhost:3000/x?y=1', 'the settings page'].map(viewPath), ['', '', '/settings', '/a/b', '/x?y=1', ''])
  const html = renderHub({ slug: 'hero', feedback: { notes: { a: { note: 'larger <b>', at: 'now' } }, chosen: { variant: 'b', at: 'now' } }, variants: [
    { name: 'a', url: 'http://localhost:4101/settings', approach: 'Cards <first>', summary: 'cards <script>x</script>\nsecond line', view: 'settings tab', serving: true },
    { name: 'b', url: 'http://localhost:4102', summary: 'list', view: '', serving: false, exec: { command: 'bench', medianMs: 812, exitCodes: [0, 1], last: '<b>done</b>' } }] })
  assert.ok(html.includes('<p class="measure bad" title="bench">median 812 ms · exit 0,1 · <code>&lt;b&gt;done&lt;/b&gt;</code></p>'))
  // Numbers from different commands do not compare: then each line names its command.
  const exec = (command) => ({ command, medianMs: 5, exitCodes: [0], last: '' })
  const mixed = renderHub({ slug: 'hero', variants: [{ name: 'a', url: 'u', summary: '', view: '', exec: exec('npm run bench') }, { name: 'b', url: 'v', summary: '', view: '', exec: exec('npm test') }] })
  assert.ok(mixed.includes('<code>npm run bench</code> · median 5 ms') && mixed.includes('<code>npm test</code> · median 5 ms'))
  const same = renderHub({ slug: 'hero', variants: [{ name: 'a', url: 'u', summary: '', view: '', exec: exec('npm test') }, { name: 'b', url: 'v', summary: '', view: '' }] })
  assert.ok(!same.includes('<code>npm test</code>'))
  // The script loads a frame once its app answers: no frame starts blank on a server that is not up.
  assert.deepEqual([...html.matchAll(/<iframe data-src="([^"]+)"/g)].map((match) => match[1]), ['http://localhost:4101/settings', 'http://localhost:4102'])
  assert.ok(!html.includes('<iframe src='))
  assert.ok(html.includes('<div class="state"><span>Checking…</span><a href="http://localhost:4102" target="_blank" rel="noopener" hidden>open in new tab ↗</a></div>'))
  assert.ok(!html.includes('<script>x</script>')); assert.ok(html.includes('cards &lt;script&gt;'))
  // The approach titles the variant; the latest summary (a follow-up's says only what changed) sits below it.
  assert.ok(html.includes('<p class="approach" title="Cards &lt;first&gt;">Cards &lt;first&gt;</p><p title="cards &lt;script&gt;'))
  assert.ok(!html.includes('class="approach" title=""'))
  const model = hubModel({ slug: 'hero', variants: { a: { port: 1, approach: '# Cards first\n\nThree columns.', runs: [{ summary: 'prices are bold now' }] } } }, {}, () => false)
  assert.deepEqual([model.variants[0].approach, model.variants[0].summary], ['Cards first', 'prices are bold now'])
  assert.ok(html.includes('>larger &lt;b&gt;</textarea>')); assert.match(html, /data-variant="b" class="chosen"/)
  assert.match(html, /target="_blank"/); assert.match(html, /data-width="390"/)
  // One variant at a time, turned with the arrows, for a narrow window.
  assert.match(html, /data-layout="single"/); assert.match(html, /id="prev"/); assert.match(html, /id="next"/); assert.match(html, /max-width: 900px/)
  assert.match(html, /<span id="chosen">chosen: b — tell the session to keep it<\/span>/)
  const unchosen = renderHub(hubModel({ slug: 'hero', variants: { a: { port: 1, runs: [] } } }, { notes: {}, chosen: null }, () => false))
  assert.match(unchosen, /<section data-variant="a">/); assert.match(unchosen, /<span id="chosen"><\/span>/)
})

test('hub records notes and a choice for known variants only, and ends with its comparison', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-ab-hub-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const recordFile = path.join(directory, 'hero.json'), feedbackFile = path.join(directory, 'hero', 'feedback.json')
  await writeFile(recordFile, JSON.stringify({ slug: 'hero', variants: { a: { port: 4101, runs: [{ summary: 'cards', view: 'home', path: '/home' }] }, b: { port: 4102, runs: [] } } }))
  const server = createHub({ recordFile, feedbackFile, alive: () => false, now: () => 'T' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const hub = `http://127.0.0.1:${server.address().port}`
  await Promise.all([post(`${hub}/note`, { variant: 'a', note: ' bigger ' }), post(`${hub}/note`, { variant: 'b', note: 'too dense' })])
  assert.equal((await post(`${hub}/choose`, { variant: 'a' })).status, 200)
  assert.deepEqual(await readFeedback(feedbackFile), { notes: { a: { note: 'bigger', at: 'T' }, b: { note: 'too dense', at: 'T' } }, chosen: { variant: 'a', at: 'T' } })
  assert.equal((await post(`${hub}/note`, { variant: 'b', note: '' })).status, 200)
  assert.deepEqual(Object.keys((await readFeedback(feedbackFile)).notes), ['a'])
  assert.equal((await post(`${hub}/choose`, { variant: 'z' })).status, 400)
  assert.equal((await post(`${hub}/note`, { variant: 'a', note: 'x' }, 'text/plain')).status, 415)
  assert.equal((await post(`${hub}/note`, { variant: 'a', note: 'x'.repeat(20000) })).status, 413)
  // A rebound DNS name reaching the loopback port is refused.
  const rebound = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, path: '/', headers: { host: `attacker.example:${server.address().port}` } },
    (response) => { response.resume(); resolve(response.statusCode) }).on('error', reject))
  assert.equal(rebound, 403)
  const page = await (await fetch(hub)).text()
  assert.match(page, /<iframe data-src="http:\/\/localhost:4101\/home"/); assert.match(page, />bigger<\/textarea>/)
  await rm(recordFile)
  assert.equal((await fetch(hub)).status, 410)
})

test('the hub says why a frame would stay blank, reports reruns and answers on a forwarded port', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-ab-hub-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const recordFile = path.join(directory, 'hero.json'), served = { pid: 7 }
  const record = { slug: 'hero', variants: { a: { port: 4101, server: served, runs: [{ at: 'T1', path: '/home' }] }, b: { port: 4102, server: { pid: 8 }, runs: [] },
    c: { port: 4103, server: served, runs: [] }, d: { port: 4104, server: served, runs: [] }, e: { port: 4105, server: served, runs: [] }, f: { port: 4106, server: served, runs: [] },
    g: { port: 4107, server: served, runs: [] } } }
  await writeFile(recordFile, JSON.stringify(record))
  const probed = []
  const answers = { 4101: () => new Response('ok'), 4103: () => new Response('no', { headers: { 'x-frame-options': 'SAMEORIGIN' } }), 4104: () => new Response('boom', { status: 502 }),
    4105: () => { throw new Error('refused') }, 4107: () => { throw Object.assign(new Error('late'), { name: 'TimeoutError' }) }, 4106: () => new Response('ok', { headers: { 'content-security-policy': "default-src 'self'; frame-ancestors 'self' http://localhost:*" } }) }
  const server = createHub({ recordFile, feedbackFile: path.join(directory, 'feedback.json'), alive: (pid) => pid === 7, probe: async (url) => { probed.push(url); return answers[new URL(url).port]() } })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  // A forwarded port differs from the one the hub listens on. Only the loopback name is checked.
  const get = (route, host = 'localhost:1') => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, path: route, headers: { host } }, (response) => {
    let body = ''
    response.setEncoding('utf8').on('data', (chunk) => { body += chunk }).on('end', () => resolve(response.statusCode === 200 ? JSON.parse(body) : response.statusCode))
  }).on('error', reject))
  assert.deepEqual(await get('/check/a'), { serving: true, stamp: '7:T1', answer: 'ok', framing: false })
  assert.deepEqual(await get('/check/b'), { serving: false, stamp: ':' })
  assert.deepEqual(await get('/check/c'), { serving: true, stamp: '7:', answer: 'ok', framing: true })
  assert.deepEqual(await get('/check/d'), { serving: true, stamp: '7:', answer: 'error', status: 502 })
  assert.deepEqual(await get('/check/e'), { serving: true, stamp: '7:', answer: 'none' })
  assert.deepEqual(await get('/check/f'), { serving: true, stamp: '7:', answer: 'ok', framing: false })
  // A slow app is not a missing one: its frame loads and waits.
  assert.deepEqual(await get('/check/g'), { serving: true, stamp: '7:', answer: 'slow' })
  // The app is asked at its view path, and a variant that is not served is not asked at all.
  assert.deepEqual(probed, ['http://localhost:4101/home', 'http://localhost:4103', 'http://localhost:4104', 'http://localhost:4105', 'http://localhost:4106', 'http://localhost:4107'])
  assert.deepEqual([await get('/check/z'), await get('/check/constructor'), await get('/check/a', 'attacker.example')], [404, 404, 403])
  record.variants.a.runs.push({ at: 'T2' })
  await writeFile(recordFile, JSON.stringify(record))
  assert.deepEqual((await get('/status')).variants, { a: { serving: true, stamp: '7:T2' }, b: { serving: false, stamp: ':' }, c: { serving: true, stamp: '7:' },
    d: { serving: true, stamp: '7:' }, e: { serving: true, stamp: '7:' }, f: { serving: true, stamp: '7:' }, g: { serving: true, stamp: '7:' } })
  const refuses = (headers, origin = 'http://localhost:4100') => refusesFrame(new Headers(headers), origin)
  assert.deepEqual([{}, { 'x-frame-options': 'deny' }, { 'content-security-policy': "frame-ancestors 'none'" }, { 'content-security-policy': 'frame-ancestors *' },
    { 'content-security-policy': 'frame-ancestors http://localhost:4100' }, { 'content-security-policy': 'frame-ancestors http://localhost:4101' },
    { 'content-security-policy': "frame-ancestors http:, default-src 'none'; frame-ancestors https://example.org" }].map((headers) => refuses(headers)), [false, true, true, false, false, true, true])
})

test('a scaffold session is the variants\' base, prompts share one prefix, follow-ups carry context, and keep drops the scaffold', async (t) => {
  const { root, temporary } = await project(t, 'mock')
  await writeFile(path.join(root, 'data.js'), "module.exports = fetch('/api/user')\n"); await git(root, 'add', 'data.js'); await git(root, 'commit', '-q', '-m', 'data')
  const origin = await git(root, 'rev-parse', 'HEAD')
  const sharedFile = path.join(temporary, 'shared.md'), scaffoldPrompt = path.join(temporary, 'scaffold.md')
  await writeFile(sharedFile, 'Goal: a clearer profile screen. Keep ARCH-1.'); await writeFile(scaffoldPrompt, 'Screen: /profile needs a signed-in user.')
  const jobs = []
  const started = await abStart({ targetRoot: root, slug: 'mock', variants: 2, basePort: 4831, sharedFile, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(jobs, scaffolding) })
  // The shared file is copied into the record: the coordinator's temporary folder may go.
  await rm(sharedFile)
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.equal(jobs.length, 1); assert.equal(jobs[0].role, 'scaffold'); assert.match(jobs[0].prompt, /clearer profile/); assert.match(jobs[0].prompt, /signed-in user/)
  const scaffold = await git(root, 'rev-parse', 'ab/mock/base')
  assert.deepEqual([started.origin, started.scaffold, started.base], [origin, scaffold, scaffold])
  assert.equal(await git(root, 'rev-parse', `${scaffold}^`), origin)
  // Modified existing files are listed apart, so the coordinator can spot the target screen among them.
  assert.deepEqual(started.scaffoldFiles, { added: ['fixtures.json'], modified: ['data.js'] }); assert.equal(started.scaffoldRun.path, '/profile')
  for (const entry of started.variants) {
    assert.equal(await git(entry.path, 'rev-parse', 'HEAD'), scaffold)
    assert.ok(await exists(path.join(entry.path, 'fixtures.json')))
  }
  assert.equal((await git(root, 'worktree', 'list')).includes('ab-mock-base'), false)
  const promptFile = async (name, text) => { const file = path.join(temporary, name); await writeFile(file, text); return file }
  await assert.rejects(abRun({ targetRoot: root, slug: 'mock', variant: 'b', followUpFile: await promptFile('early.md', 'x') }, { inspect: providers, catalog: signedIn }), /먼저 --prompt-file/)
  await assert.rejects(abRun({ targetRoot: root, slug: 'mock', variant: 'b', promptFile: await promptFile('both.md', 'x'), followUpFile: await promptFile('both2.md', 'x') }, { inspect: providers, catalog: signedIn }), /하나가 필요/)
  const runs = {}, prompts = {}
  for (const [variant, text] of [['a', 'alpha'], ['b', 'beta']]) {
    const seen = []
    runs[variant] = await abRun({ targetRoot: root, slug: 'mock', variant, promptFile: await promptFile(`${variant}.md`, `Approach: make it ${text}.`) }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(seen, session(text)) })
    prompts[variant] = seen[0].prompt
    assert.equal(runs[variant].ok, true); assert.equal(runs[variant].scaffoldTouched, undefined)
  }
  // Everything before the variant line is identical: shared text and the scaffold rule with its own notes.
  const prefix = (variant) => prompts[variant].slice(0, prompts[variant].indexOf(`Variant ${variant} of mock`))
  assert.equal(prefix('a'), prefix('b')); assert.match(prefix('a'), /clearer profile/); assert.match(prefix('a'), /Read-only: fixtures\.json\./)
  assert.match(prefix('a'), /You may edit data\.js except the scaffold's lines and the lines right around them \(data\.js: 1\)\./)
  assert.match(prefix('a'), /Scaffold notes: fixtures for the profile screen/); assert.match(prefix('a'), /data states.*name them in view/)
  // The full prompt each session got is kept next to its log, private; results carry only its path.
  for (const file of [runs.a.promptPath, started.scaffoldRun.promptPath]) assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal(runs.a.promptPath, runs.a.log.replace(/\.log$/, '.prompt.md'))
  assert.match(await readFile(runs.a.promptPath, 'utf8'), /^You build one variant[\s\S]*Approach: make it alpha\.$/)
  assert.match(await readFile(started.scaffoldRun.promptPath, 'utf8'), /^You build the shared mock scaffold[\s\S]*signed-in user\.$/)
  assert.ok(!JSON.stringify(runs.a).includes('You build one variant'))
  assert.match(prompts.a, /\$PORT for this variant: \d+\.\n\nApproach: make it alpha\.$/)
  // A follow-up repeats the first prompt, then adds the last summary, the hub note written since and the request.
  await writeFile(path.join(path.dirname(runs.a.log), 'feedback.json'), JSON.stringify({ notes: { a: { note: 'bigger title', at: new Date(Date.now() + 60000).toISOString() } }, chosen: null }))
  const seen = []
  const followed = await abRun({ targetRoot: root, slug: 'mock', variant: 'a', followUpFile: await promptFile('follow.md', 'Make the title bigger.') }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(seen, session('alpha2')) })
  assert.equal(followed.followUp, true); assert.equal(followed.changed, true)
  const next = seen[0].prompt
  assert.ok(next.startsWith(prompts.a), 'follow-up keeps the first run prompt as its prefix')
  for (const part of [/Your last run's summary: alpha variant/, /note on this variant: bigger title/, /already contains this work/, /Make the title bigger\.$/]) assert.match(next, part)
  // The reference is a's net change in one commit on origin, with every scaffold path as origin had it.
  const kept = await abKeep({ targetRoot: root, slug: 'mock', variant: 'a' })
  assert.equal(kept.base, origin); assert.equal(await git(root, 'rev-parse', `${kept.commit}^@`), origin)
  assert.equal(await git(root, 'diff', '--name-only', origin, 'sketch/mock'), 'app.js')
  assert.equal(await git(root, 'show', 'sketch/mock:app.js'), 'module.exports = "alpha2"')
  assert.equal(await git(root, 'show', 'sketch/mock:data.js'), "module.exports = fetch('/api/user')")
  assert.equal(await git(root, 'rev-parse', 'HEAD'), origin); assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(kept.scaffold, scaffold); assert.deepEqual(kept.scaffoldFiles, started.scaffoldFiles); assert.match(kept.next, /실제 데이터/)
  assert.equal(await git(root, 'branch', '--list', 'ab/mock/*'), '')
})

test('a scaffold that deletes an existing file or turns it into a directory gets it back in the reference commit', async (t) => {
  const { root, temporary } = await project(t, 'gone')
  await writeFile(path.join(root, 'middleware.js'), 'module.exports = redirectToLogin\n'); await writeFile(path.join(root, 'session.js'), 'module.exports = realSession\n')
  await git(root, 'add', 'middleware.js', 'session.js'); await git(root, 'commit', '-q', '-m', 'auth')
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: / without sign-in.')
  const unguard = async ({ job }) => {
    await rm(path.join(job.workspace, 'middleware.js'))
    await rm(path.join(job.workspace, 'session.js')); await mkdir(path.join(job.workspace, 'session.js'))
    await writeFile(path.join(job.workspace, 'session.js', 'index.js'), 'module.exports = { user: "Ada" }\n')
    return { outcome: 'completed', summary: 'no sign-in redirect', view: 'home', path: '' }
  }
  const started = await abStart({ targetRoot: root, slug: 'gone', variants: 2, basePort: 4931, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: unguard })
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.deepEqual(started.scaffoldFiles, { added: ['session.js/index.js'], modified: ['middleware.js', 'session.js'] })
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Make it kept.')
  await abRun({ targetRoot: root, slug: 'gone', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: session('kept') })
  const before = await git(root, 'rev-parse', 'HEAD')
  const kept = await abKeep({ targetRoot: root, slug: 'gone', variant: 'a' })
  assert.deepEqual(kept.scaffoldFiles, started.scaffoldFiles)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), before); assert.equal(await git(root, 'diff', '--name-only', before, kept.commit), 'app.js')
  assert.equal(await git(root, 'show', `${kept.commit}:middleware.js`), 'module.exports = redirectToLogin')
  assert.equal(await git(root, 'show', `${kept.commit}:session.js`), 'module.exports = realSession')
})

// A page whose entry the scaffold had to edit: one mock <script> line (line 7), the rest of the file the variants' to change.
const page = ({ head = '', body = '<body>', app = '<div id="app"></div>', mock = '', script = '<script src="app.js"></script>', after = '' } = {}) =>
  `<html>\n<head>\n<title>Profile</title>\n${head}</head>\n${body}\n${app}\n${mock}${script}\n${after}</body>\n</html>\n`
const MOCK = '<script src="mocks/mock.js"></script>\n'
const register = async ({ job }) => {
  await mkdir(path.join(job.workspace, 'mocks'), { recursive: true }); await writeFile(path.join(job.workspace, 'mocks/mock.js'), "import { ready } from '../util.js'\nif (window.mock) {\n  window.fetch = mockFetch\n}\n")
  await writeFile(path.join(job.workspace, 'index.html'), page({ mock: MOCK }))
  return { outcome: 'completed', summary: 'mock fetch; ?mock=empty shows no items', view: 'home', path: '' }
}
const edit = (parts, extra = {}) => async ({ job }) => {
  await writeFile(path.join(job.workspace, 'index.html'), page(parts))
  for (const [file, text] of Object.entries(extra)) await writeFile(path.join(job.workspace, file), text)
  return { outcome: 'completed', summary: 'edited', view: 'home', path: '' }
}
const AROUND = { head: '<style>.card{display:grid}</style>\n', body: '<body class="cards">', after: '<p>footer</p>\n' }

test('the scaffold lock is per line: edits with an unchanged line between are kept without it; edits on or next to its line and copies of it are flagged', async (t) => {
  const { root, temporary } = await project(t, 'lines')
  await writeFile(path.join(root, 'index.html'), page()); await writeFile(path.join(root, 'util.js'), "export const ready = true\nimport { ready } from '../util.js'\n")
  await git(root, 'add', 'index.html', 'util.js'); await git(root, 'commit', '-q', '-m', 'page')
  const origin = await git(root, 'rev-parse', 'HEAD')
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: / with items.')
  const started = await abStart({ targetRoot: root, slug: 'lines', variants: 6, basePort: 5021, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: register })
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.deepEqual(started.scaffoldFiles, { added: ['mocks/mock.js'], modified: ['index.html'] }); assert.match(started.scaffoldWarnings[0], /likely UI files: index\.html/)
  const promptDir = path.join(temporary, 'prompts'); await mkdir(promptDir)
  for (const name of 'abcdef') await writeFile(path.join(promptDir, `${name}.md`), `Approach ${name}.`)
  const sessions = {
    // a: <style> in <head>, a class two lines above the mock line (3-way) and a line after the app script: one unchanged line between each.
    a: edit({ ...AROUND, mock: MOCK }),
    b: edit({ mock: '<script src="mocks/other.js"></script>\n' }), // the scaffold line itself
    c: edit({ app: '<div id="app" class="x"></div>', mock: MOCK }), // the line directly before it
    d: edit({ mock: MOCK, script: '<script src="app.js" defer></script>' }), // the line directly after it
    // e: copies the mock line into <head> and imports the mock file from a new file: both would ship pointing at a deleted file.
    e: edit({ head: MOCK, mock: MOCK }, { 'boot.js': "import './mocks/mock.js'\n" }),
    // f: a lone `}` and an import, both also lines of the scaffold's own new file: only its wiring lines and paths mark residue.
    f: edit({ mock: MOCK }, { 'app.css': '.card {\n  color: red;\n}\n', 'view.js': "import { ready } from '../util.js'\n" }),
  }
  const jobs = []
  const ran = await abRun({ targetRoot: root, slug: 'lines', all: true, promptDir }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(jobs, (input) => sessions[input.job.workspace.slice(-1)](input)) })
  const result = Object.fromEntries(ran.variants.map((entry) => [entry.variant, entry]))
  assert.deepEqual(ran.variants.map((entry) => [entry.variant, entry.ok]), [['a', true], ['b', false], ['c', false], ['d', false], ['e', false], ['f', true]])
  for (const name of 'bcd') assert.deepEqual(result[name].scaffoldTouched, ['index.html'], name)
  assert.deepEqual(result.e.scaffoldResidue, [{ file: 'boot.js', line: "import './mocks/mock.js'" }, { file: 'index.html', line: MOCK.trim() }]); assert.equal(result.e.scaffoldTouched, undefined)
  for (const name of 'af') assert.equal(result[name].scaffoldResidue, undefined, name)
  assert.match(jobs.find((job) => job.workspace.endsWith('a')).prompt, /Read-only: mocks\/mock\.js\. You may edit index\.html except the scaffold's lines and the lines right around them \(index\.html: 7\)\./)
  const kept = await abKeep({ targetRoot: root, slug: 'lines', variant: 'a' })
  assert.equal(kept.scaffoldIncluded, undefined); assert.equal(kept.scaffoldResidue, undefined)
  assert.equal(await git(root, 'show', 'sketch/lines:index.html'), page(AROUND).trimEnd())
  assert.equal(await git(root, 'ls-tree', 'sketch/lines', 'mocks'), ''); assert.equal(await git(root, 'diff', '--name-only', origin, 'sketch/lines'), 'index.html')
})

// An app with real modules next to the scaffold's mock ones: residue marks must tell them apart.
const APP = { 'src/api/client.js': 'export const get = (url) => fetch(url)\n', 'src/data/index.js': 'export const rows = await get()\n',
  'src/app.js': "import { get } from './api/client'\nexport const app = get\n", 'src/main.js': "import './app'\n" }
const mocking = async ({ job }) => {
  const files = { 'src/mocks/api/client.js': 'export const get = async () => ({ items: [] })\n', 'src/mocks/data/index.js': 'export const rows = []\n',
    'src/mocks/AuthStub.jsx': "import { useEffect, useState } from 'react'\nexport function AuthStub({ children }) {\n  const [user, setUser] = useState(null)\n  useEffect(() => setUser({ name: 'Ada' }), [])\n  return children\n}\n",
    'src/mocks/handlers.js': 'export const handlers = []\n', 'src/mocks/index.js': "import { handlers } from './handlers'\nexport default handlers\n", 'fixtures.json': '{"user":"Ada"}\n',
    // The wiring: an entry import, plus an import origin already has elsewhere (common code, not a mark).
    'src/main.js': "import './mocks'\nimport { get } from './api/client'\nimport './app'\n" }
  for (const [file, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(job.workspace, file)), { recursive: true }); await writeFile(path.join(job.workspace, file), text) }
  return { outcome: 'completed', summary: 'mock api, data and auth', view: 'home', path: '' }
}
const writing = (files) => async ({ job }) => {
  for (const [file, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(job.workspace, file)), { recursive: true }); await writeFile(path.join(job.workspace, file), text) }
  return { outcome: 'completed', summary: 'built', view: 'home', path: '' }
}

test('residue marks the scaffold\'s wiring and paths, not imports of real modules or boilerplate in its new files', async (t) => {
  const { root, temporary } = await project(t, 'marks')
  for (const [file, text] of Object.entries(APP)) { await mkdir(path.dirname(path.join(root, file)), { recursive: true }); await writeFile(path.join(root, file), text) }
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'app')
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: /profile.')
  const started = await abStart({ targetRoot: root, slug: 'marks', variants: 4, basePort: 5061, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: mocking })
  assert.equal(started.ok, true, JSON.stringify(started))
  const promptDir = path.join(temporary, 'prompts'); await mkdir(promptDir)
  for (const name of 'abcd') await writeFile(path.join(promptDir, `${name}.md`), `Approach ${name}.`)
  const sessions = {
    // a: the real client (an alias swap probe), the real data/index, the stub's React boilerplate and an import origin already has.
    a: writing({ 'src/components/Profile.jsx': "import { useEffect, useState } from 'react'\nimport { get } from '../api/client'\nimport { rows } from '../data/index'\nexport function Profile({ children }) {\n  const [user, setUser] = useState(null)\n  useEffect(() => { get('/me').then(setUser) }, [])\n  return children\n}\n",
      'src/feed.js': "import { get } from './api/client'\nimport { rows } from './data/index'\nexport const feed = () => get('/feed')\n" }),
    b: writing({ 'src/components/List.jsx': "import { handlers } from '../mocks/handlers'\nexport const List = () => handlers\n" }),
    c: writing({ 'src/components/Boot.js': "import '../mocks'\n" }), // the mocks directory, through its index.js
    d: writing({ 'seed.js': "import data from './fixtures'\nexport default data\n" }), // a root fixture without its extension
  }
  const ran = await abRun({ targetRoot: root, slug: 'marks', all: true, promptDir }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: (input) => sessions[input.job.workspace.slice(-1)](input) })
  const result = Object.fromEntries(ran.variants.map((entry) => [entry.variant, entry]))
  assert.equal(result.a.ok, true, JSON.stringify(result.a.scaffoldResidue)); assert.equal(result.a.scaffoldResidue, undefined)
  assert.deepEqual(result.b.scaffoldResidue, [{ file: 'src/components/List.jsx', line: "import { handlers } from '../mocks/handlers'" }])
  assert.deepEqual(result.c.scaffoldResidue, [{ file: 'src/components/Boot.js', line: "import '../mocks'" }])
  assert.deepEqual(result.d.scaffoldResidue, [{ file: 'seed.js', line: "import data from './fixtures'" }])
  // Marks are computed once per origin and scaffold and kept in the runtime.
  const runtime = path.dirname(result.a.log)
  const cached = (await readdir(runtime)).filter((name) => name.startsWith('marks-'))
  assert.equal(cached.length, 1)
  const marks = JSON.parse(await readFile(path.join(runtime, cached[0]), 'utf8')), texts = marks.paths.map((mark) => mark.text)
  assert.deepEqual(marks.lines, ["import './mocks'"])
  for (const mark of ['mocks/handlers', 'mocks/api/client', 'mocks/data/index', 'fixtures', 'mocks']) assert.ok(texts.includes(mark), mark)
  for (const mark of ['api/client', 'data/index', 'data', 'index', 'handlers']) assert.ok(!texts.includes(mark), mark)
  assert.deepEqual(marks.paths.filter((mark) => mark.quoted).map((mark) => mark.text), ['fixtures.json', 'fixtures', 'mocks'])
  await abKeep({ targetRoot: root, slug: 'marks', variant: 'a' })
  assert.equal(await git(root, 'show', 'sketch/marks:src/main.js'), APP['src/main.js'].trimEnd()); assert.equal(await git(root, 'ls-tree', 'sketch/marks', 'src/mocks'), '')
  assert.equal(await git(root, 'diff', '--name-only', 'HEAD', 'sketch/marks'), 'src/components/Profile.jsx\nsrc/feed.js')
})

test('keep never refuses for residue: the reference keeps the lines and lists them', async (t) => {
  const { root, temporary } = await project(t, 'accept')
  await mockBranch(root)
  await abStart({ targetRoot: root, slug: 'accept', variants: 2, basePort: 5081, scaffold: 'mock-data' }, { inspect: never, execute: never })
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Read the fixtures.')
  const run = await abRun({ targetRoot: root, slug: 'accept', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: writing({ 'app.js': "module.exports = require('./fixtures.json')\n" }) })
  const residue = [{ file: 'app.js', line: "module.exports = require('./fixtures.json')" }]
  assert.equal(run.ok, false); assert.deepEqual(run.scaffoldResidue, residue)
  const kept = await abKeep({ targetRoot: root, slug: 'accept', variant: 'a' })
  assert.deepEqual(kept.scaffoldResidue, residue); assert.equal(await git(root, 'show', 'sketch/accept:app.js'), "module.exports = require('./fixtures.json')")
  assert.equal(await git(root, 'ls-tree', 'sketch/accept', 'fixtures.json'), '')
})

test('a binary scaffold file comes back byte for byte; renaming a scaffold-modified file is flagged', async (t) => {
  const { root, temporary } = await project(t, 'bin')
  const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255])
  await writeFile(path.join(root, 'logo.png'), logo); await writeFile(path.join(root, 'index.html'), page())
  await git(root, 'add', 'logo.png', 'index.html'); await git(root, 'commit', '-q', '-m', 'page')
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: / with photos.')
  const binary = async (input) => {
    await writeFile(path.join(input.job.workspace, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9, 0, 255]))
    await mkdir(path.join(input.job.workspace, 'mocks')); await writeFile(path.join(input.job.workspace, 'mocks/photo.png'), Buffer.from([0, 1, 0, 2, 255]))
    return register(input)
  }
  const started = await abStart({ targetRoot: root, slug: 'bin', variants: 2, basePort: 5041, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: binary })
  assert.deepEqual(started.scaffoldFiles, { added: ['mocks/mock.js', 'mocks/photo.png'], modified: ['index.html', 'logo.png'] })
  const promptFile = path.join(temporary, 'p.md'); await writeFile(promptFile, 'Build it.')
  const seen = []
  assert.equal((await abRun({ targetRoot: root, slug: 'bin', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(seen, session('alpha')) })).ok, true)
  // A binary file has no line locations: it is read-only like the added files.
  assert.match(seen[0].prompt, /Read-only: logo\.png, mocks\/mock\.js, mocks\/photo\.png\. You may edit index\.html /)
  const moved = async ({ job }) => {
    await writeFile(path.join(job.workspace, 'main.html'), await readFile(path.join(job.workspace, 'index.html'))); await rm(path.join(job.workspace, 'index.html'))
    return { outcome: 'completed', summary: 'renamed the page', view: 'home', path: '' }
  }
  assert.deepEqual((await abRun({ targetRoot: root, slug: 'bin', variant: 'b', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: moved })).scaffoldTouched, ['index.html'])
  const kept = await abKeep({ targetRoot: root, slug: 'bin', variant: 'a' })
  assert.equal(await git(root, 'rev-parse', `${kept.commit}:logo.png`), await git(root, 'rev-parse', 'HEAD:logo.png'))
  assert.deepEqual(await readFile(path.join(root, 'logo.png')), logo); assert.equal(await git(root, 'show', `${kept.commit}:index.html`), page().trimEnd())
  assert.equal(await git(root, 'ls-tree', kept.commit, 'mocks'), ''); assert.equal(await git(root, 'diff', '--name-only', 'HEAD', kept.commit), 'app.js')
})

test('scaffoldWarnings names modified files that look like UI or screen files', () => {
  assert.deepEqual(scaffoldWarnings(['src/data.js', 'vite.config.ts', 'pages', 'src/api/client.ts']), [])
  const [warning] = scaffoldWarnings(['index.html', 'src/data.js', 'styles/main.SCSS', 'src/Components/Card.ts', 'app/layout.js', 'src/views/x.svelte'])
  assert.match(warning, /: index\.html, styles\/main\.SCSS, src\/Components\/Card\.ts, app\/layout\.js, src\/views\/x\.svelte — redo the scaffold/)
})

// A scaffold commit made outside the comparison (mock-data on top of main), and sessions that edit it.
async function mockBranch(root) {
  await git(root, 'checkout', '-q', '-b', 'mock-data')
  await writeFile(path.join(root, 'fixtures.json'), '{"user":"Ada"}\n'); await git(root, 'add', 'fixtures.json'); await git(root, 'commit', '-q', '-m', 'mock')
  const mock = await git(root, 'rev-parse', 'HEAD')
  await git(root, 'checkout', '-q', 'main')
  return mock
}
const tamper = (text) => async ({ job }) => {
  await writeFile(path.join(job.workspace, 'fixtures.json'), '{"user":"Grace"}\n')
  await writeFile(path.join(job.workspace, 'app.js'), `module.exports = ${JSON.stringify(text)}\n`)
  return { outcome: 'completed', summary: 'changed the fixtures', view: 'home', path: '' }
}
const restore = async ({ job }) => {
  await writeFile(path.join(job.workspace, 'fixtures.json'), '{"user":"Ada"}\n')
  return { outcome: 'completed', summary: 'restored the fixtures', view: 'home', path: '' }
}
const never = async () => { throw new Error('no session for a reused scaffold') }

test('a reused --scaffold skips the session; a scaffold edit is flagged by run, and keep then keeps the variant with its scaffold', async (t) => {
  const { root, temporary } = await project(t, 'reuse')
  const origin = await git(root, 'rev-parse', 'HEAD'), mock = await mockBranch(root)
  await assert.rejects(abStart({ targetRoot: root, slug: 'reuse', scaffold: 'main' }, { inspect: never, execute: never }), /기준.*위의 커밋/)
  await assert.rejects(abStart({ targetRoot: root, slug: 'reuse', scaffold: 'mock-data', scaffoldPrompt: 'x' }), /하나만/)
  const started = await abStart({ targetRoot: root, slug: 'reuse', variants: 2, basePort: 4851, scaffold: 'mock-data' }, { inspect: never, execute: never })
  assert.deepEqual([started.origin, started.scaffold, started.base, started.scaffoldRun], [origin, mock, mock, undefined])
  assert.deepEqual(started.scaffoldFiles, { added: ['fixtures.json'], modified: [] })
  assert.equal(await git(root, 'branch', '--list', 'ab/reuse/base'), '')
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Change the data.')
  const run = await abRun({ targetRoot: root, slug: 'reuse', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: tamper('edited') })
  assert.equal(run.outcome, 'completed'); assert.equal(run.ok, false); assert.deepEqual(run.scaffoldTouched, ['fixtures.json'])
  const served = await abServe({ targetRoot: root, slug: 'reuse', command: PLAIN, readyTimeoutMs: 20000 })
  assert.equal(served.ok, true, JSON.stringify(served))
  const head = await git(root, 'rev-parse', 'HEAD'), tip = await git(root, 'rev-parse', 'ab/reuse/a')
  // The scaffold cannot come out: the reference is the variant's tip, scaffold included and named.
  const kept = await abKeep({ targetRoot: root, slug: 'reuse', variant: 'a' })
  assert.equal(kept.commit, tip); assert.equal(kept.base, origin); assert.equal(kept.scaffold, undefined)
  assert.deepEqual(kept.scaffoldIncluded, { commit: mock, files: ['fixtures.json'], conflicts: ['fixtures.json'] }); assert.match(kept.next, /scaffoldIncluded/)
  assert.equal(await git(root, 'show', 'sketch/reuse:fixtures.json'), '{"user":"Grace"}')
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head); assert.equal(await git(root, 'status', '--porcelain'), '')
  // Servers and the hub stop; keep prunes what the comparison made, and the reused scaffold ref belongs to the caller.
  await settle()
  await assert.rejects(fetch(served.hub)); await assert.rejects(fetch(served.variants[0].url))
  assert.equal(await git(root, 'branch', '--list', 'ab/reuse/*'), '')
  assert.equal(await git(root, 'rev-parse', 'mock-data'), mock)
})

test('a scaffold edit reverted by a follow-up is kept without the scaffold, whatever this checkout committed since', async (t) => {
  const { root, temporary } = await project(t, 'revert')
  const origin = await git(root, 'rev-parse', 'HEAD')
  await mockBranch(root)
  await abStart({ targetRoot: root, slug: 'revert', variants: 2, basePort: 4911, scaffold: 'mock-data' }, { inspect: never, execute: never })
  const promptFile = path.join(temporary, 'a.md'), followUpFile = path.join(temporary, 'f.md')
  await writeFile(promptFile, 'Make it first.'); await writeFile(followUpFile, 'Put the fixtures back.')
  assert.deepEqual((await abRun({ targetRoot: root, slug: 'revert', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: tamper('first') })).scaffoldTouched, ['fixtures.json'])
  const reverted = await abRun({ targetRoot: root, slug: 'revert', variant: 'a', followUpFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: restore })
  assert.equal(reverted.ok, true); assert.equal(reverted.scaffoldTouched, undefined)
  // The current branch moved on and wrote app.js too: a reference never merges, so neither side changes the other.
  await writeFile(path.join(root, 'app.js'), 'module.exports = "main"\n'); await git(root, 'add', 'app.js'); await git(root, 'commit', '-q', '-m', 'main app')
  const head = await git(root, 'rev-parse', 'HEAD')
  assert.equal((await abStatus({ targetRoot: root, slug: 'revert' })).variants[0].commits, 2)
  const kept = await abKeep({ targetRoot: root, slug: 'revert', variant: 'a' })
  assert.equal(await git(root, 'rev-parse', `${kept.commit}^@`), origin); assert.equal(await git(root, 'diff', '--name-only', origin, kept.commit), 'app.js')
  assert.equal(await git(root, 'show', `${kept.commit}:app.js`), 'module.exports = "first"')
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head); assert.equal(await readFile(path.join(root, 'app.js'), 'utf8'), 'module.exports = "main"\n')
})

test('a scaffold that does not finish creates no variants; stop --remove cleans its branch and discards a thrown session\'s mock work', async (t) => {
  const { root, temporary } = await project(t, 'stuck', 'thrown')
  const scaffoldPrompt = path.join(temporary, 'scaffold.md'); await writeFile(scaffoldPrompt, 'Screen: /profile.')
  const blocked = async () => ({ outcome: 'blocked', summary: 'needs a real service', view: '', path: '' })
  const started = await abStart({ targetRoot: root, slug: 'stuck', variants: 2, basePort: 4871, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: blocked })
  assert.equal(started.ok, false); assert.equal(started.scaffoldRun.summary, 'needs a real service'); assert.equal(started.variants, undefined)
  assert.equal((await abStatus({ targetRoot: root, slug: 'stuck' })).variants.length, 0)
  const stopped = await abStop({ targetRoot: root, slug: 'stuck', remove: true })
  assert.deepEqual(stopped.branches, []); assert.equal(stopped.note, undefined)
  assert.equal(await git(root, 'branch', '--list', 'ab/stuck/*'), '')
  assert.equal((await git(root, 'worktree', 'list')).includes('ab-stuck-base'), false)
  // A session that dies mid-edit leaves its worktree dirty: that mock work is thrown away, not guarded.
  const crash = async ({ job }) => { await writeFile(path.join(job.workspace, 'fixtures.json'), '{}\n'); throw new Error('provider crashed') }
  await assert.rejects(abStart({ targetRoot: root, slug: 'thrown', variants: 2, basePort: 4871, scaffoldPrompt }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: crash }), /provider crashed/)
  const dropped = await abStop({ targetRoot: root, slug: 'thrown', remove: true })
  assert.match(dropped.note, /scaffold/); assert.equal((await git(root, 'worktree', 'list')).includes('ab-thrown-base'), false)
  assert.equal(await git(root, 'branch', '--list', 'ab/thrown/*'), '')
})

test('records from before shared prompts keep working: plain prompt, follow-up without a stored approach or a new note', async (t) => {
  const { root, temporary } = await project(t, 'old')
  const started = await abStart({ targetRoot: root, slug: 'old', variants: 2, basePort: 4891 })
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, 'Make it plain.')
  const seen = []
  const run = await abRun({ targetRoot: root, slug: 'old', variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(seen, session('plain')) })
  assert.equal(seen[0].prompt, `Variant a of old. $PORT for this variant: ${started.variants[0].port}.\n\nMake it plain.`)
  const recordFile = path.join(path.dirname(run.log), '..', 'old.json')
  const record = JSON.parse(await readFile(recordFile, 'utf8'))
  delete record.variants.a.approach
  await writeFile(recordFile, JSON.stringify(record))
  // A note older than the last run was already answered by it: the follow-up leaves it out.
  await writeFile(path.join(path.dirname(run.log), 'feedback.json'), JSON.stringify({ notes: { a: { note: 'stale', at: '2000-01-01T00:00:00.000Z' } }, chosen: null }))
  const followUpFile = path.join(temporary, 'f.md'); await writeFile(followUpFile, 'Tighten spacing.')
  await abRun({ targetRoot: root, slug: 'old', variant: 'a', followUpFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: capture(seen, session('plain2')) })
  assert.equal(seen[1].prompt, `Variant a of old. $PORT for this variant: ${started.variants[0].port}.\n\nYour last run's summary: plain variant\n\nYour branch already contains this work; change only what is asked.\n\nFollow-up request:\nTighten spacing.`)
  assert.equal((await abStatus({ targetRoot: root, slug: 'old' })).variants[0].commits, 2)
})

test('keep logs the reference on the coordination branch — a log still in STATE is left as it is — and logs nothing without spec/', async (t) => {
  const { root, temporary } = await project(t, 'logged', 'bare')
  const state = await readFile(path.join(root, 'spec/STATE.md'), 'utf8')
  // A project that has not moved its log yet: STATE's stays untouched, the new line goes to the branch.
  const old = Array.from({ length: 20 }, (_, index) => `- 2601${String(index + 10).padStart(2, '0')} entry ${index}`)
  const legacy = `${state.trimEnd()}\n\n## log\n${old.join('\n')}\n`
  await writeFile(path.join(root, 'spec/STATE.md'), legacy); await git(root, 'commit', '-q', '-am', 'full log')
  const promptFile = path.join(temporary, 'a.md'); await writeFile(promptFile, '# Cards first\n\nThree columns, price on top.')
  const logged = async () => readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).log
  let line
  for (const slug of ['logged', 'bare']) {
    await abStart({ targetRoot: root, slug, variants: 2, basePort: 4991 })
    await abRun({ targetRoot: root, slug, variant: 'a', promptFile }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: session(slug) })
    if (slug === 'bare') { await git(root, 'rm', '-q', '-r', 'spec'); await git(root, 'commit', '-q', '-m', 'no spec') }
    // An English --approach wins over the stored one and is cut to about 100 characters.
    const kept = await abKeep({ targetRoot: root, slug, variant: 'a', ...(slug === 'logged' ? { approach: `Cards first, ${'very '.repeat(30)}clear` } : {}) })
    assert.equal(kept.branch, `sketch/${slug}`)
    if (slug === 'bare') {
      assert.equal(kept.logLine, null); assert.equal(await exists(path.join(root, 'spec/STATE.md')), false)
      assert.deepEqual(await logged(), [line])
      continue
    }
    line = kept.logLine
    const approach = line.split(' — ')[1]
    assert.match(line, /^- \d{6} ab logged: keep a as sketch\/logged — Cards first, very /); assert.equal(approach.length, 100); assert.ok(approach.endsWith('…'))
    assert.deepEqual(await logged(), [line])
    assert.equal(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), legacy)
  }
})

test('the detached hub reports its port, answers on localhost and exits once its comparison is gone', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-ab-hub-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const recordFile = path.join(directory, 'hero.json'), readyFile = path.join(directory, 'hub.json')
  await writeFile(recordFile, JSON.stringify({ slug: 'hero', variants: { a: { port: 4101, runs: [] } } }))
  let exited
  const gone = new Promise((resolve) => { exited = resolve })
  const hub = await hubMain([recordFile, path.join(directory, 'feedback.json'), readyFile], { exit: exited, checkMs: 20 })
  t.after(() => hub.close())
  assert.deepEqual(JSON.parse(await readFile(readyFile, 'utf8')), { pid: process.pid, port: hub.port })
  assert.equal((await fetch(`http://localhost:${hub.port}`)).status, 200)
  await rm(recordFile)
  assert.equal(await gone, 0)
})

test('serve merges its servers into a run saved while it was starting them', async (t) => {
  const { root, temporary } = await project(t, 'race')
  await abStart({ targetRoot: root, slug: 'race', variants: 2, basePort: 4861 })
  const promptFile = path.join(temporary, 'late.md'); await writeFile(promptFile, 'Build it.')
  let late = true
  const served = await abServe({ targetRoot: root, slug: 'race', command: PLAIN, readyTimeoutMs: 20000 }, { spawnServer: async (command, options) => {
    if (late) { late = false; await abRun({ targetRoot: root, slug: 'race', variant: 'b', promptFile }, { inspect: providers, catalog: signedIn, execute: session('late', '/late') }) }
    return spawn(command, options)
  } })
  assert.equal(served.ok, true, JSON.stringify(served)); assert.match(served.variants[1].url, /\/late$/)
  const status = await abStatus({ targetRoot: root, slug: 'race' })
  assert.equal(status.variants[1].last.summary, 'late variant'); assert.ok(status.variants.every((entry) => entry.serving))
})

const ipv6 = await new Promise((resolve) => { const server = net.createServer().once('error', () => resolve(false)).listen(0, '::1', () => server.close(() => resolve(true))) })
test('a dev server holding only ::1 (localhost on newer Node) keeps its port and is found ready', { skip: !ipv6 && 'no IPv6 loopback' }, async (t) => {
  const { root } = await project(t, 'six')
  const held = await new Promise((resolve) => { const server = net.createServer().once('error', () => resolve(null)).listen(4881, '::1', () => resolve(server)) })
  let started
  try { started = await abStart({ targetRoot: root, slug: 'six', variants: 2, basePort: 4881 }) } finally { held?.close() }
  assert.ok(started.variants.every((entry) => entry.port !== 4881), JSON.stringify(started.variants))
  const served = await abServe({ targetRoot: root, slug: 'six', command: `node -e "require('http').createServer((q,s)=>s.end('six')).listen(process.env.PORT,'::1')"`, readyTimeoutMs: 20000 })
  assert.equal(served.ok, true, JSON.stringify(served)); assert.deepEqual(served.variants.map((entry) => entry.http.status), [200, 200])
  assert.deepEqual(await Promise.all(served.variants.map(async ({ url }) => (await fetch(url)).text())), ['six', 'six'])
  const page = await (await fetch(served.hub)).text()
  for (const { url } of served.variants) assert.ok(page.includes(`<iframe data-src="${url}"`), url)
  assert.deepEqual((await abStatus({ targetRoot: root, slug: 'six' })).variants.map(({ url }) => url), served.variants.map(({ url }) => url))
  const restarted = await abServe({ targetRoot: root, slug: 'six', command: `node -e "require('http').createServer((q,s)=>s.end('four')).listen(process.env.PORT,'127.0.0.1')"`, restart: true, readyTimeoutMs: 20000 })
  assert.equal(restarted.ok, true, JSON.stringify(restarted))
  for (const { url } of restarted.variants) assert.match(url, /^http:\/\/localhost:/)
  assert.deepEqual(await Promise.all(restarted.variants.map(async ({ url }) => (await fetch(url)).text())), ['four', 'four'])
})

test('explicit account exclusions reach A/B scaffold, variant and scout jobs', async t => {
  const { buildCatalog } = await import('../src/agent-catalog.mjs')
  const { formatRoute } = await import('../src/agent-policy.mjs')
  const { workScout } = await import('../src/work-scout.mjs')
  const { root, temporary } = await project(t, 'profiles')
  const text = 'Use the backup profile'
  const route = formatRoute({ tools: ['claude'], switchAt: 90, excludedAccounts: ['claude/default'] }, text)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: ${text}\n- agents-route: ${route}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'policy')
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: true, accounts: [
    { label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true },
  ] } }, ['claude'])
  const promptFile = path.join(temporary, 'prompt.md'); await writeFile(promptFile, 'Prepare a display.')
  const seen = []
  const deps = { inspect: providers, catalog, flags: noFlags }
  const record = fake => async input => { seen.push([input.job.role, input.job.account]); return fake(input) }
  await abStart({ targetRoot: root, slug: 'profiles', variants: 2, basePort: 4881, scaffoldPrompt: promptFile, provider: 'claude' },
    { ...deps, execute: record(scaffolding) })
  await abRun({ targetRoot: root, slug: 'profiles', variant: 'a', promptFile, provider: 'claude' },
    { ...deps, execute: record(session('sample')) })
  await workScout({ targetRoot: root, promptFile, provider: 'claude' }, { ...deps, execute: record(async () => ({ summary: 'none', proposals: [] })) })
  assert.deepEqual(seen, [['scaffold', 'backup'], ['variant', 'backup'], ['scout', 'backup']])
})

// Two tools with a model at each tier; claude may hold a second account.
async function compared(t, slug, { agents = 'claude,codex', accounts = ['default'] } = {}) {
  const { buildCatalog } = await import('../src/agent-catalog.mjs')
  const { recordLimit } = await import('../src/provider-limits.mjs')
  const { inspectWorkspace } = await import('../src/workspace.mjs')
  const { runtimeRoot } = await import('../src/work-runtime.mjs')
  const made = await project(t, slug)
  const settings = async (tools) => { await writeFile(path.join(made.root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: ${tools}\n`); await git(made.root, 'add', '-A'); await git(made.root, 'commit', '-q', '-m', `agents ${tools}`) }
  await settings(agents)
  const models = (...names) => names.map((model) => ({ model, efforts: ['medium', 'high'], context: null }))
  const probes = {
    claude: { installed: true, loggedIn: true, models: models('haiku', 'sonnet', 'opus'), accounts: accounts.map((label) => ({ label, loggedIn: true })) },
    codex: { installed: true, loggedIn: true, models: models('gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol') },
  }
  const catalog = async () => buildCatalog(probes, ['claude', 'codex'])
  const inspect = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }, { provider: 'codex', compatible: true }] })
  const seen = []
  const execute = async (input) => { seen.push([input.job.role, input.provider, input.model ?? null, input.effort, input.job.account ?? null]); return session(`r${seen.length}`)(input) }
  const limit = async (tool, extra = {}) => recordLimit(runtimeRoot(await inspectWorkspace({ targetRoot: made.root })), { kind: 'usage-limit', tool, resetAt: new Date(Date.now() + 3600000).toISOString(), ...extra })
  const prompt = async (name, text = `Make it ${name}.`) => { const file = path.join(made.temporary, `${name}.md`); await writeFile(file, text); return file }
  const record = async () => JSON.parse(await readFile(path.join(made.root, '.git/gusta/v1/ab', `${slug}.json`), 'utf8'))
  return { ...made, probes, settings, limit, prompt, record, seen, deps: { inspect, catalog, flags: noFlags, execute } }
}

test('the first session fixes one tool, model and effort for every later run, follow-up and bench', async (t) => {
  const { root, probes, settings, limit, prompt, record, seen, deps } = await compared(t, 'one')
  await abStart({ targetRoot: root, slug: 'one', variants: 2, basePort: 5101 })
  const run = (variant, extra) => abRun({ targetRoot: root, slug: 'one', variant, ...extra }, deps)
  const saved = { provider: 'claude', model: 'sonnet', effort: 'high', listed: true }
  await run('a', { promptFile: await prompt('a') })
  assert.deepEqual((await record()).route, saved)
  // Neither the policy nor the usage moves it, and no other model of the same tool does.
  await settings('codex,claude')
  await run('b', { promptFile: await prompt('b') })
  await run('a', { followUpFile: await prompt('more', 'More.') })
  const { abBench } = await import('../src/vibe-ab.mjs')
  await abBench({ targetRoot: root, slug: 'one', variant: 'a', repeat: 1, promptFile: await prompt('task') }, deps)
  assert.deepEqual(seen.map((entry) => entry.slice(0, 4)), [['variant', 'claude', 'sonnet', 'high'], ['variant', 'claude', 'sonnet', 'high'], ['variant', 'claude', 'sonnet', 'high'], ['bench', 'claude', 'sonnet', 'high']])
  // A pin applies to its own run and leaves the saved combination.
  seen.length = 0
  await run('a', { followUpFile: await prompt('more', 'More.'), provider: 'codex' })
  await run('a', { followUpFile: await prompt('more', 'More.'), model: 'opus' })
  await run('a', { followUpFile: await prompt('more', 'More.') })
  assert.deepEqual(seen.map((entry) => entry.slice(1, 3)), [['codex', 'gpt-5.6-terra'], ['claude', 'opus'], ['claude', 'sonnet']])
  assert.deepEqual((await record()).route, saved)
  // A model another tool alone lists goes to that tool; a model list that cannot be read stops nothing.
  seen.length = 0
  await run('a', { followUpFile: await prompt('more', 'More.'), model: 'gpt-5.6-sol' })
  probes.claude.error = 'models-unreadable'
  await run('a', { followUpFile: await prompt('more', 'More.') })
  delete probes.claude.error
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', 'gpt-5.6-sol', 'high'], ['claude', 'sonnet', 'high']])
  await assert.rejects(run('b', { followUpFile: await prompt('more', 'More.'), difficulty: 'hard' }), /claude\/sonnet@high.*--difficulty를 받지 않습니다/)
  // Cannot run: nothing starts, and the reason names the combination and the way out.
  seen.length = 0
  const followUpFile = await prompt('more', 'More.')
  const stopped = (reason) => assert.rejects(run('a', { followUpFile }), (error) => {
    assert.match(error.message, /비교 one의 조합 claude\/sonnet@high/); assert.match(error.message, reason); assert.match(error.message, /--provider·--model/)
    return true
  })
  await settings('codex'); await stopped(/정책에서 제외/); await settings('codex,claude')
  const { models } = probes.claude
  probes.claude.models = models.filter((entry) => entry.model !== 'sonnet'); await stopped(/모델을 더는 제공하지/); probes.claude.models = models
  probes.claude.loggedIn = false; probes.claude.accounts = [{ label: 'default', loggedIn: false }]; await stopped(/로그인/); probes.claude.loggedIn = true; probes.claude.accounts = [{ label: 'default', loggedIn: true }]
  await limit('claude')
  await stopped(/사용량 한도 — claude .+까지/)
  await assert.rejects(abBench({ targetRoot: root, slug: 'one', repeat: 1, promptFile: await prompt('task') }, deps), /사용량 한도/)
  await assert.rejects(abRun({ targetRoot: root, slug: 'one', all: true, promptDir: path.dirname(followUpFile) }, deps), /사용량 한도/)
  assert.deepEqual(seen, [])
})

test('another account of the saved tool continues a comparison, and a model left unread stays unnamed', async (t) => {
  const { root, probes, limit, prompt, record, seen, deps } = await compared(t, 'two', { accounts: ['default', 'backup'] })
  await abStart({ targetRoot: root, slug: 'two', variants: 2, basePort: 5111 })
  const run = async (variant) => abRun({ targetRoot: root, slug: 'two', variant, promptFile: await prompt(variant) }, deps)
  await run('a')
  await limit('claude', { account: 'default' })
  await run('b')
  assert.deepEqual(seen.map((entry) => entry.slice(1)), [['claude', 'sonnet', 'high', 'default'], ['claude', 'sonnet', 'high', 'backup']])
  // A combination saved while the tool's models could not be read is kept as it is, also once they can.
  const file = path.join(root, '.git/gusta/v1/ab/two.json')
  await writeFile(file, JSON.stringify({ ...(await record()), route: { provider: 'codex', model: null, effort: null } }))
  seen.length = 0
  await run('a')
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', null, null]])
  // A record from before combinations takes the one of its next session.
  const { route, ...old } = await record()
  await writeFile(file, JSON.stringify(old))
  probes.claude.accounts = [{ label: 'default', loggedIn: true }]
  await run('b')
  assert.deepEqual((await record()).route, { provider: 'codex', model: 'gpt-5.6-terra', effort: 'high', listed: true })
})

test('--difficulty counts for the first session only, also when start runs none', async (t) => {
  const { root, temporary, prompt, record, seen, deps } = await compared(t, 'hard')
  await assert.rejects(abStart({ targetRoot: root, slug: 'hard', difficulty: 'extreme' }, deps), /알 수 없는 난이도/)
  await abStart({ targetRoot: root, slug: 'hard', variants: 2, basePort: 5121, difficulty: 'hard' }, deps)
  const promptDir = path.join(temporary, 'hard'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  await abRun({ targetRoot: root, slug: 'hard', all: true, promptDir }, deps)
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['claude', 'opus', 'high'], ['claude', 'opus', 'high']])
  await assert.rejects(abRun({ targetRoot: root, slug: 'hard', variant: 'a', followUpFile: await prompt('more'), difficulty: 'simple' }, deps), /--difficulty를 받지 않습니다/)
  assert.equal((await record()).route.model, 'opus')
})

test('two first runs at once take the same combination', async (t) => {
  const { root, settings, prompt, record, seen, deps } = await compared(t, 'race2')
  await abStart({ targetRoot: root, slug: 'race2', variants: 2, basePort: 5131 })
  // Both route before either saves: the second one inspects only after the policy changed under it.
  let waiting = null, release
  const gate = new Promise((resolve) => { release = resolve })
  const held = { ...deps, inspect: async (options) => { waiting = true; await gate; return deps.inspect(options) } }
  const second = abRun({ targetRoot: root, slug: 'race2', variant: 'b', promptFile: await prompt('b') }, held)
  while (!waiting) await settle()
  await abRun({ targetRoot: root, slug: 'race2', variant: 'a', promptFile: await prompt('a') }, deps)
  await settings('codex,claude')
  release()
  await second
  assert.deepEqual(seen.map((entry) => entry.slice(1, 3)), [['claude', 'sonnet'], ['claude', 'sonnet']])
  assert.equal((await record()).route.provider, 'claude')
})
