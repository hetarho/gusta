import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { missingPaths, pathIndex } from '../src/missing-paths.mjs'
import { specBrief } from '../src/spec-context.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'

test('only literal file paths under tracked folders count, once each', () => {
  const tracked = pathIndex(['src/lib/kept.js'])
  const text = [
    'src/bare.js `root.js` `other/missing.js` `src/lib` `src/lib/kept.js`',
    '`src/*.js` `src/<name>.js` `src/{id}.js` `src/[id].js` `src/$name.js`',
    '`src/gone.js` `./src/gone.js` `src/old/file.js`',
  ].join('\n')
  assert.deepEqual(missingPaths(text, tracked), ['src/gone.js', 'src/old/file.js'])
})

test('lint warns without failing or annotating the task brief', async t => {
  const { root, arch } = await fixture(t, 1)
  const decision = '- ARCH-1 [o] Read `spec/gone.md` and `spec/planned.md`.\n  - See `spec/gone.md`.'
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), arch.replace('- ARCH-1 [o] runtime: node', decision + '\n- ARCH-3 [x] See `spec/retired.md`.'))
  const task = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(task, (await readFile(task, 'utf8')).replace('touches:src/', 'touches:spec/planned.md'))
  const { ok, errors, warnings } = await lintSpec({ targetRoot: root })
  assert.ok(ok, errors.join('\n'))
  const paths = warnings.filter(line => /spec\/(gone|planned|retired)\.md/.test(line))
  assert.equal(paths.length, 1)
  assert.match(paths[0], /ARCH-1.*spec\/gone\.md/)
  const brief = await specBrief({ targetRoot: root, roots: ['T001'] })
  assert.equal(brief.decisions.find(block => block.id === 'ARCH-1').text, decision)
})
