import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog, TIERS } from '../src/agent-catalog.mjs'
import { strengthsCLI } from '../src/agent-strengths-cli.mjs'
import { SHIPPED_STRENGTHS as shipped } from '../src/agent-strengths-table.mjs'
import { modelKey, readStrengths, strengthErrors, strengthOf, strengthsFile, validRanking } from '../src/agent-strengths.mjs'
import { machineFile, savePrivate } from '../src/project-registry.mjs'
import { applySettings } from '../src/settings.mjs'
import { renewStrengths, restoreStrengths } from '../src/strengths-renew.mjs'
import { WORK_KINDS } from '../src/work-ranking.mjs'

const opus = strengthOf(shipped, 'claude', 'opus')
const astra = strengthOf(shipped, 'codex', 'gpt-6.3-astra')
const record = entries => JSON.stringify({ schemaVersion: 1, date: '2026-12-29', entries })

test('all twelve models carry dated advice, overall Arena ranks and individual coding scores', () => {
  assert.deepEqual(Object.fromEntries(shipped.entries.map(entry => [entry.family, entry.version])), {
    fable: '5.2', opus: '5.6', sonnet: '5.6', haiku: '5.5', astra: '6.3', sol: '6.2',
    terra: '6.1', luna: '6', helium: null, neon: '4', carbon: '4', hydrogen: '4',
  })
  assert.equal(shipped.entries.length, 12)
  const dates = { text: '2026-12-24', search: '2026-11-19' }
  for (const entry of shipped.entries) {
    assert.deepEqual(strengthErrors(entry), [], entry.family)
    assert.equal(entry.date, '2026-12-28')
    const ranks = entry.figures.filter(figure => figure.source === 'arena')
    assert.ok(ranks.length)
    for (const figure of ranks) {
      assert.ok(figure.rank && figure.effort)
      assert.equal(figure.date, dates[figure.board] ?? '2026-12-23')
    }
    const scores = entry.figures.filter(figure => figure.source === 'terminal-bench')
    assert.equal(scores.length, 1)
    assert.equal(scores[0].board, 'Terminal-Bench 4.1')
    assert.equal(scores[0].date, '2026-12-27')
    assert.equal(scores[0].effort, entry.family === 'carbon' ? 'high' : 'max')
    assert.ok(Number.isFinite(scores[0].value))
  }
  assert.deepEqual(astra.figures.filter(f => f.board === 'agent').map(f => [f.effort, f.rank]), [['max', 2], ['medium', 8]])
})

test('aliases and cross-tool IDs use family words, with no substitution for an explicit version', () => {
  assert.equal(opus.family, 'opus')
  assert.equal(astra.family, 'astra')
  assert.equal(strengthOf(shipped, 'agy', 'gemini-4-neon').family, 'neon')
  assert.equal(strengthOf(shipped, 'agy', 'gemini-helium').family, 'helium')
  assert.equal(strengthOf(shipped, 'agy', 'claude-opus-5-6'), opus)
  assert.equal(strengthOf(shipped, 'claude', 'claude-opus-5-6-20261101[1m]'), opus)
  for (const id of ['claude-opus-5-5', 'gemini-5-neon', 'gemini-pro-orchestrator-neon', 'octopus']) {
    assert.equal(strengthOf(shipped, 'agy', id), null, id)
  }
})

test('dates choose entries independently and an alias picks the highest numeric version', async () => {
  const updated = { ...opus, good: 'revised advice', date: '2026-12-29' }
  const older = { ...astra, weak: 'older advice', date: '2026-12-27' }
  const next = { ...opus, version: '5.10', date: '2026-12-27' }
  const neon = strengthOf(shipped, 'agy', 'gemini-4-neon')
  const table = await readStrengths({ read: file => {
    assert.equal(file, strengthsFile())
    return record([updated, older, next, { ...neon, good: 'same day' }])
  } })
  assert.equal(table.date, updated.date)
  assert.deepEqual(strengthOf(table, 'agy', 'claude-opus-5-6'), updated)
  assert.deepEqual(strengthOf(table, 'claude', 'opus'), next)
  assert.deepEqual(strengthOf(table, 'codex', 'gpt-6.3-astra'), astra)
  assert.deepEqual(strengthOf(table, 'agy', 'gemini-4-neon'), neon)
  assert.equal(table.entries.length, shipped.entries.length + 1)
})

test('missing, unreadable or malformed machine data leaves the complete shipped table', async () => {
  assert.equal(strengthsFile(), machineFile('strengths.json'))
  const invalid = record([{ ...opus, date: '2026-12-29' }, { ...astra, fits: '/run' }])
  for (const data of [null, '{', '{}', record({}), record([null]), invalid]) {
    assert.deepEqual(await readStrengths({ read: () => data }), shipped)
  }
  assert.deepEqual(await readStrengths({ read: () => { throw new Error('unreadable') } }), shipped)
})

