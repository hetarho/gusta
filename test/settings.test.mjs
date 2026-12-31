import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SETTINGS, parseSettings, effectiveSettings, applySettings, carrySessionSettings, carrySettings, configEntries, RUN_KEYS, handOverSettings, handWrittenLines, readSetting, vibeSettings, branchPlan, integrationClash, permissionMode, agentList, projectSettingsEdit, writeSettings, yammyIntervalMs } from '../src/settings.mjs'
import { DEFAULT_AGENTS_POLICY, MAX_POLICY_LENGTH, EFFORT_ROLES, effortsFromSettings, modelsFromSettings, parseEfforts, parseModels } from '../src/agent-policy.mjs'
import { MIGRATIONS, migrateSpec, formatDrift, changesSince, packageVersions } from '../src/migrate.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'

test('설정: 파일·키가 없으면 기본값, 잘못된 값은 오류로 남고 읽는 쪽은 추측하지 않는다', async (t) => {
  assert.deepEqual(effectiveSettings(null).settings.map(({ key, value, source }) => [key, value, source]),
    [['prune-branches', true, 'default'], ['land', '?', 'default'], ['integration', 'auto', 'default'], ['land-via', 'merge', 'default'], ['push', false, 'default'], ['session-push', true, 'default'], ['deploy', '-', 'default'], ['plan', '?', 'default'], ['version', '?', 'default'], ['permission-mode', 'bypass', 'default'], ['headless-mcp', 'isolate', 'default'], ['ab-mode', 'balanced', 'default'], ['usage-measurement', false, 'default'], ['observe', false, 'default'], ['agent-block', '?', 'default'], ['auto-call', true, 'default'], ['coord', 'gusta', 'default'], ['coord-push', true, 'default'], ['yammy-hours', '2', 'default'], ['yammy-level', 'product', 'default'], ['yammy-interval', 'off', 'default'], ['agents', DEFAULT_AGENTS_POLICY, 'default'], ['agents-route', '-', 'default'], ['agents-models', '-', 'default'], ['agents-efforts', '-', 'default'], ['work-mode', 'auto', 'default'], ['agents-min-pace', '7', 'default'], ['orchestrator', 'off', 'default'], ['web-bind', '127.0.0.1', 'default'], ['web-port', '4600', 'default'], ['web-hostnames', '-', 'default'], ['publish-preview-port', '4601', 'default'], ['publish-external-hostname', '-', 'default'], ['publish-external-port', '4603', 'default'], ['host-dev-port', '4602', 'default'], ['publish-preview-base', '-', 'default'], ['host-tools-update', 'on', 'default']])
  // 조정 브랜치: 이름만 받고(끄는 값·미정 없음) gusta-init이 묻지 않는다.
  assert.deepEqual([SETTINGS.coord.required, SETTINGS['coord-push'].required, SETTINGS.coord.values, SETTINGS['coord-push'].values], [undefined, undefined, '<branch>', 'true|false'])
  assert.deepEqual(parseSettings('# SETTINGS\n- coord: team/sessions\n- coord-push: false\n'), { values: { coord: 'team/sessions', 'coord-push': false }, errors: [], unknown: [] })
  for (const value of ['?', '-', 'false', 'bad..name', 'HEAD']) assert.match(parseSettings(`# SETTINGS\n- coord: ${value}\n`).errors[0], /coord: .* \(<branch>\)/, value)
  assert.match(parseSettings('# SETTINGS\n- coord-push: off\n').errors[0], /coord-push: off \(true\|false\)/)
  assert.deepEqual(effectiveSettings(null).unset, ['land', 'version', 'agent-block'])
  assert.deepEqual(effectiveSettings('# SETTINGS\n- land: current\n- agent-block: false\n- agents: claude\n').unset, ['version'])
  assert.deepEqual(effectiveSettings('# SETTINGS\n- land: current\n- version: off\n- agent-block: false\n- agents: codex,claude\n').unset, [])
  assert.deepEqual([SETTINGS.version.default, SETTINGS.version.required, SETTINGS.version.values], ['?', true, '?|off|auto'])
  assert.match(parseSettings('# SETTINGS\n- version: major\n').errors[0], /version: major \(\?\|off\|auto\)/)
  assert.match(parseSettings('# SETTINGS\n- agent-block: yes\n').errors[0], /agent-block: yes \(\?\|true\|false\)/)
  assert.match(parseSettings('# SETTINGS\n- land: bad..name\n- deploy: true\n').errors.join(), /land: bad\.\.name.*deploy: true/)
  const parsed = parseSettings('# SETTINGS\n- prune-branches: false  # keep\n- color: blue\n')
  assert.deepEqual(parsed, { values: { 'prune-branches': false }, errors: [], unknown: ['color'] })
  assert.match(parseSettings('# SETTINGS\n- prune-branches: no\n').errors[0], /prune-branches: no \(true\|false\)/)
  const { root } = await fixture(t, 0)
  assert.equal(await readSetting({ targetRoot: root }, 'prune-branches'), true)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- prune-branches: no\n')
  await assert.rejects(readSetting({ targetRoot: root }, 'prune-branches'), /SETTINGS.md 값이 잘못/)
  assert.ok((await lintSpec({ targetRoot: root })).errors.some((error) => /SETTINGS.md: prune-branches: no/.test(error)))
})

