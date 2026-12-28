// The public reverse proxy in front of the preview and external listeners: install, configure, wait for a
// certificate, remove. docs/design-notes.md ("Wildcard preview proxy exploration") records the choices.
// It serves `preview: { base, port, tokenFile }`, a wildcard, `external: { host, port, tokenFile }`, one exact name, and
// `products: [{ host, port, tokenFile }]`, one exact name each with the preview's token file and listener.
// Every call names all sites that are to be served (src/publish-sites.mjs reads the connected ones).
// A token file is an env file the caller writes, one line `<the site's token variable>=<token>`. Only the proxy reads it.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { translator } from './ui-language.mjs'

export const PROXY = { certificateMs: 5 * 60_000, pollMs: 3000 }
export const TOKEN_VARIABLE = 'CF_API_TOKEN'
export const EXTERNAL_TOKEN_VARIABLE = 'CF_EXTERNAL_API_TOKEN'

// The pinned build: versions, the release that holds it and one SHA-256 per architecture. Without a
// SHA-256 for the architecture nothing is downloaded and the owner supplies the binary.
export const ARTIFACT = JSON.parse(readFileSync(new URL('./publish-proxy-artifact.json', import.meta.url), 'utf8'))
const DOWNLOAD_MS = 5 * 60_000

const NAME = 'gusta-preview-proxy'
const UNIT = `${NAME}.service`
const UNIT_FILE = `/etc/systemd/system/${UNIT}`
const CONFIG_DIR = `/etc/${NAME}`
const CONFIG = `${CONFIG_DIR}/Caddyfile`
// The proxy's certificate store, one folder per issuer with one per name in it.
const CERTIFICATES = `/var/lib/${NAME}/caddy/certificates`
const BINARY_DIR = `/usr/local/lib/${NAME}`
const BINARY = `${BINARY_DIR}/caddy`
// A binary the owner supplies stays apart from the downloaded one, so `remove` never deletes it.
const OWNER_BINARY = '/usr/local/bin/caddy'
const BINARIES = [BINARY, OWNER_BINARY, '/usr/bin/caddy']

class Refusal extends Error {
  constructor(reason, ownerOnly) { super(reason); this.ownerOnly = ownerOnly }
}

const runCommand = (command, args) => new Promise(resolve => {
  execFile(command, args, { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) =>
    resolve({ code: !error ? 0 : typeof error.code === 'number' ? error.code : 1, stdout, stderr }))
})

// A handshake proves the served certificate, its chain and its host.
const handshake = ({ servername }) => new Promise(resolve => {
  const socket = tls.connect({ host: '127.0.0.1', port: 443, servername, timeout: 5000 })
  const done = ready => { socket.destroy(); resolve(ready) }
  socket.once('secureConnect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false))
})

function context(deps = {}) {
  const run = deps.run ?? runCommand
  const t = translator(deps.language)
  const admin = async (...args) => {
    const result = await run('sudo', ['-n', ...args])
    if (result.code !== 0) throw new Refusal(t(`This step failed: ${args.join(' ')}`, `이 단계가 실패했습니다: ${args.join(' ')}`))
  }
  return { run, t, admin, fs: deps.fs ?? { access, mkdtemp, readdir, readFile, rm, writeFile } }
}

async function answered(work) {
  try { return await work() } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message, ...(error.ownerOnly ? { ownerOnly: error.ownerOnly } : {}) }
    throw error
  }
}

async function findBinary(run) {
  for (const file of BINARIES) {
    const listed = await run(file, ['list-modules'])
    if (listed.code === 0 && /^dns\.providers\.cloudflare\b/m.test(listed.stdout)) return file
  }
  return null
}

// Files reach root-owned folders through a staging folder that only this user can enter.
async function place({ fs, admin }, files) {
  const stage = await fs.mkdtemp(path.join(tmpdir(), `${NAME}-`))
  try {
    for (const { file, content, mode } of files) {
      const staged = path.join(stage, path.basename(file))
      await fs.writeFile(staged, content, { mode: 0o600 })
      await admin('install', '-D', '-o', 'root', '-g', 'root', '-m', mode, staged, file)
    }
  } finally { await fs.rm(stage, { recursive: true, force: true }) }
}

