// The sites of the public proxy that are connected on this server. Whoever writes the proxy's configuration
// reads the other sites here, so no write drops it. A name set by hand is not a site: its proxy is the owner's.
import nodeFs from 'node:fs/promises'
import path from 'node:path'
import { hyperStateDir } from './hyper-contract.mjs'
import { inZone } from './hyper-dns.mjs'
import { createLiveStore } from './hyper-live-store.mjs'
import { EXTERNAL_TOKEN_VARIABLE, TOKEN_VARIABLE } from './hyper-proxy.mjs'
import { machineFile } from './project-registry.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'

// The saved files hold {base, zone} and {host, zone} of the connection each token belongs to.
export const siteFiles = env => ({
  previewToken: machineFile('hyper-dns-token'),
  previewSaved: path.join(hyperStateDir(env), 'domain.json'),
  externalToken: machineFile('hyper-external-dns-token'),
  externalSaved: path.join(hyperStateDir(env), 'external-host.json'),
})

// The token in the text of a token file, or null.
export const tokenIn = (text, variable) => text?.match(new RegExp(`^${variable}=(.+)$`, 'm'))?.[1] ?? null

export const globalSettings = async () =>
  Object.fromEntries(effectiveSettings(null, null, await readGlobalSettings()).settings.map(({ key, value }) => [key, value]))

// The host names of every hosted product, as their projects' records hold them. One that failed to connect is no site,
// or the next rewrite would open it to the public again. `all`: with those too.
function savedHosts(env, { all }) {
  const store = createLiveStore({ env })
  return store.projects().flatMap(project => {
    const { hosts, hostStates = {} } = store.read(project)
    return all ? hosts : hosts.filter(host => !hostStates[host]?.reason)
  })
}

// `settings` are those the server started with: its listeners hold the ports named there. The host names are
// read each time, because a connection changes them while the server runs.
// `connecting` is the preview base of a connection in progress. Its files are written before the setting names it,
// and every product name of its zone is tried again.
// `products` is there only with a product's name to serve: it goes by the preview's token and reaches its zone alone.
export async function connectedSites({ env, settings, connecting }, { fs = nodeFs, readSettings = globalSettings, readHosts = savedHosts } = {}) {
  const read = async file => {
    try { return await fs.readFile(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  const files = siteFiles(env)
  const [names, previewToken, saved, externalToken, savedExternal] = await Promise.all([
    readSettings(), read(files.previewToken), read(files.previewSaved), read(files.externalToken), read(files.externalSaved),
  ])
  const base = connecting ?? names['hyper-preview-base'].toLowerCase()
  const host = names['hyper-external-host'].toLowerCase()
  // A name changed by hand after a connection leaves that connection's files behind.
  const connection = base !== '-' && tokenIn(previewToken, TOKEN_VARIABLE) && saved && JSON.parse(saved)
  const domain = connection && connection.base === base ? connection : null
  const listener = { port: Number(settings['hyper-preview-port']), tokenFile: files.previewToken }
  const hosts = domain?.zone ? [...new Set(await readHosts(env, { all: Boolean(connecting) }))].filter(name => inZone(name, domain.zone.name)) : []
  return {
    ...(domain && { preview: { base, ...listener } }),
    ...(hosts.length && { products: hosts.map(name => ({ host: name, ...listener })) }),
    ...(host !== '-' && tokenIn(externalToken, EXTERNAL_TOKEN_VARIABLE) && savedExternal && JSON.parse(savedExternal).host === host && {
      external: { host, port: Number(settings['hyper-external-port']), tokenFile: files.externalToken },
    }),
  }
}