test('agents: 기본 정책이 있어 미정이 되지 않고, 한 줄 정책이나 도구 목록을 받으며 줄에서 잘릴 글은 거절한다', async (t) => {
  assert.deepEqual([SETTINGS.agents.default, SETTINGS.agents.required], [DEFAULT_AGENTS_POLICY, undefined])
  assert.ok(!effectiveSettings('# SETTINGS\n- agents: ?\n').unset.includes('agents'))
  assert.deepEqual(['claude,codex', 'codex', ' codex , claude ', 'agy,claude', '?', 'gemini', 'google', 'claude,claude', 'claude,', ''].map(agentList), [['claude', 'codex'], ['codex'], ['codex', 'claude'], ['agy', 'claude'], null, null, null, null, null, null])
  assert.deepEqual(parseSettings('# SETTINGS\n- agents: codex,claude\n').values, { agents: 'codex,claude' })
  // The note starts at two spaces and `#`; a tool list also ends at a single-space note.
  assert.deepEqual(parseSettings('# SETTINGS\n- agents: Use codex #1, claude = 2  # note\n').values, { agents: 'Use codex #1, claude = 2' })
  assert.deepEqual(parseSettings('# SETTINGS\n- agents: codex # note\n').values, { agents: 'codex' })
  assert.match(parseSettings('# SETTINGS\n- agents:   # note\n').errors[0], /^agents: \(empty\)/)
  for (const value of ['codex', 'codex switch:0 text:0123456789ab']) assert.match(parseSettings(`# SETTINGS\n- agents-route: ${value}\n`).errors[0], /^agents-route: /)
  const { root } = await fixture(t, 0)
  for (const text of ['use codex\nthen claude', 'use codex  # first', 'x'.repeat(MAX_POLICY_LENGTH + 1)]) await assert.rejects(vibeSettings({ targetRoot: root, set: [`agents=${text}`] }), /agents 값은/)
  const longest = 'x'.repeat(MAX_POLICY_LENGTH)
  await vibeSettings({ targetRoot: root, set: [`agents=${longest}`] })
  assert.equal(await readSetting({ targetRoot: root }, 'agents'), longest)
  const result = await vibeSettings({ targetRoot: root, set: ['agents=codex,claude'] })
  assert.deepEqual([result.changed, result.unset.includes('agents')], [['agents'], false])
  assert.match(await readFile(path.join(root, 'spec/SETTINGS.md'), 'utf8'), /^- agents: codex,claude {2}# /m)
})

test('agents-efforts: 역할마다 에포트 하나만 받고 모르는 역할·에포트, 중복, 빈 항목은 거절한다', () => {
  const read = (value) => parseSettings(`# SETTINGS\n- agents-efforts: ${value}\n`)
  for (const value of ['-', 'reviewer:high,coordinator:medium', 'worker:ultra', 'scout:low,variant:xhigh,worker:max']) assert.deepEqual(read(value), { values: { 'agents-efforts': value }, errors: [], unknown: [] })
  for (const value of ['?', '', 'high', 'reviewer', 'reviewer:', ':high', 'probe:high', 'yammy:high', 'reviewer:fast', 'reviewer:high,reviewer:low', 'reviewer:high,', ',reviewer:high', 'reviewer:high,,scout:low', 'reviewer:high, scout:low', 'reviewer:high:low', '-,reviewer:high']) assert.match(read(value).errors[0] ?? '', /^agents-efforts: /, value)
  assert.deepEqual(EFFORT_ROLES, ['worker', 'reviewer', 'scout', 'variant', 'coordinator'])
  assert.deepEqual([parseEfforts('-'), parseEfforts('reviewer:high,coordinator:medium'), parseEfforts('worker:high,worker:high'), parseEfforts(undefined)], [{}, { reviewer: 'high', coordinator: 'medium' }, null, null])
  assert.deepEqual([effortsFromSettings(effectiveSettings(null).settings), effortsFromSettings(effectiveSettings('# SETTINGS\n- agents-efforts: scout:low\n').settings), effortsFromSettings([{ key: 'agents-efforts', value: 'bad' }])], [{}, { scout: 'low' }, {}])
  assert.equal(effectiveSettings(null).settings.find((entry) => entry.key === 'agents-efforts').value, '-')
  assert.ok(RUN_KEYS.includes('agents-efforts'))
})

test('agents-min-pace: defaults to 7, takes any number from 0 up and refuses a negative or non-numeric value', () => {
  const read = (value) => parseSettings(`# SETTINGS\n- agents-min-pace: ${value}\n`)
  assert.equal(effectiveSettings(null).settings.find((entry) => entry.key === 'agents-min-pace').value, '7')
  for (const value of ['0', '7', '6.5', '120']) assert.deepEqual(read(value), { values: { 'agents-min-pace': value }, errors: [], unknown: [] })
  for (const value of ['-1', '-0.5', 'seven', '7%', '7,5', '.5', '1e3', 'NaN', 'Infinity', '9'.repeat(400), '-', '?', '']) assert.match(read(value).errors[0], /^agents-min-pace: /, value)
  assert.ok(RUN_KEYS.includes('agents-min-pace'))
})

test('agents-models: 도구마다 모델 하나나 difficulty만 받고 그 밖의 모양은 거절한다', () => {
  const read = (value) => parseSettings(`# SETTINGS\n- agents-models: ${value}\n`)
  for (const value of ['-', 'claude:opus', 'claude:difficulty', 'codex:sol,claude:difficulty', 'codex:sol,claude:opus', 'agy:gemini-4-neon,codex:gpt-5.9:fast']) assert.deepEqual(read(value), { values: { 'agents-models': value }, errors: [], unknown: [] })
  for (const value of ['?', '', 'opus', 'claude', 'claude:', ':opus', 'gemini:pro', 'claude:opus,claude:sonnet', 'gemini:difficulty', 'claude:difficulty,claude:opus', 'difficulty', 'claude:opus,', 'claude:opus, codex:sol', 'claude/opus', 'claude:opus@high', '-,claude:opus']) assert.match(read(value).errors[0] ?? '', /^agents-models: /, value)
  assert.deepEqual([parseModels('-'), parseModels('codex:gpt-5.9:fast,claude:opus'), parseModels('claude:opus,claude:opus'), parseModels(undefined)], [{}, { codex: 'gpt-5.9:fast', claude: 'opus' }, null, null])
  assert.deepEqual([modelsFromSettings(effectiveSettings(null).settings), modelsFromSettings(effectiveSettings('# SETTINGS\n- agents-models: claude:opus,codex:difficulty\n').settings)],
    [{}, { claude: 'opus', codex: 'difficulty' }])
})

test('레지스트리의 모든 키는 FORMAT의 Settings 절에 정의돼 있다 (CLAUDE.md 원칙 4)', async () => {
  const format = await readFile(new URL('../skills/gusta-create-architecture/assets/FORMAT.md', import.meta.url), 'utf8')
  const settings = format.slice(format.indexOf('\n## Settings\n'), format.indexOf('\n## Sessions\n'))
  for (const key of Object.getOwnPropertyNames(SETTINGS)) assert.ok(settings.includes(`\n  - \`${key}\` (`), `FORMAT Settings에 ${key}가 없습니다.`)
  // The nine host settings are defined by their new names alone, and one line says what the global file holds.
  for (const key of Object.values(STORED)) assert.ok(!format.includes(key), key)
  assert.match(settings, /^ {2}- The global file stores each of these under its former key, which starts with `hyper-`, until a later release\./m)
  assert.doesNotMatch(format, /Hyper/)
})

test('strengths-renew: 주간 갱신은 기기 전체에서 기본으로 켜지며 프로젝트가 바꿀 수 없다', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'gusta-renew-')), before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    return rm(root, { recursive: true, force: true })
  })
  const key = 'strengths-renew', local = path.join(root, 'spec/SETTINGS.md')
  const entry = result => result.settings.find(row => row.key === key)
  const global = change => vibeSettings({ global: true, ...change })
  const initial = entry(await global())
  assert.deepEqual([SETTINGS[key].group, initial.value, initial.source, initial.values], ['agents', true, 'default', 'true|false'])
  await assert.rejects(global({ set: [`${key}=off`] }), /true\|false/)
  const saved = await global({ set: [`${key}=false`] })
  assert.deepEqual([saved.ok, saved.changed, entry(saved).source], [true, [key], 'global'])
  assert.equal(await readSetting({ root }, key), false)
  assert.ok(!configEntries(saved, true).some(row => row.key === key))
  assert.ok(!Object.keys(SETTINGS).includes(key))

  const change = { set: ['observe=true', `${key}=true`] }
  await assert.rejects(vibeSettings({ root, ...change }), /strengths-renew.*--global/)
  await assert.rejects(vibeSettings({ root, unset: [key] }), /--global/)
  assert.throws(() => projectSettingsEdit(null, change), /--global/)
  await assert.rejects(writeSettings(root, { [key]: true }), /--global/)
  await assert.rejects(readFile(local), { code: 'ENOENT' })
  await mkdir(path.dirname(local))
  await writeFile(local, `# SETTINGS\n- ${key}: true\n`)
  const invalid = await vibeSettings({ root })
  assert.match(invalid.errors[0], /strengths-renew.*--global/)
  assert.deepEqual([invalid.ok, entry(invalid).value, entry(invalid).source], [false, false, 'global'])
  assert.equal(entry(await global({ set: [`${key}=true`] })).value, true)
  assert.equal(entry(await global({ unset: [key] })).source, 'default')
})

// The new name of each renamed setting and the key the settings file holds for it (ARCH-42).
const STORED = {
  'web-bind': 'hyper-bind', 'web-port': 'hyper-port', 'web-hostnames': 'hyper-hosts', 'publish-preview-port': 'hyper-preview-port',
  'publish-external-hostname': 'hyper-external-host', 'publish-external-port': 'hyper-external-port', 'host-dev-port': 'hyper-dev-port',
  'publish-preview-base': 'hyper-preview-base', 'host-tools-update': 'hyper-tools-update',
}

test('호스트 설정: 전역 파일의 올바른 값은 읽고, 범위 밖 숫자와 scheme·path·wildcard가 붙은 host는 거절한다', () => {
  const cases = {
    'web-bind': [['100.64.0.1', '::1', 'box.tail.example'], ['0.0.0.0', '::', '*', 'http://127.0.0.1', '127.0.0.1:4600', '999.1.1.1', 'true', '-']],
    'web-port': [['1024', '65535'], ['1023', '65536', '46.5', 'auto']],
    'web-hostnames': [['-', 'box.tail.example, 100.64.0.1'], ['*.example.com', 'box/path', 'https://box', 'box,', 'box:443']],
    'publish-preview-port': [['8080'], ['80', '-']],
    'publish-external-hostname': [['-', 'remote.example.com'], ['*.example.com', 'https://remote.example.com', 'example.com/p', 'remote.example.com:443', '10.0.0.1']],
    'publish-external-port': [['1024', '65535'], ['1023', '65536', '46.5', '-']],
    'host-dev-port': [['1024', '65535'], ['1023', '65536', '46.5', '-']],
    'publish-preview-base': [['preview.example.com'], ['*.example.com', 'https://preview.example.com', 'example.com/p', '10.0.0.1']],
    'host-tools-update': [['on', 'off'], ['true', 'false', 'yes', '-', 'On']],
  }
  assert.deepEqual(Object.fromEntries(Object.entries(SETTINGS).filter(([, { stored }]) => stored).map(([key, { stored }]) => [key, stored])), STORED)
  assert.deepEqual(Object.keys(SETTINGS).filter(key => SETTINGS[key].group === 'server'), Object.keys(STORED))
  for (const [key, [valid, invalid]] of Object.entries(cases)) {
    // The file of every version holds the former key.
    for (const value of valid) {
      const entry = effectiveSettings(null, null, `# SETTINGS\n- ${STORED[key]}: ${value}\n`).settings.find(item => item.key === key)
      assert.deepEqual([entry.value, entry.source], [value, 'global'], `${key}=${value}`)
    }
    for (const value of invalid) {
      const { errors } = parseSettings(`# SETTINGS\n- ${STORED[key]}: ${value}\n`)
      assert.ok(errors.length === 1 && errors[0].startsWith(`${key}: `), `${key}=${value}`)
    }
  }
  // `gusta config --global` prints each entry with this note.
  assert.match(effectiveSettings(null).settings.find(item => item.key === 'host-dev-port').note, /dev control listener.*gusta config --global/)
  // Nothing that is shown names a former key.
  assert.doesNotMatch(JSON.stringify(configEntries(effectiveSettings(null), true)), /hyper/i)
})

