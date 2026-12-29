// What a version from before the rename of the module files and this one read of each other by file name (WEB-59).
// Upgrade: an older process reads this version's files, and five stay under their former names for it.
// Return: a process of this version reads an older version's files, and three reads try the former name second.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ENV, readEnv, underBothNames } from '../src/env-names.mjs'
import { deliversWaiting } from '../src/host-promote.mjs'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const CONVERSATION = '11111111-2222-4333-8444-555555555555'
const load = (src, name) => import(pathToFileURL(path.join(src, `${name}.mjs`)).href)
const notice = project => ({ signIn: { tool: 'claude', account: 'default', project }, conversation: CONVERSATION })

async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gusta-bridges-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('return: the watcher reads what an older package delivers under the former file name', async t => {
  const root = await folder(t), delivers = () => deliversWaiting(path.join(root, 'bin/gusta.mjs'), fs)
  const put = (file, text) => fs.writeFile(path.join(root, file), text)
  await fs.mkdir(path.join(root, 'src'))
  await put('package.json', '{}')
  assert.equal(await delivers(), false)
  await put('src/hyper-waiting.mjs', 'export function keptMessages() {}\n')
  assert.equal(await delivers(), 'messages')
  await put('src/hyper-waiting.mjs', 'export function keptMessages() {}\nexport function heldFrames({ env, name }) {}\n')
  assert.equal(await delivers(), 'owner')
  await put('src/editor-chat.mjs', 'export const waitingFrame = ({ author }) => ({ author })\n')
  assert.equal(await delivers(), true)
  // The new name comes first.
  await put('src/web-waiting.mjs', 'export function keptMessages() {}\n')
  assert.equal(await delivers(), 'messages')
})

// The modules a run imports late, by their former and by their new file name, each with what the run uses of it.
const FORMER = { contract: 'hyper-contract', channel: 'hyper-project-channel', cli: 'hyper-cli' }
const RENAMED = { contract: 'web-contract', channel: 'web-project-channel', cli: 'web-cli' }
const LATE = {
  contract: `export const CONTRACT = { projectRoutes: { accounts: '/project/accounts' }, localRoutes: { accounts: '/local/accounts' } }
    export const conversationOfEnv = env => env.GUSTA_HYPER_CONVERSATION
    export const projectId = () => 'one'
    export const serverFile = env => env.SERVER_FILE`,
  channel: `export const sent = []
    export const callProject = async (route, body, { env }) => { sent.push([route, body, env.GUSTA_HYPER_PROJECT_TOKEN]) }`,
  cli: `export const sent = []
    export const callLocal = async (route, body) => { sent.push([route, body]) }`,
}

test('return: a run whose copy was replaced by an older one announces accounts and finds the server through the former names', async t => {
  const under = (names, text = module => LATE[module]) => Object.keys(LATE).map(module => [`${names[module]}.mjs`, text(module)])
  const copies = [
    [FORMER, under(FORMER)],
    // The new name comes first.
    [RENAMED, [...under(RENAMED), ...under(FORMER, () => "throw new Error('read under the former name')")]],
  ]
  for (const [names, modules] of copies) {
    // The run holds this version's core files in memory. The rest of the folder is the other version's.
    const src = path.join(await folder(t), 'src'), SERVER_FILE = path.join(src, 'server.json')
    await fs.cp(SRC, src, { recursive: true, filter: file => !/^(?:hyper|web|host|publish)-/.test(path.basename(file)) })
    for (const [file, text] of modules) await fs.writeFile(path.join(src, file), text)
    const { announceSignIn } = await load(src, 'loop-control'), { webServes } = await load(src, 'usage-read')

    const env = underBothNames({ [ENV.mark]: '1', [ENV.token]: 'secret', [ENV.conversation]: CONVERSATION })
    await announceSignIn({ tool: 'claude' }, { env })
    assert.deepEqual((await load(src, names.channel)).sent, [['/project/accounts', notice(undefined), 'secret']])
    await announceSignIn({ tool: 'claude' }, { env, lobby: true })
    assert.deepEqual((await load(src, names.cli)).sent, [['/local/accounts', notice(null)]])

    assert.equal(await webServes({ env: { SERVER_FILE } }), false)
    await fs.writeFile(SERVER_FILE, '{}')
    assert.equal(await webServes({ env: { SERVER_FILE } }), true)
  }
})

// The names each kept file exported when its module moved (T665). An older version may ask for any of them.
const KEPT = {
  'hyper-cli': 'callLocal hyperCLI runModule',
  'hyper-contract': 'CLIENT_DIST COMMAND_GROUPS CONTRACT HYPER_COMMANDS INBOX_VIEW INSTANCE_ENV LOCAL_TOKEN_HEADER PROJECT_ENV PROJECT_TOKEN_HEADER RIGHTS_FINISHED ' +
    'SERVICES SIGN_IN_SIDES THEMES clientBuild conversationOfEnv hyperStateDir loadModule notHosting ownerDir projectId serverFile',
  'hyper-project-channel': 'callProject',
  'hyper-upgrade': 'UPGRADE UpgradeRefusal create discardUpgradeCandidate installArguments migrateAdditions previousVersionFile readUpgradeCandidate readUpgradeRun ' +
    'recordReporter removeOlderVersions reportMove routes teller upgradeBackupFile upgradeCLI upgradeCandidateFile upgradeReportFile upgradeRunFile versionRoot writeRecord',
  'hyper-waiting': 'heldDecision heldFile heldFrames keptMessages leaveAsCut proposalGone waitingFile',
}
// The names the modules have since given up, each with the one it took. The kept file exports the former name as an alias.
const ALIASES = [
  ['hyper-cli', 'hyperCLI', 'web-cli', 'webCLI'],
  ['hyper-contract', 'HYPER_COMMANDS', 'web-contract', 'WEB_COMMANDS'],
  ['hyper-contract', 'hyperStateDir', 'web-contract', 'webStateDir'],
]