// The proxy's log can quote a rejected token, so token-shaped text never leaves this module.
async function lastError(run) {
  const log = await run('sudo', ['-n', 'journalctl', '-u', UNIT, '-n', '200', '-o', 'cat', '--no-pager'])
  const line = log.code === 0 ? log.stdout.split('\n').findLast(text => /"level":"(error|fatal|panic)"|^Error:/.test(text)) : null
  return line?.trim().replace(/API token '[^']*'/g, "API token '…'").replace(/[\w-]{35,}/g, '…').slice(0, 600)
}

const IN_USE = /listen (tcp|udp) \S*:443: bind: address already in use/
// The local address column of `ss` for port 443: an IP, or * for both families, with an optional %zone.
const LISTENING = /^(?:\*|\[([\da-f:.]+)(?:%[\w.-]{1,32})?\]|([\d.]+))(?:%[\w.-]{1,32})?:443$/i

// Without administrator rights `ss` names only this user's own programs, so the others show their address alone.
// Only a checked address and program name leave this module, never other text of the listing.
async function portHolders(run) {
  const listed = await run('ss', ['-H', '-ltnp', 'sport = :443'])
  if (listed.code !== 0) return []
  const holders = listed.stdout.split('\n').flatMap(line => {
    const local = line.trim().split(/\s+/)[3] ?? ''
    const found = LISTENING.exec(local)
    const ip = found?.[1] ?? found?.[2]
    if (!found || (ip && !isIP(ip))) return []
    const program = /users:\(\("([\w.-]{1,32})",/.exec(line)?.[1]
    return [program ? `${local} (${program})` : local]
  })
  return [...new Set(holders)].slice(0, 6)
}

// The answer of a failed start or certificate wait: the proxy's last error, or who holds the port it could not take.
async function proxyFailure({ run, t }, fallback) {
  const line = await lastError(run)
  if (!line || !IN_USE.test(line)) return { ok: false, reason: line ?? fallback }
  const holders = (await portHolders(run)).join(', ')
  const listed = holders && `: ${holders}`
  return { ok: false, inUse: true, reason: t(
    `Port 443 is already in use on this server${listed}. Connect the domain again once the port is free.`,
    `이 서버의 443 포트를 이미 사용 중입니다${listed}. 포트를 비운 뒤 도메인을 다시 연결하세요.`,
  ) }
}

export function ensureProxy(deps = {}) {
  const ctx = context(deps)
  const { run, t, admin } = ctx
  return answered(async () => {
    if (await findBinary(run)) return { ok: true }
    const artifact = deps.artifact ?? ARTIFACT
    const byHand = t(
      `Put a Caddy binary you trust, built with ${artifact.module}, at ${OWNER_BINARY}, then connect the domain again.`,
      `신뢰하는 Caddy 실행 파일(${artifact.module} 모듈 포함)을 ${OWNER_BINARY}에 두고 도메인을 다시 연결하세요.`,
    )
    const arch = deps.arch ?? process.arch
    const asset = (deps.platform ?? process.platform) === 'linux' && artifact.assets[arch]
    if (!asset)
      throw new Refusal(t('The proxy is installed automatically on Linux x64 and arm64 only.', '프록시 자동 설치는 Linux x64와 arm64에서만 됩니다.'), byHand)
    if (!asset.sha256) throw new Refusal(t(
      `The proxy was not downloaded: there is no trusted digest for ${arch} to check it against.`,
      `${arch}용으로 대조할 신뢰된 다이제스트가 없어 프록시를 내려받지 않았습니다.`,
    ), byHand)

    let bytes
    try {
      // The release download redirects to another host. The SHA-256 decides, not the address.
      const url = `${artifact.base}/${artifact.release}/${asset.name}`
      const response = await (deps.fetch ?? globalThis.fetch)(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_MS) })
      if (response.ok) bytes = Buffer.from(await response.arrayBuffer())
    } catch { /* reported below */ }
    if (!bytes) throw new Refusal(t('The proxy could not be downloaded. Try again later.', '프록시를 내려받지 못했습니다. 잠시 뒤 다시 시도하세요.'))
    const refused = () => new Refusal(t('The downloaded proxy failed its check and is not used.', '내려받은 프록시가 검사를 통과하지 못해 쓰지 않습니다.'), byHand)
    // Before anything runs it or gives it a place on the system.
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw refused()
    await place(ctx, [{ file: BINARY, content: bytes, mode: '0755' }])
    const version = await run(BINARY, ['version'])
    const build = await run(BINARY, ['build-info'])
    const dependency = build.stdout.split('\n').map(line => line.trim().split(/\s+/)).find(words => words.includes(artifact.module))
    const intended = version.code === 0 && version.stdout.trim().split(/\s+/)[0] === artifact.caddy &&
      build.code === 0 && dependency?.includes(artifact.moduleVersion)
    if (!intended || await findBinary(run) !== BINARY) {
      await admin('rm', '-f', BINARY)
      throw refused()
    }
    return { ok: true }
  })
}