// A shell search with `\b` misses a key that a Korean particle follows, so both languages are read here.
test('renamed settings: no text of the CLI, the server, the client or a skill has a former key, in either language', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url)), found = []
  const former = new RegExp(`(?<![\\w-])(?:${Object.values(STORED).join('|')})(?![\\w-])`)
  assert.ok(former.test('hyper-hosts를 설정하세요.'))
  for (const folder of ['bin', 'src', 'web/src', 'skills']) {
    for (const entry of await readdir(path.join(root, folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:mjs|tsx?|md|yaml)$/.test(entry.name)) continue
      const file = path.join(entry.parentPath, entry.name), lines = (await readFile(file, 'utf8')).split('\n')
      // The registry itself holds each of them once, in its field.
      found.push(...lines.filter(line => former.test(line.replace(/^ {2}'[\w-]+': \{ stored: '[\w-]+'/, ''))).map(line => `${path.relative(root, file)}: ${line.trim()}`))
    }
  }
  assert.deepEqual(found, [])
})

test('호스트 설정: 전역 파일에 남은 hyper-preview-limit 줄은 오류가 아니고 다른 값은 적용된다', () => {
  const read = effectiveSettings(null, null, '# SETTINGS\n- hyper-preview-limit: 9\n- hyper-port: 4700\n')
  const port = read.settings.find(item => item.key === 'web-port')
  assert.deepEqual([read.errors, port.value, port.source], [[], '4700', 'global'])
  assert.equal(read.settings.some(item => item.key === 'hyper-preview-limit'), false)
})

test('headless 권한: 기본은 bypass, SETTINGS가 바꾸고, 명시한 --permission-mode가 그 실행만 덮는다', async (t) => {
  const { root } = await fixture(t, 0)
  assert.equal(await permissionMode({}, root), 'bypass')
  await vibeSettings({ targetRoot: root, set: ['permission-mode=acceptEdits'] })
  assert.equal(await permissionMode({}, root), 'acceptEdits')
  assert.equal(await permissionMode({ permissionMode: 'bypass' }, root), 'bypass')
  await assert.rejects(permissionMode({ permissionMode: 'yolo' }, root), /bypass\|acceptEdits/)
  await assert.rejects(vibeSettings({ targetRoot: root, set: ['permission-mode=plan'] }), /bypass\|acceptEdits/)
})

