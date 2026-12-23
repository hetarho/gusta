// The owner's screen data has a prod snapshot; memory and procedures stay in the working tree.
import { execFile } from 'node:child_process'
import * as nodeFs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { ownerDir } from './hyper-contract.mjs'
import { CATALOG, parseScreenFile, validateDefinition, validateTheme } from './hyper-screens.mjs'

const execute = promisify(execFile)
const runGit = async (dir, args) => (await execute('git', ['-C', dir, ...args], {
  encoding: 'buffer', maxBuffer: 64 * 1024 * 1024,
})).stdout
const PROD = 'refs/gusta/prod'
const PREVIOUS = 'refs/gusta/previous'
const CANDIDATE = 'refs/gusta/candidate'
const THEME = 'theme.json'
const ADDITIONS = 'additions.json'
const SCREENS = 'screens'
const FORMAT = 1
const initialTheme = { format: FORMAT, values: {} }
const initialAdditions = { format: FORMAT, additions: [] }
const json = value => `${JSON.stringify(value, null, 2)}\n`
const text = value => Buffer.isBuffer(value) ? value.toString('utf8') : value
const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value)
const names = value => text(value).split('\0').filter(Boolean)
const isScreen = file => file.startsWith(`${SCREENS}/`)
const snapshotFile = file => file === THEME || file === ADDITIONS || isScreen(file)
const missing = (kind, name, where, expected) => ({ kind, name: String(name), where, expected })

/**
 * `git(dir, args)` returns stdout as bytes and rejects on failure. Each operation is path limited:
 * even a staged memory file cannot be swept into a screen candidate.
 */
