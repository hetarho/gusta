import test from 'node:test'
import assert from 'node:assert/strict'
import { runProbe, PROBE_KILL_GRACE_MS } from '../src/probe-run.mjs'

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

test('a probe that ignores its time limit is killed and leaves no process', async (t) => {
  // Says it is ready only after it ignores SIGTERM, then never ends by itself.
  const stubborn = `process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)`
  const started = Date.now()
  const call = runProbe(process.execPath, ['-e', stubborn], { timeoutMs: 1500 })
  const { pid } = call.child
  t.after(() => { try { process.kill(pid, 'SIGKILL') } catch {} })
  const error = await call.then(() => assert.fail('a hung probe must not resolve'), (failure) => failure)
  assert.equal(alive(pid), false)
  assert.equal(error.killed, true)
  assert.equal(error.signal, 'SIGKILL')
  assert.equal(error.stdout, 'ready')
  assert.ok(Date.now() - started >= 1500 + PROBE_KILL_GRACE_MS - 50)
})

test('a probe reads like execFile to its callers', async () => {
  assert.equal(PROBE_KILL_GRACE_MS, 2000)
  const ok = await runProbe(process.execPath, ['-e', `process.stdout.write('1.2.3'); process.stderr.write('note')`], { timeoutMs: 5000 })
  assert.deepEqual(ok, { stdout: '1.2.3', stderr: 'note' })
  const failed = await runProbe(process.execPath, ['-e', `process.stdout.write('out'); process.exit(3)`], { timeoutMs: 5000 }).catch((error) => error)
  assert.deepEqual([failed.code, failed.killed, failed.stdout], [3, false, 'out'])
  const missing = await runProbe('gusta-no-such-tool', ['--version'], { timeoutMs: 5000 }).catch((error) => error)
  assert.deepEqual([missing.code, missing.killed], ['ENOENT', false])
  // A probe that ends at the first signal is not waited for.
  const started = Date.now()
  const polite = await runProbe(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 300 }).catch((error) => error)
  assert.deepEqual([polite.killed, polite.signal], [true, 'SIGTERM'])
  assert.ok(Date.now() - started < PROBE_KILL_GRACE_MS)
  const loud = await runProbe(process.execPath, ['-e', `process.stdout.write('x'.repeat(4096)); setInterval(() => {}, 1000)`], { timeoutMs: 5000, maxBuffer: 1024 }).catch((error) => error)
  assert.deepEqual([loud.code, loud.killed], ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', true])
})