test('headless MCP: 기본은 isolate, vibe settings가 inherit로 바꾸고 보여 주며, 잘못된 값은 쓰지도 통과하지도 않는다', async (t) => {
  const { root } = await fixture(t, 0)
  assert.equal(await readSetting({ targetRoot: root }, 'headless-mcp'), 'isolate')
  const result = await vibeSettings({ targetRoot: root, set: ['headless-mcp=inherit'] })
  assert.deepEqual(result.changed, ['headless-mcp'])
  const shown = result.settings.find((entry) => entry.key === 'headless-mcp')
  assert.deepEqual([shown.value, shown.source, shown.default, shown.values], ['inherit', 'file', 'isolate', 'isolate|inherit'])
  assert.match(shown.note, /isolate = none \(no user, account or project \.mcp\.json servers\)/)
  assert.equal(await readSetting({ targetRoot: root }, 'headless-mcp'), 'inherit')
  assert.match(await readFile(path.join(root, 'spec/SETTINGS.md'), 'utf8'), /^- headless-mcp: inherit {2}# /m)
  await assert.rejects(vibeSettings({ targetRoot: root, set: ['headless-mcp=none'] }), /isolate\|inherit/)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- headless-mcp: none\n')
  assert.ok((await lintSpec({ targetRoot: root })).errors.some((error) => /SETTINGS.md: headless-mcp: none \(isolate\|inherit\)/.test(error)))
  await assert.rejects(readSetting({ targetRoot: root }, 'headless-mcp'), /SETTINGS.md 값이 잘못/)
})

test('vibe settings --set은 파일을 만들거나 그 줄만 바꾸고, 같은 값이면 쓰지 않는다', async (t) => {
  const { root } = await fixture(t, 0)
  let result = await vibeSettings({ targetRoot: root })
  assert.equal(result.exists, false)
  assert.deepEqual(result.changed, [])
  result = await vibeSettings({ targetRoot: root, set: ['prune-branches=false'] })
  assert.deepEqual(result.changed, ['prune-branches'])
  assert.equal(result.settings[0].value, false); assert.equal(result.settings[0].source, 'file')
  const file = path.join(root, 'spec/SETTINGS.md')
  await writeFile(file, (await readFile(file, 'utf8')) + '- color: blue\n')
  result = await vibeSettings({ targetRoot: root, set: ['prune-branches=true'] })
  const text = await readFile(file, 'utf8')
  assert.match(text, /^---\ngusta-kind: settings\n---\n# SETTINGS\n/); assert.match(text, /^- prune-branches: true {2}# /m); assert.match(text, /^- color: blue$/m)
  assert.equal(text.match(/prune-branches/g).length, 1)
  assert.deepEqual((await vibeSettings({ targetRoot: root, set: ['prune-branches=true'] })).changed, [])
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors.filter((error) => error.includes('SETTINGS')), [])
  await assert.rejects(vibeSettings({ targetRoot: root, set: ['prune-branches=maybe'] }), /true\|false/)
  await assert.rejects(vibeSettings({ targetRoot: root, set: ['nope=1'] }), /알 수 없는 설정/)
  assert.equal(applySettings(null, { 'prune-branches': false }).split('\n').find(line => line.startsWith('# ')), '# SETTINGS')
})

test('브랜치 전략: SETTINGS가 우선이고, 없는 키만 예전 STATE cfg push·plan을 읽는다', () => {
  const state = '# STATE\n\n## cfg\n- level: expert\n- push: next\n- plan: trunk\n\n## ssot\n'
  const legacy = effectiveSettings(null, state)
  assert.deepEqual(legacy.settings.filter((entry) => ['land', 'push', 'plan'].includes(entry.key)).map(({ key, value, source }) => [key, value, source]),
    [['land', 'next', 'legacy-cfg'], ['push', true, 'legacy-cfg'], ['plan', 'trunk', 'legacy-cfg']])
  assert.deepEqual(legacy.unset, ['version', 'agent-block']); assert.deepEqual(legacy.legacy, ['push', 'plan'])
  const chosen = effectiveSettings('# SETTINGS\n- land: current\n- push: false\n', state)
  assert.deepEqual(chosen.settings.filter((entry) => ['land', 'push'].includes(entry.key)).map(({ value, source }) => [value, source]), [['current', 'file'], [false, 'file']])
  const values = (text) => Object.fromEntries(effectiveSettings(text).settings.map((entry) => [entry.key, entry.value]))
  assert.equal(branchPlan(values('# SETTINGS\n- session-push: false\n')).sessionPush, false)
  assert.equal(branchPlan(values('# SETTINGS\n- coord-push: false\n')).sessionPush, false)
  assert.equal(branchPlan(values('# SETTINGS\n- session-push: false\n- land-via: pr\n')).sessionPush, true)
  // Straight to main, pushed.
  assert.deepEqual(branchPlan(values('# SETTINGS\n- land: main\n- push: true\n'), { branch: 'feat', defaultBranch: 'main' }),
    { land: 'main', integration: 'main-next', via: 'merge', push: true, deploy: null, plan: 'main', pushTarget: 'main', landTarget: 'main', unset: false, coord: 'gusta', coordPush: true, sessionPush: true })
  // Staged on next, deployed to main; local only.
  assert.deepEqual(branchPlan(values('# SETTINGS\n- land: next\n- deploy: main\n'), { branch: 'next', defaultBranch: 'main' }),
    { land: 'next', integration: 'next-next', via: 'merge', push: false, deploy: 'main', plan: 'next', pushTarget: null, landTarget: null, unset: false, coord: 'gusta', coordPush: true, sessionPush: true })
  // PR into main: never a direct push target.
  assert.equal(branchPlan(values('# SETTINGS\n- land: main\n- land-via: pr\n- push: true\n'), { branch: 'feat' }).pushTarget, null)
  // Unset: commit only; planning follows the repository default branch.
  assert.deepEqual(branchPlan(values(null), { branch: 'feat', defaultBranch: 'trunk' }),
    { land: null, integration: null, via: 'merge', push: false, deploy: null, plan: 'trunk', pushTarget: null, landTarget: null, unset: true, coord: 'gusta', coordPush: true, sessionPush: true })
  assert.equal(branchPlan(values('# SETTINGS\n- land: current\n- push: true\n'), { branch: 'feat' }).pushTarget, 'feat')
  // 조정 브랜치는 push 설정과 무관하다: 코드는 안 올려도 조정은 올리고, 그 반대도 된다.
  const coordinated = branchPlan(values('# SETTINGS\n- land: main\n- push: true\n- coord: sessions\n- coord-push: false\n'), { branch: 'feat' })
  assert.deepEqual([coordinated.coord, coordinated.coordPush, coordinated.pushTarget], ['sessions', false, 'main'])
})

test('integration: 기본은 <land>-next이고, land가 없으면 없으며, 다른 설정의 브랜치 이름은 거절한다', async (t) => {
  const read = (text) => effectiveSettings(`# SETTINGS\n${text}`)
  const name = (text) => branchPlan(Object.fromEntries(read(text).settings.map((entry) => [entry.key, entry.value]))).integration
  assert.deepEqual([name('- land: main\n'), name('- land: main\n- integration: auto\n'), name('- land: main\n- integration: team/work\n')], ['main-next', 'main-next', 'team/work'])
  assert.deepEqual([name(''), name('- land: current\n'), name('- land: current\n- integration: work\n')], [null, null, null])
  for (const value of ['?', '-', 'bad..name', 'true']) assert.match(read(`- integration: ${value}\n`).errors[0], /^integration: .*auto\|<branch>/, value)
  const taken = '- land: main\n- deploy: live\n- plan: planning\n- coord: notes\n'
  for (const [value, key] of [['main', 'land'], ['live', 'deploy'], ['planning', 'plan'], ['notes', 'coord'], ['notes-integration', 'the coord record']]) {
    assert.deepEqual(read(`${taken}- integration: ${value}\n`).errors, [`integration: ${value} (same branch as ${key})`])
  }
  // The default never makes the settings of an existing project invalid: opening a session refuses it.
  const auto = '- land: main\n- deploy: main-next\n'
  assert.deepEqual(read(auto).errors, [])
  assert.equal(integrationClash(branchPlan(Object.fromEntries(read(auto).settings.map((entry) => [entry.key, entry.value])))), 'deploy')
  // Nothing writes the key for a project that lacks it.
  const { root } = await fixture(t, 0), file = path.join(root, 'spec/SETTINGS.md')
  await writeFile(file, '# SETTINGS\n- land: main\n')
  for (const migration of MIGRATIONS) assert.doesNotMatch(migration.run({ state: '# STATE\n\n## cfg\n', settings: await readFile(file, 'utf8') }).settings ?? '', /integration/)
})

test('migrate: cfg push·plan을 SETTINGS로 옮기고 다시 돌리면 바꾸지 않는다', () => {
  const [branch] = MIGRATIONS
  const state = '# STATE\n\n## cfg\n- level: expert\n- push: next  # old\n- plan: trunk\n\n## log\n- push: not cfg\n'
  const once = branch.run({ state, settings: null })
  assert.equal(once.state, '# STATE\n\n## cfg\n- level: expert\n\n## log\n- push: not cfg\n')
  assert.deepEqual(parseSettings(once.settings).values, { land: 'next', push: true, plan: 'trunk' })
  assert.deepEqual(branch.run(once), once)
  // An owner's explicit choice wins; commit-only cfg leaves land for gusta-init.
  const kept = branch.run({ state: state.replace('- push: next  # old', '- push: -'), settings: '# SETTINGS\n- plan: main\n' })
  assert.deepEqual(parseSettings(kept.settings).values, { plan: 'main' })
  assert.deepEqual(formatDrift('## A\n- one\n- two\n', '## A\n- one\n- mine\n'), { missing: [{ section: 'A', line: '- two' }], extra: [{ section: 'A', line: '- mine' }] })
})

for (const settings of [
  '# SETTINGS\n- land: false  # owner must correct this\n',
  '# SETTINGS\n- prune-branches: maybe\n',
  '# INVALID\n- land: integration\n',
]) test(`migrate preserves invalid SETTINGS and legacy cfg: ${settings.split('\n')[1]}`, async (t) => {
  const { root } = await fixture(t, 0)
  const stateFile = path.join(root, 'spec/STATE.md')
  const state = (await readFile(stateFile, 'utf8')).replace('- lang: ko', '- lang: ko\n- push: integration\n- plan: planning')
  await writeFile(stateFile, state)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), settings)
  for (const migration of MIGRATIONS) assert.deepEqual(migration.run({ state, settings }), { state, settings })
  const snapshot = () => Promise.all(['STATE.md', 'SETTINGS.md', 'FORMAT.md', 'ssot/ARCH.md'].map(async (name) => {
    const file = path.join(root, 'spec', name)
    return { name, text: await readFile(file, 'utf8'), modified: (await stat(file, { bigint: true })).mtimeNs }
  }))
  const before = await snapshot()
  const expectedErrors = parseSettings(settings).errors
  for (const dryRun of [true, false]) {
    const result = await migrateSpec({ targetRoot: root, dryRun })
    assert.equal(result.ok, false); assert.equal(result.dryRun, dryRun)
    assert.deepEqual(result.applied, []); assert.deepEqual(result.settingsErrors, expectedErrors)
    assert.equal(result.lint, null)
    assert.deepEqual(await snapshot(), before)
    const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
    const error = await execute(process.execPath, [cli, 'migrate', '--target', root, ...(dryRun ? ['--dry-run'] : [])]).then(
      () => assert.fail('invalid settings must fail the migration command'), (error) => error)
    assert.equal(error.code, 1)
    assert.deepEqual(JSON.parse(error.stdout).settingsErrors, expectedErrors)
    assert.equal(JSON.parse(error.stdout).ok, false)
    assert.deepEqual(await snapshot(), before)
  }
})

test('migrate validates generated settings before writing and valid migrations remain idempotent', async (t) => {
  const { root } = await fixture(t, 0)
  const file = path.join(root, 'spec/STATE.md')
  const state = (await readFile(file, 'utf8')).replace('- lang: ko', '- lang: ko\n- push: bad..branch')
  await writeFile(file, state)
  for (const dryRun of [true, false]) {
    const result = await migrateSpec({ targetRoot: root, dryRun })
    assert.equal(result.ok, false); assert.deepEqual(result.applied, [])
    assert.match(result.settingsErrors.join(), /land: bad\.\.branch/)
    assert.equal(await readFile(file, 'utf8'), state)
    await assert.rejects(readFile(path.join(root, 'spec/SETTINGS.md')), { code: 'ENOENT' })
  }
  await writeFile(file, state.replace('bad..branch', 'integration'))
  const first = await migrateSpec({ targetRoot: root })
  assert.equal(first.ok, true); assert.equal(first.applied.length, 1)
  assert.deepEqual(parseSettings(await readFile(path.join(root, 'spec/SETTINGS.md'), 'utf8')).values, { land: 'integration', push: true })
  const again = await migrateSpec({ targetRoot: root })
  assert.equal(again.ok, true); assert.deepEqual(again.applied, [])
})

test('outdated: lock 버전·npm 최신·그 사이 CHANGELOG 항목을 돌려주고 조회 실패는 오류로 남긴다', async (t) => {
  const changelog = '# Changelog\n\n## Unreleased\n\n- Next thing. More.\n\n## 0.3.0\n\n- Third. Detail.\n\n## 0.2.0\n\n- Second.\n\n## 0.1.0\n\n- First.\n'
  assert.deepEqual(changesSince(changelog, '0.1.0', '0.3.0'), [{ version: '0.3.0', items: ['Third.'] }, { version: '0.2.0', items: ['Second.'] }])
  const { root } = await fixture(t, 0)
  await writeFile(path.join(root, '.gusta-lock.json'), JSON.stringify({ packageVersion: '0.0.1' }))
  const found = await packageVersions({ targetRoot: root }, { view: async () => '99.0.0' })
  assert.deepEqual([found.installed, found.latest, found.outdated, found.error], ['0.0.1', '99.0.0', true, null])
  assert.ok(found.changes.length > 0)
  const offline = await packageVersions({ targetRoot: root }, { view: async () => { throw Object.assign(new Error('offline'), { stderr: 'ENOTFOUND' }) } })
  assert.deepEqual([offline.latest, offline.outdated, offline.error], [null, false, 'ENOTFOUND'])
})

