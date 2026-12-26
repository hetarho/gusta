import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
const rows = (await readFile('code.jsonl', 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.ok)
await mkdir('subs', { recursive: true })
const graded = []
for (const row of rows) {
  const file = `subs/${row.key.replace(/\//g, '_')}.js`
  await writeFile(file, row.summary)
  let result
  try { result = JSON.parse(execFileSync('node', ['grade-one.mjs', row.fixture, file], { timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop()) }
  catch (error) { result = { loads: false, base: false, failed: ['crash-or-timeout'] } }
  graded.push({ key: row.key, fixture: row.fixture, provider: row.provider, model: row.model, effort: row.effort, ms: row.ms, out: row.usage?.output ?? null, file, ...result })
}
await writeFile('graded.json', JSON.stringify(graded, null, 1))
const by = {}
for (const g of graded) { const k = `${g.provider}/${g.model}@${g.effort}`; const s = by[k] ??= { n: 0, pass: 0, fails: [], ms: 0 }; s.n++; s.ms += g.ms; if (g.loads && !g.failed.length) s.pass++; else s.fails.push(`${g.fixture}:${g.loads ? g.failed.join('+') : 'noload'}`) }
for (const k in by) console.log(k, `${by[k].pass}/${by[k].n}`, Math.round(by[k].ms / by[k].n / 1000) + 's', by[k].fails.join(' '))
