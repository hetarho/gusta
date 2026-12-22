import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_AGENTS_POLICY, DEFAULT_ROUTE, MAX_POLICY_LENGTH, acceptsPolicy, formatRoute, parseRoute, policyDigest, policyFromSettings, policyStamp, resolvePolicy } from '../src/agent-policy.mjs'
import { effectiveSettings } from '../src/settings.mjs'
import { fixture, execute } from './helpers/vibe-fixture.mjs'

const TEXT = 'Use codex for code #1 and claude for review; a=b, 한국어'
const ROUTE = formatRoute({ tools: ['codex', 'claude'], switchAt: 80 }, TEXT)
const DEFAULTS = { tools: [...DEFAULT_ROUTE.tools], switchAt: 90 }

test('route: 형식이 왕복하고, 모르는 도구·중복·범위 밖 전환·잘린 digest는 받지 않는다', () => {
  assert.equal(ROUTE, `codex,claude switch:80 text:${policyDigest(TEXT)}`)
  assert.deepEqual(parseRoute(ROUTE), { tools: ['codex', 'claude'], switchAt: 80, digest: policyDigest(` ${TEXT} `) })
  assert.equal(parseRoute(formatRoute({ tools: ['agy'], switchAt: null }, TEXT)).switchAt, null)
  assert.equal(parseRoute(formatRoute({ tools: ['agy'], switchAt: 100 }, TEXT)).switchAt, 100)
  const digest = policyDigest(TEXT)
  for (const bad of ['-', '', null, `other switch:90 text:${digest}`, `codex,codex switch:90 text:${digest}`, ` switch:90 text:${digest}`,
    `codex switch:0 text:${digest}`, `codex switch:101 text:${digest}`, `codex switch:090 text:${digest}`, `codex switch:90 text:${digest.slice(1)}`]) assert.equal(parseRoute(bad), null, String(bad))
})

test('resolvePolicy: 미정·빈 값은 기본, 목록은 그 도구만, 문장은 digest가 맞는 해석으로만 배정한다', () => {
  for (const agents of ['?', '', '  ', undefined, null, DEFAULT_AGENTS_POLICY]) {
    assert.deepEqual(resolvePolicy({ agents, route: ROUTE }), { text: DEFAULT_AGENTS_POLICY, ...DEFAULTS, source: 'default' })
  }
  assert.deepEqual(resolvePolicy({ agents: 'codex, claude', route: ROUTE }), { text: 'codex, claude', tools: ['codex', 'claude'], switchAt: null, source: 'list' })
  assert.deepEqual(resolvePolicy({ agents: TEXT, route: ROUTE }), { text: TEXT, tools: ['codex', 'claude'], switchAt: 80, source: 'route' })
  // The default text can be saved with a narrower interpretation.
  assert.equal(resolvePolicy({ agents: DEFAULT_AGENTS_POLICY, route: formatRoute({ tools: ['codex'], switchAt: 90 }, DEFAULT_AGENTS_POLICY) }).source, 'route')
  for (const input of [{ agents: `${TEXT}!`, route: ROUTE }, { agents: TEXT }, { agents: TEXT, route: '-' }]) {
    const { warning, ...stale } = resolvePolicy(input)
    assert.deepEqual(stale, { text: input.agents, ...DEFAULTS, source: 'stale' })
    assert.match(warning, /gusta agents policy --set/)
  }
})

test('policyFromSettings: 다른 곳에 저장된 해석은 쓰지 않고, stamp는 배정이 바뀌면 달라진다', () => {
  const settings = (local, global = null) => effectiveSettings(`# SETTINGS\n${local}`, null, global && `# SETTINGS\n${global}`).settings
  const both = `- agents: ${TEXT}  # note\n- agents-route: ${ROUTE}  # note\n`
  assert.equal(policyFromSettings(settings(both)).source, 'route')
  assert.equal(policyFromSettings(settings('', both)).source, 'route')
  assert.equal(policyFromSettings(settings(`- agents: ${TEXT}\n`, both)).source, 'stale')
  assert.equal(policyFromSettings(settings(`- agents-route: ${ROUTE}\n`, both)).source, 'stale')
  assert.equal(policyFromSettings(settings('')).source, 'default')
  const stamps = [{ agents: '?' }, { agents: TEXT }, { agents: TEXT, route: ROUTE }, { agents: TEXT, route: ROUTE.replace(':80', ':-') }, { agents: 'codex' }].map((input) => policyStamp(resolvePolicy(input)))
  assert.equal(new Set(stamps).size, stamps.length)
  assert.equal(stamps[2], `route:${policyDigest(TEXT)}:codex,claude:80`)
})