test('duplicate settings never acknowledge an ineffective write', async (t) => {
  const { root } = await fixture(t, 0)
  const file = path.join(root, 'spec/SETTINGS.md')
  const before = '# SETTINGS\n- session-push: true\n- session-push: true\n- permission-mode: bypass\n- permission-mode: bypass\n'
  await writeFile(file, before)
  const result = await vibeSettings({ root, set: ['session-push=false', 'permission-mode=acceptEdits'] })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /session-push/)
  assert.match(result.errors.join(' '), /permission-mode/)
  assert.deepEqual(result.changed, [])
  assert.equal(await readFile(file, 'utf8'), before)
  await assert.rejects(readSetting({ root }, 'session-push'), /SETTINGS/)
  await assert.rejects(readSetting({ root }, 'permission-mode'), /SETTINGS/)
})

test('Windows settings keep their line endings and effective permissions', async (t) => {
  const { root } = await fixture(t, 0)
  const file = path.join(root, 'spec/SETTINGS.md')
  await writeFile(file, '# SETTINGS\r\n- permission-mode: acceptEdits\r\n')
  assert.equal(await readSetting({ root }, 'permission-mode'), 'acceptEdits')
  assert.equal((await vibeSettings({ root, set: ['session-push=false'] })).ok, true)
  assert.ok(!(await readFile(file, 'utf8')).replaceAll('\r\n', '').includes('\n'))
})

test('전역 설정은 없는 키만 채운다. 명시한 false, ?, off와 이전 STATE 선택을 유지한다', () => {
  const inherited = '# SETTINGS\n- push: true\n- agents: codex\n- orchestrator: agy\n- plan: other\n- session-push: false\n- observe: true\n'
  const local = '# SETTINGS\n- push: false\n- agents: ?\n- orchestrator: off\n'
  const state = '# STATE\n\n## cfg\n- plan: previous\n'
  const report = effectiveSettings(local, state, inherited)
  const setting = key => report.settings.find(entry => entry.key === key)
  assert.deepEqual(['push', 'agents', 'orchestrator', 'plan', 'session-push', 'observe', 'auto-call'].map(key => [setting(key).value, setting(key).source]),
    [[false, 'file'], ['?', 'file'], ['off', 'file'], ['previous', 'legacy-cfg'], [false, 'global'], [true, 'global'], [true, 'default']])
  assert.ok(!report.unset.includes('agents'))
  assert.deepEqual(effectiveSettings(local, null, '# SETTINGS\n- push: broken\n').errors, [])
  const invalid = effectiveSettings('# SETTINGS\n- push: broken\n', null, inherited)
  assert.notEqual(invalid.settings.find(s => s.key === 'push').source, 'global')
  assert.match(invalid.errors[0], /push: broken/)
  assert.match(effectiveSettings(null, null, '# SETTINGS\n- observe: true\n- observe: true\n').errors[0], /global: Duplicate setting observe/)
})

test('gusta preference --global works outside projects, --unset restores inheritance, and migration leaves it out of Git', async t => {
  const { root, temporary } = await fixture(t, 0)
  const config = path.join(temporary, 'config')
  const file = path.join(config, 'gusta', 'SETTINGS.md')
  const local = path.join(root, 'spec/SETTINGS.md')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const run = async (cwd, ...args) => JSON.parse((await execute(process.execPath, [cli, ...args, '--json'], {
    cwd, env: { ...process.env, XDG_CONFIG_HOME: config },
  })).stdout)
  const read = (result, key) => result.settings.find(entry => entry.key === key)
  const global = (...args) => run(temporary, 'preference', '--global', ...args)
  const project = (...args) => run(root, 'vibe', 'settings', ...args)
  assert.equal((await global()).exists, false)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  const saved = await global('--set', 'agents=codex', '--set', 'orchestrator=agy', '--set', 'push=false')
  assert.equal(saved.file, file)
  assert.deepEqual(saved.changed, ['agents', 'orchestrator', 'push'])
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  const snapshot = await readFile(file, 'utf8')
  assert.equal(read(await project(), 'orchestrator').source, 'global')
  assert.equal((await project()).unset.includes('agents'), false)
  await assert.rejects(readFile(local), { code: 'ENOENT' })
  await run(root, 'preference', '--set', 'orchestrator=off')
  assert.equal(read(await project(), 'orchestrator').value, 'off')
  assert.equal(read(await global(), 'orchestrator').value, 'agy')
  const updated = await project('--unset', 'orchestrator')
  assert.equal(read(updated, 'orchestrator').value, 'agy')
  assert.equal(read(updated, 'orchestrator').source, 'global')
  const before = await readFile(local, 'utf8')
  assert.doesNotMatch(before, /^- (agents|orchestrator|push):/m)
  const report = JSON.parse((await execute(process.execPath, [cli, 'migrate'], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: config } })).stdout)
  assert.equal(report.unset.includes('agents'), false)
  assert.equal(await readFile(local, 'utf8'), before)
  await assert.rejects(global('--set', 'agents=codex', '--unset', 'agents'))
  await assert.rejects(global('--set', 'observe=true', '--unset', 'unknown-key'))
  await assert.rejects(global('--target', root))
  await assert.rejects(global('--set', 'orchestrator=unknown'))
  assert.equal(await readFile(file, 'utf8'), snapshot)
  await global('--unset', 'agents', '--unset', 'orchestrator')
  assert.equal(read(await project(), 'orchestrator').source, 'default')
  assert.equal(read(await project(), 'orchestrator').value, 'off')
  assert.equal(read(await project(), 'agents').value, DEFAULT_AGENTS_POLICY)
})

test('each session resolves settings from its own STATE and respects the latest default branch', async t => {
  const { root, initial } = await fixture(t, 0)
  const options = { targetRoot: root }
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: ?\n- plan: ?\n')
  await writeFile(state, '## cfg\n- plan: planning\n')
  assert.equal((await vibeSession(options)).branches.plan, 'planning')
  await writeFile(state, '## cfg\n')
  assert.equal((await vibeSession(options)).branches.plan, await git(root, 'branch', '--show-current'))
  await git(root, 'update-ref', 'refs/remotes/origin/stable', initial)
  await git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/stable')
  assert.equal((await vibeSession(options)).branches.plan, 'stable')
})

test('GUSTA_SETTINGS_PROJECT: how agents run is read and saved in the project folder, in worktrees of that repository only', async (t) => {
  const { root, temporary } = await fixture(t, 0)
  const other = await fixture(t, 0)
  const linked = path.join(temporary, 'linked')
  await git(root, 'worktree', 'add', '-q', '-b', 'side', linked)
  const text = (folder) => readFile(path.join(folder, 'spec/SETTINGS.md'), 'utf8').catch(() => '')
  await vibeSettings({ root: linked, set: ['agents=codex'] })
  await vibeSettings({ root: other.root, set: ['agents=codex'] })
  await vibeSettings({ root, set: ['agents=claude', 'land=current'] })
  t.after(() => { delete process.env.GUSTA_SETTINGS_PROJECT })
  process.env.GUSTA_SETTINGS_PROJECT = root
  const values = async (folder) => Promise.all(['agents', 'land'].map((key) => readSetting({ root: folder }, key)))
  assert.deepEqual(await values(linked), ['claude', '?'])
  assert.deepEqual(await values(other.root), ['codex', '?'])
  const saved = await vibeSettings({ root: linked, set: ['agents=agy', 'land=trunk'] })
  assert.deepEqual(saved.changed, ['land', 'agents'])
  assert.deepEqual(await values(linked), ['agy', 'trunk'])
  assert.deepEqual(await values(root), ['agy', 'current'])
  assert.match(await text(linked), /- agents: codex /)
  await vibeSettings({ root: linked, unset: ['agents'] })
  assert.doesNotMatch(await text(root), /- agents:/)
  await vibeSettings({ root: other.root, set: ['agents=claude'] })
  assert.match(await text(other.root), /- agents: claude /)
})

