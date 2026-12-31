import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { allowRoute } from '../src/publish-external-allow.mjs'
import { CONTRACT } from '../src/web-contract.mjs'

const fixture = JSON.parse(readFileSync(new URL('../web/src/api/__fixtures__/omakase.json', import.meta.url), 'utf8'))
const route = name => `${CONTRACT.routes[name].method} ${CONTRACT.routes[name].path}`
const ANSWER_ROUTES = { stop: 'stopOmakase', 'go-on': 'goOnOmakase', take: 'takeOmakase', more: 'moreOmakase', away: 'awayOmakase' }

test('the routes, each answer under a route key of its own', () => {
  assert.deepEqual(['omakase', 'startOmakase', 'roomOmakase'].map(route),
    ['GET /api/omakase', 'POST /api/omakase', 'GET /api/rooms/:id/omakase'])
  assert.deepEqual(Object.keys(ANSWER_ROUTES), CONTRACT.omakaseAnswers)
  for (const [answer, name] of Object.entries(ANSWER_ROUTES)) assert.equal(route(name), `POST /api/rooms/:id/omakase/${answer}`)
  // Not an answer of the card.
  assert.equal(route('languageOmakase'), 'POST /api/rooms/:id/omakase/language')
  assert.ok(CONTRACT.eventKinds.includes('omakase'))
})

test('the states, steps, refusals and limits', () => {
  assert.deepEqual(CONTRACT.omakaseStates, ['discussing', 'planning', 'building', 'checking', 'publishing', 'asking', 'resting', 'taken', 'away'])
  assert.deepEqual(CONTRACT.omakaseSteps, ['discussing', 'planning', 'foundation', 'building', 'checking', 'publishing', 'waiting', 'resting', 'asking'])
  assert.deepEqual(CONTRACT.omakaseRefusals, { value: 400, trusted: 403, working: 409, agents: 409, domain: 409, failed: 424 })
  assert.deepEqual([CONTRACT.omakaseHours, CONTRACT.omakaseDefaultHours, CONTRACT.omakaseTextLength], [[24, 72, 168], 72, 2000])
})

test('an external session starts none, gives none more, puts none away and sets no language', () => {
  const grant = { id: 's', projects: new Set(['a']), lobby: true }
  for (const name of ['startOmakase', 'moreOmakase', 'awayOmakase', 'languageOmakase']) {
    const { method, path } = CONTRACT.routes[name]
    assert.equal(allowRoute(method, path.replace(':id', 'a'), grant), null, name)
  }
})

test('the fixture has every state and step, in the words of the contract', () => {
  assert.deepEqual(Object.keys(fixture.records), CONTRACT.omakaseStates)
  assert.deepEqual(Object.keys(fixture.rooms), CONTRACT.omakaseSteps)
  for (const [step, room] of Object.entries(fixture.rooms)) {
    assert.equal(room.step, step)
    assert.ok(CONTRACT.omakaseStates.includes(room.state), step)
  }
  for (const [state, record] of Object.entries(fixture.records)) {
    assert.equal(record.state, state)
    assert.equal(record.conversation, fixture.started.conversation, state)
    assert.ok(CONTRACT.omakaseSteps.includes(record.step), state)
    for (const { round } of record.messages) assert.ok(CONTRACT.omakaseRounds.includes(round), round)
    for (const feature of record.features) assert.ok(CONTRACT.omakaseFeatureStates.includes(feature.state), feature.state)
    for (const reason of [record.end?.reason, record.ask?.reason]) if (reason) assert.ok(CONTRACT.omakaseEndReasons.includes(reason), reason)
  }
  assert.ok(Object.hasOwn(CONTRACT.omakaseRefusals, fixture.sheet.refusal))
  assert.ok(Object.hasOwn(CONTRACT.omakaseRefusals, fixture.refusal.reason))
})
