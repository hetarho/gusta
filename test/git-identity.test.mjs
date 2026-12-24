import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { identityEnvironment } from '../src/git-identity.mjs'
import { initializeProjectGit } from '../src/project-git.mjs'
import { execute, fixture, git } from './helpers/vibe-fixture.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const GUSTA = 'GUSTA <noreply@gusta.haeram.me>'
const AUTHORS = '%an <%ae>|%cn <%ce>'

// The fixture's repository with its author taken away and Git's own guess turned off.
async function anonymous(t) {
  const made = await fixture(t)
  for (const key of ['user.name', 'user.email']) await git(made.root, 'config', '--unset', key)
  await git(made.root, 'config', 'user.useConfigOnly', 'true')
  const home = path.join(made.temporary, 'home')
  await mkdir(home)
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_STATE_HOME: path.join(home, 'state'),
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' }
  for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[key]
  // A session that runs this suite has settings of its own.
  for (const key of Object.keys(env).filter((name) => name.startsWith('GUSTA_'))) delete env[key]
  const gusta = (...args) => execute(process.execPath, [cli, ...args], { cwd: made.root, env, encoding: 'utf8' })
  const configuration = async () => [await readFile(path.join(made.root, '.git/config'), 'utf8'),
    await access(env.GIT_CONFIG_GLOBAL).then(() => 'written', () => 'absent')]
  return { ...made, env, home, gusta, configuration }
}

test('a command and what it starts commit as GUSTA, say so once and write no configuration', async (t) => {
  const { root, gusta, configuration } = await anonymous(t)
  const before = await configuration()

  const reserved = await gusta('vibe', 'task', 'reserve', '--tag', 'aaaa')
  const [id] = JSON.parse(reserved.stdout).ids
  assert.equal(await git(root, 'log', '-1', `--format=${AUTHORS}`, `refs/gusta/task-ids/${id}`), `${GUSTA}|${GUSTA}`)
  const notices = reserved.stderr.split('\n').filter((line) => line.includes('noreply@gusta.haeram.me'))
  assert.equal(notices.length, 1, reserved.stderr)
  assert.match(notices[0], /git config --global user\.name "<name>" · git config --global user\.email "<email>"/)

  const checked = await gusta('vibe', 'check', '--tier', 'task', '--no-cache', '--', 'git', 'commit', '--allow-empty', '-qm', 'child')
  assert.equal(await git(root, 'log', '-1', `--format=%s|${AUTHORS}`), `child|${GUSTA}|${GUSTA}`)
  assert.equal(checked.stderr.split('noreply@gusta.haeram.me').length - 1, 1, checked.stderr)
  assert.deepEqual(await configuration(), before)
})

test('a configured name and address are used unchanged, and only the missing part is filled in', async (t) => {
  const { root, env } = await anonymous(t)
  const filled = () => identityEnvironment(root, { env })
  const all = (value) => Object.fromEntries(['AUTHOR', 'COMMITTER'].map((role) => [`GIT_${role}_${value[0]}`, value[1]]))

  await git(root, 'config', 'user.name', 'Owner')
  assert.deepEqual(await filled(), all(['EMAIL', 'noreply@gusta.haeram.me']))
  await git(root, 'config', '--unset', 'user.name')
  await git(root, 'config', 'user.email', 'owner@example.invalid')
  assert.deepEqual(await filled(), all(['NAME', 'GUSTA']))
  await git(root, 'config', 'user.name', 'Owner')
  assert.deepEqual(await filled(), {})

  // Git has an author of its own to name: only the committer lacks something.
  for (const key of ['user.name', 'user.email']) await git(root, 'config', '--unset', key)
  await git(root, 'config', 'author.name', 'Owner')
  await git(root, 'config', 'author.email', 'owner@example.invalid')
  const committer = await filled()
  assert.equal(committer.GIT_COMMITTER_NAME, 'GUSTA')
  assert.deepEqual(Object.keys(committer).filter((key) => key.includes('AUTHOR')), [])
})

test('the notice follows the language of the CLI and is silent where an author is configured', async (t) => {
  const { root, env, gusta } = await anonymous(t)
  await mkdir(path.join(env.XDG_CONFIG_HOME, 'gusta'), { recursive: true })
  await writeFile(path.join(env.XDG_CONFIG_HOME, 'gusta/language'), 'ko\n')
  await git(root, 'config', 'user.name', 'Owner')
  const partial = await gusta('vibe', 'status', '--section', 'summary', '--no-fetch')
  assert.match(partial.stderr, /작성자 이메일 설정이 없어 GUSTA가 noreply@gusta\.haeram\.me/)
  assert.doesNotMatch(partial.stderr, /user\.name/)

  await git(root, 'config', 'user.email', 'owner@example.invalid')
  const configured = await gusta('vibe', 'task', 'reserve', '--tag', 'aaaa')
  assert.doesNotMatch(configured.stderr, /gusta\.haeram\.me/)
  const [id] = JSON.parse(configured.stdout).ids
  assert.equal(await git(root, 'log', '-1', '--format=%an <%ae>', `refs/gusta/task-ids/${id}`), 'Owner <owner@example.invalid>')
})

test('a new project is committed by the configured author, and by GUSTA without one', async (t) => {
  const { temporary, env } = await anonymous(t)
  const outer = { ...process.env }
  t.after(() => { process.env = outer })
  process.env = { ...env }
  await writeFile(env.GIT_CONFIG_GLOBAL, '[user]\n\tuseConfigOnly = true\n')
  const commit = async (name) => {
    const root = path.join(temporary, name)
    await mkdir(root)
    const run = await initializeProjectGit(root, 'main')
    await run(['commit', '--quiet', '--allow-empty', '-m', 'first'])
    return run(['log', '-1', `--format=${AUTHORS}`])
  }
  assert.equal(await commit('unnamed'), `${GUSTA}|${GUSTA}`)
  await writeFile(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Owner\n\temail = owner@example.invalid\n')
  assert.equal(await commit('named'), 'Owner <owner@example.invalid>|Owner <owner@example.invalid>')
})
