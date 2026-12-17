import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fixture } from './helpers/work-fixture.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { validChatModel } from '../src/providers.mjs'
import { builtInAdapter } from '../src/work-providers.mjs'

const mock = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (process.env.OPENROUTER_API_KEY || !args.includes('--no-extensions')) process.exit(3)
fs.appendFileSync(process.env.PI_LOG, JSON.stringify(args) + '\n')
if (args.includes('--list-models')) {
  console.error('private diagnostic')
  console.error('provider  model  context  max-out  thinking  images')
  console.error('vendor  sample  32K  8K  yes  yes')
  console.error('vendor  ' + process.env.XAI_API_KEY + '  32K  8K  yes  yes')
  console.error('other  owner/model  1M  8K  no  yes')
  process.exit()
}
const send = data => console.log(JSON.stringify(data))
process.stdin.resume().on('end', () => {
  send({type:'session', id:'private-session'})
  send({type:'agent_end', messages:[{role:'assistant', stopReason:'stop',
    content:[{type:'thinking',thinking:'private'},{type:'text',text:args.includes('--session')?'resumed':'hello'}]}]})
})
`

test('Pi lists only IDs on request, checks exact selection, isolates permissions and resumes', async t => {
  const { root, temporary } = await fixture(t)
  const bin = path.join(temporary, 'bin')
  await mkdir(bin)
  await writeFile(path.join(bin, 'pi'), mock, { mode: 0o755 })
  const env = { PATH: bin + path.delimiter + process.env.PATH, HOME: temporary, PI_LOG: path.join(temporary, 'calls'),
    XAI_API_KEY: 'private-token', OPENROUTER_API_KEY: 'private-router' }
  const events = []
  const open = (access, model = 'vendor/sample') => editorChat({ targetRoot: root, env, emit: e => events.push(e), provider: 'pi', model, access })
  const send = (chat, text) => chat.receive({ type: 'send', text })
  const readOnly = await open('plan')
  t.after(() => readOnly.dispose())
  assert.ok(events.find(event => event.type === 'ready').modelTools.includes('pi'))
  await assert.rejects(readFile(env.PI_LOG), { code: 'ENOENT' })
  await readOnly.receive({ type: 'models', provider: 'pi' })
  assert.deepEqual(events.at(-1).models, { pi: ['vendor/sample', 'other/owner/model'] })
  for (const text of ['hello', 'resumed']) {
    await send(readOnly, 'test')
    assert.equal(events.at(-1).text, text)
  }
  for (const access of ['acceptEdits', 'bypass']) {
    const chat = await open(access)
    await send(chat, 'test')
    chat.dispose()
  }
  const fuzzy = await open('plan', 'vendor/sam')
  await send(fuzzy, 'test')
  fuzzy.dispose()
  assert.match(events.at(-1).text, /pi --list-models/)
  assert.doesNotMatch(JSON.stringify(events), /private/)
  const calls = (await readFile(env.PI_LOG, 'utf8')).trim().split('\n').map(JSON.parse).filter(args => !args.includes('--list-models'))
  assert.deepEqual(calls.map(args => args[args.indexOf('--tools') + 1]),
    ['read,grep,find,ls', 'read,grep,find,ls', 'read,grep,find,ls,edit,write', 'read,grep,find,ls,edit,write,bash'])
  assert.deepEqual(calls[1].slice(-2), ['--session', 'private-session'])
  assert.ok(calls.every(args => args.includes('--offline') && args.includes('--no-context-files') && args.includes('--no-skills')))
  for (const id of ['--foo', 'provider/-flag', 'provider/model:high', 'model', 'p/sk-token', 'p/id,q/id']) assert.equal(validChatModel('pi', id), false)
  await assert.rejects(builtInAdapter({ provider: 'pi' }), /pi/)
})
