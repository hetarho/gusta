import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ARTIFACT, EXTERNAL_TOKEN_VARIABLE, PROXY, configure, dropCertificate, ensureProxy, listenAddresses, refresh, remove, waitCertificate, writtenAddresses } from '../src/publish-proxy.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import { connectedSites, siteFiles } from '../src/publish-sites.mjs'

const TOKEN = 'made-up-token-0123456789-0123456789-abcd'
const MANAGED = '/usr/local/lib/gusta-preview-proxy/caddy'
const OWNER = '/usr/local/bin/caddy'
const CONFIG = '/etc/gusta-preview-proxy/Caddyfile'
const UNIT = '/etc/systemd/system/gusta-preview-proxy.service'
const TOKEN_FILE = '/home/gusta/.config/gusta/hyper-dns-token'
const GOOD = { modules: 'http.handlers.reverse_proxy\ndns.providers.cloudflare\n', version: 'v2.11.9 h1:x\n', build: 'dep\tgithub.com/caddy-dns/cloudflare\tv0.2.4\th1:y\n' }
const BUILDS = { x64: Buffer.from('proxy binary for x64'), arm64: Buffer.from('proxy binary for arm64') }
const bytes = BUILDS.x64
const sha256 = content => createHash('sha256').update(content).digest('hex')
const pinned = digest => ({
  caddy: 'v2.11.9', module: 'github.com/caddy-dns/cloudflare', moduleVersion: 'v0.2.4',
  release: 'preview-proxy-9', base: 'https://downloads.example.com/releases/download',
  assets: Object.fromEntries(Object.entries(BUILDS).map(([arch, content]) => [arch, { name: `proxy-linux-${arch}`, sha256: digest(content) }])),
})
const artifact = pinned(sha256)
const preview = { base: 'preview.example.com', port: 18081, tokenFile: TOKEN_FILE }
const input = { preview }
const EXTERNAL_FILE = '/home/gusta/.config/gusta/hyper-external-dns-token'
const external = { host: 'home.example.net', port: 4603, tokenFile: EXTERNAL_FILE }
const wait = { name: 'check.preview.example.com' }

// A machine in memory: files by path, the commands sent and what each present binary answers.
function machine({ binaries = {}, downloaded = GOOD, journal = '', fail, listing = { code: 0, stdout: '' } } = {}) {
  const files = new Map(Object.keys(binaries).map(file => [file, 'owner binary']))
  files.set(TOKEN_FILE, `CF_API_TOKEN=${TOKEN}\n`)
  files.set(EXTERNAL_FILE, `${EXTERNAL_TOKEN_VARIABLE}=${TOKEN}\n`)
  const answers = { ...binaries }, commands = [], fetched = []
  let clock = 0
  const missing = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) }
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const deps = {
    artifact, platform: 'linux', arch: 'x64', user: 'gusta',
    now: () => clock, sleep: async ms => { clock += ms },
    fetch: async (url, options) => {
      assert.equal(options.redirect, 'follow')
      fetched.push(url)
      return new Response(BUILDS[url.split('-').at(-1)])
    },
    fs: {
      access: async file => { if (![...files.keys()].some(known => known === file || known.startsWith(`${file}/`))) missing() },
      mkdtemp: async prefix => `${prefix}1`,
      readFile: async file => files.has(file) ? files.get(file) : missing(),
      writeFile: async (file, content) => { files.set(file, content) },
      rm: async dir => { for (const file of files.keys()) if (file.startsWith(`${dir}/`)) files.delete(file) },
    },
    run: async (command, args) => {
      commands.push([command, ...args].join(' '))
      if (command === 'grep') {
        const [flags, pattern, file] = args
        assert.equal(flags, '-Eqsx')
        const found = (files.get(file) ?? '').split('\n').some(line => new RegExp(`^(?:${pattern})$`).test(line))
        return { code: found ? 0 : 1, stdout: '', stderr: '' }
      }
      if (command === 'ss') return { stderr: '', ...listing }
      if (command !== 'sudo') {
        const answer = files.has(command) && answers[command]
        if (!answer) return { code: 1, stdout: '', stderr: '' }
        return ok({ 'list-modules': answer.modules, version: answer.version, 'build-info': answer.build }[args[0]])
      }
      const [, name, ...rest] = args
      if (fail?.(args.slice(1).join(' '))) return { code: 1, stdout: '', stderr: `bad ${TOKEN}` }
      if (name === 'install') {
        const [from, to] = rest.slice(-2)
        files.set(to, files.get(from))
        if (path.basename(to) === 'caddy') answers[to] = downloaded
      }
      if (name === 'rm') for (const file of rest) files.delete(file)
      return ok(name === 'journalctl' ? journal : '')
    },
  }
  return { deps, files, commands, fetched, changes: () => commands.filter(line => line.startsWith('sudo') && !line.includes('journalctl')) }
}

