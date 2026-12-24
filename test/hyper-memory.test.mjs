import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { callLocal } from '../src/hyper-cli.mjs'
import { CONTRACT, ownerDir, SERVICES } from '../src/hyper-contract.mjs'
import * as memoryModule from '../src/hyper-memory.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'

const execute = promisify(execFile)
const AT = Date.parse('2026-01-02T03:04:05.000Z')

// A real server with the memory service and a lobby whose open turn the test sets.
async function start(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-memory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state'), XDG_CONFIG_HOME: path.join(root, 'config') }
  // `turns`: the open turn of each conversation. `turn` is the one of the session that runs the commands.
  const open = { turns: {}, set turn(turn) { this.turns.own = turn } }
  const modules = { [SERVICES.lobby]: { create: () => ({ turn: conversation => open.turns[conversation] ?? null }) }, [SERVICES.memory]: memoryModule }
  const server = await createHyperServer({
    env, root,
    settings: { 'hyper-bind': '127.0.0.1', 'hyper-port': '0', 'hyper-hosts': '-', 'hyper-preview-port': '4601' },
    deps: { loadModule: async specifier => modules[specifier] ?? null, clientDist: path.join(root, 'dist'), clock: () => AT, log: text => assert.fail(text) },
  })
  t.after(() => server.close())
  const dir = ownerDir(env)
  const session = { ...env, GUSTA_HYPER_CONVERSATION: 'own' }
  const run = async (...args) => {
    let out = ''
    await memoryModule.memoryCLI('memory', args, { env: session, stdout: { write: text => { out += text } } })
    return out
  }
  const file = async (name, text) => { await writeFile(path.join(root, name), text); return path.join(root, name) }
  const add = async (kind, title, text) => run('add', '--kind', kind, '--title', title, '--file', await file('entry.txt', text))
  const git = async (...args) => (await execute('git', ['-C', dir, ...args])).stdout.trim()
  const names = async folder => (await readdir(path.join(dir, folder))).sort()
  return { server, env, session, dir, open, run, add, git, names }
}

test('an entry is saved only in a turn the owner started, with its time and source', async t => {
  const { dir, open, run, add, names, git } = await start(t)
  const head = await git('rev-parse', 'HEAD')
  await assert.rejects(add('memory', 'Owner', 'Likes short reports.'), /outside a turn/)
  assert.deepEqual([await names('memory'), await git('rev-parse', 'HEAD')], [[], head])

  open.turn = { id: 7 }
  const [, id] = /^saved memory ([0-9a-f]{12})\n$/.exec(await add('memory', 'Owner', 'Likes short reports.\n'))
  await add('procedure', 'Renew the certificate', '1. ask\n2. run\n')
  const saved = await readFile(path.join(dir, 'memory', `${id}.md`), 'utf8')
  assert.equal(saved, '---\ntitle: Owner\nat: 2026-01-02T03:04:05.000Z\nfrom: 7\n---\nLikes short reports.\n')

  const index = (await run('index')).trimEnd().split('\n').sort()
  assert.equal(index.length, 2)
  assert.equal(index[0], `memory ${id} Owner`)
  assert.match(index[1], /^procedure [0-9a-f]{12} Renew the certificate$/)
  assert.equal(await run('show', id), `memory ${id} Owner\nat: 2026-01-02T03:04:05.000Z\nfrom: 7\n\nLikes short reports.\n`)
  await assert.rejects(run('show', 'none'), /none/)
  await assert.rejects(add('note', 'x', 'y'), /memory or procedure/)
  await assert.rejects(add('memory', 'two\nlines', 'y'), /one line/)
  await assert.rejects(add('memory', 'x'.repeat(memoryModule.MEMORY.titleChars + 1), 'y'), /one line/)
  await assert.rejects(add('memory', 'x', 'y'.repeat(memoryModule.MEMORY.textBytes + 1)), /at most/)
  await assert.rejects(run('add', '--kind', 'memory'), /gusta hyper memory add/)
})

