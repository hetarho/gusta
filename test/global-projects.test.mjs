import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execute, git } from './helpers/vibe-fixture.mjs'
import { registerProject, registeredProjects, removeProject } from '../src/project-registry.mjs'
import { maintainProjects, updateProjects } from '../src/project-updates.mjs'
import { newProject } from '../src/new-project.mjs'
import { getPackageInfo } from '../src/package-info.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { readSetting, vibeSettings } from '../src/settings.mjs'
import { createMenu } from '../src/tui-model.mjs'
import { recentFile, updateRecent } from '../src/tui-projects.mjs'
import { needsSetup } from '../src/onboarding.mjs'
import { readUiLanguage } from '../src/ui-language.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const run = async (cwd, ...args) => JSON.parse((await execute(process.execPath, [cli, ...args, '--json'], { cwd })).stdout)
async function isolated(t) {
  const parent = await realpath(await mkdtemp(path.join(tmpdir(), 'gusta projects-')))
  const config = process.env.XDG_CONFIG_HOME, state = process.env.XDG_STATE_HOME
  process.env.XDG_CONFIG_HOME = path.join(parent, 'config')
  process.env.XDG_STATE_HOME = path.join(parent, 'state')
  t.after(async () => {
    if (config) process.env.XDG_CONFIG_HOME = config
    else delete process.env.XDG_CONFIG_HOME
    if (state) process.env.XDG_STATE_HOME = state
    else delete process.env.XDG_STATE_HOME
    await rm(parent, { recursive: true, force: true })
  })
  return parent
}
const read = (root, file) => readFile(path.join(root, file), 'utf8')
const create = (parent, name) => newProject({ targetRoot: parent, name, stack: 'undecided', plan: 'A first version' })

test('new keeps the parent untouched, validates child paths, and starts with a lintable stage-zero plan', async t => {
  const parent = await isolated(t)
  await git(parent, 'init', '-q')
  const problem = '문제 설명 '.repeat(40) + '끝까지 보존'
  const value = 'Essential value '.repeat(14) + 'Keep this part'
  const { root, next, confirmed } = await run(parent, 'new', 'child folder', '--plan', '첫 기획 $(echo literal)', '--stack', 'undecided', '--problem', problem, '--value', value)
  assert.equal(next, '/gusta vision')
  assert.equal(confirmed, false)
  assert.equal(await git(root, 'rev-parse', '--show-toplevel'), root)
  assert.equal(await git(root, 'rev-list', '--count', 'HEAD'), '1')
  assert.equal(await git(parent, 'rev-parse', '--show-toplevel'), parent)
  const idea = await read(root, 'spec/ideation/initial.md')
  assert.ok(idea.includes(problem) && idea.includes(value))
  assert.match(await read(root, 'spec/ssot/VISION.md'), /full answer in ideation\/initial.md/)
  assert.equal(root, path.join(parent, 'child folder'))
  assert.match(await read(root, 'spec/STATE.md'), /\|---\|---\|---\|---\|---\|\n\| VISION /)
  assert.match(await read(root, 'spec/ssot/VISION.md'), /VISION-2 \[\?\].*첫 기획/)
  assert.match(await read(root, 'spec/TASTE.md'), /gusta-kind: taste/)
  assert.match(await read(root, '.git/gusta/v1/CHOICES.md'), /gusta-kind: choices/)
  assert.match(await read(root, 'spec/STATE.md'), /^gusta-registered: true$/m)
  assert.match(await read(root, 'spec/ideation/initial.md'), /stage:0[\s\S]*첫 기획 \$\(echo literal\)[\s\S]*undecided/)
  assert.equal((await lintSpec({ targetRoot: root })).ok, true)
  assert.ok(JSON.parse(await read(root, '.gusta-lock.json')).files['.agents/skills/gusta/SKILL.md'])
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(await git(parent, 'diff', '--cached'), '')
  assert.deepEqual((await run(parent, 'projects')).projects.map(entry => entry.root), [root])
  for (const name of ['.', '..', '../escape', 'a/b', 'a\\b', 'child folder', '-flag']) await assert.rejects(create(parent, name))
  await assert.rejects(newProject({ targetRoot: parent, name: 'bad', stack: 's', plan: 'bad\n## injected' }))
  assert.equal((await registeredProjects()).length, 1)
})

