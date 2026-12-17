import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launcher } from '../vscode/chat/runtime.cjs'
import { chatDecoder, chatFrame } from '../src/chat-frames.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const uri = { scheme: 'vscode-remote', with: fields => fields }
const vscode = writeFile => ({ workspace: { isTrusted: true, fs: { writeFile } } })

test('remote extension starts the bundled chat in a real shell on a cold and warm host, without a global gusta', {
  skip: process.platform === 'win32', timeout: 30000,
}, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'gusta test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cwd = path.join(home, 'project $(echo bad)')
  await mkdir(cwd)
  let copies = 0
  async function start(corrupt) {
    const run = launcher(vscode(async ({ path: file }, bytes) => {
      copies++
      assert.ok(file.startsWith(home + '/gusta-'))
      const data = Buffer.from(bytes)
      if (corrupt) data[0] ^= 1
      await writeFile(file, data)
    }), uri, cli, 'chat --stdio')
    const child = spawn('/bin/sh', ['-c', run.command], {
      cwd, env: { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', TMPDIR: home, HOME: home },
    })
    t.after(() => { if (child.exitCode === null) child.kill() })
    let error = '', transfer
    const messages = []
    const decode = chatDecoder(event => {
      messages.push(event.type)
      if (event.type === 'stage') transfer = run.stage(event)
      if (event.type === 'hello') child.stdin.write(chatFrame({ type: 'open', cwd, language: 'en' }) + '\n')
      if (event.type === 'ready' || event.type === 'fatal') child.stdin.end(chatFrame({ type: 'close' }) + '\n')
    })
    child.stdout.setEncoding('utf8').on('data', decode)
    child.stderr.on('data', chunk => { error += chunk })
    const [code] = await once(child, 'close')
    await transfer
    assert.equal(code, corrupt ? 1 : 0, error)
    assert.equal(messages.includes('ready'), !corrupt, messages.join())
    if (corrupt) assert.match(error, /transfer failed/)
    assert.equal((await readdir(home)).some(f => f.startsWith('gusta-')), false)
    assert.deepEqual(await readdir(cwd), [])
  }
  await start(true)
  await start(false)
  await start(false)
  assert.equal(copies, 2)
})

test('only trusted remote folders and a single nonce-bound transfer request are accepted', async () => {
  let count = 0
  const host = vscode(() => count++)
  assert.throws(() => launcher(host, uri, cli, 'chat --stdio; exit'))
  const run = launcher(host, uri, cli, 'tui')
  const nonce = run.command.match(/nonce='([0-9a-f]+)'/)[1]
  const event = { type: 'stage', nonce, dir: '/tmp/gusta-' + nonce + '-abcdef' }
  await assert.rejects(run.stage({ ...event, nonce: 'wrong' }))
  await assert.rejects(run.stage({ ...event, dir: '/tmp/..' + event.dir }))
  host.workspace.isTrusted = false
  await assert.rejects(run.stage(event))
  host.workspace.isTrusted = true
  await run.stage(event)
  await assert.rejects(run.stage(event))
  assert.equal(count, 1)
})
