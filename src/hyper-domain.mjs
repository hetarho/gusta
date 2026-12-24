// The owner's preview domain: connects it, disconnects it and reports its state, without a model call.
// Local route: GET /local/domain → {base, state, steps}. POST takes {base, token, replace?} or {disconnect: true}.
// Events on stream `system`, kind `domain`: {action: 'connect' | 'disconnect', step, state, reason?, ownerOnly?}
// with state `started`, `done` or `failed`. `ownerOnly` is what only the owner can do, outside this server.
// That of a `done` step counts only if the run succeeds: a `failed` step says all the owner is to do.
// The proxy also serves a connected external host name: every change here keeps that site.
// A start with a connected domain or external host name writes the proxy's listening addresses again if they changed. It says nothing
// unless it fails: kind `domain-refresh`, {action: 'refresh', step: 'proxy', state: 'failed', reason}.
// The DNS token goes to its own file and to the DNS module, nowhere else.
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { checkToken, DNS_PROVIDERS, putWildcard, removeWildcard } from './hyper-dns.mjs'
import { networkAddresses } from './hyper-network.mjs'
import { configure, ensureProxy, listenAddresses, refresh, remove, TOKEN_VARIABLE, waitCertificate, writtenAddresses } from './hyper-proxy.mjs'
import { connectedSites, siteFiles, tokenIn } from './hyper-sites.mjs'
import { effectiveSettings, readGlobalSettings, SETTINGS, vibeSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const KEY = 'hyper-preview-base'
const POLL_MS = 1000

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })

const notPublic = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) notPublic.addSubnet(net, bits)
const globalIPv6 = new BlockList()
globalIPv6.addSubnet('2000::', 3, 'ipv6')

// The server's own interfaces only: asking an outside service would tell it the server's address.
// IPv6 counts only without a public IPv4, because an interface can hold IPv6 addresses that expire.
export function publicAddresses(interfaces = networkInterfaces()) {
  const all = Object.values(interfaces).flat().filter(({ internal }) => !internal).map(({ address }) => address)
  const ipv4 = all.filter(address => isIP(address) === 4 && !notPublic.check(address))
  return [...new Set(ipv4.length ? ipv4 : all.filter(address => isIP(address) === 6 && globalIPv6.check(address, 'ipv6')))]
}

const globalBase = {
  // Read each time: the owner can change it with `gusta config` while the server runs.
  async read() { return effectiveSettings(null, null, await readGlobalSettings()).settings.find(({ key }) => key === KEY).value.toLowerCase() },
  async write(base) {
    const { ok } = await vibeSettings({ global: true, set: [`${KEY}=${base}`] })
    if (!ok) throw new Error('The global settings are not valid.')
  },
}