test('upgrade: five files stay under their former names, each with every name it exported when its module moved', async () => {
  assert.deepEqual((await fs.readdir(SRC)).filter(file => file.startsWith('hyper-')).sort(), Object.keys(KEPT).map(name => `${name}.mjs`))
  for (const [kept, names] of Object.entries(KEPT)) {
    const exported = await load(SRC, kept)
    assert.deepEqual(names.split(' ').filter(name => !(name in exported)), [], kept)
  }
  for (const [kept, former, module, name] of ALIASES) {
    const value = (await load(SRC, module))[name]
    assert.ok(value, name)
    assert.equal((await load(SRC, kept))[former], value, former)
  }
})

test('upgrade: an older version moves the additions with the new package and reads that it delivers what waited', async t => {
  const { migrateAdditions } = await load(SRC, 'hyper-upgrade')
  const owner = { migrationData: async () => ({ additions: [], files: {}, backup: {}, disabledThemeTokens: [] }), setDisabledThemeTokens: async () => {} }
  const { additions, changed } = await migrateAdditions({ owner })
  assert.deepEqual([additions, changed], [[], false])

  // The older watcher reads the text alone. The line it looks for declares the function that moved.
  assert.match(await fs.readFile(path.join(SRC, 'hyper-waiting.mjs'), 'utf8'), /^export function heldFrames\b/m)
  const options = { env: { XDG_STATE_HOME: await folder(t) }, name: 'rooms' }
  await fs.mkdir(path.join(options.env.XDG_STATE_HOME, 'gusta/hyper'), { recursive: true })
  ;(await load(SRC, 'hyper-waiting')).heldFrames(options).add('one', { body: {} })
  assert.deepEqual((await load(SRC, 'web-waiting')).heldFrames(options).keys(), ['one'])
})

// `announceAccounts` of an older version (src/loop-control.mjs), without the catch that hides a failure and without its
// time limit. `token` is how a version looks for its channel.
async function olderAnnounce(token, body, { env, lobby = false }) {
  const contract = await load(SRC, 'hyper-contract'), { CONTRACT, conversationOfEnv } = contract
  const channel = !lobby && Boolean(token(env, contract))
  const send = channel ? (await load(SRC, 'hyper-project-channel')).callProject : (await load(SRC, 'hyper-cli')).callLocal
  const conversation = conversationOfEnv(env)
  await send(CONTRACT[channel ? 'projectRoutes' : 'localRoutes'].accounts, { ...body(lobby ? null : undefined), ...(conversation && { conversation }) }, { env })
}

test('upgrade: a run of an older version, which has the former variable names alone, announces accounts and finds the server', async t => {
  const requests = []
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push([request.url, request.headers['x-gusta-project'] ?? request.headers['x-gusta-local'], JSON.parse(Buffer.concat(chunks))])
    response.end('{}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const control = { host: '127.0.0.1', port: server.address().port }, XDG_STATE_HOME = await folder(t)
  const env = {
    XDG_STATE_HOME, GUSTA_HYPER: '1', GUSTA_HYPER_PROJECT: 'one', GUSTA_HYPER_PROJECT_TOKEN: 'secret',
    GUSTA_HYPER_CONTROL: `http://${control.host}:${control.port}`, GUSTA_HYPER_CONVERSATION: CONVERSATION,
  }
  const { CONTRACT, INSTANCE_ENV, PROJECT_ENV, serverFile } = await load(SRC, 'hyper-contract')
  assert.deepEqual([PROJECT_ENV, INSTANCE_ENV], [
    { token: 'GUSTA_HYPER_PROJECT_TOKEN', control: 'GUSTA_HYPER_CONTROL', project: 'GUSTA_HYPER_PROJECT', conversation: 'GUSTA_HYPER_CONVERSATION' },
    'GUSTA_HYPER_INSTANCE',
  ])

  // The check for a server, as an older version has it.
  const serves = () => fs.access(serverFile({ XDG_STATE_HOME })).then(() => true, () => false)
  assert.equal(await serves(), false)
  await fs.mkdir(path.join(XDG_STATE_HOME, 'gusta/hyper'), { recursive: true })
  await fs.writeFile(path.join(XDG_STATE_HOME, 'gusta/hyper/server.json'), JSON.stringify({ control, localToken: 'own' }))
  assert.equal(await serves(), true)

  // 0.30.1 takes the names of the variables from the contract module, and the commit before the rename has them itself.
  for (const token of [(env, { PROJECT_ENV }) => env[PROJECT_ENV.token], env => readEnv(env, ENV.token)]) {
    const body = project => ({ signIn: { tool: 'claude', account: 'default', project } })
    await olderAnnounce(token, body, { env })
    await olderAnnounce(token, body, { env, lobby: true })
    const [own, lobby] = [undefined, null].map(project => JSON.parse(JSON.stringify(notice(project))))
    assert.deepEqual(requests.splice(0), [[CONTRACT.projectRoutes.accounts, 'secret', own], [CONTRACT.localRoutes.accounts, 'own', lobby]])
  }
})
