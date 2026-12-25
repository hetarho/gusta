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

test('--json prints the state as JSON', async () => {
  const { text } = await run(PUBLISHED, ['status', '--json'])
  assert.deepEqual(JSON.parse(text), PUBLISHED)
})

test('a project named in the arguments is refused, and so is any other step', async () => {
  for (const args of [[], ['status', 'other'], ['status', '--project', 'other'], ['publish'], ['stop'], ['other']]) {
    const request = () => assert.fail('nothing is sent')
    await assert.rejects(liveCLI('live', args, { callProject: request }), /gusta hyper live status/)
  }
})

test('outside a project session the command refuses and says where it runs', async () => {
  const request = () => assert.fail('nothing is sent without a token')
  const call = (path, body, options) => callProject(path, body, { ...options, request })
  await assert.rejects(liveCLI('live', ['status'], { env: {}, callProject: call }), /only in a project session/)
})
