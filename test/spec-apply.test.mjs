import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { vibePlanApply } from '../src/spec-apply.mjs'
import { parseSsot, quoteFields, quoteLine, sections, tableRows } from '../src/spec-format.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { git } from '../src/workspace.mjs'
import { execute, fixture } from './helpers/landing-fixture.mjs'
import { vibeTask } from './helpers/unit-policy.mjs'

const apply = (targetRoot, plan, options = {}) => vibePlanApply({ targetRoot, file: '-', ...options }, {
  stdin: Readable.from([JSON.stringify(plan)]), now: () => new Date('2026-01-03T00:00:00Z'),
})
const read = (root, file) => readFile(path.join(root, file), 'utf8')
const arch = 'spec/ssot/ARCH.md', state = 'spec/STATE.md'
const task = { key: 'first', title: 'Update', decisions: ['ARCH-1'], goal: 'Use the rule.', acceptance: ['Unit check.'] }

test('checked acceptance alone cannot close a generated task with an unwritten result', async t => {
  const { root } = await fixture(t, [])
  await git(root, ['switch', '-c', 'implementation'])
  const { tasks: [created] } = await apply(root, { schemaVersion: 1, tasks: [task] }, { commit: true, tag: 'test' })
  const options = { targetRoot: root, task: created.id, tag: 'test' }
  await vibeTask({ ...options, step: 'start' })
  const file = `spec/tasks/${created.id}.first.md`
  await writeFile(path.join(root, file), (await read(root, file)).replace('- [ ]', '- [v]'))
  await assert.rejects(vibeTask({ ...options, step: 'done' }), /result|outcome|verified/)
  assert.match(await read(root, file), /st:doing@/)
})

test('one revision, a full replacement and a keyed addition, literal text and task dependencies', async t => {
  const { root } = await fixture(t, [])
  const literal = '- 한글 🙂 | $& $1 `code` "quoted" ## heading'
  const extra = '\n\n## personal notes  \n\nKeep   this.\n\n'
  await writeFile(path.join(root, state), ((await read(root, state)) + extra).replaceAll('\n', '\r\n'))
  await writeFile(path.join(root, arch), (await read(root, arch)).replaceAll('\n', '\r\n'))
  const plan = { schemaVersion: 1, decisions: [
    { id: 'ARCH-1', base: 1, text: literal, points: [{ text: '## heading', points: [literal] }], change: 'node→' + literal },
    { key: 'added', domain: 'ARCH', base: 1, text: '## heading', change: literal },
  ], tasks: [
    { ...task, title: literal, goal: '## heading', acceptance: [literal], notes: [literal + '\r\n## heading\r\n- end'],
      lane: 'update', run: 'codex/model@high', kind: 'code', touches: ['src/one.mjs'] },
    { ...task, key: 'second', decisions: ['added'], dep: ['first'] },
  ] }
  const answer = await apply(root, plan)
  assert.deepEqual(answer.warnings, [])
  assert.deepEqual(answer.revisions, { ARCH: 2 })
  assert.deepEqual(answer.decisions.map(d => d.id), ['ARCH-1', 'ARCH-3'])
  assert.deepEqual(answer.tasks, [{ key: 'first', id: 'T001' }, { key: 'second', id: 'T002' }])
  const content = await read(root, arch), doc = parseSsot(content)
  assert.doesNotMatch(content, /(?<!\r)\n/)
  assert.equal(doc.rev, 2)
  assert.equal(doc.decisions.get('ARCH-1').text, `- ARCH-1 [o] ${literal}\n  - ## heading\n    - ${literal}`)
  assert.equal(doc.decisions.get('ARCH-2').text, '- ARCH-2 [o] tests: node --test')
  assert.equal(doc.decisions.get('ARCH-3').text, '- ARCH-3 [o] ## heading')
  assert.equal(doc.sections.get('chg').text, `- r2 260103 ARCH-1✎ node→${literal} · ARCH-3+ ${literal}\n- r1 260924 initial`)
  const board = await read(root, state), parts = sections(board)
  assert.ok(board.endsWith(extra.replaceAll('\n', '\r\n')))
  assert.deepEqual(tableRows(parts.get('ssot')), [['ARCH', '2', '2', '-', '0']])
  assert.deepEqual(tableRows(parts.get('tasks')), [
    ['T001', literal.replace('|', '\\|'), 'ARCH', '-', 'todo'], ['T002', 'Update', 'ARCH', 'T001', 'todo'],
  ])
  assert.equal(parts.get('next')[0], '- gusta-implement-task T001 T002')
  const first = await read(root, 'spec/tasks/T001.first.md'), parsed = sections(first)
  assert.ok(first.includes('# T001 ' + literal + '\n'))
  assert.deepEqual([...parsed.keys()], ['goal', 'acceptance', 'impl notes', 'result'])
  assert.equal(parsed.get('goal')[0].trim(), '## heading')
  assert.equal(parsed.get('acceptance')[0], '- [ ] ' + literal)
  assert.deepEqual(parsed.get('impl notes').slice(0, 3), ['- ' + literal, '  ## heading', '  - end'])
  assert.equal(quoteFields(quoteLine(first)).get('touches'), 'src/one.mjs')
  const fields = quoteFields(quoteLine(await read(root, 'spec/tasks/T002.second.md')))
  assert.deepEqual(['ssot', 'base', 'dep'].map(key => fields.get(key)), ['ARCH-3', 'ARCH@2', 'T001'])
  const lint = await lintSpec({ targetRoot: root })
  assert.deepEqual([...lint.errors, ...lint.warnings], [])
  assert.deepEqual(await apply(root, { tasks: plan.tasks, decisions: plan.decisions, schemaVersion: 1 }), { ...answer, repeated: true })
})