const DEFAULTS = { fs: nodeFs, settings: globalBase, networkInterfaces, networkAddresses, publicAddresses, checkToken, putWildcard, removeWildcard, ensureProxy, configure, refresh, waitCertificate, remove, writtenAddresses, connectedSites }

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export function create({ env, settings: started, journal, services, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.domain }
  const { fs, settings } = deps
  // The saved file stays while something is left to undo.
  const { previewToken: tokenFile, previewSaved: savedFile } = siteFiles(env)
  const stopping = new AbortController()
  let busy = null // 'connect' or 'disconnect'
  let running = Promise.resolve()
  let failed = false // the last run
  let steps = [] // the events of the last run

  async function read(file) {
    try { return await fs.readFile(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async function writePrivate(file, text) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}`
    try {
      await fs.writeFile(temp, text, { mode: 0o600, flag: 'wx' })
      await fs.rename(temp, file)
    } finally { await fs.rm(temp, { force: true }) }
  }

  // What the files say, whatever the last run did.
  async function stored() {
    const [base, savedText, tokenText] = await Promise.all([settings.read(), read(savedFile), read(tokenFile)])
    const saved = savedText && JSON.parse(savedText)
    const token = tokenIn(tokenText, TOKEN_VARIABLE)
    let state = base === '-' ? 'none' : 'manual'
    if (saved && base === saved.base) state = token ? 'connected' : 'failed'
    else if (saved && base === '-') state = 'failed'
    return { base, saved, token, state }
  }

  async function status() {
    const { base, state } = await stored()
    if (busy === 'connect') return { base, state: 'connecting' }
    if (busy === 'disconnect') return { base, state: base === '-' ? 'none' : state }
    return { base, state: failed ? 'failed' : state }
  }

  function report(event) {
    steps.push(event)
    journal.append('system', 'domain', event)
  }

  // Every step answers {ok, reason?}. An exception's text can hold anything, so only its code is passed on.
  async function attempt(work, t) {
    try { return await work() ?? { ok: true } } catch (error) {
      const code = /^[A-Z][A-Z0-9_]{1,40}$/.test(error?.code) ? ` (${error.code})` : ''
      return { ok: false, reason: t(`The step ended with an error${code}.`, `단계가 오류로 끝났습니다${code}.`) }
    }
  }

  const removeRecord = async ({ token, saved }, t, outside) => {
    const result = token
      ? await attempt(() => deps.removeWildcard({ token, ...saved }, outside), t)
      : { ok: false, reason: t('The DNS token is gone.', 'DNS 토큰이 없습니다.') }
    // The token is deleted either way: a token that no longer works must not keep the domain connected.
    return result.ok ? result : { ...result, reason: `${result.reason} ${t(`Delete the DNS record *.${saved.base} by hand.`, `DNS 레코드 *.${saved.base}을(를) 직접 지우세요.`)}` }
  }

  // One run at a time. `prepare` may refuse; the job it returns runs on its own.
  async function begin(action, prepare) {
    if (stopping.signal.aborted) throw refusal(409, 'The server is stopping.')
    if (busy) throw refusal(409, 'The preview domain is being changed. Wait until it ends.')
    busy = action
    try {
      const job = await prepare(translator(await readUiLanguage()))
      failed = false
      steps = []
      running = running.then(job)
        .catch(error => { failed = true; process.emitWarning(`The preview domain run stopped (${error?.code ?? error?.name}).`) })
        .finally(() => { busy = null })
    } catch (error) { busy = null; throw error }
  }

  const listening = async interfaces => listenAddresses({ interfaces, excluded: await deps.networkAddresses() })
  const previewSite = base => ({ base, port: services.previews.port, tokenFile })
  // {external} while an external host name is connected, else {}.
  const otherSite = async () => {
    const { external } = await deps.connectedSites({ env, settings: started })
    return external ? { external } : {}
  }
  // `written` is what the proxy listened on before a connection that is being undone.
  const removeSite = async (outside, written) =>
    deps.remove({ ...await otherSite(), bind: () => listening(deps.networkInterfaces()), written }, outside)

  // The server's addresses can change, or it can join the private network, after a domain was connected.
  async function runRefresh() {
    const outside = { language: await readUiLanguage() }
    const { ok, reason } = await attempt(async () => {
      const { saved, state } = await stored()
      const sites = { ...(state === 'connected' && { preview: previewSite(saved.base) }), ...await otherSite() }
      if (!Object.keys(sites).length) return
      return deps.refresh({ ...sites, bind: () => listening(deps.networkInterfaces()) }, outside)
    }, translator(outside.language))
    // Not kind `domain`: the web client would show the connected domain as failed.
    if (!ok) journal.append('system', 'domain-refresh', { action: 'refresh', step: 'proxy', state: 'failed', reason })
  }

  async function runConnect({ base, token, before }, t) {
    const outside = { language: await readUiLanguage() }
    const abortable = { ...outside, sleep: ms => delay(ms, undefined, { signal: stopping.signal }) }
    let interfaces
    let addresses
    let zone
    let written
    let stage = 0 // 1 = the record may exist, 2 = the proxy's site too
    const plan = {
      async token() {
        const result = await deps.checkToken({ token, base }, outside)
        zone = result.zone
        return result
      },
      async address() {
        interfaces = deps.networkInterfaces()
        addresses = await deps.publicAddresses(interfaces)
        if (!addresses.length) return { ok: false, reason: t(
          'No network interface of this server has a public address, so it is probably behind address translation. Set up the DNS record and the HTTPS channel by hand, then set hyper-preview-base: gusta config --global',
          '이 서버의 네트워크 인터페이스에 공개 주소가 없습니다. 주소 변환(NAT) 뒤에 있는 것으로 보입니다. DNS 레코드와 HTTPS 채널을 직접 만든 뒤 hyper-preview-base를 설정하세요: gusta config --global') }
      },
      async record() {
        // An interrupted run can leave the record of another base behind.
        if (before.saved && before.token && before.saved.base !== base) await removeRecord(before, t, outside)
        stage = 1
        await writePrivate(savedFile, JSON.stringify({ base, zone }) + '\n')
        await writePrivate(tokenFile, `${TOKEN_VARIABLE}=${token}\n`)
        return deps.putWildcard({ token, zone, base, addresses }, outside)
      },
      async proxy() {
        const installed = await deps.ensureProxy(outside)
        if (!installed.ok) return installed
        const other = await otherSite()
        if (other.external) written = await deps.writtenAddresses(outside)
        stage = 2
        const bind = await listening(interfaces)
        return deps.configure({ preview: previewSite(base), ...other, bind }, outside)
      },
      certificate: () => deps.waitCertificate({ name: `check.${base}` }, abortable),
      async base() {
        await settings.write(base)
        try { await services.previews.rebase(base) } catch (error) { await settings.write(before.base); throw error }
      },
    }
    for (const [step, work] of Object.entries(plan)) {
      report({ action: 'connect', step, state: 'started' })
      const result = stopping.signal.aborted
        ? { ok: false, reason: t('The server is stopping.', '서버를 중지하는 중입니다.') }
        : await attempt(work, t)
      const { ok, reason, ownerOnly } = result
      if (ok) {
        report({ action: 'connect', step, state: 'done', ...(ownerOnly && { ownerOnly }) })
        continue
      }
      const left = stage ? await undo({ token, saved: { base, zone } }, { stage, written }, t, outside) : []
      failed = true
      report({ action: 'connect', step, state: 'failed', reason: [reason, ...left].join(' '), ...(ownerOnly && { ownerOnly }) })
      return
    }
  }

  // Returns what could not be undone, in words.
  async function undo(connection, { stage, written }, t, outside) {
    const proxy = stage === 2 ? await attempt(() => removeSite(outside, written), t) : { ok: true }
    const record = await removeRecord(connection, t, outside)
    const files = await attempt(() => forget(proxy.ok), t)
    return [proxy, record, files].filter(({ ok }) => !ok).map(({ reason }) => reason)
  }

  async function forget(everything) {
    await fs.rm(tokenFile, { force: true })
    if (everything) await fs.rm(savedFile, { force: true })
  }

  async function runDisconnect(before, t) {
    const outside = { language: await readUiLanguage() }
    let left = false // the public names or the proxy, for another disconnect
    const plan = {
      // First, so the previews are closed to the public whatever happens to the rest.
      ...(before.base === before.saved.base && { async base() {
        try { await settings.write('-') } finally { await services.previews.rebase('-') }
      } }),
      ...(before.token && { record: () => removeRecord(before, t, outside) }),
      proxy: () => removeSite(outside),
      token: () => forget(!left),
    }
    for (const [step, work] of Object.entries(plan)) {
      report({ action: 'disconnect', step, state: 'started' })
      const { ok, reason, conflict } = await attempt(work, t)
      if (!ok) failed = true
      if (!ok && step !== 'record') left = true
      const said = reason ?? conflict
      report({ action: 'disconnect', step, state: ok ? 'done' : 'failed', ...(said && { reason: said }) })
    }
  }

  const service = {
    status,

    // Answers once the run has started. Its progress comes as events.
    async connect(input) {
      const { base: named, token: given, replace } = input ?? {}
      const base = typeof named === 'string' ? named.trim().toLowerCase().replace(/\.$/, '') : ''
      const token = typeof given === 'string' ? given.trim() : ''
      if (!base.includes('.') || !SETTINGS[KEY].accepts(base)) throw refusal(400, 'The preview base is a host name, such as preview.example.com.')
      // The file has one line per variable, so a line break in the token would add another.
      if (!/^[\w-]+$/.test(token)) throw refusal(400, 'This is not a DNS API token.')
      await begin('connect', async t => {
        if (!services.previews) throw refusal(409, 'This server serves no previews.')
        const before = await stored()
        if (before.state === 'connected') throw refusal(409, t(`${before.base} is connected. Disconnect it first.`, `${before.base}이(가) 연결되어 있습니다. 먼저 연결을 끊으세요.`))
        if (before.state === 'manual' && replace !== true) {
          throw Object.assign(refusal(409, t(
            `The preview base ${before.base} was set by hand. Confirm that it is to be replaced.`,
            `미리보기 기준 이름 ${before.base}은(는) 직접 설정한 값입니다. 바꿔도 되는지 확인해 주세요.`,
          )), { data: { base: before.base, state: 'manual' } })
        }
        return () => runConnect({ base, token, before }, t)
      })
      return status()
    },

    // Answers when everything is removed.
    async disconnect() {
      await begin('disconnect', async t => {
        const before = await stored()
        if (before.saved) return () => runDisconnect(before, t)
        if (before.state === 'manual') throw refusal(409, t(
          `The preview base ${before.base} was set by hand. Remove it by hand: gusta config set --global ${KEY} -`,
          `미리보기 기준 이름 ${before.base}은(는) 직접 설정한 값입니다. 직접 해제하세요: gusta config set --global ${KEY} -`,
        ))
        return async () => {}
      })
      await running
      return status()
    },

    async progress() { return { ...await status(), steps } },

    // A connection in progress is undone.
    async dispose() {
      stopping.abort()
      await running
    },
  }
  // Once per start, on the chain the other runs use: they wait for it and so does dispose.
  if (services.previews) running = runRefresh()
    .catch(error => process.emitWarning(`The preview proxy was not refreshed (${error?.code ?? error?.name}).`))
  return service
}

/** @returns {import('./hyper-contract.mjs').HyperRoute[]} */
export function routes(_context, service) {
  const { domain, connectDomain, disconnectDomain } = CONTRACT.routes
  const local = { path: CONTRACT.localRoutes.domain, local: true }
  return [
    { ...domain, handler: () => service.status() },
    { ...connectDomain, handler: ({ body }) => service.connect(body) },
    { ...disconnectDomain, handler: () => service.disconnect() },
    { ...local, method: 'GET', handler: () => service.progress() },
    { ...local, method: 'POST', handler: async ({ body }) => {
      await (body?.disconnect === true ? service.disconnect() : service.connect(body))
      return service.progress()
    } },
  ]
}

const USAGE = 'gusta hyper domain connect <base> --token-file <file | -> [--replace] | disconnect | status'

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export async function domainCLI(command, [action, ...args], deps = {}) {
  const {
    env = process.env, callLocal: call = callLocal, readFile = nodeFs.readFile, stdin = readStdin, sleep = delay,
    write = text => process.stdout.write(text),
  } = deps
  const t = translator(await readUiLanguage())
  const route = CONTRACT.localRoutes.domain
  const tokenHelp = [t(...DNS_PROVIDERS.cloudflare.zoneLimited), t(
    'The server checks the number of zones and DNS editing. It cannot see the token\'s other permissions.',
    '서버는 zone 수와 DNS 편집 권한만 검사합니다. 토큰의 다른 권한은 볼 수 없습니다.',
  )].join('\n')
  // The usage never repeats what was typed: it could be a token.
  const wrong = () => new SkillPackageError(`${USAGE}\n${tokenHelp}`)
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({ args, allowPositionals: true, options: action === 'connect' ? { 'token-file': { type: 'string' }, replace: { type: 'boolean' } } : {} }))
  } catch { throw wrong() }
  if (!['connect', 'disconnect', 'status'].includes(action) || positionals.length !== (action === 'connect' ? 1 : 0)) throw wrong()

  let shown = 0
  const later = [] // notices of finished steps, printed only if the run does not fail
  function show({ steps }) {
    for (const { step, state, reason, ownerOnly } of steps.slice(shown)) {
      if (state === 'started') continue
      const word = state === 'done' ? t('done', '완료') : t('failed', '실패')
      write(`${step}: ${word}${reason ? ` — ${reason}` : ''}\n`)
      if (!ownerOnly) continue
      if (state === 'done') later.push(ownerOnly)
      else write(`  ${ownerOnly}\n`)
    }
    shown = steps.length
  }
  const line = ({ base, state }) => `${base === '-' ? t('No preview domain', '미리보기 도메인 없음') : base}  ${state}\n`

  if (action === 'status') return void write(line(await call(route, undefined, { env })))
  let result
  if (action === 'disconnect') result = await call(route, { disconnect: true }, { env })
  else {
    const file = values['token-file']
    if (!file) throw wrong()
    let token
    try { token = (file === '-' ? await stdin() : await readFile(file, 'utf8')).trim() }
    catch (error) { throw new SkillPackageError(t(`The token file could not be read (${error.code}).`, `토큰 파일을 읽지 못했습니다 (${error.code}).`)) }
    write(`${tokenHelp}\n`)
    result = await call(route, { base: positionals[0], token, ...(values.replace && { replace: true }) }, { env })
    while (result.state === 'connecting') {
      show(result)
      await sleep(POLL_MS)
      result = await call(route, undefined, { env })
    }
  }
  show(result)
  if (result.state !== 'failed') for (const notice of later) write(`  ${notice}\n`)
  write(line(result))
  if (result.state === 'failed') throw new SkillPackageError(t('The preview domain was not changed completely. See the failed step above.', '미리보기 도메인 변경이 끝까지 되지 않았습니다. 위의 실패한 단계를 보세요.'))
}
