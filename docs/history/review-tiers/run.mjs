// Runs review or code sessions through `gusta work scout`, one CLI call per session.
// usage: node run.mjs <plan.json> <out.jsonl> [--parallel 4] [--claude-stop 85]
import { spawn } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
const [planFile, outFile, ...rest] = process.argv.slice(2)
const option = (name, fallback) => { const i = rest.indexOf(`--${name}`); return i === -1 ? fallback : Number(rest[i + 1]) }
const parallel = option('parallel', 4), claudeStop = option('claude-stop', 85)
const CLI = process.env.GUSTA_CLI ?? new URL('../../../bin/gusta.mjs', import.meta.url).pathname
const WORKSPACE = process.env.GUSTA_WORKSPACE ?? process.cwd()
const plan = JSON.parse(await readFile(planFile, 'utf8'))
const done = new Set((await readFile(outFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.ok).map((row) => row.key))
const queue = plan.filter((job) => !done.has(job.key))
const call = (args, timeout) => new Promise((resolve) => {
  const child = spawn('node', [CLI, ...args], { cwd: WORKSPACE, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', (d) => out += d); child.stderr.on('data', (d) => err += d)
  const timer = setTimeout(() => child.kill('SIGTERM'), timeout)
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }) })
})
let claudeStopped = false, checked = 0
async function claudeUsage() {
  const { out } = await call(['agents', '--json'], 120000)
  try { return JSON.parse(out).tools.find((tool) => tool.tool === 'claude')?.usage?.percent ?? null } catch { return null }
}
let failures = 0
async function worker() {
  while (queue.length) {
    const job = queue.shift()
    if (job.provider === 'claude') {
      if (!claudeStopped && checked++ % 12 === 0) { const used = await claudeUsage(); if (used !== null && used >= claudeStop) { claudeStopped = true; console.log(`claude usage ${used}% — stopping claude sessions`) } }
      if (claudeStopped) { await appendFile(outFile, JSON.stringify({ key: job.key, ...job, ok: false, error: 'claude-usage-stop' }) + '\n'); continue }
    }
    const args = ['work', 'scout', '--prompt-file', job.prompt, '--provider', job.provider, '--model', job.model, ...(job.effort === 'high' ? ['--difficulty', 'hard'] : []), '--timeout-ms', '600000']
    const began = Date.now()
    const { code, out, err } = await call(args, 660000)
    let answer = null
    try { answer = JSON.parse(out) } catch {}
    const ok = code === 0 && answer?.ok === true && answer.effort === job.effort && answer.model === job.model
    if (!ok) failures++
    await appendFile(outFile, JSON.stringify({ key: job.key, ...job, ok, wallMs: Date.now() - began, ...(ok ? { ms: answer.ms, summary: answer.summary, proposals: answer.proposals.map(({ title, where, problem, evidence }) => ({ title, where, problem, evidence })), usage: answer.usage ?? null, earlier: answer.earlier ?? null }
      : { error: (answer?.error ?? err ?? out).slice(-600), ran: answer ? { model: answer.model, effort: answer.effort } : null }) }) + '\n')
    console.log(`${ok ? 'ok ' : 'FAIL'} ${job.key} ${Math.round((Date.now() - began) / 1000)}s left=${queue.length}`)
    if (failures >= 25) { console.log('too many failures — stopping'); queue.length = 0 }
  }
}
await Promise.all(Array.from({ length: parallel }, worker))
console.log('finished')
