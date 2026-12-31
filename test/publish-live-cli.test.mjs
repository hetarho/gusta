import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, notHosting, PROJECT_ENV } from '../src/web-contract.mjs'
import { liveCLI } from '../src/publish-live-cli.mjs'
import { callProject } from '../src/web-project-channel.mjs'

// The command speaks the user's language: these tests read it in English, whoever runs them.
const config = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-cli-'))
process.env.XDG_CONFIG_HOME = config
test.after(() => rmSync(config, { recursive: true, force: true }))

const route = CONTRACT.projectRoutes.live
const { reason: _none, ...EMPTY } = notHosting('')
// What the server answers about the values when none is open: an answer without `open` is of a secret one.
const VALUES = [
  { name: 'API_KEY', saved: false, asked: true, needed: true, about: 'The key of the payment API', form: 'sk_…', without: 'No payment' },
  { name: 'DB_URL', saved: true, asked: true, needed: true, about: 'The database', form: '', without: '' },
  { name: 'SENTRY_DSN', saved: false, asked: true, needed: false, about: 'Error reports', form: '', without: 'No reports' },
  { name: 'OLD_KEY', saved: true, asked: false },
]
const VALUE_LINES = [
  'Environment values:',
  '  API_KEY: needed, empty',
  '  DB_URL: needed, saved',
  '  SENTRY_DSN: optional, empty',
  '  OLD_KEY: no longer asked for, saved',
  'Needed values that are empty: 1',
]
const PUBLISHED = {
  ...EMPTY, hosting: true, state: 'running', running: true, commands: true, ahead: 3,
  addresses: ['https://live--app.example.com'],
  commit: { id: 'a'.repeat(40), subject: 'Add the cart', at: '2026-12-24T09:00:00Z', publishedAt: '2026-12-25T10:00:00Z', version: 'v1' },
  hosts: ['shop.example.com', 'www.example.com'], valueNames: ['DB_URL', 'OLD_KEY'], values: VALUES,
}

async function run(answer, args = ['status']) {
  const calls = [], out = [], codes = []
  await liveCLI('live', args, {
    env: { [PROJECT_ENV.token]: 'secret-token' },
    write: text => out.push(text), exit: code => codes.push(code),
    callProject: async (path, body, { method } = {}) => {
      calls.push(method ? [path, body, method] : [path, body])
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  return { calls, text: out.join(''), codes }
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
    ...VALUE_LINES,
    '',
  ].join('\n'))
})