const family = address => `ipv${isIP(address)}`
const linkLocal = new BlockList()
linkLocal.addSubnet('fe80::', 10, 'ipv6')

// Where the proxy listens: `interfaces` is os.networkInterfaces(), `excluded` the private network's addresses as its
// client reported them. Empty = every address. Loopback stays because waitCertificate asks there.
// IPv6 link-local addresses need a zone and carry no public traffic.
export function listenAddresses({ interfaces, excluded }) {
  if (!excluded.length) return []
  const skipped = new BlockList()
  for (const address of excluded) skipped.addAddress(address, family(address))
  const own = Object.values(interfaces).flat().map(({ address }) => address)
    .filter(address => !linkLocal.check(address, family(address)) && !skipped.check(address, family(address)))
  return [...new Set(['127.0.0.1', ...own])]
}

// A product trusts this header (src/publish-preview-server.mjs), so what the visitor sent in it is replaced.
const VISITOR_ADDRESS = ` {
        header_up X-Forwarded-For {remote_host}
    }`

// No admin endpoint: any local user, the project user included, could load a configuration through it.
// No redirect listener: the proxy's only entry is port 443.
const configText = (sites, bind) => `{
    admin off
    auto_https disable_redirects${bind.length ? `\n    default_bind ${bind.map(address => isIP(address) === 6 ? `[${address}]` : address).join(' ')}` : ''}
}
${sites.map(({ address, variable, port, product }) => `
${address} {
    tls {
        dns cloudflare {env.${variable}}
    }
    reverse_proxy 127.0.0.1:${port}${product ? VISITOR_ADDRESS : ''}
}
`).join('')}`

// The addresses the written configuration listens on: [] = every address, null = no configuration.
export async function writtenAddresses(deps = {}) {
  const text = await writtenText(context(deps).fs)
  return text === null ? null : (/^ *default_bind (.+)$/m.exec(text)?.[1].split(' ') ?? []).map(address => address.replace(/^\[|\]$/g, ''))
}

