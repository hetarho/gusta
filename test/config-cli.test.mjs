import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { execute, fixture } from './helpers/vibe-fixture.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

async function setup(t) {
  const { root, temporary } = await fixture(t, 0)
  const cwd = path.join(root, 'spec/tasks')
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(temporary, 'config') }
  const run = async (...args) => (await execute(process.execPath, [cli, ...args], { cwd, env })).stdout.trim()
  return { root, env, run, config: (...args) => run('config', ...args) }
}

test('config resolves both paths without creating files and reads the same settings across commands', async t => {
  const { root, run, config, env } = await setup(t)
  const global = path.join(env.XDG_CONFIG_HOME, 'gusta', 'SETTINGS.md')
  const local = path.join(root, 'spec/SETTINGS.md')
  assert.equal(await config('path'), local)
  assert.equal(JSON.parse(await config('path', '--global', '--json')).file, global)
  await assert.rejects(readFile(global), { code: 'ENOENT' })
  await assert.rejects(readFile(local), { code: 'ENOENT' })
  assert.match(await run('help', 'config'), /config get/)
  assert.match(await run('--help'), /gusta config/)
  assert.equal(await config('list'), await config())
  await config('set', '--global', 'orchestrator', 'codex')
  assert.equal(await config('get', 'orchestrator'), 'codex')
  assert.equal(JSON.parse(await config('get', 'orchestrator', '--json')).source, 'global')
  await config('--target', root, 'set', 'orchestrator=off')
  assert.equal(await run('settings', 'get', 'orchestrator'), 'off')
  assert.deepEqual(JSON.parse(await config('list', '--json')), JSON.parse(await run('vibe', 'settings', '--json')))
  await run('preference', '--unset', 'orchestrator')
  assert.equal(await config('get', 'orchestrator'), 'codex')
  await config('unset', 'orchestrator', '--global')
  assert.equal(await config('get', 'orchestrator'), 'off')
  await config('--set', 'observe=true', '--set=push=false')
  assert.equal(JSON.parse(await config('get', 'push', '--json')).value, false)
  assert.match(await readFile(local, 'utf8'), /\/gusta config/)
})

test('config rejects malformed reads, mixed scopes and ambiguous edits before writing', async t => {
  const { config, root } = await setup(t)
  const file = path.join(root, 'spec/SETTINGS.md')
  for (const args of [
    ['get', 'missing'], ['set', 'orchestrator', 'bad'], ['set', 'agents'], ['set', 'push=true', 'false'],
    ['unset'], ['list', '--set', 'push=true'], ['get', 'push', '--unset', 'push'], ['set', 'push', 'true', '--target', root, '--global'],
  ]) {
    await assert.rejects(config(...args, '--json'), error => error.code === 1 && JSON.parse(error.stdout).ok === false)
  }
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await writeFile(file, '# SETTINGS\n- push: invalid\n')
  await assert.rejects(config('get', 'push'), error => !error.stdout && error.stderr.includes('invalid'))
  assert.equal(await config('path'), file)
  await config('set', 'push', 'false')
  assert.equal(await config('get', 'push'), 'false')
  await assert.rejects(execute(process.execPath, [cli, 'tui'], { env: { ...process.env, XDG_CONFIG_HOME: file + '.missing' } }), /interactive terminal/)
})
