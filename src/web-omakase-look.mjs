// The pictures of a look at the product of an omakase project (ARCH-59). The product runs as the user of the project, and the
// browser as the server's own, against loopback alone. The server keeps a copy of each picture under the project and the look:
// that copy is what the devices get, since a session can write everything in the runtime folder of its project.
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectLauncher } from './host-launch.mjs'
import { endLanded, keepPictures, serveLanded } from './omakase-serve.mjs'
import { findBrowser, takePictures } from './page-pictures.mjs'
import { webStateDir } from './web-contract.mjs'
import { oneLine } from './web-kit.mjs'

const MODULE = './omakase-serve.mjs'
const PORTS = ['web-port', 'host-dev-port', 'publish-preview-port', 'publish-external-port']
const LOOK_ID = /^l\d{1,6}$/, NUMBER = /^\d{1,3}$/

// access: answers projectAccess of src/host-users.mjs. deps: stand-ins for what starts something, by its name.
export function createLooks({ env, settings = {}, access, deps = {} }) {
  const outside = { findBrowser, serveLanded, endLanded, takePictures, ...deps }
  const home = path.join(webStateDir(env), 'omakase-looks'), folderOf = project => path.join(home, project)
  // The browser gets nothing of the server's environment that a page could want.
  const browserEnv = () => Object.fromEntries(['PATH', 'HOME', 'LANG'].filter(name => env[name] !== undefined).map(name => [name, env[name]]))

  // Hands the pictures to the project and keeps the server's own copy. Answers them as the record has them.
  async function keep({ id, runtime, look, from, files, users }) {
    const own = path.join(folderOf(id), look), names = files.map(({ file }) => path.basename(file))
    await rm(own, { recursive: true, force: true })
    await mkdir(own, { recursive: true, mode: 0o700 })
    for (const [index, { file }] of files.entries()) await copyFile(file, path.join(own, `${index}.png`))
    if (users) {
      await projectLauncher({ users, env }).give(from, files.map(({ file }) => file))
      await users.invoke(MODULE, 'keepPictures', runtime, look, from, names)
    } else await keepPictures(runtime, look, from, names)
    return files.map(({ path: page, width }, index) => ({ path: page, width, file: `looks/${look}/${names[index]}` }))
  }

  return {
    // Answers { pictures, browserless }. Whatever goes wrong, the answer has no pictures and the look goes on from the code.
    // The product has ended when this answers, also after `signal` aborted.
    async take({ id, root }, { look, runtime, signal }) {
      const none = { pictures: [], browserless: false }
      let users, served, from, settled = false
      const end = async () => users ? users.invoke(MODULE, 'endLanded', root, { before: served?.before ?? null }) : outside.endLanded(root, { before: served?.before ?? null })
      // A stop can come before there is a process to end, so it is said until the start has given up.
      const cut = async () => { do { await end().catch(() => {}); await sleep(500) } while (!settled) }
      try {
        if (!await outside.findBrowser(browserEnv())) return { ...none, browserless: true }
        users = await access()
        if (signal.aborted) return none
        signal.addEventListener('abort', cut, { once: true })
        const options = { takenPorts: PORTS.map(name => Number(settings[name])).filter(Boolean), searchPath: users ? await users.path() : null }
        try { served = await (users ? users.invoke(MODULE, 'serveLanded', root, options) : outside.serveLanded(root, options)) } finally { settled = true }
        if (!served || signal.aborted) return none
        from = await mkdtemp(path.join(os.tmpdir(), 'gusta-look-'))
        const shoot = paths => outside.takePictures({ origin: `http://localhost:${served.port}`, paths, out: from }, { env: browserEnv() })
        let taken = await shoot(served.pages)
        // One page that is gone must not hide the first one.
        if (!taken.ok && taken.reason === 'failed' && served.pages.join() !== '/' && !signal.aborted) taken = await shoot(['/'])
        if (!taken.ok || signal.aborted) return { ...none, browserless: taken.reason === 'no-browser' }
        return { ...none, pictures: await keep({ id, runtime, look, from, files: taken.files, users }) }
      } catch (error) {
        if (!signal.aborted) process.emitWarning(`The product of an omakase project was not seen: ${oneLine(error)}`)
        return none
      } finally {
        settled = true
        signal.removeEventListener('abort', cut)
        if (served) await end().catch(error => signal.aborted || process.emitWarning(`The product of a look was not ended: ${oneLine(error)}`))
        if (from) {
          await users?.as(['rm', '-rf', '--', from]).catch(() => {})
          await rm(from, { recursive: true, force: true }).catch(() => {})
        }
      }
    },
    // The bytes of a picture by the id of its look and its place there, or null.
    async picture(project, look, number) {
      if (!LOOK_ID.test(look) || !NUMBER.test(number)) return null
      return readFile(path.join(folderOf(project), look, `${number}.png`)).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    },
    // The project is removed.
    forget: project => rm(folderOf(project), { recursive: true, force: true }),
  }
}
