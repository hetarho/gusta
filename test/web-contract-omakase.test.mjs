import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { allowRoute, filterAnswer } from '../src/publish-external-allow.mjs'
import { CONTRACT } from '../src/web-contract.mjs'

const fixture = JSON.parse(readFileSync(new URL('../web/src/api/__fixtures__/omakase.json', import.meta.url), 'utf8'))
const route = name => `${CONTRACT.routes[name].method} ${CONTRACT.routes[name].path}`
const ANSWER_ROUTES = { stop: 'stopOmakase', 'go-on': 'goOnOmakase', take: 'takeOmakase', approve: 'approveOmakase', another: 'anotherOmakase', more: 'moreOmakase', away: 'awayOmakase' }

test('the routes, each answer under a route key of its own', () => {
  assert.deepEqual(['omakase', 'startOmakase', 'roomOmakase'].map(route),
    ['GET /api/omakase', 'POST /api/omakase', 'GET /api/rooms/:id/omakase'])
  assert.deepEqual(Object.keys(ANSWER_ROUTES), CONTRACT.omakaseAnswers)
  for (const [answer, name] of Object.entries(ANSWER_ROUTES)) assert.equal(route(name), `POST /api/rooms/:id/omakase/${answer}`)
  // Not an answer of the card.
  assert.equal(route('openOmakaseTrial'), 'POST /api/rooms/:id/omakase/trial')
  assert.equal(route('languageOmakase'), 'POST /api/rooms/:id/omakase/language')
  assert.ok(CONTRACT.eventKinds.includes('omakase'))
})

test('the states, steps, refusals and limits', () => {
  assert.deepEqual(CONTRACT.omakaseStates, ['discussing', 'planning', 'proposing', 'building', 'checking', 'publishing', 'asking', 'resting', 'taken', 'away'])
  assert.deepEqual(CONTRACT.omakaseSteps, ['discussing', 'planning', 'trying', 'proposing', 'foundation', 'design', 'building', 'checking', 'publishing', 'waiting', 'resting', 'asking'])
  assert.ok(CONTRACT.omakaseEndReasons.includes('trials'))
  assert.deepEqual(CONTRACT.omakaseTrialRefusals, { 'old-version': 409, 'no-core': 409, moved: 409, 'not-ready': 409, failed: 424 })
  assert.deepEqual(CONTRACT.omakaseRefusals, { value: 400, trusted: 403, agents: 409, domain: 409, changed: 409, failed: 424 })
  assert.deepEqual([CONTRACT.omakaseHours, CONTRACT.omakaseDefaultHours, CONTRACT.omakaseTextLength], [[3, 6, 12, 24, 72, 168], 72, 2000])
})

test('an external session starts none, approves none, asks for no other idea, gives none more, puts none away and sets no language', () => {
  const grant = { id: 's', projects: new Set(['a']), lobby: true }
  for (const name of ['startOmakase', 'approveOmakase', 'anotherOmakase', 'moreOmakase', 'awayOmakase', 'languageOmakase', 'openOmakaseTrial']) {
    const { method, path } = CONTRACT.routes[name]
    assert.equal(allowRoute(method, path.replace(':id', 'a'), grant), null, name)
  }
})

