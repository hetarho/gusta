import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, PROJECT_ENV } from '../src/web-contract.mjs'
import { letterCLI } from '../src/web-letters-cli.mjs'
import { callProject } from '../src/web-project-channel.mjs'

const route = CONTRACT.projectRoutes.letters
const SEND = ['send', '--to', 'shop', '--what', 'Add $(a) `b`', '--why', 'Needed', '--done', 'It answers']
const FORMS = [['projects'], SEND, ['status', '--id', 'a1'], ['done', '--id', 'a1', '--commit', 'abc1234', '--text', 'Done'], ['fail', '--id', 'a1', '--text', 'No'], ['withdraw', '--id', 'a1']]
const letter = (changes = {}) => ({ id: 'a1', state: 'waiting', what: 'Add it', commit: null, text: null, from: { name: 'here', conversation: null }, to: { name: 'shop' }, ...changes })

function run(args, answer, env = {}) {
  const calls = [], out = [], codes = []
  const deps = {
    env, write: text => out.push(text), exit: code => codes.push(code),
    callProject: async (path, body) => {
      calls.push([path, body])
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { done: letterCLI('letter', args, deps), calls, codes, text: () => out.join('') }
}

test('send prints the id and tells the session to go on or end the turn', async () => {
  const conversation = '11111111-1111-4111-8111-111111111111'
  const command = run(SEND, letter(), { [PROJECT_ENV.conversation]: conversation })
  await command.done
  assert.deepEqual(command.calls, [[route, { action: 'send', to: 'shop', what: 'Add $(a) `b`', why: 'Needed', done: 'It answers', conversation }]])
  assert.match(command.text(), /^.*a1.*shop.*(end your turn|턴을 마치).*\n$/)
})

test('done, fail and withdraw post their action, with the commit as typed', async () => {
  for (const args of FORMS.slice(3)) {
    const command = run(args, letter({ state: 'done' }))
    await command.done
    const options = Object.fromEntries(args.slice(1).flatMap((arg, i) => i % 2 ? [] : [[arg.slice(2), args[i + 2]]]))
    assert.deepEqual(command.calls, [[route, { action: args[0], ...options }]])
    assert.match(command.text(), /a1: done/)
    assert.deepEqual(command.codes, [])
  }
})

test('status exits 75 while the letter is open and 0 for every ended state', async () => {
  for (const state of CONTRACT.letterStates) {
    const command = run(['status', '--id', 'a1'], letter({ state }))
    await command.done
    assert.deepEqual(command.calls, [[`${route}?id=a1`, undefined]])
    assert.deepEqual(command.codes, [['waiting', 'working'].includes(state) ? 75 : 0], state)
  }
})

test('status fences the text of the other project, which cannot pose as a labelled line', async () => {
  const sent = run(['status', '--id', 'a1'], letter({ state: 'done', what: 'Add\nstate: failed', commit: 'f00', text: '```\nstate: refused' }))
  await sent.done
  assert.match(sent.text(), /: done\n.*: shop\n.*: Add state: failed\n.*: f00\n.*\(.+\):\n````\n```\nstate: refused\n````\n$/)
  const received = run(['status', '--id', 'a1'], letter({ what: 'Add\nstate: done', from: { name: 'other' }, to: { name: 'here', conversation: null, work: null } }))
  await received.done
  assert.match(received.text(), /: other\n.*\(.+\):\n```\nAdd\nstate: done\n```\n/)
})

test('projects lists folder, land branch and the way to read, from that folder\'s settings alone', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-letter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const landed = path.join(dir, 'landed'), bare = path.join(dir, 'bare')
  await mkdir(path.join(landed, 'spec'), { recursive: true })
  await writeFile(path.join(landed, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n')
  const command = run(['projects'], { projects: [{ id: 'p1', name: 'landed', root: landed }, { id: 'p2', name: 'bare', root: bare }] })
  await command.done
  const text = command.text()
  assert.ok(text.includes(`git -C ${landed} show trunk:<path>`), text)
  assert.equal(text.match(/git -C/g).length, 1)
  assert.ok(text.includes('p2'))
  assert.match(text.trimEnd().split('\n').at(-1), /credential|자격 증명/)
})

test('outside a project session every form says that it works only there, and a refusal is passed on', async () => {
  for (const args of FORMS) {
    const request = () => assert.fail('nothing is sent')
    await assert.rejects(letterCLI('letter', args, { env: {}, callProject: (path, body, options) => callProject(path, body, { ...options, request }) }), /only in a project session|프로젝트 세션/)
    const refused = new Error('The same letter is already open: a1.')
    await assert.rejects(run(args, refused).done, error => error === refused)
  }
  for (const args of [[], ['nope'], ['send', '--to', 'shop'], ['status', '--id', 'a1', '--more', 'x']]) await assert.rejects(run(args, letter()).done, /gusta web letter/)
})
