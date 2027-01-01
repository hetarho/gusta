// The owner's external host name: connects it, disconnects it and reports its state, without a model call (ARCH-22).
// Local route: GET /local/external → {host, state, steps}. POST takes {host, token} or {disconnect: true}.
// Events on stream `system`, kind `external`: {host: {action, step, state, reason?, ownerOnly?}}, each field as in kind `domain`.
// A name set by hand has state `manual`: its channel is the owner's, and nothing here changes it.
// The proxy also serves a connected preview domain and the products' names: every change here keeps those sites. The refresh at a start is
// that of src/publish-domain.mjs, for every site.
import nodeFs from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT } from './web-contract.mjs'
import { checkToken, putRecord, removeRecord } from './publish-dns.mjs'
import { attempt, connectionCLI, connectionInput, createRuns, dropRecord, noPublicAddress, privateFiles, publicAddresses, refusal, refuseAboveProduct, writeGlobalSetting } from './publish-domain.mjs'
import { networkAddresses } from './host-network.mjs'
import { configure, ensureProxy, EXTERNAL_TOKEN_VARIABLE, listenAddresses, remove, waitCertificate, writtenAddresses } from './publish-proxy.mjs'
import { connectedSites, globalSettings, siteFiles, tokenIn } from './publish-sites.mjs'
import { SETTINGS } from './settings.mjs'
import { readUiLanguage } from './ui-language.mjs'

const KEY = 'publish-external-hostname'
const PORT_KEY = 'publish-external-port'

const names = {
  // Read each time: the owner can change them with `gusta config` while the server runs.
  async read() {
    const settings = await globalSettings()
    return { host: settings[KEY].toLowerCase(), base: settings['publish-preview-base'].toLowerCase(), hosts: settings['web-hostnames'] }
  },
  write: host => writeGlobalSetting(KEY, host),
}

const DEFAULTS = { fs: nodeFs, settings: names, networkInterfaces, networkAddresses, publicAddresses, checkToken, putRecord, removeRecord, ensureProxy, configure, waitCertificate, remove, writtenAddresses, connectedSites }

