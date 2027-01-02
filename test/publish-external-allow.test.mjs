import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { allowOwn, allowFrame, allowRoute, filterAnswer, filterEvent, filterRefusal, streamsFor } from '../src/publish-external-allow.mjs'

const GRANT = { id: 's', projects: new Set(['a']), lobby: false }
const READER = { ...GRANT, lobby: true }
const OPEN = new Set(['c'])
const YES = { action: true, marks: true }, ACTS = { action: true, marks: false }, QUIET = { action: false, marks: false }

// Every route of the contract is in one of the two lists, so a new one fails until it is decided here.
const ALLOWED = {
  events: QUIET, rooms: QUIET, roomFrame: QUIET, newRoomConversation: YES, startYammy: YES, stopYammy: ACTS,
  roomConversations: QUIET, roomConversation: QUIET, lobbyConversations: QUIET, lobbyConversation: QUIET,
  roomProgress: QUIET, roomWork: QUIET, roomExhibits: QUIET, roomReleases: QUIET,
  notices: QUIET, previews: QUIET, rights: QUIET, theme: QUIET, liveRequests: QUIET,
  roomOmakase: QUIET, omakasePicture: QUIET, stopOmakase: ACTS, goOnOmakase: ACTS, takeOmakase: ACTS,
}
const REFUSED = [
  'session', 'pair', 'pairCode', 'lobbyFrame', 'newLobbyConversation', 'projects', 'addProject', 'removeProject', 'openPreview', 'closePreview',
  'accounts', 'refreshAccounts', 'addAccount', 'removeAccount', 'signIn', 'signInState', 'signInInput', 'signInCancel', 'answerRights', 'withdrawRights',
  'letters', 'answerLetter', 'takeLetters',
  'external', 'issueExternalCode', 'cancelExternalCode', 'answerExternal', 'endExternalSession', 'endExternalSessions', 'removeExternalRight', 'removeExternalRights',
  'externalHost', 'connectExternalHost', 'disconnectExternalHost',
  'push', 'subscribePush', 'unsubscribePush',
  'domain', 'connectDomain', 'disconnectDomain', 'ownerScreens', 'additions', 'version', 'upgrade', 'startUpgrade', 'memory', 'deleteMemory',
  'lobbyModel', 'chooseLobbyModel', 'roomModel', 'chooseRoomModel',
  'openLobbyConversation', 'openRoomConversation', 'lobbyWaiting', 'roomWaiting', 'chooseTheme',
  'roomSettings', 'saveRoomSetting', 'settings', 'saveSetting', 'roomDefaults', 'changeRoomDefault',
  'roomInbox', 'confirmInboxEntry', 'approveInboxLevel', 'undoInboxAnswer', 'roomWorkspaces', 'removeRoomWorkspace', 'roomKit', 'changeRoomKit', 'move', 'tools', 'startToolsUpdate',
  'live', 'publishLive', 'returnLive', 'stopLive', 'startLive', 'liveValues', 'setLiveValue', 'removeLiveValue', 'liveHosts', 'addLiveHost', 'removeLiveHost', 'liveBuild', 'liveOutput',
  'answerLiveRequest',
  // An external session attaches photos only (WEB-32).
  'uploadRoomFile', 'roomFiles', 'removeRoomFile', 'uploadLobbyFile', 'lobbyFiles', 'removeLobbyFile',
  // What publishes or removes a project of Yammy Omakase or sets its language is the owner's on a trusted device (WEB-68).
  'omakase', 'startOmakase', 'openOmakaseTrial', 'approveOmakase', 'anotherOmakase', 'moreOmakase', 'awayOmakase', 'languageOmakase',
  // The server serves neither. The contract names their paths while the web client still reads them.
  'report', 'roomReports',
]
// Every parameter is the id of a room in scope, the most a request can claim.
const pathOf = (pattern, id = 'a') => pattern.replace(':id', id).replace(/:\w+/g, 'a')

test('every route of the contract is named, and only the allowed ones open', () => {
  assert.deepEqual(Object.keys(CONTRACT.routes).sort(), [...Object.keys(ALLOWED), ...REFUSED].sort())
  for (const [name, { method, path }] of Object.entries(CONTRACT.routes)) {
    const entry = allowRoute(method, pathOf(path), READER)
    // Without the lobby readable its conversations are as unknown as any other route.
    const lobby = name.startsWith('lobbyConversation')
    assert.deepEqual(allowRoute(method, pathOf(path), GRANT), lobby ? null : entry, name)
    if (!ALLOWED[name]) { assert.equal(entry, null, name); continue }
    const { params, frame, ...rest } = entry
    assert.deepEqual(rest, { name, ...ALLOWED[name] })
    assert.equal(frame, name === 'roomFrame')
    for (const other of ['GET', 'POST', 'DELETE', 'HEAD', 'PUT'].filter(other => other !== method)) {
      assert.notEqual(allowRoute(other, pathOf(path), GRANT)?.name, name)
    }
    if (!path.includes(':id')) continue
    assert.equal(params.id, 'a')
    assert.equal(allowRoute(method, pathOf(path, 'b'), GRANT), null, `${name} out of scope`)
  }
})

