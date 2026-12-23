import { test } from 'node:test'
import assert from 'node:assert/strict'
import { containerStatus, prepareContainers } from '../src/hyper-containers.mjs'

const ok = stdout => ({ code: 0, stdout: stdout ?? '', stderr: '' })
const no = () => ({ code: 1, stdout: '', stderr: 'not available' })
function fixture() {
  const state = { subuid: 'other:100000:65536\n', subgid: 'other:100000:65536\n', maps: false, linger: false, daemon: false, actions: [] }
  const users = { inspectUsers: async () => ({ project: { uid: 991 }, problems: [] }), asProjectUser: async argv => ['sudo', '-n', '-u', 'gusta-work', '--', ...argv] }
  const call = async (cmd, args) => {
    if (cmd === 'cat') return ok(state[args[0].split('/').pop()])
    if (cmd === 'which') return state.maps ? ok() : no()
    if (cmd === 'loginctl') return ok(state.linger ? 'yes' : 'no')
    if (cmd === 'sudo' && args.includes('docker')) return state.daemon ? ok('["name=rootless"]') : no()
    state.actions.push([cmd, ...args])
    if (args.includes('usermod')) { const kind = args.includes('--add-subuids') ? 'subuid' : 'subgid'; state[kind] += 'gusta-work:165536:65536\n' }
    else if (args.includes('apt-get')) state.maps = true
    else if (args.includes('enable-linger')) state.linger = true
    else if (args.includes('dockerd-rootless-setuptool.sh')) state.daemon = true
    else throw Error(`Unexpected ${cmd} ${args.join(' ')}`)
    return ok()
  }
  return { state, call, users, uid: 42 }
}
test('prepare provisions rootless prerequisites in order and is idempotent', async () => {
  const f = fixture()
  assert.equal((await containerStatus(f)).ready, false)
  assert.equal((await prepareContainers(f)).ready, true)
  assert.deepEqual(f.state.actions.map(a => a.includes('usermod') ? a[3] : a.includes('apt-get') ? 'uidmap' : a.includes('loginctl') ? 'linger' : 'setup'), ['--add-subuids', '--add-subgids', 'uidmap', 'linger', 'setup'])
  assert.equal((await containerStatus(f)).socket, '/run/user/991/docker.sock')
  assert.equal(f.state.actions.some(a => a.includes('docker') && a.includes('-aG')), false)
  f.state.actions.length = 0
  assert.equal((await prepareContainers(f)).ready, true)
  assert.deepEqual(f.state.actions, [])
})
test('refuses unsafe group membership before changes', async () => {
  const f = fixture()
  f.users.inspectUsers = async () => ({ project: { uid: 991 }, problems: [{ en: 'Remove docker group membership.' }] })
  await assert.rejects(prepareContainers(f), /Remove docker group/)
  assert.deepEqual(f.state.actions, [])
})
