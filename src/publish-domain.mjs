// The owner's preview domain: connects it, disconnects it and reports its state, without a model call.
// Local route: GET /local/domain → {base, state, steps}. POST takes {base, token, replace?} or {disconnect: true}.
// Events on stream `system`, kind `domain`: {action: 'connect' | 'disconnect', step, state, reason?, ownerOnly?}
// with state `started`, `done` or `failed`. `ownerOnly` is what only the owner can do, outside this server.
// That of a `done` step counts only if the run succeeds: a `failed` step says all the owner is to do.
// The proxy also serves a connected external host name and the products' names: every change here keeps those sites.
// The products' go with the preview domain, whose token they use: a disconnect removes their records and certificates, and
// its answer names in `uncleaned` those it could not. A connect connects the saved names of its zone again.
// A start with a connected domain or external host name writes the proxy's listening addresses again if they changed. It says nothing
// unless it fails: kind `domain-refresh`, {action: 'refresh', step: 'proxy', state: 'failed', reason}.
// The DNS token goes to its own file and to the DNS module, nowhere else.
// src/publish-external-hostname.mjs connects the external host name with the input check, the runs and the command of this file.
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './web-cli.mjs'
import { CONTRACT } from './web-contract.mjs'
import { checkToken, DNS_PROVIDERS, putWildcard, removeWildcard } from './publish-dns.mjs'
import { networkAddresses } from './host-network.mjs'
import { configure, ensureProxy, listenAddresses, refresh, remove, TOKEN_VARIABLE, waitCertificate, writtenAddresses } from './publish-proxy.mjs'
import { connectedSites, siteFiles, tokenIn } from './publish-sites.mjs'
import { effectiveSettings, readGlobalSettings, SETTINGS, vibeSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const KEY = 'publish-preview-base'
const POLL_MS = 1000

export const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })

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

export async function writeGlobalSetting(key, value) {
  const { ok } = await vibeSettings({ global: true, set: [`${key}=${value}`] })
  if (!ok) throw new Error('The global settings are not valid.')
}

const globalBase = {
  // Read each time: the owner can change it with `gusta config` while the server runs.
  async read() { return effectiveSettings(null, null, await readGlobalSettings()).settings.find(({ key }) => key === KEY).value.toLowerCase() },
  write: base => writeGlobalSetting(KEY, base),
}