test('progress answers expose named fields, those of lanes and their tasks, and nothing of landing or the inbox', () => {
  const extra = { secret: 'hidden' }
  const preview = { id: 'p', branch: 'feature', url: 'https://feature.example', openedAt: 'now' }, proposal = { kind: 'yammy', id: 'yammy:a', title: 'A' }
  const session = { kind: 'worker', tag: 'group', task: 'T001', question: null, tool: 'codex', model: null, account: 'label', startedAt: 'then', seenAt: 'now', reserved: 3, finished: null }
  const progress = { at: 'now', ...extra, previews: [{ ...preview, port: 4000, ...extra }], proposals: [{ ...proposal, ...extra }, { ...proposal, kind: 'sketch' }],
    running: { count: 9, sessions: [{ ...session, accountId: 'hidden', ...extra }, { kind: 'loop', account: { id: 'hidden' } }], ...extra },
    holding: 9, inbox: { decided: 1, suggest: 2 }, waiting: { count: 1, questions: [], rights: [], parked: [{ id: 'p', text: 'held' }], entries: [] },
    tasks: { count: 1, working: [{ id: 'T001', title: 'Task' }], done: [], left: [] }, landing: { count: 1, running: null, tag: null, holds: [] },
  }
  assert.deepEqual(filterAnswer('roomProgress', progress, GRANT), {
    at: 'now', proposals: [proposal], running: { count: 2, sessions: [session, { kind: 'loop' }] },
  })
  const task = { id: 'T001', title: 'Task', state: 'files', tag: 'night' }, lane = { lane: null, free: 1, ready: 0 }
  const read = { remaining: 2, free: 1, ready: null, lanes: [{ ...lane, ...extra, tasks: [{ ...task, ...extra }] }] }
  assert.deepEqual(filterAnswer('roomProgress', { ...progress, ...read, reservations: [extra] }, GRANT), {
    at: 'now', remaining: 2, free: 1, ready: null, lanes: [{ ...lane, tasks: [task] }], proposals: [proposal], running: { count: 2, sessions: [session, { kind: 'loop' }] },
  })
  // An older production server, asked by a development one, answers without the proposals.
  assert.deepEqual(filterAnswer('roomProgress', { at: 'now', running: { count: 0, sessions: [] } }, GRANT), { at: 'now', proposals: [], running: { count: 0, sessions: [] } })
})

test('the running work of a room shows its named fields and no tag', () => {
  const row = { conversation: 'c', title: 'Repair order', finished: 2, total: null, phase: 'review', startedAt: 'then' }
  assert.deepEqual(filterAnswer('roomWork', { at: 'now', work: [{ ...row, tags: ['repair2'], secret: 'hidden' }], secret: 'hidden' }, GRANT), { at: 'now', work: [row] })
  assert.deepEqual(filterAnswer('roomWork', { at: 'now' }, GRANT), { at: 'now', work: [] })
})

test('a room, a started run and its refusal show the fields of the run alone', () => {
  const yammy = { conversation: 'c', deadline: 'T', step: 'looking', focus: 'speed' }, secret = { account: 'hidden' }
  const proposals = [{ conversation: 'd', number: 1, title: 'One', state: 'waiting' }, { conversation: 'c', number: 2, title: null, state: 'working' }]
  const base = { id: 'a', name: 'A', state: 'working', status: '' }
  const runs = { yammy: { ...yammy, proposals: proposals.map(proposal => ({ ...proposal, id: 'hidden', ...secret })), ...secret } }, shown = { yammy: { ...yammy, proposals } }, none = { yammy: null }
  assert.deepEqual(filterAnswer('rooms', [{ ...base, ...runs }, { ...base, ...none }, { ...base, id: 'b', ...shown }], GRANT), [{ ...base, ...shown }, { ...base, ...none }])
  assert.deepEqual(filterAnswer('roomFrame', { state: 'idle', status: '', ...runs, ...secret }, GRANT), { state: 'idle', status: '', ...shown })
  assert.deepEqual(filterAnswer('stopYammy', { state: 'idle', status: '', ...none, ...secret }, GRANT), { state: 'idle', status: '', ...none })
  assert.deepEqual(filterEvent({ id: 1, at: 'T', stream: 'lobby', kind: 'rooms', data: { ...base, ...runs, ...secret } }, GRANT).data, { ...base, ...shown })
  // An older production server, asked by a development one, names no proposals.
  assert.deepEqual(filterAnswer('rooms', [{ ...base, yammy }], GRANT), [{ ...base, yammy }])
  assert.deepEqual(filterRefusal('startYammy', { reason: 'working', conversation: 'c', state: 's', ...secret }), { reason: 'working', conversation: 'c' })
  assert.deepEqual(filterRefusal('stopYammy', { reason: 'no-run', state: 's', status: '', yammy: null, ...secret }), { state: 's', status: '', reason: 'no-run' })
  assert.deepEqual(filterRefusal('roomFrame', { reason: 'working', state: 's', status: '', ...secret }), { state: 's', status: '' })
})