test('the default artifact is the pin file, with one asset per architecture', () => {
  assert.deepEqual(ARTIFACT, JSON.parse(readFileSync(new URL('../src/publish-proxy-artifact.json', import.meta.url), 'utf8')))
  assert.deepEqual(Object.keys(ARTIFACT), ['caddy', 'module', 'moduleVersion', 'go', 'release', 'base', 'assets'])
  assert.deepEqual(Object.keys(ARTIFACT.assets), ['x64', 'arm64'])
  // Recording a digest changes its value and nothing else, so both states pass here.
  for (const asset of Object.values(ARTIFACT.assets)) assert.match(String(asset.sha256), /^(null|[0-9a-f]{64})$/)
})

test('a missing proxy or module is downloaded, checked and installed; a complete one is left alone', async () => {
  for (const arch of ['x64', 'arm64']) {
    for (const binaries of [{}, { [OWNER]: { ...GOOD, modules: 'http.handlers.reverse_proxy\n' } }]) {
      const m = machine({ binaries })
      assert.deepEqual(await ensureProxy({ ...m.deps, arch }), { ok: true })
      assert.deepEqual(m.fetched, [`https://downloads.example.com/releases/download/preview-proxy-9/proxy-linux-${arch}`])
      assert.equal(m.changes().length, 1)
      assert.match(m.changes()[0], new RegExp(`^sudo -n install -D -o root -g root -m 0755 \\S+ ${MANAGED}$`))
      assert.deepEqual(m.files.get(MANAGED), BUILDS[arch])
    }
  }
  const m = machine({ binaries: { [OWNER]: GOOD } })
  assert.deepEqual(await ensureProxy(m.deps), { ok: true })
  assert.deepEqual([m.fetched, m.changes()], [[], []])
})

test('a download that fails the check is never run or kept', async () => {
  const wrong = machine()
  const result = await ensureProxy({ ...wrong.deps, artifact: pinned(() => '0'.repeat(64)) })
  assert.equal(result.ok, false)
  assert.match(result.ownerOnly, /\/usr\/local\/bin\/caddy/)
  assert.deepEqual(wrong.changes(), [])
  assert.equal(wrong.commands.some(line => line.startsWith(`${MANAGED} version`) || line.startsWith(`${MANAGED} build-info`)), false)
  assert.equal(wrong.files.has(MANAGED), false)

  for (const downloaded of [{ ...GOOD, version: 'v2.0.0 h1:x\n' }, { ...GOOD, build: GOOD.build.replace('v0.2.4', 'v0.0.1') }, { ...GOOD, build: '' }, { ...GOOD, modules: '' }]) {
    const m = machine({ downloaded })
    const refused = await ensureProxy(m.deps)
    assert.equal(refused.ok, false)
    assert.match(refused.ownerOnly, /\/usr\/local\/bin\/caddy/)
    assert.equal(m.changes().at(-1), `sudo -n rm -f ${MANAGED}`)
    assert.equal(m.files.has(MANAGED), false)
  }
})

test('without a recorded digest or a named architecture nothing is requested and the owner is told what to do', async () => {
  const unrecorded = pinned(() => null)
  for (const [deps, reason] of [
    [{ artifact: unrecorded, arch: 'x64' }, /no trusted digest for x64/],
    [{ artifact: unrecorded, arch: 'arm64' }, /no trusted digest for arm64/],
    [{ arch: 'riscv64' }, /Linux x64 and arm64 only/],
    [{ artifact: undefined, arch: 'riscv64' }, /Linux x64 and arm64 only/],
    [{ platform: 'darwin' }, /Linux x64 and arm64 only/],
  ]) {
    const m = machine()
    const result = await ensureProxy({ ...m.deps, ...deps })
    assert.equal(result.ok, false)
    assert.match(result.reason, reason)
    assert.match(result.ownerOnly, /\/usr\/local\/bin\/caddy/)
    assert.deepEqual([m.fetched, m.changes()], [[], []])
  }
})

test('the configuration is one wildcard site that forwards to the preview listener only', async () => {
  const m = machine({ binaries: { [OWNER]: GOOD } })
  // Extra values a caller might hold never reach the text.
  const result = await configure({ ...input, controlPort: 4600, devPort: 4601, host: 'control.example.net' }, m.deps)
  assert.equal(result.ok, true)
  assert.match(result.ownerOnly, /443/)
  assert.equal(m.files.get(CONFIG), `{
    admin off
    auto_https disable_redirects
}

*.preview.example.com {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }
    reverse_proxy 127.0.0.1:18081
}
`)
  const unit = m.files.get(UNIT)
  assert.match(unit, /^User=gusta$/m)
  assert.match(unit, /^AmbientCapabilities=CAP_NET_BIND_SERVICE$/m)
  assert.ok(unit.includes(`ExecStart=${OWNER} run --envfile "${TOKEN_FILE}" --config ${CONFIG} --adapter caddyfile\n`))
  assert.deepEqual(m.changes().slice(-3), ['daemon-reload', 'enable gusta-preview-proxy.service', 'restart gusta-preview-proxy.service'].map(args => `sudo -n systemctl ${args}`))
})

