import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { failureReason, runSummary } from '../src/chat-yammy.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { renderIntake } from '../src/toolkit-doc.mjs'
import { writeKitSecrets } from '../src/toolkit-secrets.mjs'
import { claimWork, startWork, updateWork } from '../src/work-groups.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { execute, fixture } from './helpers/work-fixture.mjs'

const SECRET = 'branch-value-0123456789'

// The records of a run that ended, with the secret in the title of a candidate.
const endedRun = { record: async () => ({ item: 2, saved: true, closed: true }), work: async () => null,
  yammy: async () => ({ candidates: ['uses ' + SECRET, 'plain'].map(title => ({ title, level: 'quality', commit: 'a' })) }) }

// A project and the work folder of a conversation, which alone has a kit with a secret (WEB-41).
async function folders(t) {
  const setup = await fixture(t), { root, temporary } = setup
  const folder = path.join(temporary, 'conversation')
  await execute('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'conversation', folder])
  const secrets = { GUSTA_SECRETS_HOME: path.join(temporary, 'secrets') }
  await mkdir(path.join(folder, 'spec/kits/branch-kit'), { recursive: true })
  await writeFile(path.join(folder, 'spec/kits/branch-kit/INTAKE.md'), renderIntake({ name: 'branch-kit', version: '1.0.0', answers: [],
    secrets: [{ id: 'api', env: 'BRANCH_KEY', state: 'provided', spendCap: null }] }))
  await writeKitSecrets(folder, 'branch-kit', { BRANCH_KEY: SECRET }, { env: secrets })
  return { ...setup, folder, secrets }
}

test('a secret that only the work folder holds reaches no plan, setting, reply proposal or run card of a chat in the project folder', async t => {
  const { root, targetRoot, temporary, folder, secrets } = await folders(t)
  const { env } = await fakeCoordinator(temporary, 'claude')
  // The fake coordinator reports a plan and a setting with the word after "report", or opens a Yammy run.
  const tool = path.join(temporary, 'bin/claude')
  const source = await readFile(tool, 'utf8'), mark = "console.error('private log')"
  assert.ok(source.includes(mark))
  await writeFile(tool, source.replace(mark, `
const word = prompt.match(/report (\\w+)$/)?.[1]
const said = word === 'held' ? ${JSON.stringify(SECRET)} : word
if (said) {
  fs.writeFileSync(process.env.GUSTA_CHAT_PROGRESS + '/turn-plan.json', JSON.stringify({ steps: ['step ' + said, 'next'], tasks: [[], []], finished: [], integrated: [] }))
  fs.writeFileSync(process.env.GUSTA_CHAT_PROGRESS + '/setting.json', JSON.stringify({ key: 'yammy-level', value: 'ux', why: 'why ' + said }))
}
if (prompt.endsWith('open a run')) fs.writeFileSync(process.env.GUSTA_CHAT_PROGRESS + '/yammy.json', JSON.stringify({ tag: 'run01' }))
$&`))
  const events = []
  const session = await editorChat({ targetRoot: root, guarded: async () => [root, folder], env: { ...env, ...secrets }, provider: 'claude', access: 'acceptEdits',
    emit: event => events.push(event), deps: { runState: async () => ({ working: false }), runSummary: query => runSummary(query, endedRun) } })
  t.after(() => session.dispose())
  const send = async text => {
    const from = events.length
    await session.receive({ type: 'send', text })
    return events.slice(from)
  }
  const plans = found => found.filter(({ type, snapshot }) => type === 'plan' && snapshot.plan).map(({ snapshot }) => snapshot.plan.steps[0])

  const shown = await send('report plain')
  assert.deepEqual([plans(shown).at(-1), shown.at(-1).setting?.why], ['step plain', 'why plain'])
  const held = await send('report held')
  assert.deepEqual([plans(held), held.at(-1).type, held.at(-1).error, held.at(-1).setting], [[], 'answer', false, undefined])

  // A worker's question, and the owner's answer to it.
  await startWork({ targetRoot, name: 'team', tasks: 'T001' })
  const attempt = await claimWork({ targetRoot, work: 'team', task: 'T001' }), decisionFile = path.join(temporary, 'question.json')
  const ask = async question => {
    await writeFile(decisionFile, JSON.stringify({ question, options: ['text', 'json'], recommendation: 'json' }))
    await updateWork({ targetRoot, attempt: attempt.id, status: 'blocked', reason: 'format', decisionFile })
  }
  await ask('Which format?')
  const refused = (await send('/reply team T001 ' + SECRET)).at(-1)
  assert.deepEqual([refused.error, refused.approval ?? null], [true, null])
  await ask('Is it ' + SECRET + '?')
  const question = (await send('/reply team T001 json')).at(-1)
  assert.deepEqual([question.error, question.approval ?? null], [true, null])
  await ask('Which format?')
  assert.ok((await send('/reply team T001 json')).at(-1).approval)

  await send('/cancel')
  await send('open a run')
  for (let attempt = 0; !events.some(({ type }) => type === 'run'); attempt++) {
    assert.ok(attempt < 200, 'the run card never came')
    await delay(20)
  }
  assert.deepEqual(events.findLast(({ type }) => type === 'run').summary.saved.map(({ title }) => title), ['', 'plain'])
  assert.equal(JSON.stringify(events.filter(({ type }) => type !== 'start')).includes(SECRET), false)
})

test('the reason of a Yammy run that failed hides a secret of a further folder', async t => {
  const { root, folder, secrets } = await folders(t)
  const reason = guarded => failureReason(new Error('no ' + SECRET), { root, guarded, env: secrets })
  assert.deepEqual([await reason([root, folder]), await reason([root])], ['', 'no ' + SECRET])
})
