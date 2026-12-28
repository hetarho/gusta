import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { CONTRACT, PROJECT_ENV, PROJECT_TOKEN_HEADER } from '../src/hyper-contract.mjs'
import { callProject } from '../src/hyper-project-channel.mjs'
import { REQUEST, requestCLI } from '../src/hyper-request-cli.mjs'

const ARGS = ['--kind', 'containers', '--reason', 'Tests need $(a) `b` Postgres.']
const route = CONTRACT.projectRoutes.rights

// `answers` are the states the server reports: the first to the POST, then one per poll. The last one stays.
function run(answers, args = ARGS, env = {}) {
  const calls = [], out = [], codes = []
  let time = 0
  const deps = {
    env: { [PROJECT_ENV.token]: 'secret-token', ...env },
    clock: () => time,
    sleep: async ms => { time += ms },
    write: text => out.push(text),
    exit: code => codes.push(code),
    callProject: async (path, body) => {
      calls.push([path, body])
      const answer = answers[Math.min(calls.length - 1, answers.length - 1)]
      if (answer instanceof Error) throw answer
      return { id: 'r1', kind: 'containers', words: null, result: null, ...answer }
    },
  }
  return { done: requestCLI('request', args, deps), calls, codes, text: () => out.join(''), time: () => time }
}

test('the request is filed, polled until it ends and printed with its exit code', async () => {
  const cases = [
    [{ state: 'done', result: 'Installed.' }, 0, 'Rights request r1 (containers): done — Installed.\n'],
    [{ state: 'failed', result: 'No space.' }, 1, 'Rights request r1 (containers): failed — No space.\n'],
    [{ state: 'interrupted', result: 'Not known.' }, 1, 'Rights request r1 (containers): interrupted — Not known.\n'],
    [{ state: 'refused', words: 'Use SQLite.' }, 1, 'Rights request r1 (containers): refused — Use SQLite.\n'],
    [{ state: 'refused' }, 1, 'Rights request r1 (containers): refused\n'],
  ]
  for (const [end, code, line] of cases) {
    const command = run([{ state: 'waiting' }, { state: 'allowed' }, end])
    await command.done
    assert.deepEqual(command.calls, [[route, { kind: 'containers', reason: ARGS[3] }], [`${route}?id=r1`, undefined], [`${route}?id=r1`, undefined], [route, { received: 'r1' }]])
    assert.deepEqual([command.codes, command.text(), command.time()], [[code], line, 2 * REQUEST.pollMs])
  }
})

test('the request names the conversation of its session, and nothing that is not an id', async () => {
  const conversation = '11111111-1111-4111-8111-111111111111'
  const named = run([{ state: 'done' }], ARGS, { [PROJECT_ENV.conversation]: conversation })
  await named.done
  assert.deepEqual(named.calls[0], [route, { kind: 'containers', reason: ARGS[3], conversation }])
  const wrong = run([{ state: 'done' }], ARGS, { [PROJECT_ENV.conversation]: '../other' })
  await wrong.done
  assert.deepEqual(wrong.calls[0], [route, { kind: 'containers', reason: ARGS[3] }])
})

test('with no final answer in time the command exits 75 and points to the room', async () => {
  for (const state of ['waiting', 'allowed']) {
    const command = run([{ state }])
    await command.done
    assert.deepEqual([command.codes, command.time()], [[75], REQUEST.waitMs])
    assert.equal(command.calls.length, 1 + REQUEST.waitMs / REQUEST.pollMs)
    assert.match(command.text(), /r1.*in the room/)
  }
})

test('a poll that fails on the way is tried again, and a refusal ends the command', async () => {
  const lost = run([{ state: 'waiting' }, new Error('ECONNREFUSED'), { state: 'done' }])
  await lost.done
  assert.deepEqual(lost.codes, [0])
  const refused = run([{ state: 'waiting' }, Object.assign(new Error('gone'), { statusCode: 401 })])
  await assert.rejects(refused.done, /gone/)
})

test('the command confirms the end after it printed it, and tries again when that is lost', async () => {
  const lost = new Error('ECONNRESET')
  const confirms = command => command.calls.filter(([, body]) => body?.received).length
  const once = run([{ state: 'waiting' }, { state: 'done' }, lost, { state: 'done' }])
  await once.done
  assert.deepEqual([once.codes, confirms(once)], [[0], 2])
  const never = run([{ state: 'waiting' }, { state: 'failed' }, lost])
  await never.done
  assert.deepEqual([never.codes, confirms(never), never.text()], [[1], REQUEST.confirmTries, 'Rights request r1 (containers): failed\n'])
  const gone = run([{ state: 'waiting' }, { state: 'done' }, Object.assign(new Error('gone'), { statusCode: 404 })])
  await gone.done
  assert.deepEqual([gone.codes, confirms(gone)], [[0], 1])
})

test('an unknown kind or a missing argument sends nothing', async () => {
  for (const args of [['--kind', 'root', '--reason', 'x'], ['--kind', 'other'], ['--reason', 'x'], ['--kind', 'other', '--reason', 'x', 'y'], []]) {
    const command = run([{ state: 'done' }], args)
    await assert.rejects(command.done, /gusta web request --kind </)
    assert.deepEqual(command.calls, [])
  }
})

test('outside a project session the command refuses and says where it runs', async () => {
  const request = () => assert.fail('nothing is sent without a token')
  assert.equal(await callProject(route, { kind: 'other' }, { env: {}, request }), null)
  await assert.rejects(requestCLI('request', ARGS, { env: {}, callProject: (path, body, options) => callProject(path, body, { ...options, request }) }), /gusta web request(?: works only in a project session|는 .*프로젝트 세션)/)
})

test('the channel sends the token to a recorded IP literal and to nothing else', async t => {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk }).on('end', () => {
      seen.push([req.method, req.url, req.headers[PROJECT_TOKEN_HEADER], body])
      if (req.url.endsWith('nope')) return res.writeHead(404).end('{"error":"There is no such rights request."}')
      if (req.url.endsWith('moved')) return res.writeHead(302, { location: 'http://192.0.2.1/' }).end()
      res.end('{"state":"waiting"}')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const env = { [PROJECT_ENV.token]: 'secret-token', [PROJECT_ENV.control]: `http://127.0.0.1:${server.address().port}` }
  assert.deepEqual(await callProject(route, { kind: 'other' }, { env }), { state: 'waiting' })
  await callProject(`${route}?id=x`, undefined, { env })
  assert.deepEqual(seen, [['POST', route, 'secret-token', '{"kind":"other"}'], ['GET', `${route}?id=x`, 'secret-token', '']])
  await assert.rejects(callProject(`${route}?id=nope`, undefined, { env }), { statusCode: 404, message: 'There is no such rights request.' })
  await assert.rejects(callProject(`${route}?id=moved`, undefined, { env }), { statusCode: 302 })
  const request = () => assert.fail('must not connect')
  for (const control of [undefined, 'http://localhost:1', 'http://box.example', 'https://127.0.0.1:1', 'http://0.0.0.0:1', 'http://[::]:1', '127.0.0.1:1']) {
    await assert.rejects(callProject(route, undefined, { env: { ...env, [PROJECT_ENV.control]: control }, request }), /control address/, String(control))
  }
})