test('on the private network the proxy listens on the other addresses only; without one the text stays the same', async () => {
  const interfaces = {
    lo: [{ address: '127.0.0.1' }, { address: '::1' }],
    eth0: [{ address: '203.0.113.7' }, { address: '2001:db8::7' }, { address: 'fe80::1' }],
    tailscale0: [{ address: '100.101.102.103' }, { address: 'fd7a:115c:a1e0::1' }, { address: '10.9.0.1' }],
    eth1: [{ address: '100.64.0.9' }],
  }
  const written = async bind => {
    const m = machine({ binaries: { [OWNER]: GOOD } })
    assert.equal((await configure({ ...input, bind }, m.deps)).ok, true)
    return m.files.get(CONFIG)
  }
  const text = await written(listenAddresses({ interfaces, excluded: ['100.101.102.103', 'FD7A:115C:A1E0:0::1'] }))
  // 10.9.0.1 and 100.64.0.9 look like the private network's, but the client did not report them.
  assert.ok(text.startsWith(`{
    admin off
    auto_https disable_redirects
    default_bind 127.0.0.1 [::1] 203.0.113.7 [2001:db8::7] 10.9.0.1 100.64.0.9
}
`), text)
  assert.deepEqual(listenAddresses({ interfaces: {}, excluded: ['100.101.102.103'] }), ['127.0.0.1'])
  assert.deepEqual(listenAddresses({ interfaces, excluded: [] }), [])
  assert.equal(await written([]), await written(undefined))
})

const IN_USE_LINE = 'Error: loading initial config: http app module: start: listening on :443: listen tcp 203.0.113.7:443: bind: address already in use\n'

// A connected server: the proxy installed and configured for `bind`, its commands forgotten.
async function serving(bind, { fail, ...options } = {}) {
  let failing = false
  const m = machine({ binaries: { [OWNER]: GOOD }, ...options, fail: line => failing && fail?.(line) })
  assert.equal((await configure({ ...input, bind }, m.deps)).ok, true)
  failing = true
  m.commands.length = 0
  m.writes = []
  const write = m.deps.fs.writeFile
  m.deps.fs.writeFile = async (file, content) => { m.writes.push(path.basename(file)); await write(file, content) }
  return m
}
const worked = addresses => async () => addresses
const systemctl = m => m.commands.filter(line => line.includes('systemctl')).map(line => line.replace('sudo -n systemctl ', ''))
const UNIT_NAME = 'gusta-preview-proxy.service'
const APPLIED = ['daemon-reload', `enable ${UNIT_NAME}`, `restart ${UNIT_NAME}`]

test('a refresh with other addresses writes the configuration and restarts the proxy once', async () => {
  const m = await serving([])
  assert.deepEqual(await refresh({ ...input, bind: worked(['127.0.0.1', '203.0.113.7']) }, m.deps), { ok: true, changed: true })
  assert.match(m.files.get(CONFIG), /default_bind 127\.0\.0\.1 203\.0\.113\.7\n/)
  assert.deepEqual(systemctl(m), APPLIED)
})

test('a refresh with the same addresses writes nothing, and without a configuration asks for no address', async () => {
  const same = await serving(['127.0.0.1', '203.0.113.7'])
  assert.deepEqual(await refresh({ ...input, bind: worked(['127.0.0.1', '203.0.113.7']) }, same.deps), { ok: true, changed: false })
  assert.deepEqual([same.writes, same.commands], [[], []])
  const none = machine({ binaries: { [OWNER]: GOOD } })
  assert.deepEqual(await refresh({ ...input, bind: () => assert.fail('asked') }, none.deps), { ok: true, changed: false })
  assert.deepEqual([none.files.has(CONFIG), none.commands], [false, []])
})

test('a refresh without an address keeps a limited configuration: no write and no command', async () => {
  const m = await serving(['127.0.0.1', '203.0.113.7'])
  const previous = m.files.get(CONFIG)
  // What listenAddresses answers while the private network's client reports no address.
  const bind = worked(listenAddresses({ interfaces: { eth0: [{ address: '203.0.113.7' }] }, excluded: [] }))
  assert.deepEqual(await refresh({ ...input, bind }, m.deps), { ok: true, changed: false })
  assert.equal(m.files.get(CONFIG), previous)
  assert.match(previous, /default_bind 127\.0\.0\.1 203\.0\.113\.7\n/)
  assert.deepEqual([m.writes, m.commands], [[], []])
})

