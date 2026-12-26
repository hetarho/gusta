// Real defects of the reference code that were not seeded and that reviewers found. Each is confirmed by
// hand against the task statement. Counts how often a combination reports each where it could.
import { readFile } from 'node:fs/promises'
export const UNSEEDED = [
  { id: 'ledger-sum-precision', file: 'ledger', in: ['ledger', 'b2', 'b4', 'b7'], words: /precision|safe integer|2\^53|2\*\*53|round(s|ed|ing)?\b|9007199254740991|MAX_SAFE/i },
  { id: 'ledger-null-id', file: 'ledger', in: ['ledger', 'b2', 'b4', 'b7'], words: /null (transaction )?id|id (is |of )?null|null reversal|`null`/i },
  { id: 'queue-cancel-before-start', file: 'queue', in: ['b1', 'b5'], words: /uncancel|cannot be cancel|can no longer be cancel|not cancel\w* before/i },
  { id: 'versions-big-number', file: 'versions', in: ['versions', 'b1', 'b4'], words: /precision|safe integer|2\^53|large (core|numeric|version|number)|9007199254740993|MAX_SAFE/i },
]
const rows = (await readFile('review.jsonl', 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
const by = {}
for (const row of rows) for (const item of UNSEEDED) {
  if (!item.in.includes(row.fixture)) continue
  const key = `${row.provider}/${row.model}@${row.effort}`
  const slot = (by[key] ??= {})[item.id] ??= [0, 0]
  slot[1]++
  const single = !/^b\d$/.test(row.fixture)
  if (row.proposals.some((p) => (single || String(p.where).includes(`${item.file}.js`)) && item.words.test(`${p.title} ${p.problem}`))) slot[0]++
}
console.log(['combo', ...UNSEEDED.map((item) => item.id), 'all'].join(' | '))
for (const key in by) { const cells = UNSEEDED.map((item) => by[key][item.id]); console.log([key, ...cells.map(([a, b]) => `${a}/${b}`), `${cells.reduce((s, c) => s + c[0], 0)}/${cells.reduce((s, c) => s + c[1], 0)}`].join(' | ')) }
