// The sites of the public proxy that are connected on this server. Whoever writes the proxy's configuration
// reads the other sites here, so no write drops it. A name set by hand is not a site: its proxy is the owner's.
import nodeFs from 'node:fs/promises'
import path from 'node:path'
import { hyperStateDir } from './web-contract.mjs'
import { inZone } from './publish-dns.mjs'
import { createLiveStore } from './publish-live-store.mjs'
import { EXTERNAL_TOKEN_VARIABLE, TOKEN_VARIABLE } from './publish-proxy.mjs'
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

// The host names in a hosted product's record that may be public: not one that failed to connect, or the next rewrite
// of the proxy would open it again. The preview listener goes by it too.
export const openHosts = ({ hosts, hostStates = {} }) => hosts.filter(host => !hostStates[host]?.reason)

// Those of every hosted product.
function savedHosts(env) {
  const store = createLiveStore({ env })
  return store.projects().flatMap(project => openHosts(store.read(project)))
}

// `settings` are those the server started with: its listeners hold the ports named there. The host names are
// read each time, because a connection changes them while the server runs.
// `connecting` is the preview base of a connection in progress. Its files are written before the setting names it.
// `products` is there only with a product's name to serve: it goes by the preview's token and reaches its zone alone.
export async function connectedSites({ env, settings, connecting }, { fs = nodeFs, readSettings = globalSettings, readHosts = savedHosts } = {}) {
  const read = async file => {
    try { return await fs.readFile(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  const files = siteFiles(env)
  const [names, previewToken, saved, externalToken, savedExternal] = await Promise.all([
    readSettings(), read(files.previewToken), read(files.previewSaved), read(files.externalToken), read(files.externalSaved),
  ])
  const base = connecting ?? names['publish-preview-base'].toLowerCase()
  const host = names['publish-external-hostname'].toLowerCase()
  // A name changed by hand after a connection leaves that connection's files behind.
  const connection = base !== '-' && tokenIn(previewToken, TOKEN_VARIABLE) && saved && JSON.parse(saved)
  const domain = connection && connection.base === base ? connection : null
  const listener = { port: Number(settings['publish-preview-port']), tokenFile: files.previewToken }
  const hosts = domain?.zone ? [...new Set(await readHosts(env))].filter(name => inZone(name, domain.zone.name)) : []
  return {
    ...(domain && { preview: { base, ...listener } }),
    ...(hosts.length && { products: hosts.map(name => ({ host: name, ...listener })) }),
    ...(host !== '-' && tokenIn(externalToken, EXTERNAL_TOKEN_VARIABLE) && savedExternal && JSON.parse(savedExternal).host === host && {
      external: { host, port: Number(settings['publish-external-port']), tokenFile: files.externalToken },
    }),
  }
}
