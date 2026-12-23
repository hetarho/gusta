import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, chmod, lstat, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { openOwner } from '../src/hyper-owner.mjs'
import { CATALOG, SCREEN } from '../src/hyper-screens.mjs'

const execute = promisify(execFile)
const screen = (id, title = id) => ({
  format: 1, catalog: CATALOG.catalog, id, title,
  parts: [{ id: 'root', part: 'text', text: title }],
})
const writeJson = (file, value) => writeFile(file, `${JSON.stringify(value)}\n`)
const absent = async file => access(file).then(() => false, error => {
  if (error.code === 'ENOENT') return true
  throw error
})

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-owner-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = path.join(root, 'owner')
  // No machine-wide Git identity, hooks, or author environment can make the fixture pass.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = path.join(root, 'no-global-config')
  const git = async (cwd, args) => (await execute('git', ['-C', cwd, ...args], { env, encoding: 'buffer' })).stdout
  const command = async (...args) => (await git(dir, args)).toString('utf8').trim()
  const owner = await openOwner({ dir, git })
  const file = (...parts) => path.join(dir, ...parts)
  return { root, dir, owner, git, command, file }
}

test('a private owner repository starts with an empty commit and works without a machine identity', async t => {
  const { dir, owner, git, command, file } = await fixture(t)
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  assert.deepEqual((await readdir(dir)).sort(), ['.git', 'additions.json', 'memory', 'procedures', 'screens', 'theme.json'])
  assert.equal(await command('config', '--local', 'user.name'), 'GUSTA Owner')
  assert.equal(await command('config', '--local', 'user.email'), 'owner@localhost.invalid')
  const first = await command('rev-list', '--max-parents=0', 'HEAD')
  assert.equal(await command('ls-tree', '-r', '--name-only', first), '')
  assert.deepEqual(await owner.read('prod'), { theme: {}, screens: [], additions: [], skipped: [] })
  assert.deepEqual(await owner.candidate().then(value => value.unlisted), [])

  await writeJson(file('theme.json'), { format: 1, values: { 'color-canvas': '#123' } })
  await chmod(dir, 0o755)
  const reopened = await openOwner({ dir, git })
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  assert.equal((await reopened.read('tree')).theme['color-canvas'], '#123')
  assert.notEqual(await reopened.commitCandidate(), first)
})

test('candidate, promotion, return and drop keep memory outside the screen snapshot', async t => {
  const { owner, command, file } = await fixture(t)
  const baseline = await command('rev-parse', 'refs/gusta/prod')
  const themeA = { format: 1, values: { 'color-canvas': '#123' } }
  await writeJson(file('theme.json'), themeA)
  await writeJson(file('screens', 'daily.json'), screen('daily', 'Daily'))
  assert.deepEqual((await owner.candidate()).unlisted, ['screens/daily.json'])
  await owner.noteAddition({ name: 'daily', purpose: 'A daily view', files: ['screens/daily.json', 'theme.json'] })
  await writeFile(file('memory', 'note.md'), 'first memory')
  await writeFile(file('procedures', 'steps.md'), 'first procedure')
  await command('add', '--', 'memory/note.md', 'procedures/steps.md')
  const first = await owner.commitCandidate()
  const committed = (await command('diff-tree', '--no-commit-id', '--name-only', '-r', `${first}^`, first)).split('\n').sort()
  assert.deepEqual(committed, ['additions.json', 'screens/daily.json', 'theme.json'])
  assert.deepEqual((await command('diff', '--cached', '--name-only')).split('\n').sort(), ['memory/note.md', 'procedures/steps.md'])
  const before = await readFile(file('screens', 'daily.json'))
  assert.deepEqual((await owner.read('prod')).screens, [])
  assert.deepEqual((await owner.read('prod')).theme, {})
  assert.equal((await owner.read('tree')).screens[0].title, 'Daily')
  assert.deepEqual(await readFile(file('screens', 'daily.json')), before)

  // A memory commit made after the candidate must not move that candidate.
  await command('commit', '--quiet', '--only', '-m', 'Save memory', '--', 'memory/note.md', 'procedures/steps.md')
  assert.notEqual(await command('rev-parse', 'HEAD'), first)
  assert.equal(await owner.promote(), first)
  assert.equal(await command('rev-parse', 'refs/gusta/previous'), baseline)
  assert.equal((await owner.read('prod')).screens[0].title, 'Daily')

  await writeFile(file('memory', 'note.md'), 'new memory')
  await writeFile(file('procedures', 'steps.md'), 'new procedure')
  await writeJson(file('theme.json'), { format: 1, values: { 'color-canvas': '#456' } })
  await writeJson(file('screens', 'daily.json'), screen('daily', 'Changed'))
  await writeJson(file('screens', 'weekly.json'), screen('weekly', 'Weekly'))
  await owner.noteAddition({ name: 'weekly', purpose: 'A weekly view', files: ['screens/weekly.json'] })
  const second = await owner.commitCandidate()
  await owner.promote()
  assert.equal(await command('rev-parse', 'refs/gusta/previous'), first)
  assert.equal((await owner.read('prod')).screens.find(item => item.id === 'daily').title, 'Changed')
  assert.equal(await owner.returnToPrevious(), first)
  assert.equal(await owner.returnToPrevious(), null)
  assert.equal((await owner.read('prod')).screens[0].title, 'Daily')
  assert.equal((await owner.read('tree')).screens.find(item => item.id === 'daily').title, 'Changed')
  assert.equal(await command('rev-parse', 'HEAD'), second)

  await owner.drop()
  assert.deepEqual(await owner.read('tree'), await owner.read('prod'))
  assert.equal(await absent(file('screens', 'weekly.json')), true)
  assert.equal(await readFile(file('memory', 'note.md'), 'utf8'), 'new memory')
  assert.equal(await readFile(file('procedures', 'steps.md'), 'utf8'), 'new procedure')

  // An explicitly removed addition is still a valid candidate, and dropping it restores prod.
  assert.deepEqual(await owner.removeAddition('daily'), { removed: ['screens/daily.json', 'theme.json'], kept: [] })
  assert.equal(await absent(file('screens', 'daily.json')), true)
  assert.deepEqual((await owner.candidate()).unlisted, [])
  await owner.drop()
  assert.deepEqual(await owner.read('tree'), await owner.read('prod'))
})