test('a session of a conversation takes the project settings of now, and what the conversation alone chose', async (t) => {
  const { root, temporary } = await fixture(t, 0), commit = async () => { await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'settings') }
  const open = async (name, start) => { await git(root, 'worktree', 'add', '-q', '-b', name, path.join(temporary, name), start); return path.join(temporary, name) }
  const values = (folder) => Promise.all(['session-push', 'land', 'observe'].map((key) => readSetting({ root: folder }, key)))
  await vibeSettings({ root, set: ['session-push=true', 'land=trunk', 'observe=false'] })
  await commit()
  const start = (await git(root, 'rev-parse', 'HEAD')).trim()
  await vibeSettings({ root, set: ['observe=true'] })
  const talk = await open('talk', start)
  await carrySettings(talk, root)
  await vibeSettings({ root: talk, set: ['land=side'] })
  assert.deepEqual(await values(talk), [true, 'side', true])
  // The project publishes no more and takes back what the conversation took over.
  await vibeSettings({ root, set: ['session-push=false', 'observe=false'] })
  await commit()
  t.after(() => { delete process.env.GUSTA_SETTINGS_PROJECT })
  process.env.GUSTA_SETTINGS_PROJECT = root
  const session = await open('session', start), worker = await open('worker', start)
  await carrySessionSettings(session, talk)
  await carrySessionSettings(worker, session)
  assert.deepEqual([await values(session), await values(worker)], [[false, 'side', false], [false, 'side', false]])
  assert.deepEqual(await values(talk), [true, 'side', true])
  // Changed on both sides, the project's folder counts.
  await vibeSettings({ root, set: ['land=current'] })
  const later = await open('later', start)
  await carrySessionSettings(later, talk)
  assert.equal(await readSetting({ root: later }, 'land'), 'current')
})

test('push and plan of the legacy cfg are each added, changed or removed in a new worktree, and other keys stay', async (t) => {
  const { root, temporary } = await fixture(t, 0), name = 'spec/STATE.md'
  await mkdir(path.join(root, 'spec'), { recursive: true })
  const cfg = (...lines) => ['# STATE', '## cfg', '- level: mid', ...lines, '## docs', '- push: kept', ''].join('\n')
  let count = 0
  for (const [before, after, land, push, plan] of [
    [['- push: trunk', '- plan: planning'], ['- plan: planning'], '?', false, 'planning'],
    [['- push: trunk', '- plan: planning'], ['- push: trunk'], 'trunk', true, '?'],
    [['- push: trunk', '- plan: planning'], ['- push: other', '- plan: planning'], 'other', true, 'planning'],
    [['- push: trunk', '- plan: planning'], ['- push: trunk', '- plan: drafts'], 'trunk', true, 'drafts'],
    [['- plan: planning'], ['- push: trunk', '- plan: planning'], 'trunk', true, 'planning'],
    [['- push: trunk'], ['- push: trunk', '- plan: planning'], 'trunk', true, 'planning'],
    [['- push: trunk', '- plan: planning'], [], '?', false, '?'],
  ]) {
    await writeFile(path.join(root, name), cfg(...before))
    await git(root, 'add', '-A'); await git(root, 'commit', '-q', '--allow-empty', '-m', 'state')
    await writeFile(path.join(root, name), cfg(...after))
    const linked = path.join(temporary, 'legacy' + ++count)
    await git(root, 'worktree', 'add', '-q', '--detach', linked)
    await carrySessionSettings(linked, root)
    const read = async () => Promise.all(['land', 'push', 'plan'].map((key) => readSetting({ root: linked }, key)))
    assert.deepEqual(await read(), [land, push, plan], [before, after].join(' > '))
    assert.equal(await readFile(path.join(linked, name), 'utf8'), cfg(...before))
    // Back to no value of its own, a key takes none from the cfg the project left, and the others stay.
    await vibeSettings({ root: linked, unset: ['land'] })
    assert.deepEqual(await read(), ['?', push, plan], [before, after].join(' > '))
  }
})

test('a workspace opened in the earlier format of the carried settings keeps its publish settings', async (t) => {
  const { root, temporary } = await fixture(t, 0), name = 'spec/STATE.md'
  const cfg = (...lines) => ['# STATE', '## cfg', '- level: mid', ...lines, ''].join('\n'), legacy = cfg('- push: trunk', '- plan: planning')
  const commit = async (state) => { await writeFile(path.join(root, name), state); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '--allow-empty', '-m', 'state'); return git(root, 'rev-parse', 'HEAD') }
  let count = 0
  const open = async (start) => { const folder = path.join(temporary, 'earlier' + ++count); await git(root, 'worktree', 'add', '-q', '--detach', folder, start); return folder }
  const file = async (folder) => path.join(await git(folder, 'rev-parse', '--absolute-git-dir'), 'gusta-settings.json')
  const read = async (folder) => Promise.all(['land', 'push', 'plan', 'observe'].map((key) => readSetting({ root: folder }, key)))
  const without = await commit(cfg()), start = await commit(legacy)
  const earlier = async (text) => { const folder = await open(start); await writeFile(await file(folder), text); return folder }
  const flagged = '{"values":{},"legacy":false}\n'
  // The project's folder no longer has the cfg, and that is not committed.
  await writeFile(path.join(root, name), cfg())

  const talk = await earlier(flagged)
  assert.deepEqual(await read(talk), ['?', false, '?', false])
  assert.equal(await readFile(await file(talk), 'utf8'), flagged, 'a read does not write')

  // Each rewrite of the file.
  await vibeSettings({ root, set: ['observe=true'] })
  await carrySettings(talk, root)
  assert.deepEqual(await read(talk), ['?', false, '?', true])
  assert.deepEqual(JSON.parse(await readFile(await file(talk), 'utf8')), { values: {
    'cfg.push': { from: 'trunk', to: null }, 'cfg.plan': { from: 'planning', to: null }, observe: { from: null, to: 'true' } } })
  for (const change of [{ set: ['observe=false'] }, { unset: ['observe'] }]) {
    const folder = await earlier('{"values":{"observe":{"from":null,"to":"true"}},"legacy":false}\n')
    assert.deepEqual(await read(folder), ['?', false, '?', true])
    await vibeSettings({ root: folder, ...change })
    assert.deepEqual(await read(folder), ['?', false, '?', false])
    assert.doesNotMatch(await readFile(await file(folder), 'utf8'), /observe|legacy/)
  }

  // The project's folder still says what the workspace hides, or another branch: another key brings neither back.
  for (const state of [legacy, cfg('- push: other', '- plan: drafts')]) {
    await writeFile(path.join(root, name), state)
    const folder = await earlier(flagged)
    for (const observe of [true, false]) {
      await vibeSettings({ root, set: [`observe=${observe}`] })
      await carrySettings(folder, root)
      assert.deepEqual(await read(folder), ['?', false, '?', observe])
    }
  }
  await writeFile(path.join(root, name), cfg())
  await vibeSettings({ root, set: ['observe=true'] })

  // Entries stay, and a cfg that still counted goes on counting.
  assert.deepEqual(await read(await earlier('{"values":{"observe":{"from":null,"to":"true"}},"legacy":true}\n')), ['trunk', true, 'planning', true])
  assert.deepEqual(await read(await earlier('{"values":{"cfg.push":{"from":"trunk","to":"other"}},"legacy":false}\n')), ['other', true, '?', false])

  // A session opened from it, also when the project's folder is on a commit from before the cfg.
  const session = async (source) => { const folder = await open(start); await carrySessionSettings(folder, source); return read(folder) }
  assert.deepEqual(await session(await earlier(flagged)), ['?', false, '?', false])
  t.after(() => { delete process.env.GUSTA_SETTINGS_PROJECT })
  process.env.GUSTA_SETTINGS_PROJECT = root
  assert.deepEqual(await session(await earlier(flagged)), ['?', false, '?', true])
  await git(root, 'checkout', '-q', '-f', '--detach', without)
  assert.deepEqual(await session(await earlier(flagged)), ['?', false, '?', true])
})

test('settings handed over by the server stand for the file of the project user alone, and cannot be saved over', async t => {
  const { temporary } = await fixture(t, 0), before = { ...process.env }
  t.after(() => { for (const key of ['XDG_CONFIG_HOME', 'GUSTA_GLOBAL_SETTINGS']) before[key] === undefined ? delete process.env[key] : process.env[key] = before[key] })
  const home = path.join(temporary, 'home'), stale = path.join(home, '.config/gusta/SETTINGS.md')
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'server')
  await vibeSettings({ global: true, set: ['permission-mode=acceptEdits', 'web-port=4700'] })
  const [[name, value]] = Object.entries(await handOverSettings(home))
  assert.doesNotMatch(value, /[\r\n]|hyper-port|web-port/)
  await mkdir(path.dirname(stale), { recursive: true })
  await writeFile(stale, '# SETTINGS\n- permission-mode: bypass\n- observe: true\n')
  process.env[name] = value
  const read = async key => (await vibeSettings({ global: true })).settings.find(entry => entry.key === key).value
  assert.equal(await read('web-port'), '4700', 'another place keeps its own file')
  process.env.XDG_CONFIG_HOME = path.join(home, '.config')
  assert.deepEqual([await read('permission-mode'), await read('observe'), await read('web-port')], ['acceptEdits', false, '4600'])
  await assert.rejects(vibeSettings({ global: true, set: ['observe=true'] }), /로비/)
  assert.match(await readFile(stale, 'utf8'), /bypass/)
})