test('status says what is missing, unknown or failed', async () => {
  const empty = { ...EMPTY, hosting: true, hosts: [], valueNames: [], values: [] }
  assert.equal((await run(empty)).text,
    'State: not set up\nAddress: -\nPublished commit: -\nCommits ahead: -\nHost names: -\nEnvironment values: -\n')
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

const LIST = [{ name: 'API_KEY', about: 'The key of the payment API', form: 'sk_…', without: 'No payment' }, { name: 'SENTRY_DSN', needed: false, about: 'Error reports' }]
// What the server takes: it refuses an entry whose needed is not true or false.
const SENT = [{ needed: true, ...LIST[0] }, LIST[1]]

test('values --set sends needed: true for an entry without it, keeps a stated false and prints each name with its state and the count of needed ones empty', async () => {
  const { calls, text, codes } = await run({ values: VALUES, neededEmpty: 1 }, ['values', '--set', JSON.stringify(LIST)])
  assert.deepEqual(calls, [[CONTRACT.projectRoutes.liveValues, { values: SENT }, 'PUT']])
  assert.deepEqual(calls[0][1].values.map(({ needed }) => needed), [true, false])
  assert.equal(text, [...VALUE_LINES, ''].join('\n'))
  assert.deepEqual(codes, [])
  // No text about a value is printed back, and nothing that could be a value.
  assert.doesNotMatch(text, /payment|sk_/)
  const emptied = await run({ values: [], neededEmpty: 0 }, ['values', '--set', '[]'])
  assert.deepEqual(emptied.calls, [[CONTRACT.projectRoutes.liveValues, { values: [] }, 'PUT']])
  assert.equal(emptied.text, 'Environment values: -\n')
})

test('values --set prints the server\'s reason for a refused list and exits 1', async () => {
  const refused = Object.assign(new Error('A list names at most 50 values.'), { statusCode: 400 })
  const { text, codes } = await run(refused, ['values', '--set', '[{"name":"A"}]'])
  assert.deepEqual([text, codes], ['A list names at most 50 values.\n', [1]])
  await assert.rejects(run(new Error('connect ECONNREFUSED'), ['values', '--set', '[]']), /ECONNREFUSED/)
})

// An open value, as it is answered, beside secret ones: one answered without `open` and one with `open: false`.
const MIXED = [
  { name: 'LOG_LEVEL', saved: true, asked: true, needed: true, open: true, value: 'info', change: { at: 1, previous: 'debug' } },
  { name: 'BANNER', saved: true, asked: true, needed: false, open: true, value: 'a\n"b"\u001b\u007f\u009b\u2028' + 'x'.repeat(500) },
  { name: 'EMPTY_TEXT', saved: true, asked: false, open: true, value: '' },
  { name: 'REGION', saved: false, asked: true, needed: true, open: true },
  { name: 'API_KEY', saved: true, asked: true, needed: true, open: false, value: 'hidden' },
  { name: 'DB_URL', saved: true, asked: true, needed: true, value: 'hidden' },
]
const MIXED_LINES = [
  'Environment values:',
  '  LOG_LEVEL: needed, open, saved: "info"',
  '  BANNER: optional, open, saved: "a\\n\\"b\\"\\u001b\\u007f\\u009b\\u2028' + 'x'.repeat(500) + '"',
  '  EMPTY_TEXT: no longer asked for, open, saved: ""',
  '  REGION: needed, open, empty',
  '  API_KEY: needed, saved',
  '  DB_URL: needed, saved',
  'Needed values that are empty: 1',
]

test('status and values print an open value beside its name and no secret or earlier one', async () => {
  const status = await run({ ...PUBLISHED, values: MIXED })
  assert.ok(status.text.includes(`\n${MIXED_LINES.join('\n')}\n`), status.text)
  assert.doesNotMatch(status.text, /hidden|debug/)
  const named = await run({ values: MIXED, neededEmpty: 1 }, ['values', '--set', '[]'])
  assert.equal(named.text, [...MIXED_LINES, ''].join('\n'))
  assert.deepEqual(JSON.parse((await run({ ...PUBLISHED, values: MIXED }, ['status', '--json'])).text).values, MIXED)
})

test('values --name --value sets an open value and prints the list, an empty text included', async () => {
  for (const value of ['info', '']) {
    const { calls, text, codes } = await run({ values: MIXED, neededEmpty: 1 }, ['values', '--name', 'LOG_LEVEL', '--value', value])
    assert.deepEqual(calls, [[CONTRACT.projectRoutes.liveValues, { name: 'LOG_LEVEL', value }, 'POST']])
    assert.equal(text, [...MIXED_LINES, ''].join('\n'))
    assert.deepEqual(codes, [])
  }
  const refused = Object.assign(new Error('The value API_KEY cannot be open.'), { statusCode: 400 })
  const { text, codes } = await run(refused, ['values', '--name', 'API_KEY', '--value', 'x'])
  assert.deepEqual([text, codes], ['The value API_KEY cannot be open.\n', [1]])
})

test('half of a change, or one beside a list or another step, prints the usage and sends nothing', async () => {
  const change = ['--name', 'A', '--value', 'x']
  for (const args of [['values', '--name', 'A'], ['values', '--value', 'x'], ['values', '--set', '[]', '--name', 'A'], ['values', '--set', '[]', '--value', 'x'],
    ['values', '--set', '[]', ...change], ['values', ...change, '--json'], ['status', ...change], ['status', '--name', 'A'], ['publish', ...change], ['publish', '--value', 'x']]) {
    const request = () => assert.fail('nothing is sent')
    await assert.rejects(liveCLI('live', args, { callProject: request }), /gusta web live status/)
  }
})

test('publish --values sends the list with the request, alone or with the commands', async () => {
  const alone = await ask([{ ...request, state: 'published' }], ['--values', JSON.stringify(LIST)])
  assert.deepEqual(alone.calls, [[route, { values: SENT }]])
  const both = await ask([{ ...request, state: 'published' }], ['--build', 'npm run build', '--serve', 'npm start', '--values', '[]'])
  assert.deepEqual(both.calls, [[route, { build: 'npm run build', serve: 'npm start', values: [] }]])
})

test('JSON that is no list of objects is refused before any request, with the fields named', async () => {
  const request = () => assert.fail('nothing is sent')
  for (const text of ['', 'API_KEY', '{"name":"API_KEY"}', '["API_KEY"]', '[null]', '[[]]', '[{"name":"A"}, 1]']) {
    for (const args of [['values', '--set', text], ['publish', '--values', text]]) {
      await assert.rejects(liveCLI('live', args, { env: { [PROJECT_ENV.token]: 'secret-token' }, callProject: request }),
        /JSON list of objects with the fields name, needed, open, about, form, without/)
    }
  }
})

test('--json prints the state as JSON', async () => {
  const { text } = await run(PUBLISHED, ['status', '--json'])
  assert.deepEqual(JSON.parse(text), PUBLISHED)
})

test('a project named in the arguments is refused, and so is any other step', async () => {
  for (const args of [[], ['status', 'other'], ['status', '--project', 'other'], ['stop'], ['other'],
    ['status', '--build', 'b', '--serve', 's'], ['publish', 'other'], ['publish', '--project', 'other'], ['publish', '--build', 'b'], ['publish', '--serve', 's'], ['publish', '--json'],
    // A list is named with `values --set` or `publish --values` only.
    ['values'], ['values', '--values', '[]'], ['values', '--set', '[]', '--json'], ['values', '--set', '[]', '--build', 'b', '--serve', 's'], ['values', '--set', '[]', 'API_KEY'],
    ['status', '--set', '[]'], ['status', '--values', '[]'], ['publish', '--set', '[]']]) {
    const request = () => assert.fail('nothing is sent')
    await assert.rejects(liveCLI('live', args, { callProject: request }), /gusta web live status/)
  }
})

test('outside a project session the command refuses and says where it runs', async () => {
  const request = () => assert.fail('nothing is sent without a token')
  const call = (path, body, options) => callProject(path, body, { ...options, request })
  for (const args of [['status'], ['publish'], ['values', '--set', '[]']]) await assert.rejects(liveCLI('live', args, { env: {}, callProject: call }), /gusta web live works only in a project session/)
})