test('an entry names the message of the conversation that saved it, and a session without an open turn saves nothing', async t => {
  const { session, open, run, add, names } = await start(t)
  open.turns = { own: { id: 7 }, other: { id: 9 } }
  const from = async title => {
    const [id] = (await add('memory', title, 'text')).trim().split(' ').slice(-1)
    return /\nfrom: (\d+)\n/.exec(await run('show', id))[1]
  }
  assert.equal(await from('one'), '7')
  session.GUSTA_HYPER_CONVERSATION = 'other'
  assert.equal(await from('two'), '9')
  for (const conversation of ['unknown', undefined]) {
    session.GUSTA_HYPER_CONVERSATION = conversation
    await assert.rejects(add('memory', 'three', 'text'), /outside a turn/)
  }
  assert.equal((await names('memory')).length, 2)
})

test('an entry that looks like it holds a credential writes nothing', async t => {
  const { open, add, names, git } = await start(t)
  open.turn = { id: 1 }
  const head = await git('rev-parse', 'HEAD')
  for (const secret of [
    `sk-ant-api03-${'a1'.repeat(20)}`, `ghp_${'A1'.repeat(20)}`, `github_pat_${'a1'.repeat(20)}`, 'tskey-auth-madeup123456',
    'password: abcdefgh1234567890abcdef', 'https://owner:made-up-pass@example.com/repo.git', '-----BEGIN OPENSSH PRIVATE KEY-----',
  ]) {
    await assert.rejects(add('memory', 'Login', `Use ${secret} here.`), /credential/, secret)
    await assert.rejects(add('memory', `Key ${secret}`.slice(0, memoryModule.MEMORY.titleChars), 'x'), /credential/, secret)
  }
  assert.deepEqual([await names('memory'), await names('procedures'), await git('rev-parse', 'HEAD')], [[], [], head])
})

test('the web client lists and deletes entries, only the local token writes, and screens stay a candidate', async t => {
  const { server, env, dir, open, run, add, git, names } = await start(t)
  open.turn = { id: 3 }
  const prod = await git('rev-parse', 'refs/gusta/prod')
  await mkdir(path.join(dir, 'screens'), { recursive: true })
  await writeFile(path.join(dir, 'screens', 'daily.json'), '{}')
  await git('add', 'screens/daily.json')
  await add('memory', 'Server', 'Runs on a small machine.')
  const [entry] = (await callLocal(CONTRACT.localRoutes.memory, undefined, { env })).entries
  assert.equal((await stat(path.join(dir, 'memory', `${entry.id}.md`))).mode & 0o777, 0o600)
  for (const folder of ['', 'memory', 'procedures']) assert.equal((await stat(path.join(dir, folder))).mode & 0o777, 0o700, folder)

  const call = (target, options) => fetch(server.context.controlUrl + target, options)
  const local = CONTRACT.localRoutes.memory
  assert.equal((await call(local)).status, 401)
  assert.equal((await call(local, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'remove', id: entry.id }) })).status, 401)
  assert.equal((await call(CONTRACT.routes.memory.path)).status, 401)

  const { code } = await callLocal('/local/pair-code', {}, { env })
  const paired = await call('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
  const headers = { cookie: paired.headers.getSetCookie()[0].split(';')[0] }
  const list = async () => (await (await call(CONTRACT.routes.memory.path, { headers })).json()).entries
  assert.deepEqual(await list(), [{ id: entry.id, kind: 'memory', title: 'Server', text: 'Runs on a small machine.', at: '2026-01-02T03:04:05.000Z', from: 3 }])

  // The owner deletes at any time, not only in a turn.
  open.turn = null
  const remove = () => call(CONTRACT.routes.deleteMemory.path.replace(':id', entry.id), { method: 'DELETE', headers })
  assert.equal((await remove()).status, 200)
  assert.equal((await remove()).status, 404)
  assert.deepEqual([await list(), await run('index'), await names('memory')], [[], '', []])

  assert.equal(await git('rev-parse', 'refs/gusta/prod'), prod)
  assert.equal(await git('status', '--porcelain'), 'A  screens/daily.json')
  assert.equal(await git('log', '--format=', '--name-only', `${prod}..HEAD`).then(text => [...new Set(text.split('\n').filter(Boolean))].join()), `memory/${entry.id}.md`)
})