test('a key held by the legacy cfg can be unset, and the others keep what the cfg gave them', async t => {
  const { root } = await fixture(t, 0), state = path.join(root, 'spec/STATE.md')
  await mkdir(path.dirname(state), { recursive: true })
  await writeFile(state, '# STATE\n## cfg\n- level: mid\n- push: trunk\n- plan: planning\n## docs\n- push: kept\n')
  await vibeSettings({ root, unset: ['land'] })
  const { settings } = await vibeSettings({ root }), of = key => settings.find(entry => entry.key === key)
  assert.deepEqual(['land', 'push', 'plan'].map(key => [of(key).value, of(key).source]), [['?', 'default'], [true, 'file'], ['planning', 'file']])
  assert.equal(await readFile(state, 'utf8'), '# STATE\n## cfg\n- level: mid\n## docs\n- push: kept\n')
})

test('unsetting land, push or plan in a workspace changes that key alone, whatever the workspace took over', async t => {
  const { root, temporary } = await fixture(t, 0), KEYS = ['land', 'push', 'plan']
  const state = (...lines) => ['# STATE', '## cfg', '- level: mid', ...lines, '## docs', '- push: kept', ''].join('\n')
  const write = async (folder, name, text) => { await mkdir(path.join(folder, 'spec'), { recursive: true }); await writeFile(path.join(folder, 'spec', name), text) }
  const settings = (folder, lines) => write(folder, 'SETTINGS.md', ['# SETTINGS', ...lines, ''].join('\n'))
  let count = 0
  for (const [committed, saved, values, later] of [
    [[], ['- push: false'], ['trunk', false, 'planning']],
    [[], ['- land: side', '- push: false'], ['side', false, 'planning']],
    [['- push: false', '- land: side'], [], ['trunk', true, 'planning']],
    // The workspace lost the lines it took over other values for, so the cfg counts again.
    [['- land: trunk', '- push: true'], ['- land: side', '- push: false'], ['trunk', true, 'planning'], []],
  ]) {
    await write(root, 'STATE.md', state('- push: trunk', '- plan: planning'))
    await settings(root, committed)
    await git(root, 'add', '-A'); await git(root, 'commit', '-q', '--allow-empty', '-m', 'settings')
    await settings(root, saved)
    for (const released of KEYS) {
      const linked = path.join(temporary, 'release' + ++count), row = JSON.stringify({ committed, saved, later, released })
      await git(root, 'worktree', 'add', '-q', '--detach', linked)
      await carrySettings(linked, root)
      if (later) await settings(linked, later)
      const read = () => Promise.all(KEYS.map(key => readSetting({ root: linked }, key)))
      assert.deepEqual(await read(), values, row)
      const { changed } = await vibeSettings({ root: linked, unset: [released] })
      assert.deepEqual(await read(), values.map((value, index) => KEYS[index] === released ? SETTINGS[released].default : value), row)
      assert.deepEqual(changed, [released], row)
      assert.equal(await readFile(path.join(linked, 'spec/STATE.md'), 'utf8'), state(), row)
    }
  }
})

test('every key has a group, and the keys that widen or publish say so in both languages', () => {
  for (const [key, { group }] of Object.entries(SETTINGS)) assert.ok(group, key)
  const confirmed = Object.entries(SETTINGS).filter(([, { confirm }]) => confirm)
  assert.deepEqual(confirmed.map(([key]) => key), ['land', 'land-via', 'push', 'session-push', 'deploy', 'permission-mode', 'coord-push', 'yammy-interval'])
  for (const [key, { confirm }] of confirmed) assert.ok(confirm.length === 2 && confirm.every(Boolean), key)
})