test('local, project, asset and unknown paths are refused', () => {
  const paths = [...Object.values(CONTRACT.localRoutes), ...Object.values(CONTRACT.projectRoutes), ...Object.values(CONTRACT.assets),
    '/', '/api', '/api/unknown', '/api/rooms/', '/api/rooms/a', '/api/rooms//rights', '/api/rooms/a/rights/', '/api/rooms/%zz/rights', '/api/rooms/a%2Frights']
  for (const path of paths) for (const method of ['GET', 'POST', 'DELETE']) assert.equal(allowRoute(method, path, GRANT), null, `${method} ${path}`)
  assert.equal(allowRoute('GET', '/api/rooms/a%20b/rights', { ...GRANT, projects: new Set(['a b']) }).params.id, 'a b')
})

test('a frame passes by its kind, with its action and mark', () => {
  const frames = [
    [{ type: 'send', text: 'hello', images: 1 }, YES],
    [{ type: 'attach', index: 0, mediaType: 'image/png', data: 'x' }, YES],
    [{ type: 'interrupt' }, ACTS], [{ type: 'stopRun' }, ACTS], [{ type: 'dismissRun' }, ACTS],
    [{ type: 'withdraw', id: 'w' }, ACTS], [{ type: 'runStatus' }, QUIET],
    [{ type: 'send', text: 'hello', conversation: 'c' }, YES],
  ]
  for (const conversation of [null, 1, {}, ['c']]) assert.equal(allowFrame({ type: 'send', text: 'hello', conversation }), null)
  for (const [frame, expected] of frames) assert.deepEqual(allowFrame(frame), { name: frame.type, ...expected })
  for (const type of ['language', 'setup', 'saveSetup', 'models', 'choices', 'monitor', 'unknown', 'constructor', undefined, null]) {
    assert.equal(allowFrame({ type }), null, String(type))
  }
  for (const body of [undefined, null, 'send', [], {}]) assert.equal(allowFrame(body), null)
  for (const extra of [{ access: 'bypass' }, { 'permission-mode': 'bypass' }, { provider: 'x' }]) {
    for (const [frame] of frames) assert.equal(allowFrame({ ...frame, ...extra }), null)
  }
})

test('a message runs a named command only', () => {
  for (const text of ['', 'read /config', '/gusta-yammy 2h', '/reply plan T1 yes', '/stop plan']) assert.ok(allowFrame({ type: 'send', text }), text)
  for (const text of ['/clear', ' /clear ', '/clear\nx', '/config', ' /config publish-external-hostname', '/agents', '/approve', '/unknown', '/', undefined, {}]) assert.equal(allowFrame({ type: 'send', text }), null, String(text))
})

test('a decision passes only for a known proposal', () => {
  const decide = (proposal, fields) => allowFrame({ type: 'decision', id: 'p', approve: true, ...fields }, proposal)
  for (const action of ['reply', 'stop']) {
    assert.deepEqual(decide({ id: 'p', action }), { name: 'decision', ...YES })
    assert.ok(decide({ id: 'p', action }, { approve: false }))
    assert.equal(decide({ id: 'other', action }), null)
    for (const fields of [{ access: 'bypass' }, { approve: 'always' }, { approve: undefined }]) assert.equal(decide({ id: 'p', action }, fields), null)
  }
  for (const action of ['permission', 'access', 'permission-mode', 'tool', undefined]) assert.equal(decide({ id: 'p', action }), null)
  assert.equal(decide(null), null)
  assert.equal(decide(undefined), null)
  // The client drops staged images with a decision on nothing.
  assert.ok(decide(null, { id: '', approve: false }))
  assert.equal(decide(null, { id: '', approve: true }), null)
})

