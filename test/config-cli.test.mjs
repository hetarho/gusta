import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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

test('config takes either key of a host setting, shows the new one and warns of a line under it', async t => {
  const { env, run, config } = await setup(t), file = path.join(env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md')
  const both = async (...args) => { const { stdout, stderr } = await execute(process.execPath, [cli, 'config', ...args], { cwd: path.dirname(cli), env }); return { stdout, stderr } }
  const lines = async () => (await readFile(file, 'utf8')).split('\n').filter(line => line.startsWith('- ')).map(line => line.split('  #')[0])
  for (const [args, value] of [[['set', '--global', 'hyper-port', '4700'], '4700'], [['set', '--global', 'web-port=4701'], '4701'], [['set', '--global', 'hyper-port=4702'], '4702']]) {
    assert.match(await config(...args), new RegExp(`\\nweb-port +${value} +global$`))
    assert.deepEqual(await lines(), [`- hyper-port: ${value}`])
  }
  for (const key of ['web-port', 'hyper-port']) {
    assert.equal(await config('get', '--global', key), '4702')
    assert.equal(JSON.parse(await config('get', '--global', key, '--json')).key, 'web-port')
  }
  // The list and the help name the new keys alone.
  for (const text of [await config('list', '--global'), await config('--help'), await run('vibe', '--help')]) assert.doesNotMatch(text, /hyper-/)
  assert.match(await config('list', '--global'), /^publish-external-hostname +- +default$/m)
  assert.match(await config('unset', '--global', 'hyper-port'), /\nweb-port +4600 +default$/)
  await assert.rejects(config('get', 'hyper-none'), /hyper-none/)

  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, '# SETTINGS\n- web-port: 4700\n- web-bind: 10.0.0.5\n- hyper-bind: 10.0.0.6\n')
  const read = `${file}: the line web-port is read, but an older version does not read such a line. The file keeps this setting under hyper-port. Save the setting with gusta config and the line moves there.\n`
  const left = `${file}: the line web-bind is not read. The line hyper-bind beside it is the one every version reads. Save the setting with gusta config and only that line stays.\n`
  for (const args of [['--global'], ['list', '--global'], ['list'], ['get', 'web-bind']]) assert.equal((await both(...args)).stderr, read + left, args.join(' '))
  assert.equal((await both('get', '--global', 'web-bind')).stdout, '10.0.0.6\n')
  assert.deepEqual(JSON.parse((await both('get', '--global', 'web-port', '--json')).stdout).warnings.map(({ key, read }) => [key, read]), [['web-port', true], ['web-bind', false]])
  await run('language', 'ko')
  assert.match((await both('--global')).stderr, /web-port 줄을 읽었지만 이전 버전은 이런 줄을 읽지 않습니다.*hyper-port로 저장됩니다.*\n.*web-bind 줄은 읽지 않습니다/)
  // Any write moves the lines, and no warning is left.
  assert.equal((await both('set', '--global', 'observe', 'true')).stderr, '')
  assert.deepEqual(await lines(), ['- hyper-port: 4700', '- hyper-bind: 10.0.0.6', '- observe: true'])
})
