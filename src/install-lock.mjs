import { mkdir, open, readFile, readdir, rm, stat, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'

// Two global npm installs of this package at once remove each other's files: installs fail and
// the CLI can be gone. The terminal update and the editor's install take turns here.
//
// A turn is a numbered file in one folder. An installer takes the number after the highest it
// sees, gives it up when a higher one was already there, and runs once no lower one is left.
// Nobody replaces a shared file, so a live installer's turn cannot be taken over by mistake.
// A waiter keeps its file fresh. A file whose process ended, or older than the limit, is
// abandoned: npm is stopped after two minutes, and a pid may belong to another program by now.
// An installer that finds its file gone or rewritten takes a new turn.
const ABANDONED = 5 * 60_000
// A turn is created a moment before its installer writes who it is.
const UNWRITTEN = 10_000
// Installers that give up their numbers for each other's would chase one another upward.
// Each waits a random moment before it takes a number again: twice as long each time, up to this many ms.
const STAGGER = 256
const alive = pid => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }

// Beside the global settings (globalSettingsFile). No package import: the CLI loads this with
// its entry, before npm starts replacing the files an import would read.
function folder() {
  const base = process.env.XDG_CONFIG_HOME
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.config'), 'gusta', 'install.lock')
}

const numbers = names => names.filter(name => /^[1-9]\d*$/.test(name)).map(Number)
// Removes a turn only while it is still this installer's.
const drop = async (file, mine) => { if (await readFile(file, 'utf8').catch(() => null) === mine) await rm(file, { force: true }).catch(() => {}) }

// Keeps this installer's turn fresh. false: the file is gone, or another installer's by now.
async function keep(file, mine) {
  try {
    if (await readFile(file, 'utf8') !== mine) return false
    await utimes(file, new Date(), new Date())
    return true
  } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

// null: gone. true: abandoned. false: an installer's turn.
async function left(file, limit) {
  let age
  try { age = Date.now() - (await stat(file)).mtimeMs } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (age > limit) return true
  const pid = await readFile(file, 'utf8').then(text => JSON.parse(text).pid).catch(() => null)
  if (Number.isSafeInteger(pid) && pid > 0) return !alive(pid)
  // Still unwritten after that moment: its installer was stopped in between.
  return age > UNWRITTEN
}

async function take(dir, mine, list) {
  for (let again = 0; ; again++) {
    if (again) await new Promise(resolve => setTimeout(resolve, Math.random() * Math.min(2 ** again, STAGGER)))
    const number = Math.max(0, ...numbers(await list(dir))) + 1
    const file = path.join(dir, String(number))
    let handle
    try { handle = await open(file, 'wx', 0o600) } catch (error) { if (error.code === 'EEXIST') continue; throw error }
    // The file is this installer's from here. An error must not leave it for the others to wait on.
    try {
      try { await handle.writeFile(mine) } finally { await handle.close() }
      // A higher number here means this one came from an older listing: its owner never saw it.
      if (numbers(await list(dir)).every(other => other <= number)) return { number, file }
      await rm(file, { force: true })
    } catch (error) {
      await rm(file, { force: true }).catch(() => {})
      throw error
    }
  }
}

// false: the turn is no longer ours (judged abandoned while this process was stopped). Take another.
async function wait(dir, turn, mine, limit, pause, list) {
  for (;;) {
    if (!await keep(turn.file, mine)) return false
    let ahead = false
    for (const other of numbers(await list(dir))) {
      if (other >= turn.number) continue
      const file = path.join(dir, String(other))
      const abandoned = await left(file, limit)
      // Safe to remove by name: a turn taken under this number meanwhile is given up for ours, or taken again.
      if (abandoned) await rm(file, { recursive: true, force: true })
      else if (abandoned === false) ahead = true
    }
    if (!ahead) return true
    await new Promise(resolve => setTimeout(resolve, pause))
  }
}

async function acquire(dir, mine, limit, pause, list) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  for (;;) {
    const turn = await take(dir, mine, list)
    try { if (await wait(dir, turn, mine, limit, pause, list)) return turn.file }
    catch (error) { await drop(turn.file, mine); throw error }
  }
}

export async function installLock(run, { dir = folder(), abandoned = ABANDONED, pause = 200, list = readdir } = {}) {
  const mine = JSON.stringify({ pid: process.pid, id: randomUUID() })
  // The lock is a courtesy between installers. A folder that cannot hold it must not block an update.
  const file = await acquire(dir, mine, abandoned, pause, list).catch(() => null)
  try { return await run() }
  finally { if (file) await drop(file, mine) }
}
