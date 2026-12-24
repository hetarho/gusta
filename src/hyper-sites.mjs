// The sites of the public proxy that are connected on this server. Whoever writes the proxy's configuration
// reads the other site here, so no write drops it. A name set by hand is not a site: its proxy is the owner's.
import nodeFs from 'node:fs/promises'
import path from 'node:path'
import { hyperStateDir } from './hyper-contract.mjs'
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

// `settings` are those the server started with: its listeners hold the ports named there. The host names are
// read each time, because a connection changes them while the server runs.
export async function connectedSites({ env, settings }, { fs = nodeFs, readSettings = globalSettings } = {}) {
  const read = async file => {
    try { return await fs.readFile(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  const files = siteFiles(env)
  const [names, previewToken, saved, externalToken, savedExternal] = await Promise.all([
    readSettings(), read(files.previewToken), read(files.previewSaved), read(files.externalToken), read(files.externalSaved),
  ])
  const base = names['hyper-preview-base'].toLowerCase()
  const host = names['hyper-external-host'].toLowerCase()
  return {
    // A name changed by hand after a connection leaves that connection's files behind.
    ...(base !== '-' && tokenIn(previewToken, TOKEN_VARIABLE) && saved && JSON.parse(saved).base === base && {
      preview: { base, port: Number(settings['hyper-preview-port']), tokenFile: files.previewToken },
    }),
    ...(host !== '-' && tokenIn(externalToken, EXTERNAL_TOKEN_VARIABLE) && savedExternal && JSON.parse(savedExternal).host === host && {
      external: { host, port: Number(settings['hyper-external-port']), tokenFile: files.externalToken },
    }),
  }
}