const request = (project, state) => ({ id: `${project}-${state}`, project, kind: 'other', reason: 'why', at: 'T', state })
const record = (id, more) => ({ id, title: 't', state: 'idle', status: '', open: true, at: 'T', result: 3, mark: 'yammy', ...more })
const secret = { answer: 'always', words: 'secret', result: 'secret' }
const noticeData = (kind, id = 'a') => ({
  project: id && { id, name: id, root: '/secret' }, kind, summary: 's', links: { room: `/rooms/${id}`, report: 'spec/reports/r.md', previews: ['u'], accounts: true }, at: 'T', alert: 'question',
})
const shownNotice = kind => ({ project: { id: 'a', name: 'a' }, kind, summary: 's', links: { room: '/rooms/a', previews: ['u'] }, at: 'T' })
const event = (stream, kind, data, id = 1, conversation = undefined) => ({ id, at: 'T', stream, kind, data, ...(conversation && { conversation }) })
const COMMANDS_ASKED = { build: 'npm run build', serve: 'npm start' }
const publishRequest = (state, more) => ({ id: 'p1', project: 'a', conversation: 'c', commit: 'f'.repeat(40), subject: 'Add the cart', ahead: 2, at: 'T', state, reason: null, ...more })
const NOTICE_SHOWN = ['done', 'question', 'stopped', 'preview-failed', 'rights', 'publish-request', 'publish-failed', 'keeps-ending']
const NOTICE_HIDDEN = ['account-switch', 'sign-in', 'screen-skipped', 'owner-returned', 'tool-behind', 'tool-not-working', 'letter']

test('each allowed answer is reduced to the scope', () => {
  const room = id => ({ id, name: id, state: 'idle', status: '' })
  assert.deepEqual(filterAnswer('rooms', [{ ...room('a'), root: '/secret' }, room('b')], GRANT), [room('a')])
  // The state of the project's GUSTA and nothing else of it (WEB-46).
  const kit = { state: 'older', installed: '1.0.0', server: '1.1.0' }
  assert.deepEqual(filterAnswer('rooms', [{ ...room('a'), kit: { ...kit, root: '/secret' } }, { ...room('a'), kit: null }], GRANT), [{ ...room('a'), kit }, { ...room('a'), kit: null }])
  // The time of the last chat (WEB-10, WEB-32), in the scope alone and beside no other new field.
  assert.deepEqual(filterAnswer('rooms', [{ ...room('a'), lastChat: 'T', lastAnswer: 'secret' }, { ...room('a'), lastChat: null }, { ...room('b'), lastChat: 'T' }], GRANT), [{ ...room('a'), lastChat: 'T' }, { ...room('a'), lastChat: null }])
  assert.deepEqual(filterAnswer('rooms', [{ ...room('a'), result: 7, results: [7] }, { ...room('a'), result: null }, { ...room('b'), result: 8 }], GRANT), [{ ...room('a'), result: 7 }, { ...room('a'), result: null }])
  const preview = project => ({ id: 'p', project, kind: 'branch', name: 'n', url: 'u', openedAt: 'T', lastSeenAt: 'T' })
  assert.deepEqual(filterAnswer('previews', [{ ...preview('a'), port: 5000 }, preview('b')], GRANT), [preview('a')])
  const rights = { requests: [{ ...request('a', 'waiting'), ...secret }, request('a', 'done'), request('b', 'waiting')], always: ['other'], external: true }
  assert.deepEqual(filterAnswer('rights', rights, GRANT), { requests: [request('a', 'waiting')] })
  assert.deepEqual(filterAnswer('notices', [
    event('lobby', 'notice', noticeData('done')), event('lobby', 'notice', noticeData('done', 'b')),
    event('lobby', 'notice', noticeData('sign-in')), event('lobby', 'frame', { type: 'notice', text: 'x' }),
  ], READER), [event('lobby', 'notice', shownNotice('done'))])
  assert.deepEqual(filterAnswer('theme', { theme: 'ebony', root: '/secret' }, GRANT), { theme: 'ebony' })
  assert.deepEqual(filterAnswer('roomFrame', { proposalTalk: true }, GRANT), { proposalTalk: true })
  assert.deepEqual(filterAnswer('roomFrame', { proposalTalk: { extra: 1 } }, GRANT), {})
  assert.deepEqual(filterAnswer('roomFrame', { state: 'idle', status: '', extra: 1 }, GRANT), { state: 'idle', status: '' })
  assert.deepEqual(filterAnswer('newRoomConversation', { ...record('c'), root: '/secret' }, GRANT), record('c'))
})