test('a refresh that fails puts the previous text back and keeps the proxy enabled only if it restarts', async () => {
  const bind = worked(['127.0.0.1', '203.0.113.7'])
  for (const [broken, after] of [
    // The restart with the new text fails, the one with the previous text works.
    [n => n === 1, [...APPLIED, `restart ${UNIT_NAME}`]],
    [() => true, [...APPLIED, `restart ${UNIT_NAME}`, `disable --now ${UNIT_NAME}`]],
  ]) {
    let restarts = 0
    const m = await serving([], { journal: IN_USE_LINE, fail: line => line.startsWith('systemctl restart') && broken(++restarts) })
    const previous = m.files.get(CONFIG)
    const result = await refresh({ ...input, bind }, m.deps)
    assert.equal(result.ok, false)
    assert.match(result.reason, /443/)
    assert.equal(m.files.get(CONFIG), previous)
    assert.deepEqual(systemctl(m), after)
  }
  // A step before the restart fails: the running proxy is left alone and the next start tries again.
  const early = await serving([], { fail: line => line === 'systemctl daemon-reload' })
  const previous = early.files.get(CONFIG)
  assert.equal((await refresh({ ...input, bind }, early.deps)).ok, false)
  assert.equal(early.files.get(CONFIG), previous)
  assert.deepEqual(systemctl(early), ['daemon-reload'])
})

test('values that could add another site or upstream are refused before anything is written', async () => {
  const broken = [{ port: '18081 127.0.0.1:4600' }, { port: 0 }, { tokenFile: '/x\nUser=root' }]
  const names = ['a.example.com {\n}\nb.example.com', 'example.com, *.example.net']
  for (const bad of [
    ...[...names.map(base => ({ base })), ...broken].map(change => ({ preview: { ...preview, ...change } })),
    ...[...names.map(host => ({ host })), ...broken].map(change => ({ external: { ...external, ...change } })),
    { preview: undefined }, { bind: ['127.0.0.1', '::1]\n}'] }, { bind: ['example.com'] },
  ]) {
    const m = machine({ binaries: { [OWNER]: GOOD } })
    assert.equal((await configure({ ...input, ...bad }, m.deps)).ok, false)
    assert.deepEqual(m.changes(), [])
  }
})

test('the token stays in its file: no configuration, unit, command or reason carries it', async () => {
  const journal = `Error: loading: API token '${TOKEN}' appears invalid\n`
  const m = machine({ binaries: { [OWNER]: GOOD }, journal, fail: line => line.startsWith('systemctl restart') })
  const refused = await configure(input, m.deps)
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /appears invalid/)
  assert.equal(m.changes().at(-1), 'sudo -n systemctl disable --now gusta-preview-proxy.service')
  const late = await waitCertificate(wait, { ...m.deps, probe: async () => false })
  for (const text of [m.files.get(CONFIG), m.files.get(UNIT), ...m.commands, refused.reason, late.reason]) assert.equal(text.includes(TOKEN), false)
  assert.match(m.files.get(UNIT), /^LogFilterPatterns=~API token$/m)
  assert.equal(m.files.get(TOKEN_FILE), `CF_API_TOKEN=${TOKEN}\n`)
})

test('a token the DNS module would print is refused silently before the proxy starts, on any systemd', async () => {
  for (const text of ['CF_API_TOKEN=short\n', `CF_API_TOKEN="${TOKEN}"\n`, `${JSON.stringify(TOKEN)}\n`, '']) {
    const m = machine({ binaries: { [OWNER]: GOOD } })
    m.files.set(TOKEN_FILE, text)
    const result = await configure(input, m.deps)
    assert.equal(result.ok, false)
    assert.equal(result.reason.includes('short') || result.reason.includes(TOKEN), false)
    assert.deepEqual(m.changes(), [])
  }
  const m = machine({ binaries: { [OWNER]: GOOD } })
  m.files.set(TOKEN_FILE, `CF_API_TOKEN=cfut_${'a'.repeat(48)}\n`)
  assert.equal((await configure(input, m.deps)).ok, true)
  // The unit repeats the check at every start, ahead of the proxy.
  const unit = m.files.get(UNIT)
  assert.ok(unit.indexOf('ExecStartPre=grep "-Eqsx" "CF_API_TOKEN=(') < unit.indexOf('ExecStart='))
  assert.match(unit, new RegExp(`^ExecStartPre=.* "${TOKEN_FILE}"$`, 'm'))
})

