import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// HYPER-57: who reads a command decides its word: an agent session reads `gusta web`, the owner `gusta vps`. `files` hold
// what that reader reads, and none spells a word of `never`. A file that is added or renamed changes these lists alone.
const READERS = {
  session: {
    never: ['gusta vps', 'gusta hyper'],
    files: [
      'src/tui-coordinator.mjs',
      'src/hyper-handover.mjs',
      'src/hyper-live-cli.mjs',
      'src/hyper-live-requests.mjs',
      'src/hyper-memory.mjs',
      'src/hyper-preview-cli.mjs',
      'src/hyper-request-cli.mjs',
      'src/hyper-rights-cli.mjs',
      'src/hyper-rights.mjs',
    ],
  },
  owner: {
    never: ['gusta hyper'],
    files: [
      'docs/vps-setup.md',
      'docs/cli.md',
    ],
  },
}

// The lines that are not counted, by what each one does.
const NOT_COUNTED = {
  'builds an allowed pattern, which accepts all three words': line => line.includes('Bash('),
  'defines the one clause that sends a session to the alias': (line, file) => file === 'src/tui-coordinator.mjs' && line.startsWith('const olderCli = '),
}

// Markdown has no such comments: there a line that begins with `*` is text.
const isComment = (line, file) => file.endsWith('.mjs') && /^\s*(\/\/|\*)/.test(line)
const isCounted = (line, file) => !isComment(line, file) && !Object.values(NOT_COUNTED).some(rule => rule(line, file))

// Each counted line that spells a word its reader never gets, as `file:line`.
const misspelled = (reader, file, text) => text.split('\n').flatMap((line, index) =>
  isCounted(line, file) && READERS[reader].never.some(word => line.includes(word)) ? [`${file}:${index + 1}`] : [])

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('no file spells a command with a word that is not its reader\'s', () => {
  for (const [reader, { files }] of Object.entries(READERS)) {
    assert.deepEqual(files.flatMap(file => misspelled(reader, file, read(file))), [], reader)
  }
})

test('the subcommands that a session calls are spelled gusta web', () => {
  const lines = READERS.session.files.flatMap(file => read(file).split('\n').filter(line => isCounted(line, file)))
  for (const name of ['rooms', 'handover', 'memory', 'request', 'rights', 'live', 'preview']) {
    assert.ok(lines.some(line => line.includes(`gusta web ${name} `)), name)
  }
})

test('every line counts but a comment, an allowed pattern and the one clause', () => {
  const text = [
    '// `gusta hyper live` or `gusta vps`',
    '   * `gusta hyper live` in a longer comment',
    "const allowed = 'Bash(gusta vps:*),Bash(gusta hyper:*)'",
    "const olderCli = 'Run it once under `gusta hyper`.'",
    "const usage = 'gusta hyper live status'",
    "const setup = 'Run gusta vps.' // Not `gusta web`.",
    "const live = 'Run gusta web live status.'",
  ].join('\n')
  const at = (file, ...numbers) => numbers.map(number => `${file}:${number}`)
  const own = 'src/tui-coordinator.mjs', other = 'src/other.mjs', guide = 'docs/guide.md'
  assert.deepEqual(misspelled('session', own, text), at(own, 5, 6))
  assert.deepEqual(misspelled('session', other, text), at(other, 4, 5, 6))
  assert.deepEqual(misspelled('owner', other, text), at(other, 4, 5))
  assert.deepEqual(misspelled('owner', guide, '**Status.** Run `gusta hyper status`.\n* Run `gusta vps status`.'), at(guide, 1))
})
