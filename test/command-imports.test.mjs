import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

// Every session, loop unit and hook starts these commands in a new process, which reads each module of the graph again.
// The test names what must stay out of it and counts nothing: a small new module is free to join.
const SCREEN = /^(?:web|host|publish)-/
const HEAVY = ['vibe.mjs', 'vibe-loop.mjs', 'vibe-sketch.mjs', 'work-folder.mjs', 'integration-run.mjs', 'agent-catalog.mjs', 'agent-route.mjs', 'provider-limits.mjs']
const COMMANDS = {
  'spec-lint.mjs': [...HEAVY, 'vibe-brief.mjs', 'vibe-coord.mjs', 'vibe-session.mjs', 'session-publish.mjs', 'spec-context.mjs'],
  'vibe-brief.mjs': HEAVY,
}

// The files a module loads when it is loaded itself: `import … from`, `import '…'` and `export … from`. A dynamic import
// loads its file only when it runs.
const loads = text => [...text.matchAll(/^(?:import|export)\s(?:[^'"`;]*?\sfrom\s*)?['"]\.\/([^'"]+)['"]/gm)].map(([, file]) => file)

// Each module of the graph with the one that asked for it.
function graph(entry) {
  const from = new Map([[entry, null]])
  for (const file of from.keys()) for (const next of loads(readFileSync(path.join(SRC, file), 'utf8'))) if (!from.has(next)) from.set(next, file)
  return from
}

const chain = (from, file) => from.get(file) ? `${chain(from, from.get(file))} > ${file}` : file

for (const [entry, kept] of Object.entries(COMMANDS)) {
  test(`${entry} loads no module of the screen and none of the heavy ones`, () => {
    const from = graph(entry)
    assert.deepEqual([...from.keys()].filter(file => SCREEN.test(file) || kept.includes(file)).map(file => chain(from, file)), [])
  })
}

test('the names that must stay out are modules of today', () => {
  assert.deepEqual([...new Set(Object.values(COMMANDS).flat())].filter(file => !existsSync(path.join(SRC, file))), [])
})

test('each static form of an import counts, and a dynamic one does not', () => {
  for (const text of ["import { one } from './one.mjs'", "import one, {\n  two,\n} from './one.mjs'", "import './one.mjs'", "export { one } from './one.mjs'", "export * from './one.mjs'"]) assert.deepEqual(loads(text), ['one.mjs'], text)
  assert.deepEqual(loads("const { one } = await import('./one.mjs')"), [])
})