test('the certificate wait ends with the probe or with the last error line at the deadline', async () => {
  assert.deepEqual(PROXY, { certificateMs: 300_000, pollMs: 3000 })
  const m = machine({ journal: '{"level":"error","msg":"first"}\n{"level":"error","msg":"last"}\n{"level":"info","msg":"retrying"}\n' })
  const names = []
  const ready = await waitCertificate(wait, { ...m.deps, probe: async ({ servername }) => names.push(servername) === 3 })
  assert.deepEqual(ready, { ok: true })
  assert.deepEqual(names, Array(3).fill('check.preview.example.com'))
  assert.equal(m.deps.now(), 2 * PROXY.pollMs)

  const start = m.deps.now()
  assert.deepEqual(await waitCertificate(wait, { ...m.deps, probe: async () => false }), { ok: false, reason: '{"level":"error","msg":"last"}' })
  assert.equal(m.deps.now() - start, PROXY.certificateMs)
})

// Both failure paths: the proxy does not start, and the certificate does not come.
async function failures(options) {
  const m = machine({ binaries: { [OWNER]: GOOD }, ...options, fail: line => line.startsWith('systemctl restart') })
  const started = await configure(input, m.deps)
  assert.equal(m.changes().at(-1), 'sudo -n systemctl disable --now gusta-preview-proxy.service')
  const waited = await waitCertificate(wait, { ...m.deps, probe: async () => false })
  return { m, answers: [started, waited] }
}
const listed = lines => ({ code: 0, stdout: lines.map(line => `${line}\n`).join('') })
const row = (local, program = '') => `LISTEN 0      4096   ${local}    0.0.0.0:*    ${program}`

test('a port in use is named with its listening addresses, with the program where the listing shows one', async () => {
  const listing = listed([
    row('100.101.102.103%tailscale0:443'),
    row('[fd7a:115c:a1e0::1]%tailscale0:443'),
    row('203.0.113.7:443', 'users:(("web-server",pid=812,fd=6),("web-server",pid=813,fd=6))'),
    row('*:443', 'users:(("my secret program",pid=9,fd=3))'),
  ])
  const { answers } = await failures({ journal: IN_USE_LINE, listing })
  const reason = 'Port 443 is already in use on this server: 100.101.102.103%tailscale0:443, [fd7a:115c:a1e0::1]%tailscale0:443, 203.0.113.7:443 (web-server), *:443. Connect the domain again once the port is free.'
  assert.deepEqual(answers, Array(2).fill({ ok: false, inUse: true, reason }))

  const korean = await waitCertificate(wait, { ...machine({ journal: IN_USE_LINE.replace('tcp', 'udp'), listing }).deps, language: 'ko', probe: async () => false })
  assert.match(korean.reason, /443 포트를 이미 사용 중입니다: 100\.101/)

  const other = listed([row('text:443'), row('999.1.1.1:443'), row('203.0.113.7:8443'), 'unexpected output', ...Array.from({ length: 8 }, (_, n) => row(`10.0.0.${n}:443`))])
  const { answers: [bounded] } = await failures({ journal: IN_USE_LINE, listing: other })
  assert.equal(bounded.reason, `Port 443 is already in use on this server: ${[0, 1, 2, 3, 4, 5].map(n => `10.0.0.${n}:443`).join(', ')}. Connect the domain again once the port is free.`)

  // Another error, on this port or another, is quoted as before and nothing is listed.
  for (const line of ['Error: listen tcp :8443: bind: address already in use', 'Error: listen tcp :443: bind: permission denied']) {
    const { m, answers: quoted } = await failures({ journal: `${line}\n`, listing })
    assert.deepEqual(quoted, Array(2).fill({ ok: false, reason: line }))
    assert.equal(m.commands.some(command => command.startsWith('ss ')), false)
  }
})

test('a port in use without a usable listing still says so, with no empty list', async () => {
  const reason = 'Port 443 is already in use on this server. Connect the domain again once the port is free.'
  for (const listing of [{ code: 127, stdout: '' }, { code: 1, stdout: row('203.0.113.7:443') }, listed([]), listed(['unexpected output'])]) {
    const { answers } = await failures({ journal: IN_USE_LINE, listing })
    assert.deepEqual(answers, Array(2).fill({ ok: false, inUse: true, reason }))
  }
})

test('the port diagnosis lists the sockets without administrator rights', async () => {
  const { m } = await failures({ journal: IN_USE_LINE })
  const { m: other } = await failures({ journal: 'Error: something else\n' })
  assert.deepEqual(m.commands.filter(command => /\bss\b/.test(command)), Array(2).fill('ss -H -ltnp sport = :443'))
  // It adds no administrator command to those of any other failure.
  assert.deepEqual(m.commands.filter(command => command.startsWith('sudo')), other.commands.filter(command => command.startsWith('sudo')))
})