test('an answer without a filter is never passed', () => {
  for (const name of ['events', ...REFUSED, 'unknown', 'constructor']) assert.throws(() => filterAnswer(name, { secret: 1 }, GRANT), /no filter/, name)
})

// The record of an omakase project, and what an external session reads of it. A message of an event can lack its text.
const omakaseRecord = () => {
  const { records: { asking } } = JSON.parse(readFileSync(new URL('../web/src/api/__fixtures__/omakase.json', import.meta.url), 'utf8'))
  const [first, { text, ...second }, ...messages] = asking.messages
  const lists = Object.fromEntries(['ideas', 'features', 'decisions'].map(name => [name, asking[name].map(entry => ({ ...entry, ...secret }))]))
  const looks = [{ id: 'l1', feature: 'f1', at: 'T', seen: true, state: 'done', pictures: [{ path: '/', width: 390, ...secret }], changes: [{ kind: 'drop', feature: 'f2', reason: 'Less.', decision: 'd1', ...secret }], ...secret }]
  return { ...asking, ...lists, looks, ...secret, participants: [...asking.participants, { ...asking.participants[0], id: 'p3', replaces: 'p1' }], messages: [{ ...first, ...secret }, second, ...messages],
    advice: [{ id: 'a1', at: 'T', text: 'Less.', readAt: null, ...secret }], product: { ...asking.product, ...secret }, end: { reason: 'publish', at: 'T', ...secret }, ask: { ...asking.ask, report: { ...Object.fromEntries(['what', 'why', 'value', 'appeal', 'audience'].map(key => [key, { line: `${key}.`, detail: 'So.', ...secret }])), ...secret }, ...secret } }
}
test('external reads and events show trial evidence without opening the core or revealing private fields', () => {
  const record = omakaseRecord(), proposal = record.proposals.at(-1)
  const question = { question: 'Fast?', mark: 'Under ten seconds', state: 'changed', value: '2', how: 'Two runs',
    limits: 'Small sample', judges: ['p2'], missed: 'Slow', change: 'Less setup' }
  const objection = { text: 'Too slow', answer: 'Removed setup' }, departure = { what: 'scope', why: 'time', better: 'smaller' }
  const expected = { ...proposal, questions: [question], objection, departure, beforeCore: true, canOpen: false }
  Object.assign(proposal, { questions: [{ ...question, account: 'private' }], objection: { ...objection, tool: 'private' },
    departure: { ...departure, model: 'private' }, beforeCore: true, canOpen: true, branch: 'private' })
  assert.deepEqual(filterAnswer('roomOmakase', record, GRANT).proposals.at(-1), expected)
  assert.deepEqual(filterEvent(event('room:a', 'omakase', record), GRANT).data.proposals.at(-1), expected)
})

const shownOmakase = (() => {
  const without = value => Array.isArray(value) ? value.map(without) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !['tool', 'account', 'model', 'effort', ...Object.keys(secret)].includes(key)).map(([key, item]) => [key, without(item)])) : value
  return without(omakaseRecord())
})()

// One case per kind of the contract, so a new kind fails until it is decided here. `null` = never passes.
const KINDS = {
  frame: { stream: 'room:a', data: { type: 'notice', text: 'x' } },
  notice: { stream: 'lobby', data: noticeData('done'), shown: shownNotice('done') },
  rooms: { stream: 'lobby', data: { id: 'a', name: 'a', state: 'idle', status: '' } },
  previews: { stream: 'system', data: { closed: { id: 'p', project: 'a', kind: 'branch', name: 'n', reason: 'gone' } } },
  rights: { stream: 'room:a', data: { ...request('a', 'done'), ...secret }, shown: request('a', 'done') },
  accounts: null, connection: null, domain: null, owner: null, upgrade: null, external: null, model: null, kit: null, move: null, live: null, tools: null, letter: null,
  omakase: { stream: 'room:a', data: omakaseRecord(), shown: shownOmakase },
  publish: { stream: 'room:a', data: publishRequest('waiting', { commands: COMMANDS_ASKED }), shown: publishRequest('waiting') },
  conversations: { stream: 'room:a', data: { ...record('c'), root: '/secret' }, shown: record('c') },
  theme: { stream: 'system', data: { theme: 'ebony', root: '/secret' }, shown: { theme: 'ebony' } },
}

