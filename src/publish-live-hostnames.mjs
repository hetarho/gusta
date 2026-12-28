// The owner's host names of the hosted products (HYPER-48, ARCH-32): each has a DNS record, a certificate and a site of the
// proxy, all through the token of the connected preview domain. The names are in the products' records, `hosts`.
// `hostStates` there holds {connected: true} or {reason} for a name. One without an entry was not connected yet.
// A name with a reason is no site of the proxy and the preview listener refuses it (`openHosts` in src/publish-sites.mjs).
// {reason, retry: true} is one that a connect of the domain tries again. It stays closed until it is connected.
// Every change runs under the lock of src/publish-domain.mjs, which calls `reconnect` after a connect and `release` before the
// token goes. HostsState in src/web-contract.mjs describes what a client reads.
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { inZone, putRecord, removeRecord } from './publish-dns.mjs'
import { attempt, createRuns, dropRecord, noPublicAddress, publicAddresses, refusal } from './publish-domain.mjs'
import { networkAddresses } from './host-network.mjs'
import { configure, dropCertificate, listenAddresses, waitCertificate, writtenAddresses } from './publish-proxy.mjs'
import { connectedSites, globalSettings } from './publish-sites.mjs'
import { SETTINGS } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const EXTERNAL = 'publish-external-hostname', CONTROL = 'web-hostnames'

const DEFAULTS = { settings: globalSettings, networkInterfaces, networkAddresses, publicAddresses, putRecord, removeRecord, configure, waitCertificate, dropCertificate, writtenAddresses, connectedSites }

function hostInput(named) {
  const host = typeof named === 'string' ? named.trim().toLowerCase().replace(/\.$/, '') : ''
  if (!host.includes('.') || !SETTINGS[EXTERNAL].accepts(host)) throw refusal(400, 'A host name is needed, such as shop.example.com.')
  return host
}

/**
 * @param {object} options
 * @param {object} options.settings those the server started with
 * @param {object} options.store of src/publish-live-store.mjs
 * @param {(project: string, data: {host: string, reason?: string}) => void} options.tell sends the event of a changed name
 * @param {string | null} options.unavailable why this server hosts nothing
 */