test('remove stops the site and deletes only what this module wrote', async () => {
  const m = machine()
  await ensureProxy(m.deps)
  await configure(input, m.deps)
  m.files.set(OWNER, 'owner binary')
  m.files.set('/etc/caddy/Caddyfile', 'owner site')
  const before = m.changes().length
  assert.deepEqual(await remove({}, m.deps), { ok: true })
  assert.equal(m.changes()[before], 'sudo -n systemctl disable --now gusta-preview-proxy.service')
  assert.deepEqual([...m.files.keys()].sort(), [TOKEN_FILE, EXTERNAL_FILE, OWNER, '/etc/caddy/Caddyfile'].sort())
  assert.deepEqual(await remove({}, m.deps), { ok: true })

  const stuck = machine({ binaries: { [OWNER]: GOOD }, fail: line => line.startsWith('systemctl disable') })
  await configure(input, stuck.deps)
  assert.equal((await remove({}, stuck.deps)).ok, false)
  assert.ok(stuck.files.has(UNIT))
})

const block = (address, variable, port) => `
${address} {
    tls {
        dns cloudflare {env.${variable}}
    }
    reverse_proxy 127.0.0.1:${port}
}
`
const HEAD = `{
    admin off
    auto_https disable_redirects
}
`
const PREVIEW_BLOCK = block('*.preview.example.com', 'CF_API_TOKEN', 18081)
const EXTERNAL_BLOCK = block('home.example.net', EXTERNAL_TOKEN_VARIABLE, 4603)
const configured = async (sites, options) => {
  const m = machine({ binaries: { [OWNER]: GOOD }, ...options })
  assert.equal((await configure(sites, m.deps)).ok, true)
  return m
}
const guards = m => m.files.get(UNIT).split('\n').filter(line => line.startsWith('ExecStartPre='))
const envFiles = m => [...m.files.get(UNIT).matchAll(/--envfile "([^"]+)"/g)].map(([, file]) => file)

test('each connected site has its own block, token variable and checked env file', async () => {
  assert.notEqual(EXTERNAL_TOKEN_VARIABLE, 'CF_API_TOKEN')
  for (const [sites, text, files] of [
    [{ preview }, HEAD + PREVIEW_BLOCK, [TOKEN_FILE]],
    [{ external }, HEAD + EXTERNAL_BLOCK, [EXTERNAL_FILE]],
    [{ external, preview }, HEAD + PREVIEW_BLOCK + EXTERNAL_BLOCK, [TOKEN_FILE, EXTERNAL_FILE]],
  ]) {
    const m = await configured(sites)
    assert.equal(m.files.get(CONFIG), text)
    assert.deepEqual(envFiles(m), files)
    const lines = guards(m)
    assert.equal(lines.length, files.length)
    for (const [n, file] of files.entries()) {
      const variable = file === TOKEN_FILE ? 'CF_API_TOKEN' : EXTERNAL_TOKEN_VARIABLE
      assert.ok(lines[n].startsWith(`ExecStartPre=grep "-Eqsx" "${variable}=(`) && lines[n].endsWith(` "${file}"`), lines[n])
    }
  }
  // A token under the other site's variable is not this site's token.
  const m = machine({ binaries: { [OWNER]: GOOD } })
  m.files.set(EXTERNAL_FILE, `CF_API_TOKEN=${TOKEN}\n`)
  const refused = await configure({ preview, external }, m.deps)
  assert.match(refused.reason, /home\.example\.net/)
  assert.deepEqual(m.changes(), [])
})

test('removing one site goes on with the other and keeps the binary; the last one removes the proxy', async () => {
  for (const [left, text, file] of [[{ external }, EXTERNAL_BLOCK, EXTERNAL_FILE], [{ preview }, PREVIEW_BLOCK, TOKEN_FILE]]) {
    const m = await configured({ preview, external })
    m.commands.length = 0
    assert.deepEqual(await remove({ ...left, bind: worked([]) }, m.deps), { ok: true })
    assert.equal(m.files.get(CONFIG), HEAD + text)
    assert.deepEqual(envFiles(m), [file])
    assert.deepEqual(systemctl(m), APPLIED)
    assert.equal(m.commands.some(line => /^sudo -n rm/.test(line)), false)
    assert.deepEqual(await remove({ bind: () => assert.fail('asked') }, m.deps), { ok: true })
    assert.deepEqual([m.files.has(CONFIG), m.files.has(UNIT)], [false, false])
    // The certificate store.
    assert.equal(m.commands.some(line => line.includes('/var/lib/')), false)
  }
})

test('removing a site never widens the proxy to every address', async () => {
  const bound = ['127.0.0.1', '::1', '203.0.113.7']
  const cases = [
    [{ bind: worked([]) }, bound],
    [{ bind: worked([]), written: ['127.0.0.1'] }, ['127.0.0.1']],
    [{ bind: worked(['127.0.0.1', '203.0.113.8']), written: bound }, ['127.0.0.1', '203.0.113.8']],
  ]
  for (const [how, expected] of cases) {
    const m = await configured({ preview, external, bind: bound })
    assert.deepEqual(await writtenAddresses(m.deps), bound)
    assert.equal((await remove({ external, ...how }, m.deps)).ok, true)
    assert.deepEqual(await writtenAddresses(m.deps), expected)
  }
  assert.deepEqual(await writtenAddresses((await configured({ external })).deps), [])
  assert.equal(await writtenAddresses(machine().deps), null)
})