test('advice is bounded plain text and figures require a source, day and numeric result', () => {
  assert.deepEqual(strengthErrors({ ...opus, good: 'a'.repeat(160) }), [])
  for (const field of ['good', 'weak', 'fits']) {
    for (const text of ['', 'a'.repeat(161), 'new\nline', 'rank 1', 'https://example.org', '[link](path)', 'a`b', '/run', ' $run']) {
      assert.ok(strengthErrors({ ...opus, [field]: text }).includes(field), text)
    }
  }
  for (const patch of [{ source: '' }, { date: undefined }, { date: '2026-02-30' }, { rank: undefined }, { rank: 0 }, { rank: 'first' }]) {
    assert.ok(strengthErrors({ ...opus, figures: [{ ...opus.figures[0], ...patch }] }).includes('figures'))
  }
  assert.ok(strengthErrors({ ...opus, figures: [] }).length)
})

test('agents strengths prints the table, source credits and dates in text and JSON', async () => {
  const run = async (...args) => {
    let text = ''
    await strengthsCLI(args, { read: () => shipped, output: { write: chunk => { text += chunk } } })
    return text
  }
  assert.match(await run('--help'), /gusta agents strengths \[--json\]/)
  assert.deepEqual(JSON.parse(await run('--json')), shipped)
  const text = await run()
  assert.ok(text.includes(shipped.date))
  assert.match(text, /CC BY 4\.0/)
  assert.match(text, /Terminal-Bench 4\.1 +70\.3@max · 2026-12-27/)
  assert.deepEqual(shipped.sources.map(s => s.name), ['Arena', 'Terminal-Bench 4.1', 'Artificial Analysis'])
  for (const source of shipped.sources) {
    assert.equal(new URL(source.url).protocol, 'https:')
    for (const value of [source.name, source.url, source.credit]) assert.ok(text.includes(value))
  }
  for (const entry of shipped.entries) {
    for (const field of ['family', 'good', 'weak', 'fits']) assert.ok(text.includes(entry[field]))
  }
  // Prints the ranking per kind, highest first, ending each kind with models without a score.
  assert.match(text, new RegExp(`^Ranking per kind · ${shipped.ranking.date}$`, 'm'))
  for (const kind of WORK_KINDS) {
    const line = text.split('\n').find(row => row.startsWith(`  ${kind} `))
    assert.ok(line, kind)
    const scores = [...line.split('no score:')[0].matchAll(/\b(\d+)\b(?=\s*(?:·|$))/g)].map(([, n]) => Number(n))
    for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1] >= scores[i], `${kind}: ${line}`)
  }
  const writeLine = text.split('\n').find(row => row.startsWith('  write '))
  assert.match(writeLine, /no score: .*haiku 5\.5/)
})

test('the shipped ranking scores every model from the balanced class up in the kinds of delegated work', () => {
  const { scores } = shipped.ranking
  const models = shipped.entries.map(({ family, version }) => {
    const tool = ['claude', 'codex', 'agy'].find(name => Object.hasOwn(TIERS[name], family))
    return { key: modelKey({ family, version }), tier: TIERS[tool][family] }
  })
  const larger = models.filter(({ tier }) => tier >= 2).map(({ key }) => key)
  assert.deepEqual(larger, ['fable@5.2', 'opus@5.6', 'sonnet@5.6', 'astra@6.3', 'sol@6.2', 'terra@6.1', 'neon@4', 'carbon@4'])
  const missing = ['orchestrate', 'plan', 'code', 'review'].flatMap(kind =>
    larger.filter(key => !Object.hasOwn(scores[kind], key)).map(key => `${kind} ${key}`))
  // The text board has neither of the two among the ranks that are collected, which leaves only half of the weight.
  assert.deepEqual(missing, ['plan sol@6.2', 'plan terra@6.1'])
  assert.ok(scores.orchestrate['carbon@4'] < scores.orchestrate['fable@5.2'])
  // Only models with a shipped entry stand in it.
  const known = models.map(({ key }) => key)
  for (const kind of WORK_KINDS) assert.deepEqual(Object.keys(scores[kind]).filter(key => !known.includes(key)), [], kind)
})

