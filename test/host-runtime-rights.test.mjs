// What the server does in a project whose private files it may not open (ARCH-18). A new action of the server on a
// project belongs in this file: it fails here when it uses the server's own rights.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { editorChat } from '../src/editor-chat.mjs'
import { projectId } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { create as createInbox } from '../src/web-inbox.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create as createPreviews } from '../src/publish-previews.mjs'
import { create as createProgress } from '../src/web-progress.mjs'
import { create as createRooms } from '../src/web-rooms.mjs'
import { create as createSettings } from '../src/web-settings.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'

const skip = process.platform === 'win32' || process.getuid?.() === 0
const PRIVATE = ['CHOICES.md', 'coord.json', 'previews/own.json', 'previews/own.log', 'loops/run01/loop.json', 'logs/check.log']
const DENIED = /EACCES|permission denied/i

async function until(check, what) {
  for (let n = 0; n < 400; n++) {
    const found = check()
    if (found) return found
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`${what} did not happen`)
}

// A project of another user: its private files are closed, and spec/ can be read and not written.
function project(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-rights-'))), root = path.join(base, 'app'), bin = path.join(base, 'bin')
  const runtime = path.join(root, '.git/gusta/v1'), spec = path.join(root, 'spec'), settings = path.join(spec, 'SETTINGS.md')
  const write = (file, text, mode) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text, { mode }) }
  const lock = closed => { chmodSync(settings, closed ? 0o444 : 0o644); chmodSync(spec, closed ? 0o555 : 0o755) }
  const saved = ['PATH', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]])
  const services = []
  t.after(async () => {
    for (const service of services.reverse()) await service.dispose?.()
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    if (existsSync(settings)) lock(false)
    for (const file of PRIVATE.map(name => path.join(runtime, name))) if (existsSync(file)) chmodSync(file, 0o600)
    rmSync(base, { recursive: true, force: true })
  })
  write(settings, '# SETTINGS\n\n- orchestrator: claude\n- agents: codex,claude\n- permission-mode: acceptEdits\n- land: main\n')
  write(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root)
  execFileSync('git', ['init', '-q', root])
  for (const name of PRIVATE) write(path.join(runtime, name), '{}', 0o000)
  lock(true)
  // A session of the project answers `hi`. The tools themselves are never asked anything here.
  write(path.join(bin, 'sudo'), `#!/bin/sh\n[ "$2" = systemd-run ] && echo '{"type":"result","subtype":"success","session_id":"s1","result":"hi"}'\nexit 0\n`, 0o755)
  for (const tool of ['claude', 'codex', 'agy']) write(path.join(bin, tool), '#!/bin/sh\nexit 1\n', 0o755)
  for (const name of ['work', 'profiles/claude-default', 'profiles/codex-default']) mkdirSync(path.join(base, 'shared', name), { recursive: true })
  Object.assign(process.env, { PATH: bin + path.delimiter + process.env.PATH, XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  return { base, root, runtime, settings, lock, services }
}

// The services of a server with the two users. `invoke` answers for the project user, and refuses what no test names.
function serve(t) {
  const place = project(t), { base, root, runtime, settings, lock, services } = place
  const id = projectId(root), entry = { id, name: 'app', root }, invoked = [], calls = [], warnings = []
  t.mock.method(process, 'emitWarning', warning => { warnings.push(String(warning?.message ?? warning)) })
  const branch = { state: { landed: false } }
  const answers = {
    installedVersion: () => SERVER_VERSION, limitsRuntime: () => runtime, readYammyRun: () => ({ held: [] }), identityEnvironment: () => ({}), preferencePrompt: () => '',
    readSessions: () => [], readProposals: () => [], readLanes: () => ({ remaining: 0, working: 0, waiting: 0, lanes: [] }),
    syncInbox: () => null, readInbox: () => ({ counts: {}, entries: [], next: null }), answerEntry: () => ({ answerId: null, already: true }),
    branchState: () => branch.state, removeTree: () => null, removeOrphans: () => 0,
    readProjectFiles: async () => ({ text: await readFile(settings, 'utf8'), state: null }),
    vibeSettings: async options => { lock(false); try { return await vibeSettings(options) } finally { lock(true) } },
  }
  const users = {
    project: { uid: process.getuid?.(), home: '/home/gusta-work' }, path: async () => '/usr/bin', copy: '/opt/gusta-hyper',
    admin: async () => ({ code: 0 }), as: async () => ({ code: 0, stdout: '' }),
    invoke: async (module, name, ...args) => {
      invoked.push(name)
      calls.push([module, name, ...args])
      assert.ok(Object.hasOwn(answers, name), `no answer for ${module} ${name}`)
      return answers[name](...args)
    },
  }
  const journal = createJournal({ dir: path.join(base, 'events') })
  const context = {
    root: base, journal, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', env: { ...process.env },
    settings: { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'web-port': '4600', 'publish-preview-port': '0', 'publish-preview-base': 'preview.example.com' },
    services: { projects: { list: async () => [entry], find: async key => [id, 'app'].includes(key) ? entry : undefined } },
    deps: {
      projectAccess: async () => users, sharedSignIns: { base: path.join(base, 'shared') }, accountSignIn: async () => false, editorChat,
      workspaces: { findWorkspace: async () => null }, previews: { connects: async () => true },
    },
  }
  const start = create => { const service = create(context); services.push(service); return service }
  context.services.conversations = start(conversationsModule.create)
  const frames = () => journal.since(0, [`room:${id}`]).filter(({ kind }) => kind === 'frame').map(({ data }) => data)
  const clean = answered => assert.doesNotMatch(JSON.stringify([answered, frames(), warnings]), DENIED)
  return { ...place, id, context, invoked, calls, branch, start, frames, clean, warnings }
}

test('this process cannot open the private files or change the settings file, so the tests below can fail', { skip }, async t => {
  const { runtime, settings } = project(t)
  for (const name of PRIVATE) await assert.rejects(readFile(path.join(runtime, name)), { code: 'EACCES' })
  await assert.rejects(vibeSettings({ targetRoot: path.dirname(path.dirname(settings)), set: ['yammy-level=ux'] }), { code: 'EACCES' })
})

test('a room runs its first turn, and its settings sheet opens and saves', { skip }, async t => {
  const { base, root, id, settings, invoked, calls, start, frames, clean } = serve(t), rooms = start(createRooms)
  await rooms.receive(id, { type: 'send', text: 'hello' })
  const answer = await until(() => frames().find(({ type }) => type === 'answer'), 'the answer')
  assert.deepEqual([answer.text, answer.error], ['hi', false])
  assert.ok(invoked.includes('preferencePrompt'))
  // Whether the planning agent of a Yammy run holds the conversation.
  assert.ok(invoked.includes('readYammyRun'))
  const sheet = async frame => {
    await rooms.receive(id, frame)
    return until(() => frames().find(({ type, request }) => type === 'setup' && request === frame.request), 'the sheet')
  }
  assert.ok((await sheet({ type: 'setup', request: 1 })).result)
  assert.ok(!invoked.includes('vibeSettings'))
  const own = await sheet({ type: 'saveSetup', request: 2, yammyLevel: 'ux', global: false })
  assert.deepEqual([own.saved, own.error, own.result?.yammyLevel], [true, undefined, 'ux'])
  const saves = () => calls.filter(([, name]) => name === 'vibeSettings')
  assert.deepEqual(saves(), [['./settings.mjs', 'vibeSettings', { targetRoot: root, set: ['yammy-level=ux'] }]])
  const text = readFileSync(settings, 'utf8')
  assert.match(text, /^- yammy-level: ux/m)

  // The settings for every project are the server's own.
  assert.equal((await sheet({ type: 'saveSetup', request: 3, yammyLevel: 'design', global: true })).saved, true)
  assert.match(readFileSync(path.join(base, 'config/gusta/SETTINGS.md'), 'utf8'), /^- yammy-level: design/m)
  assert.equal(saves().length, 1)
  assert.equal(readFileSync(settings, 'utf8'), text)
  clean()
})

test('progress, the inbox and the settings page are read and changed', { skip }, async t => {
  const { id, settings, invoked, start, clean } = serve(t)
  const progress = start(createProgress), inbox = start(createInbox), page = start(createSettings)
  const answers = [await progress.progress(id), await inbox.read(id), await inbox.answer(id, '0123abcd', { answer: 'approve' }),
    await page.project(id), await page.saveProject(id, { key: 'yammy-level', value: 'ux' })]
  assert.equal(answers.at(-1).settings.find(({ key }) => key === 'yammy-level').value, 'ux')
  assert.match(readFileSync(settings, 'utf8'), /^- yammy-level: ux/m)
  for (const name of ['readSessions', 'readProposals', 'readLanes', 'syncInbox', 'readInbox', 'answerEntry', 'readProjectFiles', 'vibeSettings']) assert.ok(invoked.includes(name), name)
  clean(answers)
})

test('a branch preview opens, and closes with its worktree when its branch is gone', { skip }, async t => {
  const { id, context, invoked, branch, services, clean, warnings } = serve(t)
  const previews = await createPreviews(context)
  services.push(previews)
  const opened = await previews.open({ project: id, kind: 'branch', name: 'own', port: 5001 })
  branch.state = { gone: true }
  assert.deepEqual(await previews.list(), [])
  await until(() => invoked.includes('removeTree'), 'the removal')
  await previews.dispose()
  assert.deepEqual(warnings, [])
  clean(opened)
})