/** @param {import('./web-contract.mjs').WebContext} context */
export function create(context) {
  // `live` holds the name the listener and the external sessions go by.
  const { env, settings: live, journal, services, deps: injected } = context
  const deps = { ...DEFAULTS, ...injected?.externalHost }
  const { fs, settings } = deps
  // The saved file stays while something is left to undo.
  const { externalToken: tokenFile, externalSaved: savedFile } = siteFiles(env)
  const files = privateFiles(fs)
  const runs = createRuns({ services, subject: 'external host name', publish: host => journal.append('system', 'external', { host }) })

  // What the files say, whatever the last run did.
  async function stored() {
    const [{ host, base, hosts }, savedText, tokenText] = await Promise.all([settings.read(), files.read(savedFile), files.read(tokenFile)])
    const saved = savedText && JSON.parse(savedText)
    const token = tokenIn(tokenText, EXTERNAL_TOKEN_VARIABLE)
    let state = host === '-' ? 'none' : 'manual'
    if (saved && host === saved.host) state = token ? 'connected' : 'failed'
    else if (saved && host === '-') state = 'failed'
    return { host, base, hosts, saved, token, state }
  }

  async function status() {
    const { host, state } = await runs.steady(stored)
    const { action, failed, steps } = runs
    if (action === 'connect') return { host, state: 'connecting', steps }
    if (action === 'disconnect') return { host, state: host === '-' ? 'none' : state, steps }
    return { host, state: failed ? 'failed' : state, steps }
  }

  const dropOwnRecord = ({ token, saved }, t, outside) =>
    dropRecord({ token, name: saved.host, work: () => deps.removeRecord({ token, ...saved }, outside) }, t)
  const listening = async interfaces => listenAddresses({ interfaces, excluded: await deps.networkAddresses() })
  // {preview} while a preview domain is connected, with {products} while a product's name is, else {}.
  const otherSites = async () => {
    const { preview, products } = await deps.connectedSites({ env, settings: live })
    return { ...(preview && { preview }), ...(products && { products }) }
  }
  // `written` is what the proxy listened on before a connection that is being undone.
  const removeSite = async (outside, written) =>
    deps.remove({ ...await otherSites(), bind: () => listening(deps.networkInterfaces()), written }, outside)

  // Without the live name no code, request or session can start any more, so none follows the ones ended here.
  function endSessions() {
    live[KEY] = '-'
    services.external.endAll()
  }

  async function runConnect({ host, token, before }, t) {
    const outside = { language: await readUiLanguage() }
    const abortable = { ...outside, sleep: ms => delay(ms, undefined, { signal: runs.signal }) }
    let interfaces
    let addresses
    let zone
    let written
    let stage = 0 // 1 = the record may exist, 2 = the proxy's site too, 3 = the setting and the listener too
    const plan = {
      async token() {
        const result = await deps.checkToken({ token, base: host }, outside)
        zone = result.zone
        return result
      },
      async address() {
        interfaces = deps.networkInterfaces()
        addresses = await deps.publicAddresses(interfaces)
        if (!addresses.length) return noPublicAddress(KEY, t)
      },
      async record() {
        // An interrupted run can leave the record of another name behind.
        if (before.saved && before.token && before.saved.host !== host) await dropOwnRecord(before, t, outside)
        stage = 1
        await files.write(savedFile, JSON.stringify({ host, zone }) + '\n')
        await files.write(tokenFile, `${EXTERNAL_TOKEN_VARIABLE}=${token}\n`)
        return deps.putRecord({ token, zone, host, addresses }, outside)
      },
      async proxy() {
        const installed = await deps.ensureProxy(outside)
        if (!installed.ok) return installed
        const other = await otherSites()
        if (other.preview) written = await deps.writtenAddresses(outside)
        stage = 2
        const bind = await listening(interfaces)
        return deps.configure({ ...other, external: { host, port: Number(live[PORT_KEY] ?? SETTINGS[PORT_KEY].default), tokenFile }, bind }, outside)
      },
      certificate: () => deps.waitCertificate({ name: host }, abortable),
      async host() {
        stage = 3
        await settings.write(host)
        live[KEY] = host
      },
      async listener() {
        try { await context.externalListener.listen() } catch (error) {
          // The listener's own words, such as a port in use.
          if (error instanceof SkillPackageError) return { ok: false, reason: error.message }
          throw error
        }
      },
    }
    await runs.connect(plan, () => undo({ token, saved: { host, zone } }, { stage, written }, t, outside), t)
  }

  // Returns what could not be undone, in words.
  async function undo(connection, { stage, written }, t, outside) {
    if (!stage) return []
    const results = []
    const take = async work => { const result = await attempt(work, t); results.push(result); return result.ok }
    if (stage === 3) {
      await take(endSessions)
      await take(() => context.externalListener.close())
      await take(() => settings.write('-'))
    }
    const removed = stage < 2 || await take(() => removeSite(outside, written))
    results.push(await dropOwnRecord(connection, t, outside))
    await take(() => forget(removed))
    return results.filter(({ ok }) => !ok).map(({ reason }) => reason)
  }

  async function forget(everything) {
    await fs.rm(tokenFile, { force: true })
    if (everything) await fs.rm(savedFile, { force: true })
  }

  async function runDisconnect(before, t) {
    const outside = { language: await readUiLanguage() }
    await runs.disconnect({
      // First, so external access is closed whatever happens to the rest, after a restart too.
      ...((before.state !== 'manual' || live[KEY] === before.saved.host) && { sessions: endSessions, listener: () => context.externalListener.close() }),
      // A name set by hand since the connection is the owner's and stays, for the next start.
      ...(before.state !== 'manual' && { host: () => settings.write('-') }),
      proxy: () => removeSite(outside),
      ...(before.token && { record: () => dropOwnRecord(before, t, outside) }),
      token: left => forget(!left),
    }, t)
  }

  // The preview wildcard would shadow a name under its base, and a control host name on the public channel
  // would be a second way in.
  function refuseTaken(host, { base, hosts }, t) {
    if (base !== '-' && (host === base || host.endsWith(`.${base}`))) throw refusal(409, t(
      `${host} belongs to the preview base ${base}. Choose a name outside it.`, `${host}은(는) 미리보기 기준 이름 ${base}에 속합니다. 그 밖의 이름을 고르세요.`))
    // The server goes by the names it started with, the next start by the saved ones.
    const control = [hosts, live['web-hostnames']].flatMap(list => (list ?? '-').split(',')).map(name => name.trim().toLowerCase())
    if (control.includes(host)) throw refusal(409, t(
      `${host} is a host name of the control address (web-hostnames). Choose another name.`, `${host}은(는) 제어 주소의 호스트 이름(web-hostnames)입니다. 다른 이름을 고르세요.`))
  }

  const setByHand = (host, t) => refusal(409, t(
    `The external host name ${host} was set by hand. Remove it by hand, then restart the server: gusta config set --global ${KEY} -`,
    `외부 호스트 이름 ${host}은(는) 직접 설정한 값입니다. 직접 해제한 뒤 서버를 다시 시작하세요: gusta config set --global ${KEY} -`))

  return {
    status,

    // Answers once the run has started. Its progress comes as events.
    async connect(input) {
      const { name: host, token } = connectionInput(input?.host, input?.token, KEY, 'The external host name is a host name, such as remote.example.com.')
      await runs.begin('connect', async t => {
        if (!context.externalListener) throw refusal(409, 'This server serves no external access.')
        const before = await stored()
        if (before.state === 'connected') throw refusal(409, t(`${before.host} is connected. Disconnect it first.`, `${before.host}이(가) 연결되어 있습니다. 먼저 연결을 끊으세요.`))
        if (before.state === 'manual') throw setByHand(before.host, t)
        refuseTaken(host, before, t)
        refuseAboveProduct(host, services, t)
        return () => runConnect({ host, token, before }, t)
      })
      return status()
    },

    // Answers when everything is removed.
    async disconnect() {
      await runs.begin('disconnect', async t => {
        const before = await stored()
        if (before.saved && context.externalListener) return () => runDisconnect(before, t)
        if (before.state === 'manual') throw setByHand(before.host, t)
        return async () => {}
      })
      await runs.ended()
      return status()
    },

    // Ends external access now, one set by hand included. A connection is disconnected as a whole.
    async turnOff() {
      await runs.begin('disconnect', async t => {
        const before = await stored()
        if (before.saved && before.state !== 'manual' && context.externalListener) return () => runDisconnect(before, t)
        return () => runs.disconnect({ sessions: endSessions, listener: () => context.externalListener?.close(), host: () => settings.write('-') }, t)
      })
      await runs.ended()
      return status()
    },

    // The server closes its listeners before its services, and a run that ended in between can have opened this one.
    async dispose() {
      await runs.dispose()
      await context.externalListener?.close()
    },
  }
}

