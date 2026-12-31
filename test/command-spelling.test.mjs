import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = file => readFileSync(path.join(ROOT, file), 'utf8')

// The product's former name (ARCH-42) as a word of its own, and in Korean. In a longer name it is no such word: in that of a
// file, a path, a key, a script or a variable. So KEPT has no entry for the unit, folder and file names of an installed host,
// which are true until a later release (WEB-58), nor for the former settings keys, variables and cookie names, which an
// older version reads (WEB-59).
const WORD = 'hyper', KOREAN = '하이퍼'
const FORMER = new RegExp(String.raw`(?<![\w:-]|\w/|path\.join\(.*'(?=${WORD}'))${WORD}(?![\w/-])|${KOREAN}`, 'i')

// WEB-57: who reads a command decides its word: an agent session reads `gusta web`, the owner `gusta vps`. `files` hold
// what that reader reads, and no line there matches `never`. A source file is the owner's unless it is on the session's list.
const SESSION = [
  'src/tui-coordinator.mjs',
  'src/web-handover.mjs',
  'src/publish-live-cli.mjs',
  'src/publish-live-requests.mjs',
  'src/web-memory.mjs',
  'src/publish-preview-cli.mjs',
  'src/host-request-cli.mjs',
  'src/host-rights-cli.mjs',
  'src/host-rights.mjs',
  'skills/gusta-lobby/SKILL.md',
  'skills/gusta-lobby/references/rights.md',
  'skills/gusta-lobby/references/screens.md',
]
const SOURCE = ['bin/gusta.mjs', ...readdirSync(path.join(ROOT, 'src'), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.relative(ROOT, path.join(entry.parentPath, entry.name)))]
const READERS = {
  session: { never: [/gusta vps/, FORMER], files: SESSION },
  owner: { never: [FORMER], files: ['docs/vps-setup.md', 'docs/cli.md', 'docs/install.md', 'docs/install.ko.md', ...SOURCE.filter(file => !SESSION.includes(file))] },
}

// Every text that keeps the word, in its one file and with its reason. The rest of its line counts.
const KEPT = [
  { why: 'the units and sessions of an installed host call the alias', file: 'bin/gusta.mjs', texts: ["['web', 'vps', 'hyper']"] },
  { why: "the hand-over runs the server's first copy, and an older version knows the alias alone", file: 'src/host-users.mjs', texts: ["'hyper', ...handed"] },
  { why: 'the check command of the preparation prompt runs that copy too', file: 'src/host-prepare.mjs', texts: ['hyper doctor --json'] },
  { why: 'the text of a unit file stays until a later release', file: 'src/host-service.mjs',
    texts: ["'GUSTA hyper dev control plane'", "'GUSTA hyper promotion recovery'", "'GUSTA hyper orchestrator'", "' hyper serve --instance dev'", "' hyper owner _watch'", "' hyper serve'"] },
  { why: 'the text of a unit file stays until a later release', file: 'src/host-users.mjs', texts: ['Description=Shared agent sign-ins of the GUSTA hyper server'] },
  { why: 'by this mark each version knows its own DNS records', file: 'src/publish-dns.mjs', texts: ["const MARK = 'gusta hyper preview'"] },
  { why: 'the lobby may run each of the three words', file: 'src/tui-coordinator.mjs', texts: ['Bash(gusta vps:*)', 'Bash(gusta hyper:*)', 'Bash(${node} hyper:*)'] },
  { why: 'a conversation can go on under an older version, and this clause sends its session to the alias', file: 'src/tui-coordinator.mjs', texts: ['run the same arguments once under `gusta hyper`.'] },
  { why: 'the same clause for a conversation of the lobby', file: 'skills/gusta-lobby/SKILL.md',
    texts: ['- CLI가 명령 `web` 자체를 모른다고 답할 때만(이전 버전은 `web` 다음 단어를 알 수 없는 옵션이라고 한다) 같은 인자로 `gusta hyper`를 한 번 실행한다.'] },
]

