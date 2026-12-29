import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, copyFile, cp, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { checkedArchives, nativeDocuments, nativeExecutable, nativeListing, nativeSkillFiles } from '../src/native.mjs'
import { checkSkills, installSkills } from '../src/installer.mjs'
import { assembleBrief, specSource } from '../src/spec-context.mjs'
import { readTaskBoard } from '../src/task-board.mjs'
import { discoverSkills } from '../src/skill-set.mjs'
import { fixture, execute } from './helpers/vibe-fixture.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url))
const cli = path.join(pkg, 'bin/gusta.mjs')
const enabled = existsSync(nativeExecutable) && process.env.GUSTA_NATIVE !== '0'
const js = { ...process.env, GUSTA_NATIVE: '0' }
const native = enabled ? test : test.skip

async function result(file, args, env = process.env) {
  try {
    const { stdout, stderr } = await execute(file, args, { env })
    return { stdout, stderr, code: 0 }
  } catch ({ stdout, stderr, code }) {
    return { stdout, stderr, code }
  }
}

test('without native acceleration, the package still lists and validates all skills', async t => {
  const { temporary } = await fixture(t, 0)
  const env = { ...js, XDG_CONFIG_HOME: path.join(temporary, 'settings') }
  const skills = await discoverSkills({ allowEmpty: true })
  const expected = skills.map(s => `${s.name}\t${s.metadata.description}\n`).join('')
  assert.equal((await execute(process.execPath, [cli, 'list'], { env })).stdout, expected || 'No skills registered.\n')
  assert.equal((await execute(process.execPath, [cli, 'validate', '--allow-empty'], { env })).stdout, `Validated ${skills.length} skills\n`)
  await execute(process.execPath, [cli, 'language', 'ko'], { env })
  assert.equal((await execute(process.execPath, [cli, 'validate', '--allow-empty'], { env })).stdout, `스킬 검증 완료: ${skills.length}개\n`)
  if (enabled) assert.deepEqual(await result(nativeExecutable, ['validate'], env), await result(process.execPath, [cli, 'validate'], env))
  if (enabled && skills.length) assert.equal(await nativeListing(), expected)
})

native('both CLI entry points preserve versions, listings, help, validation and errors', async () => {
  for (const args of [['--version'], ['list'], ['validate'], ['validate', '--allow-empty'], ['list', '--bad'], ['--help']]) {
    const expected = await result(process.execPath, [cli, ...args], js)
    assert.deepEqual(await result(nativeExecutable, args), expected)
    assert.deepEqual(await result(process.execPath, [cli, ...args]), expected)
  }
})

native('relocating the package reads its own skills and delegates malformed inputs to JS', async (t) => {
  const { temporary } = await fixture(t)
  const copy = path.join(temporary, 'package with spaces')
  const entry = path.join(copy, 'bin/gusta.mjs')
  const engine = path.join(copy, path.relative(pkg, nativeExecutable))
  const folder = path.join(copy, 'skills', 'sample')
  await mkdir(folder, { recursive: true })
  await mkdir(path.dirname(engine), { recursive: true })
  await cp(path.join(pkg, 'src'), path.join(copy, 'src'), { recursive: true })
  await copyFile(cli, entry)
  const check = async (code) => {
    const expected = await result(process.execPath, [entry, 'list'], js)
    assert.equal(expected.code, code)
    assert.deepEqual(await result(engine, ['list']), expected)
    assert.deepEqual(await result(process.execPath, [entry, 'list']), expected)
  }
  const file = path.join(folder, 'SKILL.md')
  await writeFile(file, '---\nname: sample\ndescription: description\n---\n')
  const list = () => result(process.execPath, [entry, 'list'])
  const expected = { stdout: 'sample\tdescription\n', stderr: '', code: 0 }
  assert.deepEqual(await list(), expected)
  await copyFile(nativeExecutable, engine)
  if (process.platform !== 'win32') {
    await chmod(engine, 0o644)
    assert.deepEqual(await list(), expected)
  }
  await chmod(engine, 0o755)
  await writeFile(file, '---\nname: mismatch\ndescription: description\n---\n')
  await check(1)
  await writeFile(file, '\uFEFF---\r\nname: sample\r\ndescription: >-\r\n  첫 줄\r\n  second line\r\n---\r\n')
  assert.equal((await execute(engine, ['--scan-skills'])).stdout, 'sample\t첫 줄 second line\n')
  await check(0)
  if (process.platform !== 'win32') {
    await symlink(file, path.join(folder, 'link'))
    await check(1)
  }
})

