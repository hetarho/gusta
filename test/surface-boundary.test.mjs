import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

// A prefix marks the modules of the screen, the host and the publishing (ARCH-42). Five more of them keep a former name for an
// older version (WEB-59). Every other file of `src` is the core here. `bin/gusta.mjs` is the entry of both sides and is not
// searched.
const KEPT = ['hyper-cli', 'hyper-contract', 'hyper-project-channel', 'hyper-upgrade', 'hyper-waiting']
const ofSurface = file => /^(?:web|host|publish)-/.test(file) || KEPT.includes(path.parse(file).name)

// The core modules that import one of those, each with what it reaches for. No module joins the list, so that state, choices
// and lifecycle stay where a person without a screen reaches them (ARCH-43). Any other core module gets what it needs from its
// caller, or that part moves to the core. A module leaves the list with its last such import.
const LISTED = {
  'accounts-cli.mjs': 'the launcher that asks a tool for its sign-in as the project user',
  'accounts.mjs': 'the sharing of a new sign-in with the project user',
  'integration-run.mjs': 'the record of a push to the branch of a conversation',
  'loop-control.mjs': "the routes that tell the server what became of a session's account and how a run ended",
  'session-publish.mjs': 'the record of a push to the branch of a conversation',
  'strengths-renew.mjs': "the lobby's folder, which holds the server's limits record",
  'taste-cli.mjs': "the variables that name a session's project and conversation",
  'tui-coordinator.mjs': 'the variables of a project session and the name of the service user',
  'tui.mjs': 'the first run, which sets up a host',
  'usage-read.mjs': 'the file that shows whether a server does the daily read here',
  'vibe-ab.mjs': 'the preview of a variant at the server',
  'vibe-sketch.mjs': 'the preview of a sketch at the server',
  'vibe.mjs': 'the record of a push to the branch of a conversation',
  'work-groups.mjs': "the variable that names a session's conversation",
}

// The files that a text imports or exports again: each relative path after `from` or `import`, or inside `import(…)`. A comment
// imports nothing.
const imported = text => [...text.replace(/^\s*(?:\/\/|\*).*|\/\*.*?\*\//gm, '')
  .matchAll(/(?<=\b(?:from|import)\s*(?:\([^)]*)?)['"`]\.{1,2}\/([^'"`]+)/g)].map(([, file]) => file)

const importers = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => path.relative(SRC, path.join(entry.parentPath, entry.name)))
  .filter(file => !ofSurface(file) && imported(readFileSync(path.join(SRC, file), 'utf8')).some(ofSurface))

test('no core module joins the list of those that import a module of the screen, the host or the publishing', () => {
  assert.deepEqual(importers.filter(file => !Object.hasOwn(LISTED, file)), [])
})

test('a module that imports none any more leaves the list', () => {
  assert.deepEqual(Object.keys(LISTED).filter(file => !importers.includes(file)), [])
})

test('a static import, a dynamic import and a re-export of such a module count, and nothing else does', () => {
  const reaches = text => imported(text).some(ofSurface)
  const forms = file => [
    `import { one } from './${file}'`, `import one, {\n  two,\n} from "./${file}"`, `import './${file}'`,
    `const { one } = await import('./${file}')`, `import(\`../${file}\`)`, `import(new URL('./${file}', import.meta.url))`,
    `export { one } from './${file}'`, `export * from './${file}'`,
  ]
  for (const name of ['web-one', 'host-one', 'publish-one', ...KEPT]) for (const text of forms(`${name}.mjs`)) assert.ok(reaches(text), text)
  const others = [
    ...forms('one.mjs'), "import one from 'web-one'", "const one = 'src/web-one.mjs'", "// import './web-one.mjs'",
    "/** @type {import('./web-one.mjs').One} */", "/**\n * @type {import('./web-one.mjs').One}\n */",
  ]
  for (const text of others) assert.ok(!reaches(text), text)
})
