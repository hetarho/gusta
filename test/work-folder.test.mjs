// `gusta vibe workfolder` (WEB-41, ARCH-43), through the CLI and with a small real repository.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ENV, envNames } from '../src/env-names.mjs'
import { vibeWorkFolder } from '../src/work-folder.mjs'
import { git } from './helpers/vibe-fixture.mjs'
import { lockKit } from './helpers/kit.mjs'

const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const CONVERSATION = '12345678-1234-4234-8234-123456789abc'

async function setup(t, { commit = true } = {}) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-work-folder-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'app'), env = { ...process.env, XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') }
  for (const key of [...envNames(ENV.conversation), 'GUSTA_SETTINGS_PROJECT']) delete env[key]
  await mkdir(path.join(base, 'config', 'gusta'), { recursive: true })
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n')
  await writeFile(path.join(root, 'a.txt'), 'one\n')
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'T'], ['user.email', 't@example.test']]) await git(root, 'config', key, value)
  const save = async (folder, file, text) => {
    await writeFile(path.join(folder, file), text)
    await git(folder, 'add', '.')
    await git(folder, 'commit', '-qm', file)
  }
  if (commit) await save(root, 'a.txt', 'one\n')
  const run = (args = [], { cwd = root, extra } = {}) => new Promise(resolve => execFile(process.execPath, [CLI, 'vibe', 'workfolder', ...args], { cwd, env: { ...env, ...extra } },
    (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })))
  const trees = async () => (await git(root, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length
  return { base, root, run, save, trees }
}

test('a name gets a worktree on a branch of its own from the land branch, and the same one again from every folder', async t => {
  const { base, root, run, save, trees } = await setup(t), tip = await git(root, 'rev-parse', 'main')
  await git(root, 'checkout', '-qb', 'topic')
  await save(root, 'topic.txt', 'not landed\n')
  await writeFile(path.join(root, 'open.txt'), '')
  const first = await run(['--name', 'login'])
  assert.equal(first.code, 0, first.stdout + first.stderr)
  const folder = first.stdout.split('\n')[0]
  assert.equal(first.stdout, `${folder}\n`)
  assert.deepEqual([path.basename(folder), path.dirname(path.dirname(folder))], ['chat-login', path.join(base, '.gusta-worktrees')])
  assert.deepEqual([await git(folder, 'branch', '--show-current'), await git(folder, 'rev-parse', 'HEAD')], ['gusta-chat-login', tip])
  // What the project's folder holds beside the land branch is named in one line and stays there.
  assert.equal(first.stderr.trim().split('\n').length, 1, first.stderr)
  assert.match(first.stderr, /\b1\D+\b1\D/)
  assert.deepEqual([await git(root, 'branch', '--show-current'), await git(root, 'status', '--porcelain')], ['topic', '?? open.txt'])

  const other = path.join(base, 'other')
  await git(root, 'worktree', 'add', '-q', '-b', 'other', other)
  for (const cwd of [root, folder, other, path.join(root, 'spec')]) {
    const again = await run(['--name', 'login'], { cwd })
    assert.deepEqual([again.code, again.stdout], [0, `${folder}\n`], cwd)
  }
  assert.equal(await trees(), 3)
  const json = JSON.parse((await run(['--name', 'login', '--json'])).stdout)
  assert.deepEqual([json.ok, json.folder, json.branch, json.created, json.project, json.notes.length], [true, folder, 'gusta-chat-login', false, root, 1])
})

test('names that start alike get folders of their own, and two runs at once for one name give one', async t => {
  const { run, trees } = await setup(t)
  const answers = await Promise.all(['feature-one', 'feature-one', 'feature-two'].map(name => run(['--name', name])))
  assert.deepEqual(answers.map(({ code }) => code), [0, 0, 0], JSON.stringify(answers))
  const [one, same, two] = answers.map(({ stdout }) => path.basename(stdout.trim()))
  assert.deepEqual([one, same, two], ['chat-feature-one', 'chat-feature-one', 'chat-feature-two'])
  assert.equal(await trees(), 3)
})

test('without a name the conversation of the environment counts, and without both or with an invalid name nothing is made', async t => {
  const { run, trees } = await setup(t)
  for (const [args, extra] of [[[]], [[], { GUSTA_WEB_CONVERSATION: '../x' }], [['--name', '../x']], [['--name=']], [['--name', 'a b']], [['--name', '-x']]]) {
    const { code, stdout } = await run(args, { extra })
    assert.equal(code, 1, args.join(' '))
    assert.equal(JSON.parse(stdout).ok, false)
    assert.ok(JSON.parse(stdout).error)
  }
  assert.equal(await trees(), 1)
  const { code, stdout } = await run([], { extra: { GUSTA_WEB_CONVERSATION: CONVERSATION } })
  assert.deepEqual([code, path.basename(stdout.trim())], [0, 'chat-12345678'])
  assert.equal((await run(['--name', CONVERSATION])).stdout, stdout)
})

test('a project without a commit has no work folder, and the answer says so in one sentence', async t => {
  const { root, run, base } = await setup(t, { commit: false })
  const { code, stdout } = await run(['--name', 'login'])
  assert.equal(code, 0)
  assert.match(stdout, /^[^\n]+\.\n$/)
  const json = JSON.parse((await run(['--name', 'login', '--json'])).stdout)
  assert.deepEqual([json.ok, json.folder, json.reason, json.project, `${json.message}\n`], [true, null, 'no-commit', root, stdout])
  await assert.rejects(readFile(path.join(base, '.gusta-worktrees')), { code: 'ENOENT' })
})

test('a folder follows the land branch, but not under a run, and what could not come is named with the next step', async t => {
  const { root, run, save } = await setup(t), folder = (await run(['--name', 'login'])).stdout.trim()
  const head = () => git(folder, 'rev-parse', 'HEAD'), start = await head()
  await save(root, 'b.txt', 'landed\n')
  const lock = path.join(await git(folder, 'rev-parse', '--absolute-git-dir'), 'gusta-vibe-loop.lock')
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: os.hostname() }))
  const held = await run(['--name', 'login'])
  assert.deepEqual([held.code, held.stdout, await head()], [0, `${folder}\n`, start])
  assert.equal(held.stderr.trim().split('\n').length, 1)

  await rm(lock)
  assert.equal((await run(['--name', 'login'])).stderr, '')
  assert.equal(await head(), await git(root, 'rev-parse', 'main'))

  // Work of its own: only GUSTA's files come, and a changed one of them stays.
  await save(folder, 'mine.txt', 'mine\n')
  lockKit(root)
  await mkdir(path.join(root, '.claude/skills/gusta'), { recursive: true })
  await save(root, '.claude/skills/gusta/SKILL.md', 'skill\n')
  await save(root, 'c.txt', 'landed\n')
  await writeFile(path.join(folder, '.gusta-lock.json'), 'mine')
  const refused = await run(['--name', 'login'])
  assert.deepEqual([refused.code, refused.stdout], [0, `${folder}\n`])
  assert.match(refused.stderr, /\.gusta-lock\.json[^\n]+\n[^\n]+git merge [0-9a-f]{12}/)
  assert.equal(await readFile(path.join(folder, '.gusta-lock.json'), 'utf8'), 'mine')
  await rm(path.join(folder, '.gusta-lock.json'))
  const taken = await run(['--name', 'login'])
  assert.match(taken.stderr, /^[^\n]+git merge [0-9a-f]{12}[^\n]*\n$/)
  assert.equal(await readFile(path.join(folder, '.claude/skills/gusta/SKILL.md'), 'utf8'), 'skill\n')
  await assert.rejects(readFile(path.join(folder, 'c.txt')), { code: 'ENOENT' })
})

test('without the answer of the entry nothing is read or made', async t => {
  const { root, trees } = await setup(t)
  for (const injected of [undefined, {}, { check: {} }, { check: { refused: '' } }]) {
    await assert.rejects(vibeWorkFolder({ targetRoot: root, name: 'login' }, injected), /Nobody asked who may run project code/)
  }
  await assert.rejects(vibeWorkFolder({ targetRoot: path.join(root, 'none'), name: '' }, { check: { refused: 'Not you.' } }), { message: 'Not you.' })
  assert.equal(await trees(), 1)
})