async function writtenText(fs) {
  try { return await fs.readFile(CONFIG, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

// The token forms the DNS module accepts. It prints any other value in its error, so a silent check
// goes before every start: one here for a clear reason, one in the unit for a token changed later.
const tokenCheck = ({ variable, tokenFile }) => ['-Eqsx', `${variable}=([A-Za-z0-9_-]{35,50}|cf(ut|at)_[A-Za-z0-9_-]{32,256})`, tokenFile]

const quote = value => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`
// `tokens` is one site for each token file.
const unitText = ({ binary, tokens, user }) => `[Unit]
Description=GUSTA preview proxy
Wants=network-online.target
After=network-online.target

[Service]
Type=notify
User=${user}
${tokens.map(site => `ExecStartPre=grep ${tokenCheck(site).map(quote).join(' ')}`).join('\n')}
ExecStart=${binary} run ${tokens.map(({ tokenFile }) => `--envfile ${quote(tokenFile)}`).join(' ')} --config ${CONFIG} --adapter caddyfile
StateDirectory=${NAME}
StateDirectoryMode=0700
Environment=XDG_DATA_HOME=/var/lib/${NAME} XDG_CONFIG_HOME=/var/lib/${NAME}
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
# A second guard behind the check above; systemd before 253 ignores it.
LogFilterPatterns=~API token
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
`

const hostName = base => String(base).toLowerCase().replace(/\.$/, '')
const isHostName = name => name.length <= 251 && name.includes('.') && name.split('.').every(label => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))

// The sites in the order they are written. That of the products does not depend on the caller's, so a refresh finds
// the text unchanged.
const siteList = ({ preview, external, products = [] }) => [
  ...(preview ? [{ name: hostName(preview.base), address: `*.${hostName(preview.base)}`, variable: TOKEN_VARIABLE, port: preview.port, tokenFile: preview.tokenFile }] : []),
  ...(external ? [{ name: hostName(external.host), address: hostName(external.host), variable: EXTERNAL_TOKEN_VARIABLE, port: external.port, tokenFile: external.tokenFile }] : []),
  ...products.map(({ host, port, tokenFile }) => ({ name: hostName(host), address: hostName(host), variable: TOKEN_VARIABLE, port, tokenFile, product: true }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
]

// The one way to apply a change of the sites. `input` is the sites and `bind`, which comes from listenAddresses.
// A configuration the proxy refuses is replaced by the one before it, so the sites that answered go on, and the
// answer is the failure with its reason.
export function configure(input, deps = {}) {
  const ctx = context(deps)
  return answered(async () => install(input, ctx, deps, await writtenText(ctx.fs) ?? undefined))
}

// The written configuration again with the addresses worked out now. `bind` is a function, so a server
// without a configuration file asks for none. Unchanged text writes nothing and sends no command.
// No address (the private network's client is absent, stopped or not up yet) keeps the written text: a start
// never widens a limited proxy to every address, only a connection does.
export function refresh({ bind, ...sites }, deps = {}) {
  const ctx = context(deps)
  return answered(async () => {
    const previous = await writtenText(ctx.fs)
    if (previous === null) return { ok: true, changed: false }
    const addresses = await bind()
    if (!addresses.length) return { ok: true, changed: false }
    if (configText(siteList(sites), addresses) === previous) return { ok: true, changed: false }
    const result = await install({ ...sites, bind: addresses }, ctx, deps, previous)
    return result.ok ? { ok: true, changed: true } : result
  })
}

// `previous` is the text to go back to when the proxy does not start with the new one.
async function install({ bind = [], ...named }, ctx, deps, previous) {
  const { run, t, admin } = ctx
  const sites = siteList(named)
  if (!sites.length) throw new Refusal(t('The proxy has no site to serve.', '프록시가 제공할 사이트가 없습니다.'))
  for (const { name, port, tokenFile } of sites) {
    if (!isHostName(name)) throw new Refusal(t('The name to serve is not a host name.', '제공할 이름이 호스트 이름이 아닙니다.'))
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Refusal(t('The port to forward to is not a port number.', '전달할 포트가 포트 번호가 아닙니다.'))
    if (!path.isAbsolute(tokenFile) || /[\x00-\x1f\x7f]/.test(tokenFile)) throw new Refusal(t('The token file needs an absolute path.', '토큰 파일은 절대 경로여야 합니다.'))
  }
  if (!bind.every(address => isIP(address))) throw new Refusal(t('A listening address is not an IP address.', '수신 주소가 IP 주소가 아닙니다.'))
  const binary = await findBinary(run)
  if (!binary) throw new Refusal(t('The proxy is not installed.', '프록시가 설치되어 있지 않습니다.'))
  const tokens = sites.filter(({ tokenFile }, n) => sites.findIndex(site => site.tokenFile === tokenFile) === n)
  for (const site of tokens) {
    if ((await run('grep', tokenCheck(site))).code !== 0) throw new Refusal(t(
      `The token file of ${site.name} does not hold a token in the form the proxy accepts.`,
      `${site.name}의 토큰 파일에 프록시가 받는 형식의 토큰이 없습니다.`,
    ))
  }
  const configFile = content => ({ file: CONFIG, content, mode: '0644' })
  let restarting = false
  try {
    // The unit first: refresh compares the configuration, so a run cut between the two is repeated at the next start.
    await place(ctx, [
      { file: UNIT_FILE, content: unitText({ binary, tokens, user: deps.user ?? userInfo().username }), mode: '0644' },
      configFile(configText(sites, bind)),
    ])
    await admin('systemctl', 'daemon-reload')
    await admin('systemctl', 'enable', UNIT)
    restarting = true
    await admin('systemctl', 'restart', UNIT)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    const failure = restarting ? await proxyFailure(ctx, error.message) : { ok: false, reason: error.message }
    // The previous text goes back, so the next start compares against what the proxy runs. A proxy that
    // served before stays enabled only if it serves with that text again.
    if (previous !== undefined) {
      try {
        await place(ctx, [configFile(previous)])
        if (restarting) await admin('systemctl', 'restart', UNIT)
        return failure
      } catch (again) { if (!(again instanceof Refusal)) throw again }
    }
    // Otherwise the unit would keep restarting and come back at the next boot.
    if (restarting) await admin('systemctl', 'disable', '--now', UNIT)
    return failure
  }
  return {
    ok: true,
    ownerOnly: t(
      'If your server provider has a firewall, open TCP 443 there (and UDP 443 for HTTP/3). GUSTA cannot do this from the server.',
      '서버 업체에 방화벽이 있으면 거기서 TCP 443(HTTP/3은 UDP 443도)을 여세요. 서버 안에서는 GUSTA가 할 수 없습니다.',
    ),
  }
}

// `name` is a name the certificate has to cover: the external host name, or any name under the preview base.
export async function waitCertificate({ name }, deps = {}) {
  const ctx = context(deps)
  const { t } = ctx
  const probe = deps.probe ?? handshake
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const deadline = now() + PROXY.certificateMs
  while (true) {
    if (await probe({ servername: hostName(name) })) return { ok: true }
    const left = deadline - now()
    if (left <= 0) break
    await sleep(Math.min(PROXY.pollMs, left))
  }
  return proxyFailure(ctx, t('The certificate was not ready in time and the proxy logged no error.', '인증서가 제시간에 준비되지 않았고 프록시가 남긴 오류가 없습니다.'))
}

// Deletes the certificate of one name that is no site any more: a proxy that serves it would issue another.
// The store belongs to the user the proxy runs as, which is the server's own.
export function dropCertificate({ name }, deps = {}) {
  const { t, fs } = context(deps)
  return answered(async () => {
    const host = hostName(name)
    if (!isHostName(host)) throw new Refusal(t('The name to serve is not a host name.', '제공할 이름이 호스트 이름이 아닙니다.'))
    const issuers = await fs.readdir(CERTIFICATES).catch(error => { if (error.code === 'ENOENT') return []; throw error })
    for (const issuer of issuers) await fs.rm(path.join(CERTIFICATES, issuer, host), { recursive: true, force: true })
    return { ok: true }
  })
}

// The proxy's own certificate store stays: issuing again on every reconnect would meet the issuer's limits.
// With a remaining site the proxy goes on with that one. `bind` is a function as in refresh. When it answers no
// address the proxy keeps `written`, by default the addresses in its configuration: a removal never widens it.
export function remove({ bind, written, ...remaining } = {}, deps = {}) {
  const ctx = context(deps)
  const { admin, fs } = ctx
  return answered(async () => {
    if (siteList(remaining).length) {
      const now = await bind()
      const addresses = now.length ? now : written ?? await writtenAddresses(deps) ?? []
      const result = await install({ ...remaining, bind: addresses }, ctx, deps)
      return result.ok ? { ok: true } : result
    }
    const exists = file => fs.access(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
    if (await exists(UNIT_FILE)) await admin('systemctl', 'disable', '--now', UNIT)
    await admin('rm', '-f', UNIT_FILE, CONFIG, BINARY)
    for (const dir of [CONFIG_DIR, BINARY_DIR]) if (await exists(dir)) await admin('rmdir', '--ignore-fail-on-non-empty', dir)
    await admin('systemctl', 'daemon-reload')
    return { ok: true }
  })
}
