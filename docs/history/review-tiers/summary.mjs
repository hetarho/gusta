// Aggregates review results per combination. usage: node summary.mjs <out.jsonl>...
import { readFile } from 'node:fs/promises'
import { scoreAnswer } from './score.mjs'
import { FIXTURES } from './lib.mjs'
const level = new Map(FIXTURES.flatMap((fixture) => fixture.defects.map((defect) => [defect.id, defect.level])))
const rows = []
for (const file of process.argv.slice(2)) rows.push(...(await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.ok && row.kind === 'review'))
const by = new Map()
const missedBy = new Map()
for (const row of rows) {
  const key = `${row.provider}/${row.model}@${row.effort}`
  const s = by.get(key) ?? { n: 0, total: 0, found: 0, single: [0, 0], bundle: [0, 0], unmatched: 0, clean: 0, cleanFlag: 0, ms: 0, out: 0, lv: { 1: [0, 0], 2: [0, 0], 3: [0, 0] } }
  const score = scoreAnswer(row.fixture, row.proposals)
  const isBundle = /^b\d$/.test(row.fixture)
  s.n++; s.total += score.total; s.found += score.found.length; s.unmatched += score.unmatched.length; s.ms += row.ms; s.out += row.usage?.output ?? 0
  const slot = isBundle ? s.bundle : s.single
  slot[0] += score.found.length; slot[1] += score.total
  for (const id of score.found) { s.lv[level.get(id)][0]++; s.lv[level.get(id)][1]++ }
  for (const id of score.missed) { s.lv[level.get(id)][1]++; missedBy.set(id, (missedBy.get(id) ?? 0) + 1) }
  if (score.total === 0) { s.clean++; if (row.proposals.length || /changes_requested/.test(row.summary)) s.cleanFlag++ }
  by.set(key, s)
}
const pct = ([a, b]) => b ? `${(100 * a / b).toFixed(0)}%` : '-'
console.log('combo | sessions | found/total | recall | single | bundle | L1 | L2 | L3 | unmatched | clean flagged | avg s | avg out tok')
for (const [key, s] of by) console.log([key, s.n, `${s.found}/${s.total}`, pct([s.found, s.total]), pct(s.single), pct(s.bundle), pct(s.lv[1]), pct(s.lv[2]), pct(s.lv[3]), s.unmatched, `${s.cleanFlag}/${s.clean}`, (s.ms / s.n / 1000).toFixed(0), Math.round(s.out / s.n)].join(' | '))
console.log('\nmost missed:', [...missedBy].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([id, n]) => `${id}:${n}`).join(' '))