test('an event passes only by a named stream and kind', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), [...CONTRACT.eventKinds].sort())
  const streams = ['room:a', 'room:b', 'room:', 'lobby', 'system', 'other']
  for (const [kind, allowed] of Object.entries({ ...KINDS, unknown: null })) {
    for (const stream of streams) {
      const data = allowed?.data ?? { id: 'a', project: 'a', type: 'notice', text: 'x' }
      const passes = allowed?.stream === stream || (kind === 'rooms' && stream === 'system')
      assert.deepEqual(filterEvent(event(stream, kind, data), GRANT), passes ? event(stream, kind, allowed.shown ?? data) : null, `${stream} ${kind}`)
    }
    assert.equal(filterEvent(event('system', kind, null), GRANT), null)
  }
})

test('an event of a room out of scope does not exist', () => {
  const change = project => ({ id: 'p', project, name: 'n' })
  for (const data of [{ opened: change('b') }, { closed: change('b') }, { failed: { project: 'b', name: 'n', reason: 'r' } }, {}, null]) {
    assert.equal(filterEvent(event('system', 'previews', data), GRANT), null)
  }
  assert.deepEqual(filterEvent(event('system', 'previews', { opened: { ...change('a'), port: 5000 } }), GRANT).data, { opened: change('a') })
  for (const data of [{ id: 'b', name: 'b' }, null]) assert.equal(filterEvent(event('lobby', 'rooms', data), GRANT), null)
  for (const id of ['b', null]) assert.equal(filterEvent(event('lobby', 'notice', noticeData('done', id)), GRANT), null)
})

const answerDetails = { tool: 'codex', model: 'gpt-5.4', effort: 'high' }
const answered = { type: 'answered', text: 'Done.', at: 'T' }

test('a list and a page of a conversation carry named fields only', () => {
  const list = { conversations: [{ ...record('c'), root: '/secret' }, record('d', { open: false })], next: 'n', last: 'old', at: 7, extra: 1 }
  assert.deepEqual(filterAnswer('roomConversations', list, GRANT), { conversations: [record('c'), record('d', { open: false })], next: 'n', last: 'old', at: 7 })
  const frame = (id, data, more) => ({ id, at: 'T', stream: 'room:a', kind: 'frame', data, ...more })
  const parts = [{ messages: ['q'], text: 'Half' }]
  const page = open => ({
    conversation: { ...record('c', { open }), root: '/secret' }, next: null, at: 9, extra: 1, told: ['y'],
    turns: [{ id: 't', at: 'T', request: 'q', provider: 'secret', answer: 'a', answerDetails, account: 'secret' }, { id: 'u', request: 'q', ended: 'cut', told: ['x'] }, { id: 'v', request: 'q', ended: 'stopped', written: 'Half', parts, answerDetails, completedAnswers: 1, account: 'secret' }],
    standing: [frame(1, { type: 'ready', waiting: true, model: 'secret' }), frame(2, { type: 'models' }), frame(3, { ...answered, answerDetails })],
    frames: [frame(4, { type: 'notice', text: 'x', private: true }), frame(5, { type: 'notice', text: 'x', account: 'secret' }, { conversation: 'c' })],
  })
  const shown = open => ({
    conversation: record('c', { open }), next: null, at: 9, told: ['y'],
    turns: [{ id: 't', at: 'T', request: 'q', answer: 'a' }, { id: 'u', request: 'q', ended: 'cut', told: ['x'] }, { id: 'v', request: 'q', ended: 'stopped', written: 'Half', parts }],
    standing: [frame(1, { type: 'ready', waiting: true }, { conversation: 'c' }), frame(3, answered, { conversation: 'c' })], frames: [frame(5, { type: 'notice', text: 'x' }, { conversation: 'c' })],
  })
  for (const open of [true, false]) assert.deepEqual(filterAnswer('roomConversation', page(open), GRANT), shown(open))
  // The lobby gives nothing of a closed one.
  assert.deepEqual(filterAnswer('lobbyConversations', { ...list, last: 'd' }, READER), { conversations: [record('c')], next: null, last: null, at: 7 })
  assert.deepEqual(filterAnswer('lobbyConversation', page(true), READER), shown(true))
  assert.equal(filterAnswer('lobbyConversation', page(false), READER), null)
})

