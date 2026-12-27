// What a project hosts on this server and the environment values its product needs (ARCH-32), one folder per project
// in the server's state. A value leaves this module in one way only: inside an environment file that the service user
// alone reads. No function returns one.
import nodeFs from 'node:fs'
import path from 'node:path'
import { hyperStateDir } from './hyper-contract.mjs'

// The numbers of the hosted product. Other modules name them.
// `keep`: versions kept per project. `answerMs`: how long a publishing waits for a version's first answer.
// `restartLimit` within `restartWindowMs`: starts after which a unit that keeps ending is left stopped.
// `recordBytes`: cap of one build record. `outputBytes`: cap of one version's output file.
// `namedValues`: values a project names at most. `namedTextChars`: cap of each text about one (HYPER-48).
export const LIVE = {
  keep: 5, answerMs: 60_000, restartLimit: 5, restartWindowMs: 600_000, recordBytes: 262_144, outputBytes: 1_048_576,
  namedValues: 50, namedTextChars: 200,
}
// What stands for a saved value in a text.
export const MASK = '[masked]'

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
// Ids become file names here and unit names elsewhere.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const COPY = '.env'
// How deep the mask reads JSON inside strings of JSON. Each level doubles the backslashes before a quote, so a text of
// LIVE.outputBytes has no room for more of them. The limit ends a text of `\u005cu005c…`, which gives one per level.
const JSON_LEVELS = 20

const refuse = message => Object.assign(new Error(message), { statusCode: 400 })
const missing = error => error.code === 'ENOENT'

function checkName(name) {
  if (typeof name !== 'string' || !NAME.test(name)) throw refuse('The name of a value has letters, digits and _ only and does not start with a digit.')
  return name
}

/**
 * @typedef {object} NamedValue an environment value that a project says its product reads. It never holds the value.
 * @property {string} name
 * @property {boolean} needed false when the product runs without it
 * @property {string} about one line saying what it is
 * @property {string} form the form of a value, or empty
 * @property {string} without what happens without it, or empty
 */
const TEXTS = ['about', 'form', 'without']
// The list as it is stored, or a refusal that names the entry.
function checkNamed(list) {
  if (!Array.isArray(list)) throw refuse('The named values are a list: {values: [{name, needed, about, form, without}]}.')
  if (list.length > LIVE.namedValues) throw refuse(`A project names ${LIVE.namedValues} values at most, and this list has ${list.length}.`)
  const names = new Set()
  return list.map(entry => {
    const name = checkName(entry?.name)
    if (names.has(name)) throw refuse(`The value ${name} is named twice.`)
    names.add(name)
    if (typeof entry.needed !== 'boolean') throw refuse(`The value ${name} says with needed: true or false whether the product needs it.`)
    const [about, form, without] = TEXTS.map(field => {
      const text = entry[field] ?? ''
      if (typeof text !== 'string') throw refuse(`The ${field} of ${name} must be text.`)
      if (text.trim().length > LIVE.namedTextChars) throw refuse(`The ${field} of ${name} is longer than ${LIVE.namedTextChars} characters.`)
      return text.trim()
    })
    if (!about) throw refuse(`The value ${name} needs about: one line saying what it is.`)
    return { name, needed: entry.needed, about, form, without }
  })
}

function checkId(what, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error(`The id of a ${what} has letters, digits, - and _ only, 64 at most.`)
  return id
}

/**
 * @typedef {object} LiveVersion Further fields are stored as given.
 * @property {string} id
 * @property {string} commit
 * @property {string} worktree
 * @property {number} port
 * @property {string} serve the command that serves this version
 *
 * @typedef {object} LiveRecord Further fields are stored as given.
 * @property {string | null} build the command that builds the product
 * @property {string | null} serve the command that serves the next version published
 * @property {LiveVersion[]} versions the kept ones, oldest first
 * @property {string | null} published the id of one of `versions`
 * @property {boolean} stopped whether the owner stopped the product
 * @property {string[]} hosts the owner's host names
 */
const emptyRecord = () => ({ build: null, serve: null, versions: [], published: null, stopped: false, hosts: [] })

function checkVersion(version) {
  checkId('version', version?.id)
  if (typeof version.commit !== 'string' || !version.commit) throw new Error(`The version ${version.id} needs its commit.`)
  if (typeof version.worktree !== 'string' || !version.worktree) throw new Error(`The version ${version.id} needs its worktree.`)
  if (!Number.isInteger(version.port) || version.port < 1 || version.port > 65535) throw new Error(`The version ${version.id} needs its port.`)
  if (typeof version.serve !== 'string' || !version.serve.trim()) throw new Error(`The version ${version.id} needs its serve command.`)
}

