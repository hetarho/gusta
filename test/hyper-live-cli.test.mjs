import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, notHosting, PROJECT_ENV } from '../src/hyper-contract.mjs'
import { liveCLI } from '../src/hyper-live-cli.mjs'
import { callProject } from '../src/hyper-project-channel.mjs'

// The command speaks the user's language: these tests read it in English, whoever runs them.
const config = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-cli-'))
process.env.XDG_CONFIG_HOME = config
test.after(() => rmSync(config, { recursive: true, force: true }))

const route = CONTRACT.projectRoutes.live
const { reason: _none, ...EMPTY } = notHosting('')
const PUBLISHED = {
  ...EMPTY, hosting: true, state: 'running', running: true, commands: true, ahead: 3,
  addresses: ['https://live--app.example.com'],
  commit: { id: 'a'.repeat(40), subject: 'Add the cart', at: '2026-12-24T09:00:00Z', publishedAt: '2026-12-25T10:00:00Z', version: 'v1' },
  hosts: ['shop.example.com', 'www.example.com'], valueNames: ['API_KEY', 'DB_URL'],
}

async function run(answer, args = ['status']) {
  const calls = [], out = []
  await liveCLI('live', args, {
    env: { [PROJECT_ENV.token]: 'secret-token' },
    write: text => out.push(text),
    callProject: async (path, body) => { calls.push([path, body]); return answer },
  })
  return { calls, text: out.join('') }
}

test('status prints the product state as the service returns it', async () => {
  const { calls, text } = await run(PUBLISHED)
  // One read: nothing is sent that could change the product.
  assert.deepEqual(calls, [[route, undefined]])
  assert.equal(text, [
    'State: running',
    'Address: https://live--app.example.com',
    `Published commit: ${'a'.repeat(12)} Add the cart`,
    'Commits ahead: 3',
    'Host names: shop.example.com, www.example.com',
    'Value names: API_KEY, DB_URL',
    '',
  ].join('\n'))
})

test('status says what is missing, unknown or failed', async () => {
  const empty = { ...EMPTY, hosting: true, hosts: [], valueNames: [] }
  assert.equal((await run(empty)).text,
    'State: not set up\nAddress: -\nPublished commit: -\nCommits ahead: -\nHost names: -\nValue names: -\n')
  const failed = { ...PUBLISHED, state: 'failed', ahead: null, lastBuild: { version: 'v2', commit: 'b'.repeat(40), ok: false, reason: 'The build ended.\n  exit code 1', at: '' } }
  const { text } = await run(failed)
  assert.match(text, /^State: failed — The build ended\. exit code 1\n/)
  assert.match(text, /\nCommits ahead: unknown\n/)
  const unhosted = await run({ ...empty, ...notHosting('This server has no user for it.') })
  assert.match(unhosted.text, /^State: not set up — This server has no user for it\.\n/)
})

test('status names the request made last', async () => {
  const { text } = await run({ ...PUBLISHED, request: { id: 'r1', commit: 'b'.repeat(40), state: 'not-now', reason: null } })
  assert.match(text, /\nLast request: Publish request r1 \(b{12}\): not now\n$/)
})

// Runs `publish` against answers given in turn, the last one again and again. Each wait moves the clock.
async function ask(answers, args = [], env = {}) {
  const calls = [], out = [], codes = []
  let time = 0
  await liveCLI('live', ['publish', ...args], {
    env: { [PROJECT_ENV.token]: 'secret-token', ...env }, clock: () => time, sleep: async ms => { time += ms },
    write: text => out.push(text), exit: code => codes.push(code),
    callProject: async (path, body) => {
      calls.push([path, body])
      const answer = answers.length > 1 ? answers.shift() : answers[0]
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  return { calls, text: out.join(''), codes }
}
const request = { id: 'r1', commit: 'c'.repeat(40), subject: 'Add the cart', state: 'waiting', reason: null }

test('publish asks for its own conversation and ends the turn with code 75 while the owner has not pressed', async () => {
  const conversation = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const { calls, text, codes } = await ask([request], ['--build', 'npm run build', '--serve', 'npm start'], { [PROJECT_ENV.conversation]: conversation })
  assert.deepEqual(calls[0], [route, { build: 'npm run build', serve: 'npm start', conversation }])
  // The rest only reads that request.
  assert.ok(calls.length > 1)
  for (const call of calls.slice(1)) assert.deepEqual(call, [`${route}?request=r1`, undefined])
  assert.deepEqual(codes, [75])
  assert.match(text, /^Publish request r1 waits for the owner's press .* Nothing is published yet\..* End your turn now/)
  assert.match((await ask([{ ...request, state: 'publishing' }])).text, /^Publish request r1 is being published\./)
})

test('publish prints an end that comes while it waits, and goes on over a server that restarts', async () => {
  const lost = new Error('connect ECONNREFUSED')
  const done = await ask([request, lost, { ...request, state: 'publishing' }, { ...request, state: 'published' }])
  assert.deepEqual(done.calls[0], [route, {}])
  assert.deepEqual([done.text, done.codes], [`Publish request r1 (${'c'.repeat(12)}): published\n`, [0]])
  const failed = await ask([request, { ...request, state: 'failed', reason: 'The build ended.\n  exit code 1' }])
  assert.deepEqual([failed.text, failed.codes], [`Publish request r1 (${'c'.repeat(12)}): failed — The build ended. exit code 1\n`, [1]])
  assert.deepEqual((await ask([{ ...request, state: 'not-now' }])).codes, [1])
  await assert.rejects(ask([Object.assign(new Error('Give both commands.'), { statusCode: 409 })]), /Give both/)
  await assert.rejects(ask([request, Object.assign(new Error('There is no such publish request.'), { statusCode: 404 })]), /no such/)
})

test('--json prints the state as JSON', async () => {
  const { text } = await run(PUBLISHED, ['status', '--json'])
  assert.deepEqual(JSON.parse(text), PUBLISHED)
})

test('a project named in the arguments is refused, and so is any other step', async () => {
  for (const args of [[], ['status', 'other'], ['status', '--project', 'other'], ['stop'], ['other'],
    ['status', '--build', 'b', '--serve', 's'], ['publish', 'other'], ['publish', '--project', 'other'], ['publish', '--build', 'b'], ['publish', '--serve', 's'], ['publish', '--json']]) {
    const request = () => assert.fail('nothing is sent')
    await assert.rejects(liveCLI('live', args, { callProject: request }), /gusta hyper live status/)
  }
})

test('outside a project session the command refuses and says where it runs', async () => {
  const request = () => assert.fail('nothing is sent without a token')
  const call = (path, body, options) => callProject(path, body, { ...options, request })
  for (const step of ['status', 'publish']) await assert.rejects(liveCLI('live', [step], { env: {}, callProject: call }), /only in a project session/)
})