test('an event names its conversation, and the lobby gives those of its open ones only', () => {
  const frame = { type: 'notice', text: 'x' }
  for (const [kind, data] of [['frame', frame], ['conversations', record('c')]]) {
    assert.equal(filterEvent(event('room:a', kind, data, 1, 'c'), GRANT).conversation, 'c')
    assert.equal(filterEvent(event('room:b', kind, data, 1, 'c'), READER, OPEN), null)
    assert.deepEqual(filterEvent(event('lobby', kind, data, 1, 'c'), READER, OPEN), event('lobby', kind, data, 1, 'c'))
    assert.equal(filterEvent(event('lobby', kind, data, 1, 'c'), GRANT, OPEN), null)
    assert.equal(filterEvent(event('lobby', kind, data, 1, 'c'), READER), null)
  }
  assert.equal(filterEvent(event('lobby', 'frame', frame, 1, 'd'), READER, OPEN), null)
  assert.equal(filterEvent(event('lobby', 'frame', frame), READER, OPEN), null)
  const closed = event('lobby', 'conversations', record('d', { open: false }), 1, 'd')
  assert.equal(filterEvent(closed, READER, OPEN), null)
  // The event that closes a tab says only that, and only to a reader of the lobby.
  assert.deepEqual(filterEvent(closed, READER, OPEN, true).data, { id: 'd', open: false })
  assert.equal(filterEvent(closed, GRANT, OPEN, true), null)

  const told = { ...noticeData('done'), conversation: { id: 'c', title: 't', root: '/secret' } }
  assert.deepEqual(filterEvent(event('lobby', 'notice', told), GRANT).data, { ...shownNotice('done'), conversation: { id: 'c', title: 't' } })
  assert.equal(filterEvent(event('lobby', 'notice', { ...told, project: { id: 'b', name: 'b' } }), GRANT), null)
  const asked = { ...request('a', 'waiting'), conversation: 'c' }
  assert.deepEqual(filterEvent(event('room:a', 'rights', { ...asked, ...secret, external: true }, 1, 'c'), GRANT), event('room:a', 'rights', asked, 1, 'c'))
  assert.deepEqual(filterAnswer('rights', { requests: [{ ...asked, ...secret }] }, GRANT), { requests: [asked] })
})

test('every notice kind is decided', () => {
  assert.deepEqual([...NOTICE_SHOWN, ...NOTICE_HIDDEN].sort(), [...CONTRACT.noticeKinds].sort())
  for (const kind of NOTICE_SHOWN) assert.deepEqual(filterEvent(event('lobby', 'notice', noticeData(kind)), GRANT).data, shownNotice(kind))
  for (const kind of [...NOTICE_HIDDEN, 'unknown']) assert.equal(filterEvent(event('lobby', 'notice', noticeData(kind)), READER), null)
})

test('the lobby conversation needs the grant, and no frame shows accounts or settings', () => {
  const frame = { type: 'progress', text: 'x' }
  assert.equal(filterEvent(event('lobby', 'frame', frame, 1, 'c'), GRANT, OPEN), null)
  assert.deepEqual(filterEvent(event('lobby', 'frame', frame, 1, 'c'), READER, OPEN).data, frame)
  const cut = (stream, data) => filterEvent(event(stream, 'frame', data, 1, 'c'), READER, OPEN)?.data
  for (const stream of ['lobby', 'room:a']) {
    assert.deepEqual(cut(stream, { type: 'answer', text: 't', error: true, approval: null, setting: { key: 'agents' }, learned: { id: 'c', line: 'l', days: [] }, model: 'm', tool: 'codex', cache: { at: 1, minutes: 60 }, failure: { account: 'secret' } }),
      { type: 'answer', text: 't', error: true, approval: null })
    const ended = { type: 'answer', text: 'Request stopped.', error: true, stopped: true, written: 'Half', parts: [{ messages: ['q'], text: 'Half' }] }
    assert.deepEqual(cut(stream, { ...answered, answerDetails }), answered)
    assert.deepEqual(cut(stream, { ...ended, model: 'secret', answerDetails, completedAnswers: 1 }), ended)
    assert.deepEqual(cut(stream, { type: 'ready', images: { count: 4 }, waiting: true, provider: 'x', model: 'm', access: 'bypass' }),
      { type: 'ready', images: { count: 4 }, waiting: true })
    assert.deepEqual(cut(stream, { type: 'plan', snapshot: { plan: { steps: ['s'], completed: 0 }, work: null, check: null, setting: { key: 'agents' } } }),
      { type: 'plan', snapshot: { plan: { steps: ['s'], completed: 0 }, work: null, check: null } })
    assert.deepEqual(cut(stream, { type: 'notice', text: 't' }), { type: 'notice', text: 't' })
    const stopFailed = { type: 'run', state: 'working', status: null, stopFailed: true, stopReason: 'r' }
    assert.deepEqual(cut(stream, { ...stopFailed, account: 'secret' }), stopFailed)
    assert.equal(cut(stream, { type: 'notice', text: 'This conversation stays on m.', private: true }), undefined)
    for (const type of ['setup', 'models', 'choices', 'monitor', 'unknown', undefined]) assert.equal(cut(stream, { type, result: {} }), undefined, String(type))
  }
})