// What counts of a line: neither a comment nor what is kept. Markdown has no such comments: there a line that begins with
// `*` is text.
function counted(line, file) {
  if (file.endsWith('.mjs')) line = /^\s*(\/\/|\*)/.test(line) ? '' : line.replace(/\/\*.*?\*\//g, '')
  return KEPT.filter(entry => entry.file === file).flatMap(({ texts }) => texts).reduce((rest, text) => rest.replaceAll(text, ''), line)
}

// Each line that has something its reader never gets, as `file:line`.
const misspelled = (reader, file, text) => text.split('\n').flatMap((line, index) => {
  const rest = counted(line, file)
  return READERS[reader].never.some(word => word.test(rest)) ? [`${file}:${index + 1}`] : []
})

test("no file spells a command with a word that is not its reader's, or says the former name", () => {
  for (const [reader, { files }] of Object.entries(READERS)) {
    assert.deepEqual(files.flatMap(file => misspelled(reader, file, read(file))), [], reader)
  }
  // Each stands once: one that is gone leaves the list, and a second one counts.
  for (const { why, file, texts } of KEPT) for (const text of texts) assert.equal(read(file).split(text).length - 1, 1, `${file}: ${why}: ${text}`)
})

test('the subcommands that a session calls are spelled gusta web', () => {
  const lines = SESSION.flatMap(file => read(file).split('\n').map(line => counted(line, file)))
  for (const name of ['rooms', 'handover', 'memory', 'request', 'rights', 'live', 'preview']) {
    assert.ok(lines.some(line => line.includes(`gusta web ${name} `)), name)
  }
})

test('every line counts but a comment, and what is kept in one file counts in the others', () => {
  const text = [
    `// \`gusta ${WORD} live\` or \`gusta vps\``,
    `   * \`gusta ${WORD} live\` in a longer comment`,
    `} catch { /* No ${WORD} server answers. */ }`,
    `const usage = 'gusta ${WORD} live status'`,
    "const setup = 'Run gusta vps.' // Not `gusta web`.",
    "const live = 'Run gusta web live status.'",
  ].join('\n')
  const at = (file, ...numbers) => numbers.map(number => `${file}:${number}`)
  const other = 'src/other.mjs', guide = 'docs/guide.md'
  assert.deepEqual(misspelled('session', other, text), at(other, 4, 5))
  assert.deepEqual(misspelled('owner', other, text), at(other, 4))
  assert.deepEqual(misspelled('owner', guide, `**Status.** Run \`gusta ${WORD} status\`.\n* Run \`gusta vps status\`.`), at(guide, 1))
  for (const { file, texts } of KEPT) for (const kept of texts) {
    assert.deepEqual(misspelled('session', file, `${kept}\n${kept} gusta ${WORD} status`), at(file, 2), kept)
    assert.deepEqual(misspelled('session', other, kept), at(other, 1), kept)
  }
})

test('the former name counts as a word of its own, in either case and in Korean, and not in a longer name', () => {
  const says = line => misspelled('owner', 'src/other.mjs', line).length === 1, upper = WORD.toUpperCase()
  for (const line of [`Run gusta ${WORD}.`, `gusta ${WORD}를 실행하세요.`, `The ${WORD} orchestrator is stopping.`, `the ${upper} server`, `the ${WORD} control listener`,
    `the built ${WORD} client`, `Unknown ${WORD} instance: x`, `${KOREAN} 서버`, `() => quit(), '/${WORD}'`, `['gusta', '${WORD}', 'status']`]) assert.ok(says(line), line)
  for (const line of [`import './${WORD}-cli.mjs'`, `${WORD}CLI(args)`, `GUSTA_${upper}_DEV`, `stored: '${WORD}-bind'`, `'gusta-${WORD}-device'`, `Run npm run build:${WORD} there.`,
    `check systemctl --user status gusta-${WORD}.service.`, `/opt/gusta-${WORD}/bin/gusta`, `gusta/${WORD}/owner`, `path.join(state(env), 'gusta', '${WORD}')`]) assert.ok(!says(line), line)
})