test('a confirmed VISION is committed and usable before stack selection, drafts stay out of defaults', async t => {
  const parent = await isolated(t)
  const draft = await run(parent, 'new', 'draft')
  assert.equal(draft.next, '/gusta vision')
  assert.match(await git(draft.root, 'show', 'HEAD:spec/STATE.md'), /Complete spec\/ssot\/VISION.md/)
  assert.deepEqual((await run(draft.root, 'taste', 'show', '--defaults')).vision, [])
  assert.deepEqual((await lintSpec({ targetRoot: draft.root })).errors, [])
  const args = ['--problem', 'Readers lose context', '--plan', 'Compare changes in one place', '--confirm-vision']
  for (const value of [[], ['--value', '미정'], ['--value', 'UNDECIDED']]) {
    await assert.rejects(run(parent, 'new', 'confirmed', ...args, ...value), /Confirm VISION/)
    await assert.rejects(read(parent, 'confirmed/.git/HEAD'), { code: 'ENOENT' })
  }
  const value = 'Preserve focus. '.repeat(15).trim()
  const result = await run(parent, 'new', 'confirmed', ...args, '--value', value)
  assert.equal(result.confirmed, true)
  assert.equal(result.next, '/gusta sketch initial')
  const root = result.root
  const file = await git(root, 'show', 'HEAD:spec/ssot/VISION.md')
  assert.match(file, /gusta-first: \[1, 2, 3\]/)
  assert.doesNotMatch(file, /\[\?\]|Draft:/)
  assert.match(await git(root, 'show', 'HEAD:spec/STATE.md'), /\| VISION \| 1 \| 1 \| - \| 0 \|/)
  assert.deepEqual((await run(root, 'taste', 'show', '--defaults')).vision, [
    '- VISION-1 [o] Readers lose context', '- VISION-2 [o] Compare changes in one place', '- VISION-3 [o] ' + value,
  ])
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('skill bootstrap initializes Git only in the new project and never commits existing work', async t => {
  const root = await isolated(t)
  const init = folder => run(folder, 'taste', 'init', '--init-git')
  await assert.rejects(init(root), /Create GUSTA/)
  await assert.rejects(read(root, '.git/HEAD'), { code: 'ENOENT' })
  await mkdir(path.join(root, 'spec'))
  const template = await readFile(new URL('../skills/gusta-create-architecture/assets/STATE.md', import.meta.url))
  await writeFile(path.join(root, 'spec/STATE.md'), template)
  await writeFile(path.join(root, 'work.txt'), 'keep')
  await vibeSettings({ global: true, set: ['land=delivery'] })
  assert.deepEqual((await init(root)).created, ['spec/ssot/VISION.md', 'spec/TASTE.md'])
  assert.equal(await git(root, 'symbolic-ref', '--short', 'HEAD'), 'delivery')
  assert.match(await read(root, 'spec/STATE.md'), /always: -[\s\S]*Complete spec\/ssot\/VISION.md/)
  assert.equal(await git(root, 'ls-files'), '')
  assert.equal(await read(root, 'work.txt'), 'keep')
  await git(root, 'add', 'work.txt')
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'baseline')
  const head = await git(root, 'rev-parse', 'HEAD')
  assert.deepEqual((await init(root)).created, [])
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  await assert.rejects(init(path.join(root, 'spec')), /project root/)
})

test('registration handles copied skills, other machines, worktrees, missing paths and more than ten entries', async t => {
  const parent = await isolated(t)
  const root = path.join(parent, 'repo')
  await mkdir(path.join(root, '.agents/skills/gusta'), { recursive: true })
  await writeFile(path.join(root, '.agents/skills/gusta/SKILL.md'), '# entry')
  assert.equal((await run(root, 'projects', 'register')).added, true)
  await mkdir(path.join(root, 'spec'))
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, '---\r\ncustom: keep\r\n---\r\n# STATE\r\n')
  assert.equal((await registerProject({ targetRoot: root })).marked, true)
  const before = await readFile(state, 'utf8')
  assert.match(before, /custom: keep\r\ngusta-kind: state\r\ngusta-registered: true\r\n/)
  await git(root, 'init', '-q')
  await git(root, 'add', '.')
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init')
  const other = path.join(parent, 'other')
  await git(root, 'worktree', 'add', '-q', '--detach', other)
  await writeFile(path.join(other, 'spec/STATE.md'), '# STATE\n')
  const linked = await registerProject({ targetRoot: other })
  assert.deepEqual(linked, { root, added: false, marked: true })
  assert.match(await read(other, 'spec/STATE.md'), /gusta-registered: true/)
  assert.equal(await readFile(state, 'utf8'), before)
  process.env.XDG_CONFIG_HOME = path.join(parent, 'second')
  assert.equal((await registerProject({ targetRoot: path.join(other, 'spec') })).added, true)
  assert.equal(await readFile(state, 'utf8'), before)
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const dir = path.join(parent, String(i))
    await mkdir(path.join(dir, 'spec'), { recursive: true })
    await writeFile(path.join(dir, 'spec/STATE.md'), '# STATE\n')
    await registerProject({ targetRoot: dir })
  }))
  assert.equal((await registeredProjects()).length, 13)
  await rename(root, root + '-moved')
  assert.equal((await registeredProjects()).find(entry => entry.root === root).available, false)
  await removeProject(root)
  assert.equal((await registeredProjects()).length, 12)
})