export async function openOwner({ env = process.env, dir = ownerDir(env), git = runGit, fs = nodeFs } = {}) {
  dir = path.resolve(dir)
  const run = (...args) => git(dir, args)
  const exists = async file => fs.lstat(file).then(() => true, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })
  const ref = async name => {
    try { return text(await run('rev-parse', '--verify', '--quiet', `${name}^{commit}`)).trim() }
    catch (error) { if (error.code === 1) return null; throw error }
  }
  const setRef = async (name, commit) => run('update-ref', name, commit)
  const deleteRef = async name => run('update-ref', '-d', name)
  const local = file => path.join(dir, ...file.split('/'))

  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  await fs.chmod(dir, 0o700)
  for (const folder of [SCREENS, 'memory', 'procedures']) await fs.mkdir(local(folder), { recursive: true, mode: 0o700 })
  // The prod ref is made last. Without it a first start was cut short, and every step here can run again.
  if (!((await exists(local('.git'))) && await ref(PROD).catch(() => null))) {
    // `init` makes a half-made .git whole, so a git failure from here on is a real one and is thrown.
    await run('init', '--quiet')
    if (!(await ref(PROD))) {
      // Only a used repository has these: starting it again would move prod to files the owner never kept.
      if (await ref(PREVIOUS) || await ref(CANDIDATE)) throw new Error(`The owner folder ${dir} has lost ${PROD}`)
      await run('config', '--local', 'user.name', 'GUSTA Owner')
      await run('config', '--local', 'user.email', 'owner@localhost.invalid')
      if (!(await ref('HEAD'))) await run('commit', '--quiet', '--allow-empty', '-m', 'Initialize owner repository')
      for (const [file, value] of [[THEME, initialTheme], [ADDITIONS, initialAdditions]]) {
        if (!(await exists(local(file)))) await write(file, json(value))
      }
      await run('add', '--', THEME, ADDITIONS)
      await run('commit', '--quiet', '--only', '--allow-empty', '-m', 'Initialize owner layout', '--', THEME, ADDITIONS)
      await setRef(PROD, text(await run('rev-parse', 'HEAD')).trim())
    }
  }

  async function write(file, content) {
    // Readers see either the previous complete file or its replacement.
    const temp = await fs.mkdtemp(path.join(dir, '.gusta-write-'))
    try {
      const next = path.join(temp, 'content')
      await fs.writeFile(next, content, { mode: 0o600 })
      await fs.rename(next, local(file))
    } finally { await fs.rm(temp, { recursive: true, force: true }) }
  }

  async function filesAt(commit) {
    return names(await run('ls-tree', '-r', '--name-only', '-z', commit, '--', THEME, ADDITIONS, SCREENS)).filter(snapshotFile)
  }
  async function treeFiles() {
    const result = []
    for (const file of [THEME, ADDITIONS]) if (await exists(local(file))) result.push(file)
    // A screen directory must not redirect a drop into memory or procedures.
    const screenDir = await fs.lstat(local(SCREENS)).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (screenDir && !screenDir.isDirectory()) throw new Error('The screen folder is not a directory')
    async function walk(folder) {
      let entries
      try { entries = await fs.readdir(local(folder), { withFileTypes: true }) }
      catch (error) { if (error.code === 'ENOENT') return; throw error }
      for (const entry of entries) {
        const file = `${folder}/${entry.name}`
        if (entry.isDirectory()) await walk(file)
        else result.push(file)
      }
    }
    await walk(SCREENS)
    return result.sort()
  }
  async function fromTree(file) {
    try { return await fs.readFile(local(file)) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async function fromCommit(commit, file) { return bytes(await run('show', `${commit}:${file}`)) }
  async function snapshot(which) {
    if (which === 'tree') return { files: await treeFiles(), get: fromTree }
    if (which !== 'prod') throw new Error(`Unknown owner reference: ${which}`)
    const commit = await ref(PROD)
    const files = await filesAt(commit)
    return { files, get: file => fromCommit(commit, file), commit }
  }
  async function additionsOf(source) {
    if (!source.files.includes(ADDITIONS)) return { ...initialAdditions, additions: [] }
    const document = JSON.parse((await source.get(ADDITIONS)).toString('utf8'))
    if (!document || document.format !== FORMAT || !Array.isArray(document.additions)) throw new Error('Invalid additions list')
    return document
  }

  async function read(which) {
    const source = await snapshot(which)
    const additions = await additionsOf(source)
    const disabledTokens = new Set(Array.isArray(additions.disabledThemeTokens) ? additions.disabledThemeTokens.filter(name => typeof name === 'string') : [])
    const activeFiles = new Set(additions.additions.filter(entry => !entry.off).flatMap(entry => Array.isArray(entry.files) ? entry.files.map(additionFile) : []))
    const offFiles = new Set(additions.additions.filter(entry => entry.off).flatMap(entry => Array.isArray(entry.files) ? entry.files.map(additionFile) : []))
    const skipped = [], screens = []
    let theme = {}
    // A switched-off theme is neither applied nor checked, like a switched-off screen.
    if (source.files.includes(THEME) && !(offFiles.has(THEME) && !activeFiles.has(THEME))) {
      const parsed = parseScreenFile(await source.get(THEME))
      let errors = parsed.missing ?? []
      if (!errors.length) {
        const doc = parsed.document
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) errors = [missing('format', doc, '', 'a theme object')]
        else {
          if (doc.format !== FORMAT) errors.push(missing('format', doc.format, '/format', `the version ${FORMAT}`))
          for (const key of Object.keys(doc)) if (!['format', 'values'].includes(key)) errors.push(missing('property', key, `/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, 'one of: format, values'))
          const values = doc.values && typeof doc.values === 'object' && !Array.isArray(doc.values)
            ? Object.fromEntries(Object.entries(doc.values).filter(([name]) => !disabledTokens.has(name))) : doc.values
          errors.push(...validateTheme(values).errors)
          if (!errors.length) theme = values
        }
      }
      if (errors.length) { theme = null; skipped.push({ id: 'theme', missing: errors }) }
    }
    for (const file of source.files.filter(file => /^screens\/[^/]+\.json$/.test(file)).sort()) {
      if (offFiles.has(file) && !activeFiles.has(file)) continue
      const id = path.posix.basename(file, '.json')
      const parsed = parseScreenFile(await source.get(file))
      const errors = parsed.missing ?? validateDefinition(parsed.document).missing
      if (!errors.length && parsed.document.id !== id) errors.push(missing('id', parsed.document.id, '/id', `the file id ${id}`))
      if (errors.length) skipped.push({ id, missing: errors })
      else screens.push({ id, title: parsed.document.title, definition: parsed.document })
    }
    return { theme, screens, additions: additions.additions, skipped }
  }

  function additionFile(file) {
    if (typeof file !== 'string') throw new Error('An addition file must be a path')
    const relative = path.relative(dir, path.resolve(dir, file))
    const name = relative.split(path.sep).join('/')
    if (name !== THEME && !/^screens\/[^/]+\.json$/.test(name)) throw new Error(`Invalid addition file: ${file}`)
    return name
  }
  async function saveAdditions(document) { await write(ADDITIONS, json(document)) }
  async function noteAddition({ name, purpose, files }) {
    if (typeof name !== 'string' || !name.trim() || typeof purpose !== 'string' || !purpose.trim() || !Array.isArray(files)) throw new Error('An addition needs a name, purpose and files')
    const document = await additionsOf(await snapshot('tree'))
    const index = document.additions.findIndex(entry => entry.name === name)
    const existing = document.additions[index]
    const entry = { name, purpose, files: [...new Set(files.map(additionFile))], catalog: CATALOG.catalog, off: existing?.off ?? false }
    if (existing?.reason && entry.off) entry.reason = existing.reason
    if (index < 0) document.additions.push(entry)
    else document.additions[index] = entry
    await saveAdditions(document)
    return entry
  }
  async function removeAddition(name) {
    const document = await additionsOf(await snapshot('tree'))
    const entry = document.additions.find(item => item.name === name)
    if (!entry) return { removed: [], kept: [] }
    // Compare normalized paths and validate every entry before deleting any file.
    const files = [...new Set(entry.files.map(additionFile))]
    const otherFiles = new Set(document.additions.filter(item => item !== entry).flatMap(item => item.files.map(additionFile)))
    const kept = files.filter(file => otherFiles.has(file))
    const removed = files.filter(file => !otherFiles.has(file))
    for (const file of removed) await fs.rm(local(file), { force: true })
    document.additions = document.additions.filter(item => item.name !== name)
    await saveAdditions(document)
    return { removed, kept }
  }
  async function switchOff(name, reason) {
    const document = await additionsOf(await snapshot('tree'))
    const entry = document.additions.find(item => item.name === name)
    if (!entry) throw new Error(`Addition not found: ${name}`)
    entry.off = true
    entry.reason = reason
    await saveAdditions(document)
    return entry
  }
  async function switchOn(name) {
    const document = await additionsOf(await snapshot('tree'))
    const entry = document.additions.find(item => item.name === name)
    if (!entry) throw new Error(`Addition not found: ${name}`)
    entry.off = false
    delete entry.reason
    await saveAdditions(document)
    return entry
  }

  // Only named addition files can be read or replaced by a migration; theme values stay in place.
  async function migrationData() {
    const source = await snapshot('tree'), document = await additionsOf(source)
    const files = [...new Set(document.additions.flatMap(entry => Array.isArray(entry.files) ? entry.files.map(additionFile) : []))]
    if (source.files.includes(THEME) && !files.includes(THEME)) files.push(THEME)
    const contents = Object.fromEntries(await Promise.all(files.map(async file => [file, await source.get(file)])))
    const list = await source.get(ADDITIONS)
    const backup = Object.fromEntries(Object.entries({ ...contents, [ADDITIONS]: list }).filter(([, content]) => content !== null).map(([file, content]) => [file, content.toString('base64')]))
    return { additions: document.additions, disabledThemeTokens: document.disabledThemeTokens ?? [], files: contents, backup }
  }
  async function saveMigratedAddition(name, changes, catalog) {
    const source = await snapshot('tree'), document = await additionsOf(source)
    const entry = document.additions.find(item => item.name === name)
    if (!entry || !Array.isArray(entry.files)) throw new Error(`Addition not found: ${name}`)
    const permitted = new Set(entry.files.map(additionFile))
    for (const file of Object.keys(changes)) {
      if (!permitted.has(additionFile(file)) || !source.files.includes(file)) throw new Error(`The migration cannot write ${file}`)
    }
    for (const [file, content] of Object.entries(changes)) await write(file, content)
    entry.catalog = catalog
    await saveAdditions(document)
    return entry
  }
  async function setDisabledThemeTokens(tokens) {
    if (!Array.isArray(tokens) || tokens.some(name => typeof name !== 'string')) throw new Error('Disabled theme tokens must be names.')
    const document = await additionsOf(await snapshot('tree'))
    const next = [...new Set(tokens)].sort()
    const before = Array.isArray(document.disabledThemeTokens) ? [...new Set(document.disabledThemeTokens)].sort() : []
    if (JSON.stringify(before) === JSON.stringify(next)) return
    if (next.length) document.disabledThemeTokens = next
    else delete document.disabledThemeTokens
    await saveAdditions(document)
  }
  async function restoreMigration(backup) {
    if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new Error('The migration backup is invalid.')
    for (const [file, content] of Object.entries(backup)) {
      if (file !== ADDITIONS) additionFile(file)
      if (typeof content !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content)) throw new Error(`Invalid migration backup: ${file}`)
    }
    for (const [file, content] of Object.entries(backup)) await write(file, Buffer.from(content, 'base64'))
  }

  async function candidate() {
    const prod = await snapshot('prod'), tree = await snapshot('tree')
    const data = await read('tree')
    const listed = new Set(data.additions.flatMap(entry => Array.isArray(entry.files) ? entry.files.map(additionFile) : []))
    const formerlyListed = new Set((await additionsOf(prod)).additions.flatMap(entry => Array.isArray(entry.files) ? entry.files.map(additionFile) : []))
    const changed = new Set([...prod.files, ...tree.files].filter(isScreen))
    const unlisted = []
    for (const file of [...changed].sort()) {
      const before = prod.files.includes(file) ? await prod.get(file) : null
      const after = tree.files.includes(file) ? await tree.get(file) : null
      // A removed addition no longer has a tree entry; its prod entry still names the deleted file.
      const named = listed.has(file) || (!after && formerlyListed.has(file))
      if ((!before || !after || !before.equals(after)) && !named) unlisted.push(file)
    }
    return { ...data, unlisted, prod: prod.commit, previous: await ref(PREVIOUS), commit: await ref(CANDIDATE) }
  }
  async function commitCandidate() {
    const tracked = names(await run('ls-files', '-z', '--', THEME, ADDITIONS, SCREENS))
    const files = [...new Set([...tracked, ...await treeFiles()])].sort()
    if (files.length) {
      await run('add', '-A', '--', ...files.map(file => `:(literal)${file}`))
      // --only prevents unrelated entries already in the index from being committed.
      await run('commit', '--quiet', '--only', '--allow-empty', '-m', 'Save owner candidate', '--', ...files.map(file => `:(literal)${file}`))
    }
    const commit = text(await run('rev-parse', 'HEAD')).trim()
    await setRef(CANDIDATE, commit)
    return commit
  }
  async function promote(commit = null) {
    const next = commit ?? await ref(CANDIDATE)
    if (!next || !(await ref(next))) throw new Error('There is no owner candidate to promote')
    const current = await ref(PROD)
    await setRef(PREVIOUS, current)
    await setRef(PROD, next)
    await deleteRef(CANDIDATE)
    return next
  }
  async function returnToPrevious() {
    const previous = await ref(PREVIOUS)
    if (!previous) return null
    await setRef(PROD, previous)
    await deleteRef(PREVIOUS)
    return previous
  }
  async function drop() {
    // Nothing in the candidate is read as data: a broken one is what a drop is for.
    const prod = await snapshot('prod'), tree = await snapshot('tree')
    const files = new Set([...tree.files, ...prod.files])
    for (const file of files) {
      if (!prod.files.includes(file)) await fs.rm(local(file), { force: true })
      else {
        await fs.mkdir(path.dirname(local(file)), { recursive: true, mode: 0o700 })
        await write(file, await prod.get(file))
      }
    }
    // Empty directories carry no screen data; preserve the layout itself.
    await deleteRef(CANDIDATE)
  }
  async function clearCandidate() { await deleteRef(CANDIDATE) }

  return { dir, read, candidate, commitCandidate, promote, returnToPrevious, drop, clearCandidate, noteAddition, removeAddition, switchOff, switchOn, migrationData, saveMigratedAddition, setDisabledThemeTokens, restoreMigration }
}