native('installed copies preserve binary bytes, CRLF, local edits and parent link protections', async t => {
  const { root, temporary } = await fixture(t, 0)
  const skillsRoot = path.join(temporary, 'skills')
  const dir = path.join(skillsRoot, 'sample')
  await mkdir(path.join(dir, 'assets'), { recursive: true })
  const header = '---\nname: sample\ndescription: Example\n---\n'
  await writeFile(path.join(dir, 'SKILL.md'), header)
  const binary = Buffer.from([0, 0xff, 13, 10])
  for (let i = 0; i < 64; i++) await writeFile(path.join(dir, 'assets', String(i)), binary)
  const options = { skillsRoot, targetRoot: root, agents: ['claude'] }
  const { actions } = await installSkills(options)
  const files = actions.map(action => action.relativePath)
  const copies = await nativeSkillFiles(root, files)
  assert.deepEqual(copies.get('.claude/skills/sample/assets/0'), binary)
  assert.equal(await nativeSkillFiles(root, [...files, '../outside']), null)
  assert.equal((await installSkills(options)).counts.unchanged, files.length)
  const installed = path.join(root, '.claude/skills/sample')
  await writeFile(path.join(installed, 'SKILL.md'), header.replaceAll('\n', '\r\n'))
  assert.equal((await checkSkills(options)).ok, true)
  const changed = '.claude/skills/sample/assets/1'
  const edited = Buffer.from([0, 0xff, 10])
  await writeFile(path.join(root, changed), edited)
  assert.deepEqual((await checkSkills(options)).mismatches, [{ type: 'changed', relativePath: changed }])
  await assert.rejects(installSkills(options), /충돌/)
  assert.deepEqual(await readFile(path.join(root, changed)), edited)
  const outside = path.join(temporary, 'outside')
  await rename(path.join(installed, 'assets'), outside)
  await symlink(outside, path.join(installed, 'assets'), 'junction')
  assert.equal(await nativeSkillFiles(root, files), null)
  await assert.rejects(installSkills({ ...options, force: true }), /심볼릭 링크/)
  assert.deepEqual(await readFile(path.join(outside, '1')), edited)
})

native('large archives keep file order, duplicate detection, errors and warnings from JS', async (t) => {
  const { root } = await fixture(t, 0)
  const dir = path.join(root, 'spec/tasks/done')
  const files = Array.from({ length: 260 }, (_, i) => `T${1000 + i}.sample.md`)
  const good = '> st:done@261101\r\n## result\r\n- outcome: 완료\r\n'
  for (const file of files) await writeFile(path.join(dir, file), good)
  assert.equal(await checkedArchives(dir, files.slice(0, 64)), null)
  assert.equal(await checkedArchives(dir, files.slice(0, 128)), '+'.repeat(128))
  assert.equal(await checkedArchives(dir, files), '+'.repeat(files.length))
  await writeFile(path.join(dir, files[1]), good + '## result\n')
  await writeFile(path.join(dir, files[2]), good.replace('done@261101', 'todo'))
  await writeFile(path.join(dir, 'T1000.second.md'), good)
  // Include uncertain files around chunk boundaries and at the end of an uneven split.
  for (const i of [64, 65, 129, 194, 258]) await writeFile(path.join(dir, files[i]), good + '## result\n')
  const flags = await checkedArchives(dir, files.slice(0, -1))
  assert.deepEqual([...flags].flatMap((flag, i) => flag === '?' ? [i] : []), [1, 2, 64, 65, 129, 194, 258])
  const args = [cli, 'lint', '--target', root]
  const baseline = await result(process.execPath, args, js)
  assert.equal(baseline.code, 1)
  assert.match(baseline.stderr, /완료 태스크 파일 중복/)
  assert.match(baseline.stderr, /아카이브된 태스크의 st/)
  assert.match(baseline.stdout, /result가 비어/)
  assert.deepEqual(await result(process.execPath, args), baseline)
})

