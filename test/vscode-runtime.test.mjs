import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { globalRuntime, installCommand } from '../vscode/chat/runtime.cjs'
import { connectChat } from '../vscode/chat/channel.cjs'

test('the extension installs the global package from the home directory, then resolves its verified entry', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'gusta global-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const base = path.join(root, '@haeram/gusta')
  const cli = path.join(base, 'bin/gusta.mjs')
  let installs = 0
  const runtime = globalRuntime(async (command, args, options) => {
    assert.equal(options.cwd, homedir())
    assert.equal(options.shell, undefined)
    if (process.platform === 'win32') args = args.slice(4)
    else assert.equal(command, 'npm')
    if (args[0] === 'root') {
      assert.deepEqual(args, ['root', '--global'])
      return { stdout: root + '\n' }
    }
    assert.equal(['npm', ...args].join(' '), installCommand)
    installs++
    await mkdir(path.dirname(cli), { recursive: true })
    await mkdir(path.join(base, 'src'))
    await writeFile(path.join(base, 'package.json'), JSON.stringify({ name: '@haeram/gusta', bin: { gusta: 'bin/gusta.mjs' } }))
    await writeFile(path.join(base, 'src/onboarding.mjs'), '')
    await writeFile(cli, '')
    return { stdout: '' }
  })
  assert.equal(await runtime.find(), undefined)
  assert.equal(installs, 0)
  assert.equal(await runtime.install(), cli)
  assert.equal(await runtime.find(), cli)
  assert.equal(installs, 1)
  await writeFile(path.join(base, 'package.json'), JSON.stringify({ name: 'other' }))
  assert.equal(await runtime.find(), undefined)
})

test('a missing global CLI cannot silently start a local workspace runtime', () => {
  assert.throws(() => connectChat({ folder: { uri: { scheme: 'file', fsPath: '/' } },
    cli: () => undefined, spawnChild: () => assert.fail('unexpected launch') }), /global GUSTA CLI/)
})