// The settings for every project in a folder of their own. `put` writes the file as it is given.
async function globalSettings(t) {
  const { temporary } = await fixture(t, 0), before = process.env.XDG_CONFIG_HOME
  t.after(() => { before === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  const file = path.join(process.env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md')
  await mkdir(path.dirname(file), { recursive: true })
  const read = () => readFile(file, 'utf8')
  return {
    file, temporary, put: (...lines) => writeFile(file, ['# SETTINGS', ...lines, ''].join('\n')), text: read,
    // The lines of the file without their notes.
    lines: async () => (await read()).split('\n').filter(line => line.startsWith('- ')).map(line => line.replace(/\s+#.*$/, '')),
    save: change => vibeSettings({ global: true, ...change }),
  }
}
const valueOf = ({ settings }, key) => { const { value, source } = settings.find(entry => entry.key === key); return [value, source] }

test('a write under either name keeps one line under the former key, and an unset under either name leaves none', async t => {
  const { file, put, lines, save } = await globalSettings(t)
  for (const [key, stored] of Object.entries(STORED)) {
    const value = SETTINGS[key].values === 'on|off' ? 'off' : /port$/.test(key) ? '4710' : 'box.example.net', other = SETTINGS[key].values === 'on|off' ? 'on' : /port$/.test(key) ? '4711' : 'old.example.net'
    for (const typed of [key, stored]) {
      await rm(file, { force: true })
      const saved = await save({ set: [`${typed}=${value}`] })
      assert.deepEqual([saved.changed, valueOf(saved, key), await lines()], [[key], [value, 'global'], [`- ${stored}: ${value}`]], `a new file, ${typed}`)
      for (const before of [[`- ${stored}: ${other}`], [`- ${key}: ${other}`], [`- ${key}: ${other}`, `- ${stored}: ${other}`], [`- ${stored}: ${other}`, `- ${key}: ${value}`]]) {
        await put(...before)
        const set = await save({ set: [`${typed}=${value}`] })
        assert.deepEqual([set.changed, valueOf(set, key), await lines()], [[key], [value, 'global'], [`- ${stored}: ${value}`]], `${typed} over ${before}`)
        await put(...before)
        const unset = await save({ unset: [typed] })
        assert.deepEqual([unset.changed, valueOf(unset, key), await lines()], [[key], [SETTINGS[key].default, 'default'], []], `unset ${typed} from ${before}`)
      }
    }
  }
  await assert.rejects(save({ set: ['web-port=4700'], unset: ['hyper-port'] }), /web-port/)
  await assert.rejects(save({ set: ['hyper-port=80'] }), /^SkillPackageError: web-port /)
})

test('every write of the global file moves the lines under a new name and changes no other value', async t => {
  const { file, put, text, lines, save } = await globalSettings(t)
  const alone = ['- web-port: 4700  # mine', '- web-bind: 10.0.0.5'], both = ['- host-tools-update: off', '- hyper-tools-update: on', '- publish-preview-base: new.example.com', '- hyper-preview-base: old.example.com']
  const values = async () => { const read = await save({}); return Object.keys(STORED).map(key => valueOf(read, key)[0]) }
  const moved = ['- hyper-port: 4700', '- hyper-bind: 10.0.0.5', '- hyper-tools-update: on', '- hyper-preview-base: old.example.com']
  for (const [change, written, own] of [
    [{ set: ['observe=true'] }, [...moved, '- observe: true']],
    [{ unset: ['push'] }, moved],
    // The write names a setting with a line under the new name, at the value it has or another.
    [{ set: ['web-port=4700'] }, moved], [{ set: ['hyper-tools-update=on'] }, moved],
    [{ set: ['web-port=4800'] }, ['- hyper-port: 4800', ...moved.slice(1)], { 'web-port': '4800' }],
    [{ set: ['publish-preview-base=new.example.com'] }, [...moved.slice(0, 3), '- hyper-preview-base: new.example.com'], { 'publish-preview-base': 'new.example.com' }],
    [{ unset: ['web-port'] }, moved.slice(1), { 'web-port': '4600' }],
    [{ unset: ['publish-preview-base'] }, moved.slice(0, 3), { 'publish-preview-base': '-' }],
  ]) {
    await put(...alone, ...both, ...(change.unset?.[0] === 'push' ? ['- push: true'] : []))
    const before = await values(), result = await save(change)
    assert.deepEqual(await lines(), written, JSON.stringify(change))
    assert.deepEqual(await values(), Object.keys(STORED).map((key, index) => own?.[key] ?? before[index]), JSON.stringify(change))
    assert.deepEqual(result.warnings, [])
  }
  // A note a person wrote stays, and so does the line end of the file.
  await writeFile(file, ['# SETTINGS', ...alone, ''].join('\r\n'))
  await save({ set: ['observe=true'] })
  assert.match(await text(), /^- hyper-port: 4700 {2}# mine\r$/m)
  assert.ok(!(await text()).replaceAll('\r\n', '').includes('\n'))
  // A command that changes no value writes nothing.
  await put(...alone, ...both, '- observe: true')
  const held = await text(), { mtimeNs } = await stat(file, { bigint: true })
  for (const change of [{}, { set: ['observe=true'] }, { unset: ['push'] }, { unset: ['publish-external-port'] }]) assert.deepEqual((await save(change)).changed, [], JSON.stringify(change))
  assert.deepEqual([await text(), (await stat(file, { bigint: true })).mtimeNs], [held, mtimeNs])
})

test('a line under a new name is read alone and not beside the former key, with a warning and never an error', async t => {
  const { file, temporary, put, text, save } = await globalSettings(t), cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const read = lines => parseSettings(['# SETTINGS', ...lines, ''].join('\n'))
  assert.deepEqual(read(['- web-port: 4700']), { values: { 'web-port': '4700' }, errors: [], unknown: [], handWritten: [{ key: 'web-port', stored: 'hyper-port', read: true }] })
  for (const lines of [['- hyper-port: 4700', '- web-port: 4800'], ['- web-port: 4800', '- hyper-port: 4700'], ['- web-port: bad', '- hyper-port: 4700', '- web-port: 4800']]) {
    assert.deepEqual(read(lines), { values: { 'web-port': '4700' }, errors: [], unknown: [], handWritten: [{ key: 'web-port', stored: 'hyper-port', read: false }] }, lines.join())
  }
  const [alone, beside] = [['- web-port: 4700'], ['- web-port: 4800', '- hyper-port: 4700']].map(lines => handWrittenLines(['# SETTINGS', ...lines, ''].join('\n'), 'SETTINGS.md')[0].message)
  assert.match(alone, /^SETTINGS\.md: the line web-port is read, but an older version does not read such a line\. The file keeps this setting under hyper-port\./)
  assert.match(beside, /^SETTINGS\.md: the line web-port is not read\. The line hyper-port beside it/)
  // Two lines of one key are still refused, and told as the file has them.
  assert.deepEqual([['- hyper-port: 4700', '- hyper-port: 4700'], ['- web-port: 4700', '- web-port: 4700']].map(lines => read(lines).errors),
    [['Duplicate setting web-port (hyper-port in the file). Keep one line per key.'], ['Duplicate setting web-port. Keep one line per key.']])

  await put('- web-port: 4700', '- web-bind: 10.0.0.5', '- hyper-bind: 10.0.0.6')
  const held = await text(), wanted = [{ file, key: 'web-port', stored: 'hyper-port', read: true }, { file, key: 'web-bind', stored: 'hyper-bind', read: false }]
  const shown = result => result.warnings.map(({ message, ...line }) => { assert.ok(message.includes(line.key)); return line })
  const result = await save({})
  assert.deepEqual([result.ok, result.errors, result.unknown, shown(result)], [true, [], [], wanted])
  // The JSON of `vibe settings`, for every project and in one that has such a line of its own.
  const project = path.join(temporary, 'project')
  await mkdir(path.join(project, 'spec'), { recursive: true })
  await writeFile(path.join(project, 'spec/SETTINGS.md'), '# SETTINGS\n- web-port: 4900\n')
  const run = async (...args) => JSON.parse((await execute(process.execPath, [cli, 'vibe', 'settings', ...args, '--json'], { cwd: project, env: process.env })).stdout)
  assert.deepEqual(shown(await run('--global')), wanted)
  assert.deepEqual(shown(await run()), [{ file: 'spec/SETTINGS.md', key: 'web-port', stored: 'hyper-port', read: true }, ...wanted])
  assert.equal(await text(), held, 'a reading writes nothing')
})

test('a project session gets no line of a host setting under either name', async t => {
  const { put, save } = await globalSettings(t), home = '/home/other'
  const over = async () => JSON.parse(Object.values(await handOverSettings(home))[0]).text
  await put('- hyper-bind: 10.0.0.5', '- web-bind: 10.0.0.6', '- hyper-external-host: a.example.com', '- publish-external-hostname: b.example.com', '- observe: true')
  assert.equal(await over(), '# SETTINGS\n- observe: true\n')
  await put(...Object.entries(STORED).flatMap(([key, stored]) => [`- ${stored}: x`, `- ${key}: x`]), '- observe: true')
  assert.equal(await over(), '# SETTINGS\n- observe: true\n')
  await put('- observe: true')
  await save({ set: ['web-bind=10.0.0.5', 'publish-external-hostname=a.example.com'] })
  assert.match(await over(), /^# SETTINGS\n- observe: true\n$/)
})

test('a workspace takes over a host setting of the project file under its former key, which an older version reads there', async t => {
  const { root, temporary } = await fixture(t, 0), linked = path.join(temporary, 'linked')
  await git(root, 'worktree', 'add', '-q', '-b', 'side', linked)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- web-port: 4700\n')
  await carrySettings(linked, root)
  const file = path.join(await git(linked, 'rev-parse', '--absolute-git-dir'), 'gusta-settings.json'), carried = async () => JSON.parse(await readFile(file, 'utf8')).values
  assert.deepEqual(await carried(), { 'hyper-port': { from: null, to: '4700' } })
  assert.equal(await readSetting({ root: linked }, 'web-port'), '4700')
  assert.deepEqual((await vibeSettings({ root: linked, unset: ['web-port'] })).changed, ['web-port'])
  assert.deepEqual([await carried(), await readSetting({ root: linked }, 'web-port')], [{}, '4600'])
})

// The keys whose description breaks the limit of WEB-44: none, or more than three lines or 120 characters in a language.
const badAbout = registry => Object.getOwnPropertyNames(registry).filter(key => {
  const { about } = registry[key]
  return !(about?.length === 2 && about.every(text => {
    const lines = String(text ?? '').split('\n')
    return lines.length <= 3 && lines.every(line => line.trim() && [...line].length <= 120)
  }))
})

test('every key has a description in two languages, at most three lines of 120 characters each', () => {
  assert.deepEqual(badAbout(SETTINGS), [])
  const line = 'x'.repeat(120)
  assert.deepEqual(badAbout({ kept: { about: [`${line}\n${line}\n${line}`, '가'.repeat(120)] }, missing: {}, one: { about: ['a'] },
    tall: { about: ['a', 'a\nb\nc\nd'] }, wide: { about: [`${line}x`, 'a'] } }), ['missing', 'one', 'tall', 'wide'])
})

test('vibe settings prints the description in cfg.lang beside the unchanged note, and the screen in its own language', async (t) => {
  const { root } = await fixture(t, 0)
  const [english, korean] = SETTINGS.push.about
  const push = result => result.settings.find(entry => entry.key === 'push')
  await writeFile(path.join(root, 'spec/STATE.md'), '# STATE\n## cfg\n- lang: ko  # reports\n')
  const shown = await vibeSettings({ root })
  assert.deepEqual([push(shown).about, push(shown).note], [korean, SETTINGS.push.note])
  assert.equal(push(await vibeSettings({ root, global: true })).about, english)
  await writeFile(path.join(root, 'spec/STATE.md'), '# STATE\n## cfg\n- lang: ja\n')
  assert.equal(push(await vibeSettings({ root })).about, english)
  assert.deepEqual(push(effectiveSettings(null)).about, [english, korean])
  const row = language => configEntries(shown, false, (...texts) => texts[language]).find(entry => entry.key === 'push').note
  assert.deepEqual([row(0), row(1)], [english, korean])

  await writeFile(path.join(root, 'spec/STATE.md'), '# STATE\n## cfg\n- lang: ko\n')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const run = async (...args) => (await execute(process.execPath, [cli, 'vibe', 'settings', ...args], { cwd: root, env: process.env })).stdout
  assert.ok((await run()).includes(`\npush: false  (default)\n    ${korean.replaceAll('\n', '\n    ')}\n`))
  assert.equal(push(JSON.parse(await run('--json'))).about, korean)
})

test('yammy-interval takes off or whole hours or days, names a refused case and converts to milliseconds', () => {
  const read = value => parseSettings('# SETTINGS\n- yammy-interval: ' + value)
  for (const [value, ms] of [['6h', 21600000], ['12h', 43200000], ['1d', 86400000], ['3d', 259200000], ['off', null]]) {
    assert.deepEqual([read(value).values['yammy-interval'], read(value).errors, yammyIntervalMs(value)], [value, [], ms])
  }
  for (const [value, why] of [['0h', /one or more/], ['06h', /start with 0/], ['1.5d', /whole numbers/], ['3w', /h \(hours\) or d/], ['2', /h \(hours\) or d/], ['', /Write off/], ['-1d', /Write off/], ['9999999999d', /too long/]]) {
    assert.match(read(value).errors[0] ?? '', why, value)
    assert.throws(() => yammyIntervalMs(value), why, value)
    assert.throws(() => projectSettingsEdit(null, { set: [`yammy-interval=${value}`] }), /yammy-interval/, value)
  }
})