test('opening an unrelated folder leaves a foreign spec and registry untouched', async t => {
  const parent = await isolated(t)
  await mkdir(path.join(parent, 'spec'))
  const text = '# Other state\n'
  await writeFile(path.join(parent, 'spec/STATE.md'), text)
  assert.equal(await registerProject({ targetRoot: parent, optional: true }), null)
  assert.deepEqual(await registeredProjects(), [])
  assert.equal(await read(parent, 'spec/STATE.md'), text)
})

test('a spec symlink cannot put the registration marker in an external file', { skip: process.platform === 'win32' }, async t => {
  const root = await isolated(t)
  await mkdir(path.join(root, 'outside'))
  await writeFile(path.join(root, 'outside/STATE.md'), '# STATE')
  await symlink(path.join(root, 'outside'), path.join(root, 'spec'))
  await assert.rejects(registerProject({ targetRoot: root }), /Unsafe/)
  assert.equal(await read(root, 'outside/STATE.md'), '# STATE')
  assert.deepEqual(await registeredProjects(), [])
})

test('version maintenance isolates staged changes, skips conflicts and never replaces an existing branch', async t => {
  const parent = await isolated(t)
  const version = (await getPackageInfo()).version
  const { root } = await create(parent, 'working')
  const other = (await create(parent, 'conflict')).root
  const skill = '.agents/skills/gusta/SKILL.md'
  for (const cwd of [root, other]) {
    const lock = JSON.parse(await read(cwd, '.gusta-lock.json'))
    lock.packageVersion = '0.0.1'
    lock.agentVersions = { shared: '0.0.1', claude: '0.0.1' }
    await writeFile(path.join(cwd, '.gusta-lock.json'), JSON.stringify(lock))
    if (cwd === other) await writeFile(path.join(cwd, skill), 'custom version')
    else {
      await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agent-block: true\n')
      await writeFile(path.join(root, 'AGENTS.md'), '# Local rules\n')
      await git(root, 'rm', '-q', 'spec/TASTE.md', 'spec/ssot/VISION.md')
      await writeFile(path.join(root, 'spec/STATE.md'), (await read(root, 'spec/STATE.md')).replace(/^\| VISION .*\n/m, ''))
    }
    await git(cwd, 'add', '-A')
    await git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'prior')
  }
  await git(root, 'branch', 'gusta')
  await writeFile(path.join(root, skill), 'uncommitted')
  await writeFile(path.join(root, 'staged'), 'keep')
  await git(root, 'add', 'staged')
  const snapshot = async () => Promise.all([git(root, 'rev-parse', 'HEAD'), git(root, 'write-tree'), git(root, 'status', '--porcelain'), read(root, skill)])
  const before = await snapshot()
  const result = await maintainProjects()
  assert.deepEqual(result.projects.map(entry => entry.status), ['failed', 'created'])
  const { branch, commit } = result.projects[1]
  assert.equal(branch, 'gusta-update-' + version)
  assert.equal(JSON.parse(await git(root, 'show', branch + ':.gusta-lock.json')).packageVersion, version)
  assert.equal(await git(root, 'rev-parse', branch + '^'), before[0])
  assert.match(await git(root, 'show', branch + ':AGENTS.md'), /^# Local rules[\s\S]*gusta:begin/)
  assert.equal(await read(root, 'AGENTS.md'), '# Local rules\n')
  assert.match(await git(root, 'show', branch + ':spec/STATE.md'), /^\| VISION /m)
  assert.match(await git(root, 'show', branch + ':spec/ssot/VISION.md'), /gusta-first: \[\]/)
  assert.match(await git(root, 'show', branch + ':spec/TASTE.md'), /## tentative/)
  await assert.rejects(read(root, 'spec/TASTE.md'), { code: 'ENOENT' })
  assert.deepEqual(await snapshot(), before)
  assert.equal(await maintainProjects(), undefined)
  assert.equal((await updateProjects()).projects[1].status, 'existing')
  assert.equal(await git(root, 'rev-parse', branch), commit)
  assert.equal(await git(other, 'branch', '--list', branch), '')
  assert.equal((await registeredProjects())[0].update.status, 'failed')
})

test('CLIs updating the same projects at once report one update branch each and no failure', async t => {
  const parent = await isolated(t)
  const version = (await getPackageInfo()).version
  const roots = []
  for (const name of ['first', 'second']) {
    const { root } = await create(parent, name)
    const lock = JSON.parse(await read(root, '.gusta-lock.json'))
    lock.packageVersion = '0.0.1'
    for (const agent of Object.keys(lock.agentVersions)) lock.agentVersions[agent] = '0.0.1'
    await writeFile(path.join(root, '.gusta-lock.json'), JSON.stringify(lock))
    await git(root, 'add', '-A')
    await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'prior')
    roots.push(root)
  }
  // Two sessions in two projects start the upgraded CLI together: each updates every registered project.
  const runs = await Promise.all([updateProjects(), updateProjects(), updateProjects()])
  for (const [index, root] of roots.entries()) {
    const results = runs.map(run => run.projects.find(project => project.root === root))
    assert.deepEqual(results.map(result => result.error), [undefined, undefined, undefined])
    assert.deepEqual(results.map(result => result.status).sort(), ['created', 'existing', 'existing'])
    const commit = await git(root, 'rev-parse', 'gusta-update-' + version)
    assert.deepEqual(results.map(result => result.commit), [commit, commit, commit])
    assert.equal((await registeredProjects())[index].update.branch, 'gusta-update-' + version)
  }
  assert.deepEqual(runs.map(run => run.ok), [true, true, true])
})

