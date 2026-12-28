import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

// The product's former name, in either case and in Korean (ARCH-42). In these folders it stands only where ALLOWED says so.
// The documents are read by test/command-spelling.test.mjs, which looks for the name as a word of its own.
const WORD = /hyper|하이퍼/i
const FOLDERS = ['src', 'bin', 'test', 'scripts', 'skills', 'vscode', 'web']

const src = (...names) => names.map(name => `src/${name}.mjs`)
const tests = (...names) => names.map(name => `test/${name}.test.mjs`)
const web = (...names) => names.map(name => `web/${name}`)

// The renamed settings, without the start that their former keys share.
const KEYS = 'bind|port|hosts|dev-port|tools-update|preview-port|preview-base|external-host|external-port'
const RELEASE = 'the later release of HYPER-59'

// Each expression that may hold the name, in its files and with its reason. The rest of its line counts. A file name that ends
// with `/` is a folder, and an entry without `files` allows its expression in every file. `until` says what removes the entry.
const ALLOWED = [
  // Names on an installed host and in its browsers (HYPER-58).
  { until: RELEASE, why: 'the user units',
    allows: /gusta-hyper(?:-dev|-promote)?\\?\.service/,
    files: [...src('host-dev', 'host-first-run', 'host-promote', 'host-service', 'host-upgrade'),
      ...tests('host-first-run', 'host-promote', 'host-service', 'host-upgrade', 'publish-live-units')] },
  { until: RELEASE, why: 'the descriptions in the unit files',
    allows: /GUSTA hyper (?:orchestrator|dev control plane|promotion recovery)|Shared agent sign-ins of the GUSTA hyper server/,
    files: [...src('host-service', 'host-users'), ...tests('host-service')] },
  { until: RELEASE, why: 'the folder of records',
    allows: /\/etc\\?\/gusta-hyper(?![\w-])/,
    files: [...src('host-users'), 'test/helpers/project-user.mjs', ...tests('branch-serve', 'host-doctor', 'host-users', 'web-cli', 'web-projects')] },
  { until: RELEASE, why: "the server's copy and the copy of the running version",
    allows: /\/opt\\?\/gusta-hyper(?:-running)?(?![\w-])/,
    files: [...src('host-users'), ...tests('host-doctor', 'host-first-run', 'host-launch', 'host-prepare', 'host-promote', 'host-runtime-rights',
      'host-service', 'host-users', 'publish-live-units', 'tui-coordinator', 'web-cli', 'web-projects', 'web-rooms')] },
  { until: RELEASE, why: 'the sudoers file',
    allows: /\/etc\/sudoers\.d\/gusta-hyper(?![\w-])|gusta-hyper exists with other rules/,
    files: [...src('host-users'), ...tests('host-users')] },
  { until: RELEASE, why: "the state folder and the owner's folder",
    allows: /'gusta', 'hyper'|gusta\/hyper(?![\w-])/,
    files: ['skills/gusta-hyper/references/screens.md', ...src('web-contract'), ...tests('host-bridges', 'host-launch', 'host-rights', 'publish-external',
      'publish-external-listener', 'publish-live-store', 'publish-previews', 'web-cli', 'web-pairing', 'web-rooms')] },
  { until: RELEASE, why: 'the files of the DNS tokens',
    allows: /hyper-(?:external-)?dns-token/,
    files: [...src('publish-sites'), ...tests('publish-domain', 'publish-proxy')] },
  { until: RELEASE, why: "the mark of the server's DNS records", allows: /MARK = 'gusta hyper preview'/, files: [...src('publish-dns'), ...tests('publish-dns')] },
  { until: RELEASE, why: 'the device cookie', allows: /gusta-hyper-device/, files: [...src('web-pairing'), ...tests('web-pairing')] },
  { until: RELEASE, why: 'what the web client keeps in a browser: its keys and the field of a history entry (HYPER-59)',
    allows: /hyper:(?:theme|language|conversations-read|notices-read|upgrade-closed|reloaded-for|handover)(?![\w:-])|hyper:(?:shown|seen):|\bhyperView\b/,
    files: web('public/theme.js', 'src/App.tsx', 'src/api/theme.ts', 'src/app/browser-keys.spec.ts', 'src/app/client-build.ts', 'src/app/conversation-read.ts',
      'src/app/notice-read.ts', 'src/app/store.spec.ts', 'src/app/store.ts', 'src/chat/Chat.spec.tsx', 'src/features/upgrade/upgrade.spec.tsx',
      'src/screens/Settings.spec.tsx', 'src/screens/external-mode.spec.tsx') },

  // What an older version reads and sets.
  { until: RELEASE, why: 'the settings keys, where the registry stores them', allows: new RegExp(`stored: 'hyper-(?:${KEYS})'`), files: src('settings') },
  { until: RELEASE, why: 'those keys and a removed one, in the settings files of a test',
    allows: new RegExp(String.raw`hyper-(?:${KEYS}|preview-limit)(?![\w-])`),
    files: tests('config-cli', 'host-doctor', 'host-first-run', 'publish-domain', 'publish-external-hostname', 'publish-previews', 'settings', 'web-e2e', 'web-settings') },
  { until: RELEASE, why: 'the line of the template that says how those keys start',
    allows: /starts with `hyper-`/,
    files: ['skills/gusta-create-architecture/assets/FORMAT.md', ...tests('settings')] },
  { until: RELEASE, why: 'the environment variables',
    allows: /GUSTA_HYPER(?:_(?:CONVERSATION|PROJECT|PROJECT_TOKEN|CONTROL|DEV|INSTANCE))?(?!\w)|GUSTA_\(HYPER\|WEB\|HOST\)/,
    files: [...src('env-names'), ...tests('agent-briefing', 'env-names', 'host-bridges', 'host-launch', 'tui-coordinator', 'web-lobby', 'web-strengths')] },

  // The alias of the two command words (HYPER-57).
  { until: RELEASE, why: 'the alias among the words of the table', allows: /\['web', 'vps', 'hyper'\]/, files: ['bin/gusta.mjs'] },
  { until: RELEASE, why: 'the alias in the command of a unit', allows: /' hyper (?:serve|serve --instance dev|owner _watch)'/, files: src('host-service') },
  { until: RELEASE, why: "the alias in the hand-over to the server's first copy", allows: /'hyper', \.\.\.handed/, files: src('host-users') },
  { until: RELEASE, why: 'the alias in the check that a session runs with that copy', allows: /hyper doctor --json/, files: src('host-prepare') },
  { until: RELEASE, why: 'the alias in the clause for an older CLI and in what the lobby may run',
    allows: /under `gusta hyper`\.|Bash\((?:gusta|\$\{node\}) hyper:\*\)/,
    files: src('tui-coordinator') },
  { until: RELEASE, why: 'a test that calls or pins the alias in a command',
    allows: /gusta(?:\\?\.mjs)?"? hyper(?![\w-])|hyper owner _watch|gusta \(\?:(?:web\|)?vps\|hyper\)/,
    files: tests('host-first-run', 'host-prepare', 'host-service', 'host-upgrade', 'host-users', 'tui-coordinator') },
  { until: RELEASE, why: 'a test that calls or pins it as an argument', allows: /'hyper'/, files: tests('host-service', 'tui-coordinator', 'web-cli', 'web-e2e') },
  { until: RELEASE, why: 'the same in the tests of the copy and of the hand-over', allows: /\['hyper', 'a b'\]|'hyper', 'handover'/, files: tests('host-users') },

  // The five module files that stay for an older version (HYPER-59).
  { until: RELEASE, why: 'the names of the five files', allows: /["'`/]hyper-(?:cli|contract|project-channel|upgrade|waiting)(?:\.mjs|["'`])/ },
  { until: RELEASE, why: 'how a test finds the five files among the modules',
    allows: /\(\?:hyper\|web\|host\|publish\)-|startsWith\('hyper-'\)/,
    files: tests('branch-serve', 'exhibits', 'host-bridges') },
  { until: RELEASE, why: 'the former export names, as aliases', allows: / as (?:hyperCLI|HYPER_COMMANDS|hyperStateDir)\b/, files: src('hyper-cli', 'hyper-contract') },
  { until: RELEASE, why: 'the test of those export names', allows: /\b(?:hyperCLI|HYPER_COMMANDS|hyperStateDir)\b/, files: tests('host-bridges') },

  // What a later task renames.
  { until: 'T668', why: 'the skill that takes its new name there', allows: /.+/, files: ['skills/gusta-hyper/'] },
  { until: 'T668', why: 'a line that names this skill', allows: /['/]gusta-hyper(?:'|\/SKILL\.md)/, files: [...src('web-lobby'), ...tests('skill-rules', 'web-lobby')] },
  { until: 'T670', why: 'the ids of decisions', allows: /\bHYPER-\d+/ },

  // The tests that keep the name out hold it as what they look for.
  { until: 'always', why: 'the search of a printed text', allows: /\/[Hh]yper-?\/i?[.)]/, files: tests('config-cli', 'settings', 'web-cli', 'web-settings') },
  { until: 'always', why: 'two cookies that open nothing', allows: /__Host-gusta-hyper-(?:external|reconnect)=/, files: tests('publish-external') },
  { until: 'always', why: 'the search of the website (T660)', allows: /const old = \/hyper\|하이퍼\/i/, files: tests('site-structure') },
  { until: 'always', why: 'the search of the commands, and its list', allows: /^const WORD = .*|^ {2}\{ why: .*|^ {4}texts: .*/, files: tests('command-spelling') },
  { until: 'always', why: 'the name of this file, its search and this list',
    allows: /^test\/no-hyper-name\.test\.mjs$|^const WORD = .*|^ {2}\{ until: .*|^ {4}(?:allows|files): .*/,
    files: tests('no-hyper-name') },
]

// Every file that git tracks, and a new one before its first commit. Its path counts as line 0.
const FILES = new Map(execFileSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', ...FOLDERS], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter(file => statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile())
  .map(file => [file, [file, ...readFileSync(path.join(ROOT, file), 'utf8').split('\n')]]))

const covers = (name, file) => name.endsWith('/') ? file.startsWith(name) : file === name
const spans = (expression, line) => [...line.matchAll(new RegExp(expression, `${expression.flags}g`))].map(({ 0: text, index }) => [index, index + text.length])

// Each line of a file that holds the name outside what is allowed there, as `file:line`.
function stray(file, lines) {
  const allowed = ALLOWED.filter(({ files }) => !files || files.some(name => covers(name, file)))
  return lines.flatMap((line, number) => {
    const kept = WORD.test(line) ? allowed.flatMap(({ allows }) => spans(allows, line)) : []
    return spans(WORD, line).every(([start, end]) => kept.some(([from, to]) => from <= start && end <= to)) ? [] : [`${file}:${number}`]
  })
}

const [word, korean] = WORD.source.split('|')

test('the former name stands in no line and in no file name but where the list allows it', () => {
  assert.deepEqual([...FILES].flatMap(([file, lines]) => stray(file, lines)), [])
})

test('what is gone leaves the list', () => {
  for (const { why, allows, files = [''] } of ALLOWED) for (const name of files) {
    const lines = [...FILES].flatMap(([file, lines]) => !name || covers(name, file) ? lines : [])
    assert.ok(lines.some(line => WORD.test(line.match(allows)?.[0])), `${why}: ${name}`)
  }
})

test('a title, a comment and any other line count in every file, and one folder alone is allowed whole', () => {
  const lines = [`test('the ${word} server answers', () => {`, `// The ${word} server.`, `const ${word}Server = 1`, `  // ${korean} 서버`]
  const passes = [...FILES.keys()].filter(file => stray(file, lines).length < lines.length)
  assert.deepEqual(passes, [...FILES.keys()].filter(file => file.startsWith(`skills/gusta-${word}/`)))
})

test('what is allowed in one file counts in the others, and the rest of its line counts', () => {
  for (const { why, allows, files } of ALLOWED.filter(entry => entry.files)) {
    const lines = [...FILES].flatMap(([file, lines]) => files.some(name => covers(name, file)) ? lines : [])
    const text = lines.map(line => line.match(allows)?.[0]).find(text => WORD.test(text))
    assert.deepEqual(stray('src/other.mjs', [text]), ['src/other.mjs:0'], why)
  }
  const unit = `const unit = 'gusta-${word}.service'`
  assert.deepEqual(stray('src/host-service.mjs', [unit, `${unit} // the ${word} unit`]), ['src/host-service.mjs:1'])
})