function checkRecord(record) {
  const command = value => value === null || typeof value === 'string'
  if (!record || !command(record.build) || !command(record.serve)) throw new Error('The build and serve commands of a hosted product are text or null.')
  if (!Array.isArray(record.versions)) throw new Error('A hosted product needs the list of its kept versions.')
  record.versions.forEach(checkVersion)
  const ids = record.versions.map(version => version.id)
  if (new Set(ids).size !== ids.length) throw new Error('Two kept versions of a hosted product have the same id.')
  if (record.published !== null && !ids.includes(record.published)) throw new Error('The published version of a hosted product is not one of its kept versions.')
  if (typeof record.stopped !== 'boolean') throw new Error('A hosted product is stopped or it is not.')
  if (!Array.isArray(record.hosts) || record.hosts.some(host => typeof host !== 'string')) throw new Error('The host names of a hosted product are a list of names.')
}

// One line of a systemd environment file, quoted as a room's launch quotes its own (src/hyper-launch.mjs).
const line = ([name, value]) => `${name}="${value.replace(/[\\"]/g, '\\$&')}"\n`
const environment = values => [...values].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(line).join('')
const valuesOf = text => text.split('\n').flatMap(entry => {
  const quoted = /^[^=]+="(.*)"$/.exec(entry)
  return quoted ? [quoted[1].replace(/\\([\\"])/g, '$1')] : []
})

const ESCAPE = /\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/y
const ESCAPED = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
// `text` with the escapes of a JSON string read, whichever of them its writer chose. `from[i]` is where the character
// `i` of `plain` begins in `text`, and the last entry is the end of `text`.
function unescaped(text) {
  const from = []
  let plain = ''
  for (let at = 0; at < text.length;) {
    from.push(at)
    ESCAPE.lastIndex = at
    const found = text[at] === '\\' ? ESCAPE.exec(text) : null
    if (found) plain += found[1] ? String.fromCharCode(parseInt(found[1], 16)) : ESCAPED[found[2]] ?? found[2]
    else plain += text[at]
    at += found ? found[0].length : 1
  }
  from.push(text.length)
  return { plain, from }
}

// `text` with one MASK for each stretch that the occurrences of `saved` cover, as they are or escaped in a JSON string,
// also in JSON that is itself a string of other JSON, as when a logger wraps a message that is JSON already.
// Occurrences that overlap are one stretch, so no end of either stays. A plain search: a pattern of the values has a
// size limit and an error that quotes them.
function maskSpans(text, saved) {
  const spans = []
  // `from[i]` is where the character `i` of `plain` begins in `text`; null while they are the same.
  let plain = text, from = null
  for (let level = 0; saved.size; level += 1) {
    for (const value of saved) {
      for (let at = plain.indexOf(value); at !== -1; at = plain.indexOf(value, at + 1)) {
        const end = at + value.length
        spans.push(from ? [from[at], from[end]] : [at, end])
      }
    }
    if (level === JSON_LEVELS || !plain.includes('\\')) break
    const next = unescaped(plain), outer = from
    // What is left of the backslashes escapes nothing.
    if (next.plain === plain) break
    plain = next.plain
    from = outer ? next.from.map(at => outer[at]) : next.from
  }
  spans.sort(([a], [b]) => a - b)
  let masked = '', done = 0
  for (let i = 0; i < spans.length;) {
    const start = spans[i][0]
    let end = spans[i][1]
    for (i += 1; i < spans.length && spans[i][0] < end; i += 1) end = Math.max(end, spans[i][1])
    masked += text.slice(done, start) + MASK
    done = end
  }
  return masked + text.slice(done)
}

/**
 * `deps.fs` is node:fs or a stand-in for it, `deps.dir` the folder that holds one subfolder per project.
 * Every function is synchronous and reads the files anew, so two holders of one folder see the same state.
 */
export function createLiveStore({ env = process.env, deps = {} } = {}) {
  const fs = deps.fs ?? nodeFs
  const dir = deps.dir ?? path.join(hyperStateDir(env), 'live')

  // A version's build record and output file belong here too: `remove` takes the whole folder.
  const folder = project => path.join(dir, checkId('project', project))
  const recordFile = project => path.join(folder(project), 'record.json')
  const valuesFile = project => path.join(folder(project), 'values.json')
  const needsFile = project => path.join(folder(project), 'needs.json')
  const copies = project => path.join(folder(project), 'env')
  const copyFile = (project, version) => path.join(copies(project), checkId('version', version) + COPY)

  // The earlier file stays whole until the new one is complete.
  function store(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const draft = `${file}.tmp`
    fs.rmSync(draft, { force: true })
    try {
      fs.writeFileSync(draft, text, { flag: 'wx', mode: 0o600 })
      fs.renameSync(draft, file)
    } catch (error) {
      try { fs.rmSync(draft, { force: true }) } catch { /* The next write removes it. */ }
      throw error
    }
  }

  const readText = file => {
    try { return fs.readFileSync(file, 'utf8') } catch (error) { if (missing(error)) return null; throw error }
  }

  // The parser's own message quotes the file, which may hold a value.
  function parsed(file, fallback) {
    const stored = readText(file)
    if (stored === null) return fallback
    let value
    try { value = JSON.parse(stored) } catch { /* Refused below. */ }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} is damaged.`)
    return value
  }

  /** @returns {LiveRecord} */
  const read = project => ({ ...emptyRecord(), ...parsed(recordFile(project), {}) })

  /** @param {LiveRecord} record */
  function write(project, record) {
    checkRecord(record)
    store(recordFile(project), JSON.stringify(record) + '\n')
  }

  const values = project => new Map(Object.entries(parsed(valuesFile(project), {})))
  const saveValues = (project, next) => store(valuesFile(project), JSON.stringify(Object.fromEntries(next)) + '\n')

  function copyTexts(project) {
    let names
    try { names = fs.readdirSync(copies(project)) } catch (error) { if (missing(error)) return []; throw error }
    return names.filter(name => name.endsWith(COPY)).map(name => readText(path.join(copies(project), name)) ?? '')
  }

  const dropCopy = (project, version) => fs.rmSync(copyFile(project, version), { force: true })

  return {
    folder,
    read,
    write,

    // Ids of the projects that have a folder here.
    projects() {
      try { return fs.readdirSync(dir).filter(name => ID.test(name)).sort() } catch (error) { if (missing(error)) return []; throw error }
    },

    /**
     * Keeps `version` as the newest one, in place of a kept one with its id. Returns the versions that dropped out,
     * oldest first, after their copies of the values are gone. The published one never drops out.
     * @param {LiveVersion} version
     * @param {{ publish?: boolean, changes?: Partial<LiveRecord> }} [options] `publish: false` keeps the version
     * without publishing it. `changes`: further fields that change in the same write.
     * @returns {LiveVersion[]}
     */
    keep(project, version, { publish = true, changes } = {}) {
      const record = read(project)
      const versions = [...record.versions.filter(kept => kept.id !== version.id), version]
      const published = publish ? version.id : record.published
      const dropped = versions.filter(kept => kept.id !== published).slice(0, Math.max(0, versions.length - LIVE.keep))
      write(project, { ...record, ...changes, versions: versions.filter(kept => !dropped.includes(kept)), published })
      for (const { id } of dropped) dropCopy(project, id)
      return dropped
    },

    names: project => [...values(project).keys()].sort(),

    setValue(project, name, value) {
      checkName(name)
      if (typeof value !== 'string') throw refuse(`The value of ${name} must be text.`)
      if (/[\r\n\0]/.test(value)) throw refuse(`The value of ${name} has a line break, which an environment file cannot hold.`)
      saveValues(project, values(project).set(name, value))
    },

    // Whether there was a value of that name.
    removeValue(project, name) {
      const next = values(project)
      if (!next.delete(name)) return false
      saveValues(project, next)
      return true
    },

    /**
     * The values the project named, in its order. No saved value is read or changed by a list.
     * @returns {NamedValue[]}
     */
    needs(project) {
      const { values = [] } = parsed(needsFile(project), {})
      if (!Array.isArray(values)) throw new Error(`${needsFile(project)} is damaged.`)
      return values
    },

    /**
     * Replaces the whole list, or refuses it and keeps the earlier one.
     * @returns {NamedValue[]} the list as it is kept
     */
    setNeeds(project, list) {
      const values = checkNamed(list)
      store(needsFile(project), JSON.stringify({ values }) + '\n')
      return values
    },

    // Writes the values as they are now into the environment file of one version and returns that file's path.
    // A later change of the project's values does not reach it.
    copyValues(project, version) {
      const file = copyFile(project, version)
      store(file, environment(values(project)))
      return file
    },
    copyFile,
    dropCopy,

    // false once the project's values differ from the copy of that version, and without a copy.
    copyIsCurrent: (project, version) => readText(copyFile(project, version)) === environment(values(project)),

    // `text` with every saved value of the project replaced, those of the kept copies included: a version that runs
    // may still print a value the owner has replaced since.
    mask(project, text) {
      const saved = new Set([...values(project).values(), ...copyTexts(project).flatMap(valuesOf)])
      saved.delete('')
      return maskSpans(text, saved)
    },

    // The record, the values, every copy and whatever else the project's folder holds.
    remove: project => fs.rmSync(folder(project), { recursive: true, force: true }),
  }
}