test('first launch asks once, permits cancellation and creates a child under the selected directory', async t => {
  const parent = await isolated(t)
  const menu = () => createMenu({ targetRoot: parent, onboard: true, choiceRequest: async () => ({ groups: [] }) })
  let ui = await menu()
  await ui.page.back()
  assert.equal(await needsSetup(), true)
  ui = await menu()
  for (const label of ['한국어', 'codex', 'codex,claude', 'acceptEdits', '확인']) await ui.page.items.find(item => item.label === label).choose()
  assert.equal(await needsSetup(), false)
  assert.equal(await readUiLanguage(), 'ko')
  assert.equal(await readSetting({ root: parent }, 'agents'), 'codex,claude')
  ui = await menu()
  assert.equal(ui.page.kind, 'home')
  ui.page.filter('/new-project')
  assert.equal(ui.page.items.length, 1)
  await ui.page.submit()
  assert.equal(ui.page.title, '새 프로젝트 폴더 이름')
  await ui.page.submit('created')
  for (const [number, text] of ['problem', 'idea', 'value'].entries()) {
    assert.ok(ui.page.title.startsWith('VISION ' + (number + 1) + '/3'))
    await ui.page.submit(text)
  }
  assert.equal(ui.page.title, 'VISION 확인')
  await ui.page.items.find(item => item.label === '답변 전체 보기').choose()
  assert.match(ui.page.content, /problem[\s\S]*idea[\s\S]*value/)
  await ui.page.back()
  await ui.page.items.find(item => item.label === 'VISION 확정').choose()
  assert.equal(ui.page.title, '원하는 기술 스택')
  await ui.page.submit('stack')
  await ui.page.items[1].choose()
  assert.equal(ui.root, path.join(parent, 'created'))
  assert.equal((await run(ui.root, 'taste', 'show')).vision.length, 3)
  assert.match(ui.page.message, /gusta sketch initial/)
  assert.equal(await readSetting({ root: ui.root }, 'orchestrator'), 'codex')
})