test('local file without a ranking or with an invalid or older one falls back to the shipped ranking while keeping valid entries', async () => {
  assert.ok(validRanking(shipped.ranking))
  assert.equal(shipped.ranking.date, '2026-12-30')
  const updated = { ...opus, good: 'revised advice', date: '2026-12-29' }

  // Older version file without a ranking key: reads shipped ranking beside the local entry.
  const withoutRanking = await readStrengths({ read: () => record([updated]) })
  assert.deepEqual(strengthOf(withoutRanking, 'claude', 'opus'), updated)
  assert.deepEqual(withoutRanking.ranking, shipped.ranking)

  // Invalid saved ranking is dropped as a whole, while the table beside it stays valid.
  const emptyScores = Object.fromEntries(WORK_KINDS.map(kind => [kind, {}]))
  const badRankings = [
    null, 'bad', {}, { date: '2026-12-29' },
    { date: '2026-02-30', scores: emptyScores },
    { date: '2026-12-29', scores: { code: { 'opus@5.6': 90 } } },
    { date: '2026-12-29', scores: { ...emptyScores, code: { 'opus@5.6': 101 } } },
    { date: '2026-12-29', scores: { ...emptyScores, code: { 'opus@5.6': 90.5 } } },
    { date: '2026-12-29', scores: { ...emptyScores, code: { 'bad key': 90 } } },
    { date: '2026-12-29', scores: emptyScores, extra: 1 },
  ]
  for (const ranking of badRankings) {
    const table = await readStrengths({ read: () => JSON.stringify({ schemaVersion: 1, date: '2026-12-29', entries: [updated], ranking }) })
    assert.deepEqual(strengthOf(table, 'claude', 'opus'), updated)
    assert.deepEqual(table.ranking, shipped.ranking)
  }

  // Date comparison: later wins, saved wins a tie, older falls back to shipped.
  const savedScores = { ...emptyScores, code: { 'opus@5.6': 77 } }
  const older = await readStrengths({ read: () => JSON.stringify({ schemaVersion: 1, date: '2026-12-29', entries: [updated], ranking: { date: '2026-12-29', scores: savedScores } }) })
  assert.deepEqual(older.ranking, shipped.ranking)
  const tie = await readStrengths({ read: () => JSON.stringify({ schemaVersion: 1, date: shipped.date, entries: [updated], ranking: { date: shipped.ranking.date, scores: savedScores } }) })
  assert.deepEqual(tie.ranking, { date: shipped.ranking.date, scores: savedScores })
  const newer = await readStrengths({ read: () => JSON.stringify({ schemaVersion: 1, date: '2026-12-29', entries: [updated], ranking: { date: '2026-12-31', scores: savedScores } }) })
  assert.deepEqual(newer.ranking, { date: '2026-12-31', scores: savedScores })
})

test('restore brings back the ranking together with its table, and null for a file without a ranking', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-strengths-restore-')), kept = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = root
  t.after(() => { kept === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = kept; return rm(root, { recursive: true, force: true }) })
  await mkdir(path.join(root, 'gusta'), { recursive: true })
  await writeFile(machineFile('SETTINGS.md'), applySettings(null, { orchestrator: 'claude' }))

  // Start from a legacy file written without a ranking.
  const legacyEntry = { ...opus, good: 'before ranking existed', date: '2026-12-29' }
  await savePrivate(strengthsFile(), { schemaVersion: 1, date: '2026-12-29', entries: [legacyEntry] })
  assert.deepEqual((await readStrengths()).ranking, shipped.ranking)

  const makeRows = rank => [
    { id: 'r1', source: 'arena', board: 'agent', family: 'opus', version: '5.6', effort: 'high', rank, date: '2027-01-08' },
    { id: 'r2', source: 'arena', board: 'agent_steerability', family: 'opus', version: '5.6', effort: 'high', rank, date: '2027-01-08' },
  ]
  const runRenew = (nowIso, rank, good, digest) => renewStrengths({ cwd: root, env: {} }, {
    now: () => Date.parse(nowIso),
    limitsDirectory: async () => null,
    catalog: async () => buildCatalog({ claude: { installed: true, loggedIn: true, models: [{ model: 'opus', efforts: ['high'] }] } }),
    collect: async () => ({ rows: makeRows(rank), digest }),
    inspect: async () => ({ providers: [{ provider: 'claude', compatible: true }] }),
    isolate: async () => [],
    execute: async () => ({ entries: [{ family: 'opus', version: '5.6', good, weak: opus.weak, fits: opus.fits, figures: ['r1'] }] }),
  })

  // First renewal over a legacy file: restore brings back the legacy table and shipped ranking (previous.ranking was null).
  assert.equal((await runRenew('2027-01-10T09:00:00.000Z', 1, 'renewed once', 'd1')).status, 'renewed')
  const r1 = await readStrengths()
  assert.equal(strengthOf(r1, 'claude', 'opus').good, 'renewed once')
  assert.equal(r1.ranking.date, '2027-01-10')
  assert.equal(r1.ranking.scores.review['opus@5.6'], 100)

  assert.equal((await restoreStrengths()).status, 'restored')
  const restoredLegacy = await readStrengths()
  assert.equal(strengthOf(restoredLegacy, 'claude', 'opus').good, 'before ranking existed')
  assert.deepEqual(restoredLegacy.ranking, shipped.ranking)

  // Two renewals in a row: restore brings back the first renewal's ranking together with its table.
  assert.equal((await runRenew('2027-01-12T09:00:00.000Z', 2, 'first renewed', 'd2')).status, 'renewed')
  const firstTable = await readStrengths()
  assert.equal((await runRenew('2027-01-20T09:00:00.000Z', 20, 'second renewed', 'd3')).status, 'renewed')
  const secondTable = await readStrengths()
  assert.notDeepEqual(secondTable.ranking, firstTable.ranking)

  assert.equal((await restoreStrengths()).status, 'restored')
  const backToFirst = await readStrengths()
  assert.equal(strengthOf(backToFirst, 'claude', 'opus').good, 'first renewed')
  assert.deepEqual(backToFirst.ranking, firstTable.ranking)
})