test('a pending decision is consumed later, and identical blocks reuse their number', async t => {
  const { root } = await fixture(t, [])
  const item = { domain: 'ARCH', base: 1, text: 'Limit', change: 'New limit' }
  await apply(root, { schemaVersion: 1, decisions: [item] })
  const row = async () => tableRows(sections(await read(root, state)).get('ssot'))[0]
  assert.deepEqual(await row(), ['ARCH', '2', '1', 'ARCH-3+', '0'])
  const same = { ...item, key: 'limit', base: 2 }
  const unchanged = await apply(root, { schemaVersion: 1, decisions: [same] })
  assert.deepEqual(unchanged.files, [])
  assert.equal(unchanged.decisions[0].id, 'ARCH-3')
  const answer = await apply(root, { schemaVersion: 1, decisions: [same], tasks: [{ ...task, decisions: ['limit'] }] })
  assert.ok(!answer.files.includes(arch))
  assert.deepEqual(await row(), ['ARCH', '2', '2', '-', '0'])
  await assert.rejects(apply(root, { schemaVersion: 1, decisions: [{ ...item, text: 'Something else' }], tasks: [
    { ...task, title: 'bad\r\n## result', dep: ['absent', 'other'], decisions: ['ARCH-77'], unexpected: true },
    { ...task, key: 'other', dep: ['first'], slug: '../bad' },
  ] }), error => {
    for (const phrase of ['stale base', 'ARCH-3+ New limit', 'ARCH-77', 'absent', 'first → other → first', 'title', 'unexpected', 'slug']) {
      assert.ok(error.details.join('\n').includes(phrase), phrase)
    }
    return true
  })
  assert.deepEqual(await row(), ['ARCH', '2', '2', '-', '0'])
})

test('preview lint rejects a broken decision contract before reservation', async t => {
  const { root } = await fixture(t, [])
  const plan = { schemaVersion: 1, decisions: [{ domain: 'ARCH', base: 1, text: 'Follow →!ARCH-42', change: 'Add rule' }], tasks: [task] }
  await assert.rejects(apply(root, plan), error => error.details.some(line => line.includes('ARCH-42')))
  assert.equal(await git(root, ['status', '--porcelain']), '')
  assert.equal(await git(root, ['for-each-ref', 'refs/gusta/task-ids']), '')
})

test('CLI example previews without reserving, commits only the plan and repeats from the same file', async t => {
  const { root, temporary } = await fixture(t, [])
  const cli = async (...args) => JSON.parse((await execute(process.execPath, ['./bin/gusta.mjs', 'vibe', 'plan-apply', '--target', root, ...args],
    { env: { ...process.env, GUSTA_NO_UPDATE_CHECK: '1' } })).stdout)
  const file = path.join(temporary, 'plan.json')
  const { schema, example } = await cli('--schema')
  assert.match(schema.tasks[0].kind, /one of: .*\bcode\b/)
  await writeFile(file, JSON.stringify(example))
  assert.equal((await cli('--file', file, '--dry-run')).dryRun, true)
  assert.equal(await git(root, ['status', '--porcelain']), '')
  assert.equal(await git(root, ['for-each-ref', 'refs/gusta/task-ids']), '')
  await writeFile(path.join(root, 'unrelated'), 'keep staged')
  await git(root, ['add', 'unrelated'])
  const answer = await cli('--file', file, '--commit', '--tag', 'test')
  assert.equal((await git(root, ['rev-parse', 'HEAD'])).trim(), answer.commit)
  assert.deepEqual((await git(root, ['diff', '--name-only', 'HEAD^', 'HEAD'])).trim().split('\n').sort(), [...answer.files].sort())
  assert.equal(await git(root, ['status', '--porcelain']), 'A  unrelated\n')
  assert.deepEqual(await cli('--file', file, '--commit'), { ...answer, repeated: true })
})