test('named wizard can edit or defer VISION without confirming blank answers or creating files on cancel', async t => {
  const parent = await isolated(t)
  const ui = await createMenu({ screen: 'new', projectName: 'child', targetRoot: parent, choiceRequest: async () => ({ groups: [] }) })
  assert.match(ui.page.title, /^VISION 1\/3/)
  for (const text of ['Problem', 'Outcome', '']) await ui.page.submit(text)
  assert.ok(!ui.page.items.some(item => item.label === 'Confirm VISION'))
  await ui.page.items.find(item => item.label === 'Edit answers').choose()
  assert.equal(ui.page.text, 'Problem')
  for (const text of ['Edited', 'Outcome', 'Focus']) await ui.page.submit(text)
  await ui.page.items.find(item => item.label === 'Keep as draft').choose()
  await ui.page.submit('')
  await ui.page.back()
  await assert.rejects(read(parent, 'child/.git/HEAD'), { code: 'ENOENT' })
  await ui.page.submit('')
  await ui.page.items[1].choose()
  assert.match(ui.page.message, /gusta vision/)
  assert.match(await read(ui.root, 'spec/ssot/VISION.md'), /Draft: Edited/)
  assert.deepEqual((await run(ui.root, 'taste', 'show')).vision, [])
})

test('the first upgrade imports legacy recent projects once and uses the committed landing branch', async t => {
  const parent = await isolated(t)
  const { root } = await create(parent, 'legacy')
  await removeProject(root)
  await updateRecent(recentFile(), root)
  await updateRecent(recentFile(), path.join(parent, 'missing'))
  const base = await git(root, 'rev-parse', 'HEAD')
  await git(root, 'branch', 'release', base)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: release\n')
  await git(root, 'add', '.')
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'choose land')
  const result = await maintainProjects()
  assert.equal(result.projects.length, 1)
  assert.equal(result.projects[0].status, 'current')
  assert.equal(result.projects[0].base, base)
  await git(root, 'branch', 'gusta-update-99.0.0')
  const conflict = (await updateProjects('99.0.0')).projects[0]
  assert.equal(conflict.status, 'failed')
  assert.match(conflict.error, /Branch name in use/)
  await removeProject(root)
  await maintainProjects()
  assert.deepEqual(await registeredProjects(), [])
})

test('a new project can inherit an explicit land and managed instructions without local overrides', async t => {
  const parent = await isolated(t)
  await vibeSettings({ global: true, set: ['land=integration', 'agent-block=true', 'auto-call=false'] })
  const { root } = await create(parent, 'inherited')
  assert.equal(await git(root, 'branch', '--show-current'), 'integration')
  assert.match(await git(root, 'show', 'HEAD:AGENTS.md'), /auto-call: off/)
  await assert.rejects(read(root, 'spec/SETTINGS.md'), { code: 'ENOENT' })
  await execute(process.execPath, [cli, 'check'], { cwd: root })
  assert.equal((await updateProjects()).projects[0].status, 'current')
})