test('one refresh covers both sites', async () => {
  const m = await configured({ preview, external, bind: ['127.0.0.1'] })
  m.commands.length = 0
  assert.deepEqual(await refresh({ preview, external, bind: worked(['127.0.0.1']) }, m.deps), { ok: true, changed: false })
  assert.deepEqual(m.commands, [])
  assert.deepEqual(await refresh({ preview, external, bind: worked(['127.0.0.1', '203.0.113.7']) }, m.deps), { ok: true, changed: true })
  assert.deepEqual(systemctl(m), APPLIED)
  const text = m.files.get(CONFIG)
  assert.ok(text.includes('default_bind 127.0.0.1 203.0.113.7\n') && text.endsWith(PREVIEW_BLOCK + EXTERNAL_BLOCK), text)
})

const product = host => ({ host, port: 18081, tokenFile: TOKEN_FILE })
const productBlock = host => block(host, 'CF_API_TOKEN', 18081).replace(':18081\n', `:18081 {
        header_up X-Forwarded-For {remote_host}
    }
`)

test('each product name is a site of its own with the preview token, and none leaves both files as they were', async () => {
  const m = await configured({ products: [product('www.example.com'), product('Shop.example.com')], external, preview })
  assert.equal(m.files.get(CONFIG), HEAD + PREVIEW_BLOCK + EXTERNAL_BLOCK + productBlock('shop.example.com') + productBlock('www.example.com'))
  assert.deepEqual([envFiles(m), guards(m).length], [[TOKEN_FILE, EXTERNAL_FILE], 2])
  // Another order is no change.
  m.commands.length = 0
  const again = { preview, external, products: [product('shop.example.com'), product('www.example.com')] }
  assert.deepEqual(await refresh({ ...again, bind: worked(['127.0.0.1']) }, m.deps), { ok: true, changed: true })
  assert.deepEqual(await refresh({ ...again, products: again.products.toReversed(), bind: worked(['127.0.0.1']) }, m.deps), { ok: true, changed: false })

  const none = await configured({ preview, external, products: [] }), today = await configured({ preview, external })
  assert.equal(none.files.get(CONFIG), HEAD + PREVIEW_BLOCK + EXTERNAL_BLOCK)
  assert.equal(none.files.get(UNIT), today.files.get(UNIT))
  // The products add nothing to the unit.
  assert.equal(m.files.get(UNIT), today.files.get(UNIT))
})

test('a product name that is not one host name is refused before anything is written', async () => {
  const m = await configured({ preview })
  const text = m.files.get(CONFIG)
  m.commands.length = 0
  for (const host of ['*.example.com', 'a.example.com {\n}\nb.example.com', 'shop']) {
    assert.equal((await configure({ preview, products: [product(host)] }, m.deps)).ok, false)
  }
  assert.deepEqual([m.files.get(CONFIG), m.changes()], [text, []])
})

test('a configuration the proxy refuses is replaced by the one before it and the proxy keeps running', async () => {
  // The proxy refuses any configuration that holds the bad name.
  let m
  const fail = line => line.startsWith('systemctl restart') && m.files.get(CONFIG).includes('bad.example.com')
  m = machine({ binaries: { [OWNER]: GOOD }, fail, journal: 'Error: loading initial config: bad.example.com\n' })
  const sites = { preview, external, products: [product('shop.example.com')] }
  assert.equal((await configure(sites, m.deps)).ok, true)
  const previous = m.files.get(CONFIG)
  m.commands.length = 0
  const refused = await configure({ ...sites, products: [...sites.products, product('bad.example.com')] }, m.deps)
  assert.deepEqual(refused, { ok: false, reason: 'Error: loading initial config: bad.example.com' })
  assert.equal(m.files.get(CONFIG), previous)
  assert.deepEqual(systemctl(m), [...APPLIED, `restart ${UNIT_NAME}`])
})