test('acceptsPolicy: SETTINGS 한 줄에서 그대로 다시 읽히는 글만 받는다', () => {
  for (const text of ['?', 'codex,claude', TEXT, DEFAULT_AGENTS_POLICY, 'x'.repeat(MAX_POLICY_LENGTH)]) assert.equal(acceptsPolicy(text), true, text)
  // `codex # …` would read back as the list `codex`.
  for (const text of ['', ' codex', 'x'.repeat(MAX_POLICY_LENGTH + 1), 'one\ntwo', 'one\rtwo', 'use  # codex', '# codex', 'codex # only', true]) assert.equal(acceptsPolicy(text), false, String(text))
})

test('gusta agents policy: 정책과 해석을 함께 쓰고, 손으로 고치면 stale, --global은 전역에 쓴다', async (t) => {
  const { root, temporary } = await fixture(t, 0)
  const config = path.join(temporary, 'config')
  const env = { ...process.env, XDG_CONFIG_HOME: config, XDG_STATE_HOME: path.join(temporary, 'state') }
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const run = async (...args) => (await execute(process.execPath, [cli, 'agents', 'policy', ...args], { cwd: root, env })).stdout
  const json = async (...args) => JSON.parse(await run(...args, '--json'))
  const file = path.join(root, 'spec/SETTINGS.md')
  assert.equal((await json()).source, 'default')
  // Refused input writes nothing.
  for (const args of [['--set', TEXT], ['--set', TEXT, '--tools', 'other'], ['--set', TEXT, '--tools', 'codex', '--switch', '0'], ['--set', 'codex', '--tools', 'codex'],
    ['--set', 'a  # b', '--tools', 'codex'], ['--set', '?'], ['--tools', 'codex'], ['extra']]) await assert.rejects(run(...args), undefined, args.join(' '))
  await assert.rejects(readFile(file), { code: 'ENOENT' })

  assert.deepEqual(await json('--set', TEXT, '--tools', 'codex,claude', '--switch', '90'), { schemaVersion: 1, old: DEFAULT_AGENTS_POLICY, new: TEXT,
    interpretation: { tools: ['codex', 'claude'], switchAt: 90, source: 'route' } })
  const written = await readFile(file, 'utf8')
  assert.ok(written.includes(`\n- agents: ${TEXT}  # `) && written.includes(`\n- agents-route: codex,claude switch:90 text:${policyDigest(TEXT)}  # `))
  assert.deepEqual(await json(), { schemaVersion: 1, text: TEXT, tools: ['codex', 'claude'], switchAt: 90, source: 'route' })

  await writeFile(file, written.replace(`- agents: ${TEXT}`, `- agents: ${TEXT} by hand`))
  const stale = await json()
  assert.deepEqual([stale.source, stale.tools, Boolean(stale.warning)], ['stale', DEFAULTS.tools, true])

  // A list needs no interpretation; the text output is two lines with the old and the new value.
  const lines = (await run('--set', 'claude,codex')).trimEnd().split('\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].includes(`${TEXT} by hand`) && lines[0].endsWith('claude,codex') && lines[1].includes('claude,codex'))
  assert.match(await readFile(file, 'utf8'), /^- agents-route: - {2}# /m)

  const project = await readFile(file, 'utf8')
  assert.deepEqual((await json('--global', '--set', TEXT, '--tools', 'agy', '--switch', '-')).interpretation, { tools: ['agy'], switchAt: null, source: 'route' })
  assert.ok((await readFile(path.join(config, 'gusta/SETTINGS.md'), 'utf8')).includes(`\n- agents: ${TEXT}  # `))
  assert.equal(await readFile(file, 'utf8'), project)
  assert.equal((await json()).source, 'list')
  assert.equal((await json('--global')).source, 'route')
  const excluded = await json('--set', TEXT, '--tools', 'claude,codex', '--exclude-account', 'claude/default', '--exclude-account', 'codex/backup')
  assert.deepEqual(excluded.interpretation.excludedAccounts, ['claude/default', 'codex/backup'])
  assert.deepEqual((await json()).excludedAccounts, excluded.interpretation.excludedAccounts)
  await assert.rejects(run('--set', TEXT, '--tools', 'claude', '--exclude-account', 'claude/../bad'))
})

test('saved account exclusions round-trip and only apply to the matching interpretation', () => {
  const excludedAccounts = ['claude/default', 'codex/backup']
  const value = formatRoute({ ...parseRoute(ROUTE), excludedAccounts }, TEXT)
  assert.equal(value, ROUTE + ' accounts:-claude/default,-codex/backup')
  assert.deepEqual(parseRoute(value).excludedAccounts, excludedAccounts)
  assert.deepEqual(resolvePolicy({ agents: TEXT, route: value }).excludedAccounts, excludedAccounts)
  assert.equal(resolvePolicy({ agents: TEXT + '!', route: value }).excludedAccounts, undefined)
  assert.equal(parseRoute(value + ',codex/third'), null)
  assert.equal(parseRoute(value + ',-other/default'), null)
  assert.equal(parseRoute(value + ',-codex/backup'), null)
})
