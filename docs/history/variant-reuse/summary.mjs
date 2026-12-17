import { readFile, writeFile } from 'node:fs/promises'
import { strict as assert } from 'node:assert'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const folder = process.argv.slice(2).find((arg) => arg !== '--csv')
const dir = folder ? resolve(folder) : fileURLToPath(new URL('.', import.meta.url))
const read = async (name) =>
  (await readFile(join(dir, name + '.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const rows = await read('measured')
const extra = await read('extra').catch((error) => {
  if (error.code === 'ENOENT') return []
  throw error
})
const all = [...rows, ...extra]
for (const r of all) {
  assert.equal(r.status, 'complete')
  assert.ok(['claude', 'codex'].includes(r.provider))
  assert.equal(r.input + r.cacheRead + (r.provider === 'claude' ? r.cacheWrite : 0), r.processedInput)
  for (const k of ['processedInput', 'output', 'ms', 'cacheRead', 'input'])
    assert.ok(Number.isSafeInteger(r[k]) && r[k] >= 0)
}

const group = (items, key) => [...new Set(items.map((r) => r[key]))].map((k) => items.filter((r) => r[key] === k))
const sum = (items, key) => items.reduce((v, r) => v + r[key], 0)
const pass = (r) => r.status === 'complete' && !r.tools && Object.values(r.checked).every((s) => s === 'pass')
const stats = (items) => ({
  inputs: sum(items, 'processedInput'),
  outputs: sum(items, 'output'),
  total: sum(items, 'processedInput') + sum(items, 'output'),
  elapsed: sum(items, 'ms'),
  cacheRead: sum(items, 'cacheRead'),
  cacheWrite: items.some((r) => r.cacheWrite === null) ? null : sum(items, 'cacheWrite'),
  usd: items.some((r) => r.reportedUsd === null) ? null : Number(sum(items, 'reportedUsd').toFixed(7)),
})
const reduction = (a, b) => Math.round(1000 * (1 - b / a)) / 10
function report(items) {
  let cases = 0,
    fPass = 0,
    rPass = 0,
    win = 0,
    blocks = 0,
    parallelEstimateMs = 0
  const valid = []
  for (const batch of group(items, 'batch')) {
    assert.equal(batch.length, 3, batch[0].batch)
    assert.deepEqual(batch.map((r) => r.arm).sort(), ['F', 'P', 'R'])
    assert.equal(batch.map((r) => r.arm).join(''), batch[0].order)
    const [p, f, r] = 'PFR'.split('').map((a) => batch.find((v) => v.arm === a))
    const keys = Object.keys(p.checked)
    for (const row of batch) {
      assert.deepEqual(Object.keys(row.checked), keys)
      assert.equal(row.model, p.model)
    }
    for (const k of keys) {
      cases++
      if (p.checked[k] === 'pass' && f.checked[k] === 'pass') fPass++
      if (p.checked[k] === 'pass' && r.checked[k] === 'pass') rPass++
    }
    // An aggregate counter cannot be assigned to just the passing part of a batch.
    if (!batch.every(pass)) continue
    valid.push(...batch)
    blocks++
    parallelEstimateMs += Math.max(p.ms, f.ms)
    if (r.output < f.output) win++
  }
  const a = stats(valid.filter((r) => r.arm !== 'R')),
    b = stats(valid.filter((r) => r.arm !== 'F'))
  const byArm = Object.fromEntries(
    ['P', 'F', 'R'].map((k) => [
      k,
      sum(
        valid.filter((row) => row.arm === k),
        'output',
      ),
    ]),
  )
  return {
    cases,
    fPass,
    rPass,
    blocks,
    win,
    byArm,
    parallelEstimateMs,
    a,
    b,
    outputSaved: reduction(a.outputs, b.outputs),
    totalSaved: reduction(a.total, b.total),
  }
}
const results = Object.fromEntries(
  ['model', 'provider'].flatMap((key) => group(rows, key).map((items) => [items[0][key], report(items)])),
)

const total = (items) => ({ calls: items.length, ...stats(items) })
const comparable = group(extra, 'batch')
  .filter((group) => {
    assert.equal(group.map((r) => r.arm).join(''), group[0].order)
    assert.deepEqual([...group.map((r) => r.arm)].sort(), ['D', 'I', 'S'])
    return group.every((r) => Object.values(r.checked).every((value) => value === 'pass'))
  })
  .flat()
const secondary = Object.fromEntries(
  ['D', 'I', 'S'].map((arm) => {
    const items = comparable.filter((r) => r.arm === arm)
    return [arm, { ...total(items), toolTurns: sum(items, 'tools') }]
  }),
)
const totals = {
  calls: total(all),
  byProvider: Object.fromEntries(group(all, 'provider').map((g) => [g[0].provider, total(g)])),
  primary: total(rows),
  supplemental: total(extra),
}
const reportData = { totals, primary: { ...results, pooled: report(rows) }, secondary }
console.log(JSON.stringify(reportData, null, 2))

if (process.argv.includes('--csv')) {
  const columns = [
    'stage',
    'provider',
    'model',
    'observed',
    'batch',
    'order',
    'arm',
    'tasks',
    'passed',
    'status',
    'tools',
    'ms',
    'processedInput',
    'cacheRead',
    'cacheWrite',
    'input',
    'output',
    'reportedUsd',
  ]
  const csv = [columns.join(',')]
  for (const row of all) {
    const fields = {
      ...row,
      observed: row.observed.join('|'),
      tasks: Object.keys(row.checked).join('|'),
      passed: Object.values(row.checked).filter((value) => value === 'pass').length,
    }
    csv.push(columns.map((k) => '"' + String(fields[k] ?? '').replaceAll('"', '""') + '"').join(','))
  }
  await writeFile(join(dir, 'calls.csv'), csv.join('\n') + '\n')
}
