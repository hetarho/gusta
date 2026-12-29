// Which process wrote a record, and whether it still runs. A process ID counts within one namespace, and a tool's sandbox
// can have its own: Linux then shows the process to the outer namespace under another number.
import { readFileSync, readlinkSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

// What /proc/<pid>/stat says after the name of the process, which can hold spaces: its state first, its start time as the 20th.
const fields = stat => stat.slice(stat.lastIndexOf(')') + 2).split(' ')
const birth = stat => fields(stat)[19]
const known = read => { try { return read() } catch { return undefined } }

// When Linux started a process, in its own count. null on another platform, and for one that is gone.
export const bornAt = pid => readFile(`/proc/${pid}/stat`, 'utf8').then(birth, () => null)

// What a record says of the process that writes it. `space` and `born` are undefined without /proc.
export const ownProcess = {
  pid: process.pid,
  space: known(() => readlinkSync('/proc/self/ns/pid')),
  born: known(() => birth(readFileSync('/proc/self/stat', 'utf8'))),
}

// Returns `ended(record)`: whether the process of a record is known to run no more. A record without a process ID, or one
// that this machine cannot answer for, has not ended.
export function processWatch({ proc = '/proc', space: own = ownProcess.space } = {}) {
  // The number that a process of an inner namespace has here, or null once it has ended: every process is looked at only once.
  const found = new Map()
  // Every user may read both files, also those of a sandbox that the project user started. The start time tells apart
  // sandboxes that count alike. A process that is gone has no files, and any other failure is thrown.
  // One that has exited keeps them until its parent asks for its result.
  async function holds(number, { pid, born }) {
    try {
      const numbers = /^NSpid:\s+(.+)$/m.exec(await readFile(path.join(proc, number, 'status'), 'utf8'))?.[1].split(/\s+/) ?? []
      if (numbers.length < 2 || Number(numbers.at(-1)) !== pid) return false
      const stat = await readFile(path.join(proc, number, 'stat'), 'utf8')
      return !['Z', 'X'].includes(fields(stat)[0]) && (born === undefined || birth(stat) === born)
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes(error.code)) return false
      throw error
    }
  }
  async function find(record) {
    // A host can hide the processes of other users. Then it would show none of a sandbox that runs.
    await readFile(path.join(proc, '1', 'status'))
    for (const number of await readdir(proc)) if (/^\d+$/.test(number) && await holds(number, record)) return number
    return null
  }
  return async function ended(record) {
    const { pid, space, born } = record ?? {}
    if (!Number.isSafeInteger(pid) || pid < 1) return false
    if (space === own) {
      try { process.kill(pid, 0) } catch (error) { return error.code === 'ESRCH' }
      return false
    }
    if (own === undefined) return false
    // Without the start time another process can have the same number later.
    const key = /^\d{1,20}$/.test(born) && /^pid:\[\d{1,20}\]$/.test(space) ? `${space} ${pid} ${born}` : undefined
    try {
      const number = found.get(key)
      if (number === null) return true
      if (number && await holds(number, record)) return false
      const now = await find(record)
      if (key) found.set(key, now)
      return now === null
    } catch { return false }
  }
}