test('a site is connected with its setting and its own token file, not with a name set by hand', async () => {
  const env = { XDG_STATE_HOME: '/state' }
  const paths = siteFiles(env)
  const token = { [paths.previewToken]: `CF_API_TOKEN=${TOKEN}\n`, [paths.previewSaved]: '{"base":"preview.example.com"}\n' }
  const externalToken = { [paths.externalToken]: `${EXTERNAL_TOKEN_VARIABLE}=${TOKEN}\n`, [paths.externalSaved]: '{"host":"home.example.net"}\n' }
  const sites = (base, host, files) => connectedSites({ env, settings: { 'publish-preview-port': '4602', 'publish-external-port': '4603' } }, {
    readSettings: async () => ({ 'publish-preview-base': base, 'publish-external-hostname': host }),
    fs: { readFile: async file => files[file] ?? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })) },
  })
  const both = {
    preview: { base: 'preview.example.com', port: 4602, tokenFile: paths.previewToken },
    external: { host: 'home.example.net', port: 4603, tokenFile: paths.externalToken },
  }
  assert.deepEqual(await sites('Preview.example.com', 'Home.example.net', { ...token, ...externalToken }), both)
  assert.deepEqual(await sites('preview.example.com', 'home.example.net', token), { preview: both.preview })
  assert.deepEqual(await sites('-', '-', { ...token, ...externalToken }), {})
  assert.deepEqual(await sites('preview.example.com', 'home.example.net', {}), {})
  assert.deepEqual(await sites('old.example.org', 'home.example.net', { ...token, ...externalToken }), { external: both.external })
  assert.deepEqual(await sites('-', 'other.example.net', externalToken), {}, 'a name set by hand after a connection')
})

test('the saved product names are sites while the preview domain is connected, those outside its zone are not', async () => {
  const env = { XDG_STATE_HOME: '/state' }
  const paths = siteFiles(env)
  const files = { [paths.previewToken]: `CF_API_TOKEN=${TOKEN}\n`, [paths.previewSaved]: '{"base":"preview.example.com","zone":{"id":"z1","name":"example.com"}}\n' }
  const sites = (base, readHosts) => connectedSites({ env, settings: { 'publish-preview-port': '4602', 'publish-external-port': '4603' } }, {
    readSettings: async () => ({ 'publish-preview-base': base, 'publish-external-hostname': '-' }), readHosts,
    fs: { readFile: async file => files[file] ?? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })) },
  })
  const listener = { port: 4602, tokenFile: paths.previewToken }
  assert.deepEqual(await sites('preview.example.com', () => ['shop.example.com', 'example.com', 'shop.example.org', 'notexample.com']), {
    preview: { base: 'preview.example.com', ...listener },
    products: [{ host: 'shop.example.com', ...listener }, { host: 'example.com', ...listener }],
  })
  assert.deepEqual(await sites('preview.example.com', () => ['shop.example.org']), { preview: { base: 'preview.example.com', ...listener } })
  assert.deepEqual(await sites('-', () => assert.fail('read')), {})
})

test('the product names are read from the records of the hosted products', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-sites-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { XDG_STATE_HOME: dir }
  const store = createLiveStore({ env })
  for (const [project, hosts] of [['one', ['shop.example.com']], ['two', []], ['three', ['www.example.com']]]) store.write(project, { ...store.read(project), hosts })
  store.write('four', { ...store.read('four'), hosts: ['failed.example.com', 'ready.example.com'], hostStates: { 'failed.example.com': { reason: 'No DNS.' }, 'ready.example.com': { connected: true } } })
  const paths = siteFiles(env)
  const files = { [paths.previewToken]: `CF_API_TOKEN=${TOKEN}\n`, [paths.previewSaved]: '{"base":"preview.example.com","zone":{"id":"z1","name":"example.com"}}\n' }
  const names = async connecting => (await connectedSites({ env, settings: { 'publish-preview-port': '4602' }, connecting }, {
    readSettings: async () => ({ 'publish-preview-base': 'preview.example.com', 'publish-external-hostname': '-' }),
    fs: { readFile: async file => files[file] ?? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })) },
  })).products.map(({ host }) => host).sort()
  assert.deepEqual(await names(), ['ready.example.com', 'shop.example.com', 'www.example.com'], 'a name that failed to connect is no site')
  assert.deepEqual(await names('preview.example.com'), ['ready.example.com', 'shop.example.com', 'www.example.com'], 'nor while the domain is being connected')
})

test('the certificate of one name is deleted from every issuer, and nothing else', async () => {
  const store = '/var/lib/gusta-preview-proxy/caddy/certificates', removed = []
  const fs = { readdir: async dir => { assert.equal(dir, store); return ['one', 'two'] }, rm: async (file, options) => { removed.push(file); assert.equal(options.force, true) } }
  assert.deepEqual(await dropCertificate({ name: 'Shop.example.com' }, { fs }), { ok: true })
  assert.deepEqual(removed, [`${store}/one/shop.example.com`, `${store}/two/shop.example.com`])
  for (const name of ['..', '../../x.y', '*.example.com', '']) assert.equal((await dropCertificate({ name }, { fs })).ok, false, name)
  assert.equal(removed.length, 2)
  // No proxy has issued one here.
  assert.deepEqual(await dropCertificate({ name: 'shop.example.com' }, { fs: { readdir: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) } } }), { ok: true })
})