native('large checkout reads preserve raw text, diagnostics and the separate commit snapshot', async t => {
  const { root } = await fixture(t, 70)
  const dir = path.join(root, 'spec/tasks')
  const names = Array.from({ length: 70 }, (_, i) => `T${String(i + 1).padStart(3, '0')}.example.md`)
  const text = '# T001 수정 😀\r\n> st:todo | ssot:- | base:- | dep:T999\r\n\0'
  await writeFile(path.join(dir, names[0]), Buffer.concat([Buffer.from(text), Buffer.from([0xff])]))
  await writeFile(path.join(dir, names[1]), '')
  assert.equal(await nativeDocuments(dir, names.slice(0, 5)), null)
  const documents = await nativeDocuments(dir, names)
  assert.deepEqual([...documents.keys()], names)
  assert.equal(documents.get(names[0]), text + '\uFFFD')
  assert.equal(documents.get(names[1]), '')
  assert.equal(await nativeDocuments(dir, [...names, 'missing.md']), null)
  assert.equal(await nativeDocuments(dir, [...names, '../STATE.md']), null)
  const snapshot = await readTaskBoard({ targetRoot: root, ref: 'HEAD' })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.tasks[0].title, 'Example')
  for (const cmd of [['board', '--json'], ['lint', '--hints']]) {
    const args = [cli, ...cmd, '--target', root]
    const baseline = await result(process.execPath, args, js)
    assert.equal(baseline.code, 1)
    assert.match(baseline.stdout + baseline.stderr, /T999/)
    assert.deepEqual(await result(process.execPath, args), baseline)
  }
  await writeFile(path.join(dir, names[1]), Buffer.alloc(4 * 1024 * 1024))
  assert.equal(await nativeDocuments(dir, names), null)
  const lateTitle = '> st:todo | ssot:- | base:- | dep:-\r\n# T002 Late title\n'
  await writeFile(path.join(dir, names[1]), lateTitle + 'x'.repeat(4 * 1024 * 1024))
  const headers = await nativeDocuments(dir, names, { headers: true })
  assert.equal(headers.get(names[1]), lateTitle.split('#')[0])
  assert.equal((await readTaskBoard({ targetRoot: root })).tasks[1].title, 'Late title')
  const board = [cli, 'board', '--json', '--target', root]
  assert.deepEqual(await result(process.execPath, board), await result(process.execPath, board, js))
})

native('a brief reads local referrers in order without mixing in committed documents', async t => {
  const { root } = await fixture(t, 130)
  const domains = Array.from({ length: 70 }, (_, i) => 'X' + String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26))
  for (const id of domains) {
    await writeFile(path.join(root, 'spec/ssot', id + '.md'), `# ${id}\n> r1\n## decisions\n- ${id}-1 [o] →!ARCH-1\n## chg\n`)
  }
  await writeFile(path.join(root, 'spec/tasks/T001.example.md'), 'changed in the checkout')
  const source = await specSource({ targetRoot: root })
  const files = (await source.list('spec/tasks')).filter(name => name.endsWith('.md')).map(name => `spec/tasks/${name}`)
  assert.match((await source.readBatch(files))[1], /## result/)
  assert.doesNotMatch((await source.readBatch(files, { headers: true }))[1], /## result/)
  const roots = ['ARCH-1']
  const brief = await assembleBrief({ source, roots })
  assert.deepEqual(brief, await assembleBrief({ source: { ...source, readBatch: undefined }, roots }))
  assert.equal(brief.referrers[0].tasks.length, 129)
  assert.equal(brief.referrers[0].decisions.length, domains.length)
})

native('status reads first quotes without sending long bodies, lint passes over reports', async t => {
  const { root } = await fixture(t, 66)
  const dir = path.join(root, 'spec/reports')
  await mkdir(dir, { recursive: true })
  const names = Array.from({ length: 66 }, (_, i) => `261101-ab${i}.md`)
  for (const [i, name] of names.entries()) {
    const header = `# REPORT ${name.slice(0, -3)}\r\n> mode:autopilot | host:예시 | from:- | to:${i ? 'done' : '-'} | push:-\r\n`
    await writeFile(path.join(dir, name), header + '> to:-\n## done\n## decided\n## parked\n## checks\n' + (i ? '## next\n' : ''))
  }
  const file = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(file, '# T001 예시\n> st:todo | run:codex/demo@high | explore:1h\n> st:done@261101\n' + 'x'.repeat(4 * 1024 * 1024))
  const headers = await nativeDocuments(dir, names, { headers: true })
  assert.equal(headers.get(names[0]), '# REPORT 261101-ab0\r\n> mode:autopilot | host:예시 | from:- | to:- | push:-\r\n')
  const args = [cli, 'vibe', 'status', '--no-fetch', '--target', root]
  const status = await result(process.execPath, args)
  assert.equal(status.code, 0)
  assert.deepEqual(status, await result(process.execPath, args, js))
  const parsed = JSON.parse(status.stdout)
  assert.deepEqual([parsed.unfinished, 'openReports' in parsed], [[], false])
  assert.equal(parsed.remaining[0].run, 'codex/demo@high')
  const lint = [cli, 'lint', '--target', root]
  const checked = await result(process.execPath, lint)
  assert.match(checked.stderr, /T001\.example\.md/)
  assert.doesNotMatch(checked.stdout + checked.stderr, /261101-ab/)
  assert.deepEqual(checked, await result(process.execPath, lint, js))
})