test('addition updates retain entries and an unsuccessful migration switches one off', async t => {
  const { owner, file } = await fixture(t)
  await writeJson(file('screens', 'one.json'), screen('one'))
  await writeJson(file('screens', 'two.json'), screen('two'))
  await owner.noteAddition({ name: 'one', purpose: 'First purpose', files: [file('screens', 'one.json')] })
  await owner.noteAddition({ name: 'two', purpose: 'Second purpose', files: ['screens/two.json'] })
  await owner.noteAddition({ name: 'one', purpose: 'Updated purpose', files: ['screens/one.json'] })
  assert.deepEqual((await owner.read('tree')).additions, [
    { name: 'one', purpose: 'Updated purpose', files: ['screens/one.json'], catalog: CATALOG.catalog, off: false },
    { name: 'two', purpose: 'Second purpose', files: ['screens/two.json'], catalog: CATALOG.catalog, off: false },
  ])
  await owner.switchOff('one', 'The part is unavailable')
  await owner.noteAddition({ name: 'one', purpose: 'Still kept', files: ['screens/one.json'] })
  assert.deepEqual((await owner.read('tree')).additions[0], {
    name: 'one', purpose: 'Still kept', files: ['screens/one.json'], catalog: CATALOG.catalog, off: true, reason: 'The part is unavailable',
  })
  assert.equal(await absent(file('screens', 'one.json')), false)
  assert.deepEqual(await owner.removeAddition('two'), { removed: ['screens/two.json'], kept: [] })
  assert.deepEqual(await owner.removeAddition('two'), { removed: [], kept: [] })
  assert.equal(await absent(file('screens', 'two.json')), true)
  assert.deepEqual((await owner.read('tree')).additions.map(entry => entry.name), ['one'])
  await assert.rejects(owner.noteAddition({ name: 'bad', purpose: 'bad', files: ['memory/note.md'] }), /Invalid addition file/)
})

test('removing one addition does not erase the values of another sharing the theme file', async t => {
  const { owner, file } = await fixture(t)
  await writeJson(file('theme.json'), { format: 1, values: { 'color-canvas': '#123', 'color-ink': '#eee' } })
  await writeJson(file('screens', 'palette.json'), screen('palette'))
  await writeJson(file('screens', 'shared.json'), screen('shared'))
  const theme = await readFile(file('theme.json'))
  const shared = await readFile(file('screens', 'shared.json'))
  await owner.noteAddition({ name: 'surface', purpose: 'Change the surface', files: ['theme.json', 'screens/palette.json', 'screens/shared.json'] })
  await owner.noteAddition({ name: 'text', purpose: 'Change the text', files: [file('theme.json'), 'screens/shared.json'] })
  assert.deepEqual(await owner.removeAddition('surface'), { removed: ['screens/palette.json'], kept: ['theme.json', 'screens/shared.json'] })
  const result = await owner.read('tree')
  assert.deepEqual(result.additions.map(entry => entry.name), ['text'])
  assert.equal(result.theme['color-ink'], '#eee')
  assert.deepEqual(await readFile(file('theme.json')), theme)
  assert.deepEqual(await readFile(file('screens', 'shared.json')), shared)
  assert.equal(await absent(file('screens', 'palette.json')), true)
  assert.deepEqual(await owner.removeAddition('text'), { removed: ['theme.json', 'screens/shared.json'], kept: [] })
  assert.equal(await absent(file('theme.json')), true)
  assert.equal(await absent(file('screens', 'shared.json')), true)
})

