import assert from 'node:assert/strict'
import { test } from 'node:test'
import { networkAddresses, networkCommand, networkStatus, serveHttps, startJoin } from '../src/hyper-network.mjs'

// Fixtures follow the output of Tailscale client v1.106.7 as read in its source; no real client runs.
const ok = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr })
const bad = (stderr, code = 1, stdout = '') => ({ code, stdout, stderr })
const state = (BackendState, more = {}) => ok(JSON.stringify({ BackendState, AuthURL: '', ...more }))
const joined = state('Running', { Self: { DNSName: 'box.tail-example.ts.net.' } })
const link = 'https://login.tailscale.com/a/0123456789abcdef'
const absent = { code: 1, missing: true, stdout: '', stderr: '' }
const up = 'sudo -n tailscale up --timeout=10s'
const status = 'tailscale status --json'

// Answers in order and records each command line.
function runner(...answers) {
  const commands = []
  const call = async (command, args) => {
    commands.push([command, ...args].join(' '))
    const answer = answers.length > 1 ? answers.shift() : answers[0]
    if (answer instanceof Error) throw answer
    return answer
  }
  return { call, commands }
}

test('network status names the absent, waiting and joined states', async () => {
  assert.deepEqual(await networkStatus(runner(absent)), { state: 'absent' })
  assert.deepEqual(await networkStatus(runner(Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' }))), { state: 'absent' })
  assert.deepEqual(await networkStatus(runner(state('NeedsLogin', { AuthURL: link }))), { state: 'needs-approval', link })
  assert.deepEqual(await networkStatus(runner(state('Starting', { AuthURL: link }))), { state: 'needs-approval', link })
  assert.deepEqual(await networkStatus(runner(state('NeedsLogin'))), { state: 'needs-approval' })
  assert.equal((await networkStatus(runner(state('NeedsMachineAuth')))).link, 'https://login.tailscale.com/admin/machines')
  assert.equal((await networkStatus(runner(state('Stopped')))).state, 'stopped')
  const client = runner(joined)
  assert.deepEqual(await networkStatus(client), { state: 'joined', name: 'box.tail-example.ts.net' })
  assert.deepEqual(client.commands, [status])
})

test('networkAddresses returns the addresses the client reports, and none when it cannot', async () => {
  const client = runner(ok('100.101.102.103\nfd7a:115c:a1e0::1\n'))
  assert.deepEqual(await networkAddresses(client), ['100.101.102.103', 'fd7a:115c:a1e0::1'])
  assert.deepEqual(client.commands, ['tailscale ip'])
  assert.deepEqual(await networkAddresses(runner(ok('# a notice\n100.101.102.103\n'))), ['100.101.102.103'])
  for (const answer of [absent, new Error('spawn EACCES'), bad('no current Tailscale IPs; state: NeedsLogin', 1, '100.101.102.103\n'), ok()])
    assert.deepEqual(await networkAddresses(runner(answer)), [])
})

test('startJoin runs the join once without a key and returns the link', async () => {
  const printed = bad(`\nTo authenticate, visit:\n\n\t${link}\n\ntimeout waiting for Tailscale service to enter a Running state`)
  const client = runner(state('NeedsLogin'), printed, state('NeedsLogin', { AuthURL: link }))
  assert.deepEqual(await startJoin({ ...client, uid: 1000 }), { state: 'needs-approval', link })
  assert.deepEqual(await startJoin({ ...client, uid: 1000 }), { state: 'needs-approval', link })
  assert.deepEqual(client.commands, [status, up, status, status])
  assert.ok(client.commands.every(line => !/key|secret|token/i.test(line)))

  const fromOutput = runner(state('NeedsLogin'), printed, state('NeedsLogin'))
  assert.deepEqual(await startJoin({ ...fromOutput, uid: 0 }), { state: 'needs-approval', link })
  assert.deepEqual(await startJoin({ ...fromOutput, uid: 0 }), { state: 'needs-approval', link })
  assert.deepEqual(fromOutput.commands, [status, 'tailscale up --timeout=10s', status, status])

  const starting = runner(state('NeedsLogin'), printed, state('Starting'))
  for (let time = 0; time < 2; time++) assert.deepEqual(await startJoin({ ...starting, uid: 0 }), { state: 'needs-approval', link })
  assert.equal(starting.commands.filter(line => line.includes(' up ')).length, 1)

  const fromStatus = runner(state('NeedsLogin'), ok(), state('NeedsLogin', { AuthURL: link }), state('Starting'))
  for (let time = 0; time < 2; time++) assert.deepEqual(await startJoin({ ...fromStatus, uid: 0 }), { state: 'needs-approval', link })
  assert.equal(fromStatus.commands.filter(line => line.includes(' up ')).length, 1)

  // No link anywhere: the join is still under way, so only the status is read.
  for (const answer of [ok(), bad('timeout waiting for Tailscale service to enter a Running state')]) {
    const silent = runner(state('NeedsLogin'), answer, state('Starting'))
    for (let time = 0; time < 2; time++) assert.equal((await startJoin({ ...silent, uid: 0 })).backend, 'Starting')
    assert.deepEqual(silent.commands, [status, 'tailscale up --timeout=10s', status, status])
  }
  const together = runner(state('NeedsLogin'), printed, state('NeedsLogin'))
  assert.deepEqual(await Promise.all([startJoin({ ...together, uid: 0 }), startJoin({ ...together, uid: 0 })]), Array(2).fill({ state: 'needs-approval', link }))
  assert.equal(together.commands.filter(line => line.includes(' up ')).length, 1)
  const refused = runner(state('NeedsLogin'), bad('sudo: a password is required'), state('NeedsLogin'), state('NeedsLogin'), printed, state('NeedsLogin'))
  assert.equal((await startJoin({ ...refused, uid: 1000 })).state, 'failed')
  assert.equal((await startJoin({ ...refused, uid: 1000 })).link, link)

  const stopped = runner(state('Stopped'), ok(), joined)
  assert.equal((await startJoin({ ...stopped, uid: 1000 })).state, 'joined')
  assert.deepEqual(stopped.commands, [status, up, status])

  for (const answer of [joined, absent]) {
    const done = runner(answer)
    await startJoin({ ...done, uid: 1000 })
    assert.deepEqual(done.commands, [status])
  }
})

test('serveHttps puts HTTPS in front of a loopback port, again and again', async () => {
  const client = runner(ok('Available within your tailnet:\n\nhttps://box.tail-example.ts.net/\n|-- proxy http://127.0.0.1:4310\n'))
  assert.deepEqual(await serveHttps({ ...client, port: 4310, uid: 1000 }), { state: 'serving' })
  assert.deepEqual(await serveHttps({ ...client, port: 4310, uid: 1000 }), { state: 'serving' })
  await serveHttps({ ...client, port: 4311, httpsPort: 8443, uid: 0 })
  assert.deepEqual(client.commands, [
    'sudo -n timeout 20 tailscale serve --bg --https=443 http://127.0.0.1:4310',
    'sudo -n timeout 20 tailscale serve --bg --https=443 http://127.0.0.1:4310',
    'timeout 20 tailscale serve --bg --https=8443 http://127.0.0.1:4311',
  ])
})

test('serveHttps refuses anything but a loopback port number and the builder refuses public exposure', async () => {
  const client = runner(ok())
  for (const port of [undefined, 0, 65536, 1.5, '4310', '10.0.0.5:80', 'http://example.com']) assert.equal((await serveHttps({ ...client, port })).state, 'refused')
  assert.equal((await serveHttps({ ...client, port: 4310, httpsPort: '443 --set-path=/' })).state, 'refused')
  assert.deepEqual(client.commands, [])
  assert.throws(() => networkCommand(['funnel', '--bg', '4310']), /public internet/)
})

test('serveHttps hands the HTTPS switch to the owner with the client message and link', async () => {
  const enable = 'https://login.tailscale.com/f/serve?node=n123'
  const text = `\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         ${enable}\n\n`
  for (const answer of [ok(text), bad('', 124, text)]) {
    const result = await serveHttps({ ...runner(answer), port: 4310, uid: 1000 })
    assert.equal(result.state, 'owner-only')
    assert.equal(result.link, enable)
    assert.match(result.message, /not enabled on your tailnet/)
  }
})

test('client failures come back as results carrying the client message', async () => {
  const down = 'failed to connect to local tailscaled; it does not appear to be running'
  assert.deepEqual(await networkStatus(runner(bad(down))), { state: 'failed', message: down })
  assert.deepEqual(await networkStatus(runner(new Error('spawn EACCES'))), { state: 'failed', message: 'spawn EACCES' })
  assert.deepEqual(await networkStatus(runner(ok('not json'))), { state: 'failed', message: 'not json' })
  assert.deepEqual(await startJoin({ ...runner(bad(down)), uid: 1000 }), { state: 'failed', message: down })
  const sudo = 'sudo: a password is required'
  assert.deepEqual(await startJoin({ ...runner(state('NeedsLogin'), bad(sudo), state('NeedsLogin')), uid: 1000 }), { state: 'failed', message: sudo })
  assert.deepEqual(await serveHttps({ ...runner(bad(sudo)), port: 4310, uid: 1000 }), { state: 'failed', message: sudo })
  assert.deepEqual(await serveHttps({ ...runner(new Error('spawn sudo failed')), port: 4310, uid: 1000 }), { state: 'failed', message: 'spawn sudo failed' })
})