/** @returns {import('./web-contract.mjs').WebRoute[]} */
export function routes(_context, service) {
  const { externalHost, connectExternalHost, disconnectExternalHost } = CONTRACT.routes
  const local = { path: CONTRACT.localRoutes.external, local: true }
  return [
    { ...externalHost, handler: () => service.status() },
    { ...connectExternalHost, handler: ({ body }) => service.connect(body) },
    { ...disconnectExternalHost, handler: () => service.disconnect() },
    { ...local, method: 'GET', handler: () => service.status() },
    { ...local, method: 'POST', handler: ({ body }) => body?.disconnect === true ? service.disconnect() : service.connect(body) },
  ]
}

export const externalCLI = (command, args, deps) => connectionCLI(args, {
  route: CONTRACT.localRoutes.external, field: 'host', statusSteps: true,
  usage: 'gusta vps external connect <host> --token-file <file | -> | disconnect | status',
  describe: ({ host, state }, t) => `${host === '-' ? t('No external host name', '외부 호스트 이름 없음') : host}  ${state}` +
    (state === 'manual' ? ` — ${t('set by hand: the channel is your own', '직접 설정함: 채널은 소유자가 관리합니다')}` : ''),
  incomplete: ['The external host name was not changed completely. See the failed step above.', '외부 호스트 이름 변경이 끝까지 되지 않았습니다. 위의 실패한 단계를 보세요.'],
}, deps)