test('the options of a question and a passed message are shown with their named fields only', () => {
  for (const stream of ['lobby', 'room:a']) {
    const cut = data => filterEvent(event(stream, 'frame', data, 1, 'c'), READER, OPEN).data
    assert.deepEqual(cut({ type: 'answer', text: 't', choices: ['yes', 'no'], error: false, approval: null, canShare: true }),
      { type: 'answer', text: 't', choices: ['yes', 'no'], error: false, approval: null })
    const several = { type: 'answer', text: 't', choices: ['one', 'two'], several: true, error: false, approval: null }
    assert.deepEqual(cut({ ...several, canShare: true }), several)
    for (const passed of [{ id: 'p1', text: 'more' }, { id: 'p1', read: true }, { id: 'p1', read: true, written: 'Half' }, { id: 'p1', returned: true }]) {
      assert.deepEqual(cut({ type: 'passed', ...passed, account: 'secret' }), { type: 'passed', ...passed })
    }
  }
})

test('a replay reads the streams of the scope, whatever the request names', () => {
  assert.deepEqual(streamsFor(GRANT), ['lobby', 'system', 'room:a'])
  assert.deepEqual(streamsFor(GRANT, 'room:a,room:b,other,*'), ['room:a'])
  for (const requested of ['', 'room:b', 'room:']) assert.deepEqual(streamsFor(GRANT, requested), [])
  // `after` only moves the start: the same filter stands behind any position.
  const journal = [event('room:b', 'frame', { type: 'notice', text: 'x' }, 1), event('system', 'accounts', {}, 2), event('room:a', 'frame', { type: 'notice', text: 'x' }, 3)]
  for (const after of [0, 1, 2]) {
    assert.deepEqual(journal.filter(({ id }) => id > after).map(entry => filterEvent(entry, GRANT)).filter(Boolean).map(({ id }) => id), [3])
  }
})

test('a publish card is read with its commit, subject, count and state, and without its commands', () => {
  // A field that the server adds later stays on the server, a saved value among them.
  const more = { commands: COMMANDS_ASKED, values: { KEY: 'saved value' } }
  const states = CONTRACT.liveRequestStates
  const answer = filterAnswer('liveRequests', { requests: [...states.map(state => publishRequest(state, more)), publishRequest('waiting', { ...more, project: 'b' })] }, GRANT)
  assert.deepEqual(answer, { requests: states.map(state => publishRequest(state)) })
  for (const state of states) {
    assert.deepEqual(filterEvent(event('room:a', 'publish', publishRequest(state, more), 1, 'c'), GRANT), event('room:a', 'publish', publishRequest(state), 1, 'c'))
  }
  assert.equal(filterEvent(event('room:b', 'publish', publishRequest('waiting', more)), GRANT), null)
})

test('every Live route is refused for an external session, the answer of a publish card too', () => {
  const live = Object.entries(CONTRACT.routes).filter(([name, { path }]) => name !== 'liveRequests' && /^\/api\/rooms\/:id\/live(\/|$)/.test(path))
  assert.ok(live.some(([name]) => name === 'answerLiveRequest'))
  for (const [name, { method, path }] of live) assert.equal(allowRoute(method, pathOf(path), READER), null, name)
})

test('the listener\'s own routes are named, and a reconnect request needs no session and is no action of the owner', () => {
  const own = Object.fromEntries(Object.entries(CONTRACT.externalRoutes).map(([name, { method, path }]) => [name, allowOwn(method, path)]))
  assert.deepEqual(own, {
    session: { name: 'session', action: false, session: false },
    enter: { name: 'enter', action: false, session: false },
    reconnect: { name: 'reconnect', action: false, session: false },
    logout: { name: 'logout', action: false, session: false },
    touch: { name: 'touch', action: true, session: true },
  })
  const { method, path } = CONTRACT.externalRoutes.reconnect
  for (const other of ['GET', 'HEAD', 'DELETE', 'PUT']) assert.equal(allowOwn(other, path), null)
  assert.equal(allowOwn(method, `${path}/x`), null)
  for (const grant of [GRANT, READER]) assert.equal(allowRoute(method, path, grant), null)
  for (const name of ['removeExternalRight', 'removeExternalRights']) {
    assert.equal(allowRoute(CONTRACT.routes[name].method, pathOf(CONTRACT.routes[name].path), READER), null)
  }
})