export function createLiveHosts({ env, settings: started, services, store, tell, unavailable, deps: injected }) {
  const deps = { ...DEFAULTS, ...injected }
  const runs = createRuns({ services, subject: 'host name of a product', publish: () => {} })
  // host → {project, state} while it is changed. `state` is `connecting` or `removing`.
  const changing = new Map()
  // project → {host, reason}: the last change that did not end well.
  const failures = new Map()

  // {base, zone, token} of the connected preview domain, or null.
  const connectionOf = async () => await services.domain?.connection() ?? null
  // Every saved name. A damaged record must not stop the names of other projects.
  const saved = () => store.projects().flatMap(project => {
    try {
      const { hosts, hostStates = {} } = store.read(project)
      return hosts.map(host => ({ project, host, known: hostStates[host] }))
    } catch { return [] }
  })
  // Read and written at once, so no other change of the record comes between.
  function save(project, host, known, keep = true) {
    const record = store.read(project), { [host]: _, ...hostStates } = record.hostStates ?? {}
    const hosts = record.hosts.filter(name => name !== host)
    store.write(project, { ...record, hosts: keep ? [...hosts, host].sort() : hosts, hostStates: { ...hostStates, ...(keep && known && { [host]: known }) } })
  }

  function ended(project, host, reason) {
    changing.delete(host)
    if (reason) failures.set(project, { host, reason })
    // After the state is what the event makes a client read.
    tell(project, { host, ...(reason && { reason }) })
  }

  // The proxy with the sites that are connected and the names `added`. Without an address from the private network's client
  // the proxy keeps the ones it has: only connecting a domain widens it (ARCH-21).
  async function serve(outside, added = []) {
    const { products = [], ...sites } = await deps.connectedSites({ env, settings: started })
    const missing = added.filter(name => !products.some(({ host }) => host === name))
    const all = [...products, ...missing.map(host => ({ host, port: sites.preview.port, tokenFile: sites.preview.tokenFile }))]
    const now = listenAddresses({ interfaces: deps.networkInterfaces(), excluded: await deps.networkAddresses() })
    const bind = now.length ? now : await deps.writtenAddresses(outside) ?? []
    return deps.configure({ ...sites, ...(all.length && { products: all }), bind }, outside)
  }

  const dropName = ({ token, zone }, host, t, outside) =>
    dropRecord({ token, name: host, work: () => deps.removeRecord({ token, zone, host }, outside) }, t)
  const dropCert = (host, t, outside) => attempt(() => deps.dropCertificate({ name: host }, outside), t)
  const reasons = results => results.filter(({ ok }) => !ok).map(({ reason }) => reason)
  const abortable = outside => ({ ...outside, sleep: ms => delay(ms, undefined, { signal: runs.signal }) })
  const outsideZone = (host, { zone }, t) => t(`${host} is outside the zone ${zone.name} of the connected preview domain.`, `${host}은(는) 연결된 미리보기 도메인의 zone ${zone.name} 밖에 있습니다.`)
  const notYet = t => t('It was not connected yet. Add it again.', '아직 연결되지 않았습니다. 다시 추가하세요.')
  const noDomain = t => t('No preview domain is connected. Connect it first.', '연결된 미리보기 도메인이 없습니다. 먼저 연결하세요.')

  async function refuseTaken(project, host, connection, t) {
    if (!connection) throw refusal(409, noDomain(t))
    if (!inZone(host, connection.zone.name)) throw refusal(409, outsideZone(host, connection, t))
    const names = await deps.settings()
    // The server goes by the names it started with, the next start by the saved ones.
    const listed = key => [names[key], started[key]].flatMap(list => (list ?? '-').split(',')).map(name => name.trim().toLowerCase()).filter(name => name && name !== '-')
    const within = name => inZone(host, name)
    if (within(connection.base)) throw refusal(409, t(
      `${host} belongs to the preview base ${connection.base}. Choose a name outside it.`, `${host}은(는) 미리보기 기준 이름 ${connection.base}에 속합니다. 그 밖의 이름을 고르세요.`))
    const external = listed(EXTERNAL).find(within)
    if (external) throw refusal(409, t(`${host} belongs to the external host name ${external}. Choose a name outside it.`, `${host}은(는) 외부 호스트 이름 ${external}에 속합니다. 그 밖의 이름을 고르세요.`))
    const control = listed(CONTROL).find(within)
    if (control) throw refusal(409, t(`${host} belongs to the control address ${control}. Choose a name outside it.`, `${host}은(는) 제어 주소 ${control}에 속합니다. 그 밖의 이름을 고르세요.`))
    const holder = saved().find(name => name.host === host)
    if (holder && holder.project !== project) throw refusal(409, t(`Another project holds ${host}.`, `다른 프로젝트가 ${host}을(를) 쓰고 있습니다.`))
    if (holder?.known?.connected) throw refusal(409, t(`${host} is connected already.`, `${host}은(는) 이미 연결되어 있습니다.`))
    return holder
  }

  // `holder` is the saved name when it is tried again.
  async function runAdd(project, host, connection, holder, t) {
    const outside = { language: await readUiLanguage() }
    // The proxy serves a saved name until a failure is known of it.
    const served = holder && !holder.known
    let addresses
    let stage = 0 // 1 = the record may exist, 2 = the proxy's site too
    await runs.connect({
      async address() {
        addresses = await deps.publicAddresses(deps.networkInterfaces())
        if (!addresses.length) return noPublicAddress('publish-preview-base', t)
      },
      record() {
        stage = 1
        return deps.putRecord({ token: connection.token, zone: connection.zone, host, addresses }, outside)
      },
      async proxy() {
        stage = 2
        const result = await serve(outside, [host])
        // The proxy went back to the configuration before it.
        if (!result.ok) stage = 1
        return result
      },
      certificate: () => deps.waitCertificate({ name: host }, abortable(outside)),
      async name() {
        if ((await services.projects?.find(project))?.id !== project) return { ok: false, reason: t('The project was removed.', '프로젝트가 제거되었습니다.') }
        save(project, host, { connected: true })
      },
    }, async () => {
      if (!stage && !served) return []
      // First, because the proxy's sites go by the record.
      if (served) save(project, host, { reason: notYet(t) })
      return reasons([
        stage === 2 || served ? await attempt(() => serve(outside), t) : { ok: true },
        await dropName(connection, host, t, outside),
        await dropCert(host, t, outside),
      ])
    }, t)
    const reason = runs.failed ? runs.steps.at(-1).reason : undefined
    // A name that was saved before stays, so the owner can try it again.
    if (reason && holder) save(project, host, { reason })
    ended(project, host, reason)
  }

  // Goes on after a step that fails: the name is closed to the public in any case.
  async function runRemove(project, host, connection, t) {
    const outside = { language: await readUiLanguage() }
    const { known } = saved().find(name => name.project === project && name.host === host)
    // First, because the listener and the proxy's sites go by the record.
    save(project, host, null, false)
    const reachable = connection && inZone(host, connection.zone.name)
    // Without the token there is nothing but the saved name, unless the token was lost while the name was connected.
    if (!reachable && !known?.connected) return
    return reasons([
      await dropName(reachable ? connection : { token: null }, host, t, outside),
      reachable ? await attempt(() => serve(outside), t) : { ok: true },
      await dropCert(host, t, outside),
    ]).join(' ')
  }

  // The proxy serves these names already, because connecting the domain wrote their sites. Only one that failed before
  // gets its site here, once its record is made: until then its DNS may still belong to something else.
  async function runReconnect(names, t) {
    const outside = { language: await readUiLanguage() }
    const connection = await connectionOf()
    if (!connection) return
    // Runs `step` for all names at once, since each may wait minutes for its certificate. Answers the names that passed.
    // The others are closed together, because each rewrite restarts the proxy.
    const pass = async (names, step, passed = () => {}) => {
      const results = await Promise.all(names.map(async name => {
        const result = await attempt(() => step(name), t)
        // A start goes on with a name that has no entry.
        const stopped = !result.ok && runs.signal.aborted
        if (result.ok) passed(name)
        else if (stopped) changing.delete(name.host)
        return { ...name, ...result, stopped }
      }))
      await close(results.filter(({ ok, stopped }) => !ok && !stopped))
      return results.filter(({ ok }) => ok)
    }
    // A name that failed must not answer, wherever its DNS record points.
    const close = async failed => {
      if (!failed.length) return
      // First, because the proxy's sites go by the record.
      for (const { project, host, reason } of failed) save(project, host, { reason })
      const proxy = await attempt(() => serve(outside), t)
      await Promise.all(failed.map(async ({ project, host, reason: why }) => {
        const reason = [why, ...reasons([proxy, await dropName(connection, host, t, outside), await dropCert(host, t, outside)])].join(' ')
        save(project, host, { reason })
        ended(project, host, reason)
      }))
    }
    const inside = names.filter(({ host }) => inZone(host, connection.zone.name))
    for (const { project, host } of inside) changing.set(host, { project, state: 'connecting' })
    const recorded = await pass(inside, async ({ host }) => {
      const addresses = await deps.publicAddresses(deps.networkInterfaces())
      if (!addresses.length) return noPublicAddress('publish-preview-base', t)
      return deps.putRecord({ token: connection.token, zone: connection.zone, host, addresses }, outside)
    })
    const failedBefore = recorded.filter(({ known }) => known?.reason)
    const opened = failedBefore.length ? await attempt(() => serve(outside, failedBefore.map(({ host }) => host)), t) : { ok: true }
    await pass(recorded, ({ host, known }) => known?.reason && !opened.ok ? opened : deps.waitCertificate({ name: host }, abortable(outside)), ({ project, host }) => {
      save(project, host, { connected: true })
      ended(project, host)
    })
  }

  return {
    // The first saved name that is `name` or lies under it.
    under: name => saved().find(({ host }) => inZone(host, name))?.host,

    // The connected names of a project as addresses.
    async addresses(project) {
      const connection = await connectionOf()
      return connection ? saved().filter(name => name.project === project && name.known?.connected && inZone(name.host, connection.zone.name)).map(({ host }) => `https://${host}`) : []
    },

    /** @returns {Promise<import('./web-contract.mjs').HostsState>} */
    async list(project) {
      const t = translator(await readUiLanguage()), connection = unavailable ? null : await connectionOf()
      const { hosts, hostStates = {} } = store.read(project)
      const stateOf = host => {
        const change = changing.get(host)
        if (change?.project === project) return { state: change.state }
        if (connection && inZone(host, connection.zone.name) && hostStates[host]?.connected) return { state: 'connected' }
        return { state: 'unconnected', reason: !connection ? noDomain(t) : !inZone(host, connection.zone.name) ? outsideZone(host, connection, t)
          : hostStates[host]?.reason ?? notYet(t) }
      }
      const all = new Set([...hosts, ...[...changing].filter(([, change]) => change.project === project).map(([host]) => host)])
      return { zone: connection?.zone.name ?? null, names: [...all].sort().map(host => ({ host, ...stateOf(host) })), failed: failures.get(project) ?? null }
    },

    // Answers once the run has started. Its end comes as an event.
    async add(project, named) {
      const host = hostInput(named)
      await runs.begin('connect', async t => {
        if (unavailable) throw refusal(409, unavailable)
        const connection = await connectionOf()
        const holder = await refuseTaken(project, host, connection, t)
        failures.delete(project)
        changing.set(host, { project, state: 'connecting' })
        return () => runAdd(project, host, connection, holder, t).finally(() => changing.delete(host))
      })
    },

    // Answers when everything is removed. `reason` says what could not be: the name is gone then too.
    async remove(project, host) {
      let reason
      await runs.begin('disconnect', async t => {
        if (!store.read(project).hosts.includes(host)) throw refusal(404, t('The product has no host name of that name.', '그런 호스트 이름이 없습니다.'))
        const connection = await connectionOf()
        failures.delete(project)
        changing.set(host, { project, state: 'removing' })
        return async () => {
          try { reason = await runRemove(project, host, connection, t) } catch (error) { reason = error.message; throw error } finally { ended(project, host, reason) }
        }
      })
      await runs.ended()
      return reason ? { ok: false, reason } : { ok: true }
    },

    // For a disconnect of the preview domain, inside its run and after the proxy stopped serving the names, which stay saved.
    // `uncleaned` are those whose record or certificate is left.
    async release({ token, zone }, t, outside) {
      const uncleaned = [], left = []
      for (const { project, host, known } of saved()) {
        if (!known?.connected && !(token && inZone(host, zone.name))) continue
        const found = reasons([await dropName({ token, zone }, host, t, outside), await dropCert(host, t, outside)])
        if (found.length) uncleaned.push(host)
        left.push(...found)
        // One that failed stays closed when the domain is connected again.
        save(project, host, known?.reason ? { reason: known.reason } : null)
        tell(project, { host })
      }
      return { ok: !left.length, ...(left.length && { reason: left.join(' ') }), uncleaned }
    },

    // Connects the saved names inside the zone after the run in progress. `all`: the domain was connected now, so
    // every name is tried again. Otherwise only names that an ended server left without an end.
    reconnect({ all = false } = {}) {
      const names = saved().filter(({ known }) => all || !known || known.retry)
      if (!names.length) return
      if (all) for (const { project, host, known } of names) save(project, host, known?.reason ? { reason: known.reason, retry: true } : null)
      runs.follow('connect', t => runReconnect(names, t))
    },

    dispose: () => runs.dispose(),
  }
}