test('the pre-trial fixture has every original state and step, in the words of the contract', () => {
  assert.deepEqual(Object.keys(fixture.records), CONTRACT.omakaseStates)
  assert.deepEqual(Object.keys(fixture.rooms), CONTRACT.omakaseSteps.filter(step => step !== 'trying'))
  for (const [step, room] of Object.entries(fixture.rooms)) {
    assert.equal(room.step, step)
    assert.ok(CONTRACT.omakaseStates.includes(room.state), step)
  }
  for (const [state, record] of Object.entries(fixture.records)) {
    assert.equal(record.state, state)
    assert.equal(record.conversation, fixture.started.conversation, state)
    assert.ok(CONTRACT.omakaseSteps.includes(record.step), state)
    for (const { round } of record.messages) assert.ok(CONTRACT.omakaseRounds.includes(round), round)
    for (const { by } of record.talk) assert.ok(by === 'owner' || record.participants.some(({ id }) => id === by), by)
    // What the server and the external filter give of a proposal, so that the fixture leaves nothing out.
    assert.deepEqual(filterAnswer('roomOmakase', record).proposals, record.proposals, state)
    for (const feature of record.features) assert.ok(CONTRACT.omakaseFeatureStates.includes(feature.state), feature.state)
    for (const reason of [record.end?.reason, record.ask?.reason]) if (reason) assert.ok(CONTRACT.omakaseEndReasons.includes(reason), reason)
  }
  assert.ok(Object.hasOwn(CONTRACT.omakaseRefusals, fixture.sheet.refusal))
  assert.ok(Object.hasOwn(CONTRACT.omakaseRefusals, fixture.refusal.reason))
})

test('the stage reads completed votes per discussion and preserves older discussions', async () => {
  const { viewOf, turnsOf } = await import('../src/web-omakase.mjs')
  const { translator } = await import('../src/ui-language.mjs')
  const message = (id, round, participant, extra = {}) => ({ id, discussion: 1, round, participant, line: id, text: id, ideas: [], objections: [], withdraw: [], ranking: [], rejections: [], at: '2030-01-01', ...extra })
  const participants = ['p1', 'p2', 'p3'].map((id, i) => ({ id, seat: i + 1, tool: ['claude', 'codex', 'agy'][i], out: null }))
  const messages = [message('m1', 1, 'p1', { ideas: [{ id: 'i1', name: 'First', purpose: 'Purpose' }] }),
    message('m2', 1, 'p2', { ideas: [{ id: 'i2', name: 'Second', purpose: 'Purpose' }] }),
    ...participants.map(({ id }, i) => message(`o${i}`, 2, id)), ...participants.map(({ id }, i) => message(`r${i}`, 4, id)),
    message('v1', 3, 'p1', { ranking: ['i1', 'i2'] }), message('v2', 3, 'p2', { ranking: ['i2', 'i1'], rejections: [{ idea: 'i1', reason: 'common' }] }),
    message('v3', 3, 'p3', { ranking: ['i2', 'i1'], rejections: [{ idea: 'i1', reason: 'common' }] })]
  const record = { id: 'record', state: 'planning', deadline: '2099-01-01', hours: 24, cycle: 1, discussion: 1, participants, messages, skips: [], orchestrator: 'p1', features: [], decisions: [], advice: [], reviews: [], product: null, plan: null, end: null }
  const english = translator('en'), korean = translator('ko')
  assert.deepEqual(viewOf(record, 0, english).ideas[0].rejected, { reason: 'common', message: 'v3' })
  const turns = turnsOf(record, 0, english)
  assert.deepEqual(turns.map(({ key }) => key), ['talk/1/1', 'talk/1/2', 'talk/1/4', 'talk/1/3'])
  assert.match(turns[2].answer, /^After the revision:/)
  assert.match(turns[3].answer, /First: rejected\. Nobody would miss it/)
  assert.match(turnsOf(record, 0, korean)[3].answer, /제외\. 아쉬워할 사람이 없음/)
  const incomplete = { ...record, state: 'discussing', messages: messages.slice(0, -1) }
  assert.equal(viewOf(incomplete, 0, english).ideas[0].rejected, null)
  assert.equal(turnsOf(incomplete, 0, english).some(({ key }) => key === 'talk/1/3'), false)
  const old = { ...record, messages: messages.filter(({ round }) => round !== 4) }
  assert.deepEqual(turnsOf(old, 0, english).map(({ key }) => key), ['talk/1/1', 'talk/1/2', 'talk/1/3'])
  const dueRevision = { ...old, state: 'discussing' }
  assert.equal(viewOf(dueRevision, 0, english).ideas[0].rejected, null)
})