export const privateFiles = fs => ({
  async read(file) {
    try { return await fs.readFile(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  },
  async write(file, text) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}`
    try {
      await fs.writeFile(temp, text, { mode: 0o600, flag: 'wx' })
      await fs.rename(temp, file)
    } finally { await fs.rm(temp, { force: true }) }
  },
})

// The host name and the token of a connect request. `key` is the setting the name goes to.
export function connectionInput(named, given, key, notHost) {
  const name = typeof named === 'string' ? named.trim().toLowerCase().replace(/\.$/, '') : ''
  const token = typeof given === 'string' ? given.trim() : ''
  if (!name.includes('.') || !SETTINGS[key].accepts(name)) throw refusal(400, notHost)
  // The file has one line per variable, so a line break in the token would add another.
  if (!/^[\w-]+$/.test(token)) throw refusal(400, 'This is not a DNS API token.')
  return { name, token }
}

// Every step answers {ok, reason?}. An exception's text can hold anything, so only its code is passed on.
export async function attempt(work, t) {
  try { return await work() ?? { ok: true } } catch (error) {
    const code = /^[A-Z][A-Z0-9_]{1,40}$/.test(error?.code) ? ` (${error.code})` : ''
    return { ok: false, reason: t(`The step ended with an error${code}.`, `단계가 오류로 끝났습니다${code}.`) }
  }
}

// Removes the DNS record through `work`. `name` is what the owner deletes by hand when that fails.
export async function dropRecord({ token, name, work }, t) {
  const result = token
    ? await attempt(work, t)
    : { ok: false, reason: t('The DNS token is gone.', 'DNS 토큰이 없습니다.') }
  // The token is deleted either way: a token that no longer works must not keep the name connected.
  return result.ok ? result : { ...result, reason: `${result.reason} ${t(`Delete the DNS record ${name} by hand.`, `DNS 레코드 ${name}을(를) 직접 지우세요.`)}` }
}

export const noPublicAddress = (key, t) => ({ ok: false, reason: t(
  `No network interface of this server has a public address, so it is probably behind address translation. Set up the DNS record and the HTTPS channel by hand, then set ${key}: gusta config --global`,
  `이 서버의 네트워크 인터페이스에 공개 주소가 없습니다. 주소 변환(NAT) 뒤에 있는 것으로 보입니다. DNS 레코드와 HTTPS 채널을 직접 만든 뒤 ${key}을(를) 설정하세요: gusta config --global`) })

// Both connections write the configuration of the one proxy, so a server changes one of them at a time.
const lines = new WeakMap() // the server's services → {busy: the subject of the run, tail: the last job}

// A product's name keeps its address: a base or an external host name above it would take it over.
export function refuseAboveProduct(name, services, t) {
  const host = services.live?.hosts?.under(name)
  if (host) throw refusal(409, t(
    `${host} is a host name of a hosted product and belongs to ${name}. Choose another name or remove that host name first.`,
    `${host}은(는) 호스팅된 제품의 호스트 이름이고 ${name}에 속합니다. 다른 이름을 고르거나 그 호스트 이름을 먼저 제거하세요.`))
}

// The runs of one connection. `publish` sends the event of each step.
export function createRuns({ services, subject, publish }) {
  const line = lines.get(services) ?? { busy: null, tail: Promise.resolve() }
  lines.set(services, line)
  const stopping = new AbortController()
  let action = null // 'connect' or 'disconnect'
  let own = Promise.resolve()
  let failed = false // the last run
  let steps = [] // the events of the last run

  function report(event) {
    steps.push(event)
    publish(event)
  }
  const queue = (job, onError) => own = line.tail = line.tail.then(job).catch(onError)

  return {
    get action() { return action },
    get failed() { return failed },
    get steps() { return steps },
    signal: stopping.signal,
    queue,

    // What `read` finds, read again when a run began or ended meanwhile: one answer could mix what was there before and after it.
    async steady(read) {
      for (;;) {
        const before = { action, steps }
        const found = await read()
        if (before.action === action && before.steps === steps) return found
      }
    },

    // `prepare` may refuse; the job it returns runs on its own.
    async begin(next, prepare) {
      if (stopping.signal.aborted) throw refusal(409, 'The server is stopping.')
      if (line.busy) throw refusal(409, `The ${line.busy} is being changed. Wait until it ends.`)
      line.busy = subject
      action = next
      const end = () => { line.busy = action = null }
      try {
        const job = await prepare(translator(await readUiLanguage()))
        failed = false
        steps = []
        queue(job, error => { failed = true; process.emitWarning(`The ${subject} run stopped (${error?.code ?? error?.name}).`) }).then(end)
      } catch (error) { end(); throw error }
    },

    // Runs `job` after the run in progress, as a run that no request began.
    follow(next, job) {
      queue(async () => {
        if (stopping.signal.aborted) return
        // A request that came before this job runs after it and holds the line already.
        const free = !line.busy
        if (free) line.busy = subject
        action = next
        try { await job(translator(await readUiLanguage())) } finally {
          action = null
          if (free) line.busy = null
        }
      }, error => process.emitWarning(`The ${subject} run stopped (${error?.code ?? error?.name}).`))
    },

    // Runs the steps up to one that fails. Then `undo` takes the earlier ones back and answers what it could not, in words.
    async connect(plan, undo, t) {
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
        const left = await undo()
        failed = true
        report({ action: 'connect', step, state: 'failed', reason: [reason, ...left].join(' '), ...(ownerOnly && { ownerOnly }) })
        return
      }
    },

    // Runs every step. Each is told whether something is left for another disconnect.
    async disconnect(plan, t) {
      let left = false
      for (const [step, work] of Object.entries(plan)) {
        report({ action: 'disconnect', step, state: 'started' })
        const { ok, reason, conflict } = await attempt(() => work(left), t)
        if (!ok) failed = true
        // Records cannot be removed again without the token, which goes in any case.
        if (!ok && !['record', 'names'].includes(step)) left = true
        const said = reason ?? conflict
        report({ action: 'disconnect', step, state: ok ? 'done' : 'failed', ...(said && { reason: said }) })
      }
    },

    ended: () => own,

    // A connection in progress is undone.
    async dispose() {
      stopping.abort()
      await own
    },
  }
}

const DEFAULTS = { fs: nodeFs, settings: globalBase, networkInterfaces, networkAddresses, publicAddresses, checkToken, putWildcard, removeWildcard, ensureProxy, configure, refresh, waitCertificate, remove, writtenAddresses, connectedSites }

/** @param {import('./web-contract.mjs').WebContext} context */
export function create({ env, settings: started, journal, services, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.domain }
  const { fs, settings } = deps
  // The saved file stays while something is left to undo.
  const { previewToken: tokenFile, previewSaved: savedFile } = siteFiles(env)
  const files = privateFiles(fs)
  let uncleaned = [] // the products' names the last disconnect left something of
  const runs = createRuns({ services, subject: 'preview domain', publish: event => journal.append('system', 'domain', event) })

  // What the files say, whatever the last run did.
  async function stored() {
    const [base, savedText, tokenText] = await Promise.all([settings.read(), files.read(savedFile), files.read(tokenFile)])
    const saved = savedText && JSON.parse(savedText)
    const token = tokenIn(tokenText, TOKEN_VARIABLE)
    let state = base === '-' ? 'none' : 'manual'
    if (saved && base === saved.base) state = token ? 'connected' : 'failed'
    else if (saved && base === '-') state = 'failed'
    return { base, saved, token, state }
  }

  async function status() {
    const { base, state } = await runs.steady(stored)
    if (runs.action === 'connect') return { base, state: 'connecting' }
    if (runs.action === 'disconnect') return { base, state: base === '-' ? 'none' : state }
    return { base, state: runs.failed ? 'failed' : state }
  }

  const removeRecord = ({ token, saved }, t, outside) =>
    dropRecord({ token, name: `*.${saved.base}`, work: () => deps.removeWildcard({ token, ...saved }, outside) }, t)

  const listening = async interfaces => listenAddresses({ interfaces, excluded: await deps.networkAddresses() })
  const previewSite = base => ({ base, port: services.previews.port, tokenFile })
  // {external} while an external host name is connected, {products} while the preview domain and a product's name are.
  // `connecting` is the base being connected, which the setting does not name yet.
  const otherSites = async connecting => {
    const { external, products } = await deps.connectedSites({ env, settings: started, connecting })
    return { ...(external && { external }), ...(products && { products }) }
  }
  // `written` is what the proxy listened on before a connection that is being undone.
  const removeSite = async (outside, written) => {
    const { products, ...left } = await otherSites()
    return deps.remove({ ...left, bind: () => listening(deps.networkInterfaces()), written }, outside)
  }

  // The server's addresses can change, or it can join the private network, after a domain was connected.
  async function runRefresh() {
    const outside = { language: await readUiLanguage() }
    const { ok, reason } = await attempt(async () => {
      const { saved, state } = await stored()
      const sites = { ...(state === 'connected' && { preview: previewSite(saved.base) }), ...await otherSites() }
      if (!Object.keys(sites).length) return
      return deps.refresh({ ...sites, bind: () => listening(deps.networkInterfaces()) }, outside)
    }, translator(outside.language))
    // Not kind `domain`: the web client would show the connected domain as failed.
    if (!ok) journal.append('system', 'domain-refresh', { action: 'refresh', step: 'proxy', state: 'failed', reason })
  }

  async function runConnect({ base, token, before }, t) {
    const outside = { language: await readUiLanguage() }
    const abortable = { ...outside, sleep: ms => delay(ms, undefined, { signal: runs.signal }) }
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
        if (!addresses.length) return noPublicAddress(KEY, t)
      },
      async record() {
        // An interrupted run can leave the record of another base behind.
        if (before.saved && before.token && before.saved.base !== base) await removeRecord(before, t, outside)
        stage = 1
        await files.write(savedFile, JSON.stringify({ base, zone }) + '\n')
        await files.write(tokenFile, `${TOKEN_VARIABLE}=${token}\n`)
        return deps.putWildcard({ token, zone, base, addresses }, outside)
      },
      async proxy() {
        const installed = await deps.ensureProxy(outside)
        if (!installed.ok) return installed
        const other = await otherSites(base)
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
    await runs.connect(plan, async () => stage ? undo({ token, saved: { base, zone } }, { stage, written }, t, outside) : [], t)
    if (!runs.failed) services.live?.hosts?.reconnect({ all: true })
  }

  // Returns what could not be undone, in words.
  async function undo(connection, { stage, written }, t, outside) {
    const proxy = stage === 2 ? await attempt(() => removeSite(outside, written), t) : { ok: true }
    const record = await removeRecord(connection, t, outside)
    const kept = await attempt(() => forget(proxy.ok), t)
    return [proxy, record, kept].filter(({ ok }) => !ok).map(({ reason }) => reason)
  }

  async function forget(everything) {
    await fs.rm(tokenFile, { force: true })
    if (everything) await fs.rm(savedFile, { force: true })
  }

  async function runDisconnect(before, t) {
    const outside = { language: await readUiLanguage() }
    const { hosts } = services.live ?? {}
    await runs.disconnect({
      // First, so the previews are closed to the public whatever happens to the rest.
      ...(before.base === before.saved.base && { async base() {
        try { await settings.write('-') } finally { await services.previews.rebase('-') }
      } }),
      ...(before.token && { record: () => removeRecord(before, t, outside) }),
      proxy: () => removeSite(outside),
      // After the proxy stopped serving them, else it would issue their certificates again.
      ...(before.saved.zone && hosts?.under(before.saved.zone.name) && { async names() {
        const result = await hosts.release({ token: before.token, zone: before.saved.zone }, t, outside)
        uncleaned = result.uncleaned
        return result
      } }),
      token: left => forget(!left),
    }, t)
  }

  // Ends once everything is removed.
  async function disconnected() {
    await runs.ended()
    return { ...await status(), ...(uncleaned.length && { uncleaned }) }
  }

  const service = {
    status,

    // {base, zone, token} while a domain is connected, for the products' names, else null. No route answers it.
    async connection() {
      const { saved, token, state } = await stored()
      return state === 'connected' ? { ...saved, token } : null
    },

    // Answers once the run has started. Its progress comes as events.
    async connect(input) {
      const { base: named, token: given, replace } = input ?? {}
      const { name: base, token } = connectionInput(named, given, KEY, 'The preview base is a host name, such as preview.example.com.')
      await runs.begin('connect', async t => {
        if (!services.previews) throw refusal(409, 'This server serves no previews.')
        const before = await stored()
        if (before.state === 'connected') throw refusal(409, t(`${before.base} is connected. Disconnect it first.`, `${before.base}이(가) 연결되어 있습니다. 먼저 연결을 끊으세요.`))
        refuseAboveProduct(base, services, t)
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
      await runs.begin('disconnect', async t => {
        uncleaned = []
        const before = await stored()
        if (before.saved) return () => runDisconnect(before, t)
        if (before.state === 'manual') throw refusal(409, t(
          `The preview base ${before.base} was set by hand. Remove it by hand: gusta config set --global ${KEY} -`,
          `미리보기 기준 이름 ${before.base}은(는) 직접 설정한 값입니다. 직접 해제하세요: gusta config set --global ${KEY} -`,
        ))
        return async () => {}
      })
      return disconnected()
    },

    // Closes the previews to the public now, for a base set by hand too. A connection is disconnected as a whole.
    async turnOff() {
      await runs.begin('disconnect', async t => {
        uncleaned = []
        const before = await stored()
        if (before.saved && before.state !== 'manual') return () => runDisconnect(before, t)
        return () => runs.disconnect({ async base() {
          try { await settings.write('-') } finally { await services.previews?.rebase('-') }
        } }, t)
      })
      return disconnected()
    },

    async progress() { return { ...await status(), steps: runs.steps } },

    // For a page that opens now and is sent no earlier event. The steps of an earlier server are in the journal only.
    async read() {
      const steps = runs.steps.length ? runs.steps
        : journal.since(0, ['system']).filter(({ kind }) => kind === 'domain').map(({ data }) => data)
      return { ...await status(), steps }
    },

    dispose: () => runs.dispose(),
  }
  // Once per start, on the chain the other runs use: they wait for it and so does dispose.
  if (services.previews) runs.queue(async () => {
    await runRefresh()
    // A server that ended while it connected the names of a domain left them.
    if (await service.connection()) services.live?.hosts?.reconnect()
  }, error => process.emitWarning(`The preview proxy was not refreshed (${error?.code ?? error?.name}).`))
  return service
}

/** @returns {import('./web-contract.mjs').WebRoute[]} */
export function routes(_context, service) {
  const { domain, connectDomain, disconnectDomain } = CONTRACT.routes
  const local = { path: CONTRACT.localRoutes.domain, local: true }
  return [
    { ...domain, handler: () => service.read() },
    { ...connectDomain, handler: ({ body }) => service.connect(body) },
    { ...disconnectDomain, handler: () => service.disconnect() },
    { ...local, method: 'GET', handler: () => service.progress() },
    { ...local, method: 'POST', handler: async ({ body }) => {
      await (body?.disconnect === true ? service.disconnect() : service.connect(body))
      return service.progress()
    } },
  ]
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The connect, disconnect and status commands of one connection.
 * @param {object} options
 * @param {string} options.field the name's field in the request and the answer
 * @param {object} [options.flags] more connect options of parseArgs, each sent as `true`
 * @param {(answer: any, t: Function) => string} options.describe the state line
 * @param {boolean} [options.statusSteps] `status` also shows the steps of the last run
 * @param {[string, string]} options.incomplete what a failed change says
 */
export async function connectionCLI([action, ...args], { route, usage, field, flags = {}, describe, statusSteps = false, incomplete }, deps = {}) {
  const {
    env = process.env, callLocal: call = callLocal, readFile = nodeFs.readFile, stdin = readStdin, sleep = delay,
    write = text => process.stdout.write(text),
  } = deps
  const t = translator(await readUiLanguage())
  const tokenHelp = [t(...DNS_PROVIDERS.cloudflare.zoneLimited), t(
    'The server checks the number of zones and DNS editing. It cannot see the token\'s other permissions.',
    '서버는 zone 수와 DNS 편집 권한만 검사합니다. 토큰의 다른 권한은 볼 수 없습니다.',
  )].join('\n')
  // The usage never repeats what was typed: it could be a token.
  const wrong = () => new SkillPackageError(`${usage}\n${tokenHelp}`)
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({ args, allowPositionals: true, options: action === 'connect' ? { 'token-file': { type: 'string' }, ...flags } : {} }))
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
  const line = answer => `${describe(answer, t)}\n`

  if (action === 'status') {
    const answer = await call(route, undefined, { env })
    if (statusSteps) show(answer)
    return void write(line(answer))
  }
  let result
  if (action === 'disconnect') result = await call(route, { disconnect: true }, { env })
  else {
    const file = values['token-file']
    if (!file) throw wrong()
    let token
    try { token = (file === '-' ? await stdin() : await readFile(file, 'utf8')).trim() }
    catch (error) { throw new SkillPackageError(t(`The token file could not be read (${error.code}).`, `토큰 파일을 읽지 못했습니다 (${error.code}).`)) }
    write(`${tokenHelp}\n`)
    result = await call(route, { [field]: positionals[0], token, ...Object.fromEntries(Object.keys(flags).filter(name => values[name]).map(name => [name, true])) }, { env })
    while (result.state === 'connecting') {
      show(result)
      await sleep(POLL_MS)
      result = await call(route, undefined, { env })
    }
  }
  show(result)
  if (result.state !== 'failed') for (const notice of later) write(`  ${notice}\n`)
  write(line(result))
  if (result.state === 'failed') throw new SkillPackageError(t(...incomplete))
}

export const domainCLI = (command, args, deps) => connectionCLI(args, {
  route: CONTRACT.localRoutes.domain, field: 'base', flags: { replace: { type: 'boolean' } },
  usage: 'gusta vps domain connect <base> --token-file <file | -> [--replace] | disconnect | status',
  describe: ({ base, state }, t) => `${base === '-' ? t('No preview domain', '미리보기 도메인 없음') : base}  ${state}`,
  incomplete: ['The preview domain was not changed completely. See the failed step above.', '미리보기 도메인 변경이 끝까지 되지 않았습니다. 위의 실패한 단계를 보세요.'],
}, deps)