test('invalid, oversized and malformed files are skipped with their missing requirements at both references', async t => {
  const { owner, file } = await fixture(t)
  await writeJson(file('theme.json'), { format: 2, values: { 'color-canvas': 'url(bad)' }, extra: true })
  await writeJson(file('screens', 'valid.json'), screen('valid'))
  await writeJson(file('screens', 'wrong.json'), { ...screen('wrong'), parts: [{ id: 'root', part: 'chart' }] })
  await writeFile(file('screens', 'broken.json'), '{')
  await writeFile(file('screens', 'large.json'), `${JSON.stringify(screen('large'))}${' '.repeat(SCREEN.maxBytes)}`)
  const check = result => {
    assert.equal(result.theme, null)
    assert.deepEqual(result.screens.map(item => item.id), ['valid'])
    const skipped = Object.fromEntries(result.skipped.map(item => [item.id, item.missing]))
    assert.deepEqual(Object.keys(skipped).sort(), ['broken', 'large', 'theme', 'wrong'])
    assert.ok(skipped.theme.some(item => item.where === '/format'))
    assert.ok(skipped.theme.some(item => item.where === '/extra'))
    assert.ok(skipped.theme.some(item => item.where === '/values/color-canvas'))
    assert.ok(skipped.wrong.some(item => item.name === 'chart'))
    assert.ok(skipped.broken.some(item => item.name === 'JSON'))
    assert.ok(skipped.large.some(item => item.name === 'maxBytes'))
  }
  check(await owner.read('tree'))
  await owner.commitCandidate()
  await owner.promote()
  await writeJson(file('theme.json'), { format: 1, values: {} })
  await writeJson(file('screens', 'wrong.json'), screen('wrong'))
  check(await owner.read('prod'))
  assert.deepEqual((await owner.read('tree')).screens.map(item => item.id), ['valid', 'wrong'])
})

test('drop refuses a screen folder redirected to memory', async t => {
  const { owner, file } = await fixture(t)
  await writeFile(file('memory', 'note.md'), 'keep this')
  await rm(file('screens'), { recursive: true })
  await symlink(file('memory'), file('screens'), 'dir')
  assert.equal((await lstat(file('screens'))).isSymbolicLink(), true)
  await assert.rejects(owner.drop(), /screen folder/)
  assert.equal(await readFile(file('memory', 'note.md'), 'utf8'), 'keep this')
})

test('a first start that was cut short is finished by the next one', async t => {
  const { root, git } = await fixture(t)
  const config = ['-c', 'user.name=x', '-c', 'user.email=x@localhost.invalid']
  // Cut after `git init`, then after the first commit with the theme written and staged.
  for (const [name, committed] of [['init-only', false], ['staged', true]]) {
    const dir = path.join(root, name)
    await execute('git', ['init', '--quiet', dir])
    if (committed) {
      await git(dir, [...config, 'commit', '--quiet', '--allow-empty', '-m', 'first'])
      await writeJson(path.join(dir, 'theme.json'), { format: 1, values: {} })
      await git(dir, ['add', 'theme.json'])
    }
    const owner = await openOwner({ dir, git })
    assert.deepEqual(await owner.read('prod'), { theme: {}, screens: [], additions: [], skipped: [] })
    assert.equal((await git(dir, ['status', '--porcelain'])).toString(), '')
    assert.equal((await git(dir, ['ls-tree', '-r', '--name-only', 'refs/gusta/prod'])).toString(), 'additions.json\ntheme.json\n')
  }
})

test('a used repository that lost its prod ref is not started again', async t => {
  const { dir, owner, git, command, file } = await fixture(t)
  await writeJson(file('screens', 'daily.json'), screen('daily'))
  await owner.commitCandidate()
  const head = await command('rev-parse', 'HEAD')
  await command('update-ref', '-d', 'refs/gusta/prod')
  await assert.rejects(openOwner({ dir, git }), /has lost refs\/gusta\/prod/)
  assert.equal(await command('rev-parse', 'HEAD'), head)
  assert.equal(await command('for-each-ref', '--format=%(refname)', 'refs/gusta/prod'), '')
})

test('drop restores prod from a candidate whose files cannot be read', async t => {
  const { owner, file } = await fixture(t)
  await writeJson(file('screens', 'daily.json'), screen('daily'))
  await owner.noteAddition({ name: 'daily', purpose: 'A daily view', files: ['screens/daily.json'] })
  await owner.commitCandidate()
  await owner.promote()
  const prod = await owner.read('prod')
  for (const broken of ['{', '{"format":1,"additions":[{"name":"x"}]}', '{"format":1,"additions":[{"name":"x","files":["memory/note.md"]}]}']) {
    await writeFile(file('additions.json'), broken)
    await writeFile(file('screens', 'daily.json'), '{')
    await writeJson(file('screens', 'extra.json'), screen('extra'))
    await owner.drop()
    assert.deepEqual(await owner.read('tree'), prod, broken)
    assert.equal(await absent(file('screens', 'extra.json')), true)
  }
})
