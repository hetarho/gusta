import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { metadata, withMetadata } from '../src/frontmatter.mjs'
import { outline, migrateHeaders } from '../src/document-index.mjs'
import { specBrief } from '../src/spec-context.mjs'
import { vibeBrief } from '../src/vibe-brief.mjs'
import { deliveryBrief } from '../src/brief-delivery.mjs'
import { syncFormat } from '../src/migrate.mjs'
import { lintSpec } from '../src/spec-lint.mjs'

const document = (id, parent, first, blocks) => [
  '---', 'gusta-kind: ssot', 'gusta-parent: ' + parent, 'gusta-first: [' + first + ']', '---',
  '# ' + id + ' Example', '> r1 | Purpose', '', '## decisions', ...blocks.map((block, i) => '- ' + id + '-' + (i + 1) + ' [o] ' + block),
  '', '## chg', '- r1 261201 initial', '',
].join('\n')

async function hierarchy(t) {
  const { root, state } = await fixture(t, 0)
  const save = (id, body) => writeFile(path.join(root, 'spec/ssot', id + '.md'), body)
  await writeFile(path.join(root, 'spec/STATE.md'), state.replace('## tasks', '| TOP | 1 | 0 | all | 0 |\n| MID | 1 | 0 | all | 0 |\n| LEAF | 1 | 0 | all | 0 |\n\n## tasks'))
  await save('TOP', document('TOP', 'none', '2', ['unneeded', 'common →!ARCH-1']))
  await save('MID', document('MID', 'TOP', '1', ['shared', 'unneeded']))
  await save('LEAF', document('LEAF', 'MID', '1', ['local', 'detail →~MID-2', 'unneeded']))
  return { root, save }
}

test('outline exports a parent-first graph without the body, brief reads only the selected path and transitive requirements', async t => {
  const { root, save } = await hierarchy(t)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  const index = await outline({ targetRoot: root, kind: 'ssot' })
  assert.deepEqual(index.nodes.map(node => [node.id, node.depth]), [['ARCH', 0], ['TOP', 0], ['MID', 1], ['LEAF', 2]])
  assert.deepEqual(index.nodes[1].first, ['TOP-2'])
  assert.equal(index.edges.length, 2)
  assert.doesNotMatch(JSON.stringify(index), /unneeded|common/)
  await git(root, 'add', 'spec')
  await git(root, 'commit', '-qm', 'hierarchy')
  const opts = { targetRoot: root, roots: ['LEAF-2'] }
  const full = await specBrief(opts)
  assert.equal(full.complete, true)
  assert.deepEqual(full.decisions.map(entry => entry.id), ['TOP-2', 'MID-1', 'LEAF-1', 'LEAF-2', 'ARCH-1'])
  assert.equal(full.decisions[0].lines[0], 11)
  assert.deepEqual(deliveryBrief(full).decisions.slice(0, 3).map(entry => entry.id), ['TOP-2', 'MID-1', 'LEAF-1'])
  const view = await vibeBrief({ ...opts, only: 'first', summary: true })
  assert.deepEqual(view.entries.map(entry => entry.id), ['TOP-2', 'MID-1', 'LEAF-1'])
  assert.deepEqual((await specBrief({ ...opts, roots: ['TOP-2'] })).decisions.map(d => d.id), ['TOP-2', 'ARCH-1'])
  await save('TOP', document('TOP', 'LEAF', '1', ['changed']))
  assert.equal((await specBrief(opts)).complete, false)
  assert.deepEqual((await specBrief({ ...opts, ref: 'HEAD' })).decisions, full.decisions)
  assert.match((await lintSpec({ targetRoot: root })).errors.join(' '), /cycle/)
  await assert.rejects(outline({ targetRoot: root }), /cycle/)
})

test('missing parents and invalid priority decisions cannot silently drop obligations', async t => {
  const { root, save } = await hierarchy(t)
  for (const [parent, first] of [['ABSENT', '1'], ['none', '9'], ['none', '1, 1'], ['none', 'invalid']]) {
    await save('TOP', document('TOP', parent, first, ['rule']))
    assert.equal((await lintSpec({ targetRoot: root })).ok, false)
    const brief = await specBrief({ targetRoot: root, roots: ['LEAF-2'] })
    assert.equal(brief.complete, false)
  }
})

test('migration previews all live headers, keeps existing metadata and CRLF, and never re-migrates', async t => {
  const { root } = await fixture(t, 1)
  const file = path.join(root, 'spec/ssot/ARCH.md')
  const old = '---\r\nowner: "keep"\r\n---\r\n' + (await readFile(file, 'utf8')).replaceAll('\n', '\r\n')
  await writeFile(file, old)
  const options = { targetRoot: root }
  const preview = await migrateHeaders({ ...options, dryRun: true })
  assert.ok(preview.applied[0].files.includes('spec/tasks/T001.example.md'))
  assert.equal(await readFile(file, 'utf8'), old)
  assert.deepEqual((await migrateHeaders(options)).applied, preview.applied)
  assert.deepEqual((await migrateHeaders(options)).applied, [])
  assert.equal(await readFile(file, 'utf8'), old.replace('keep"\r\n', 'keep"\r\ngusta-kind: ssot\r\ngusta-parent: none\r\ngusta-first: []\r\n'))
  assert.equal((await lintSpec(options)).ok, true)
  assert.equal(metadata('# STATE\n---\ngusta-registered: true\n---\n', 'state').values.registered, undefined)
  assert.throws(() => withMetadata('---\ngusta-parent: BAD\n# body', 'ssot'), /Unclosed/)
})

test('template updates keep custom YAML in a single header and preserve mixed body endings', () => {
  const project = '---\ncustom: retained\n---\n# FORMAT\r\n'
  assert.equal(withMetadata(project, 'format'), project.replace('retained', 'retained\ngusta-kind: format'))
  const old = '# FORMAT\nold\n'
  const next = withMetadata('# FORMAT\nnew\n', 'format')
  const updated = syncFormat(old, '---\ncustom: retained\n---\n' + old, next)
  assert.equal(updated, '---\ncustom: retained\ngusta-kind: format\n---\n# FORMAT\nnew\n')
  assert.equal(syncFormat(old, updated, next), updated)
})
