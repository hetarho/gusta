import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export function recentFile() {
  const base = process.env.XDG_STATE_HOME
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.local/state'), 'gusta', 'recent-projects.json')
}

export async function recentProjects(file) {
  try {
    const list = JSON.parse(await readFile(file, 'utf8'))
    if (Array.isArray(list)) return [...new Set(list.filter(folder =>
      typeof folder === 'string' && path.isAbsolute(folder) && !folder.includes('\0')))].slice(0, 10)
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  return []
}

export async function updateRecent(file, folder, remove = false) {
  const others = (await recentProjects(file)).filter(item => item !== folder)
  const list = remove ? others : [folder, ...others].slice(0, 10)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(list) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
  return list
}

export function shortPath(folder) {
  const home = homedir()
  return folder === home || folder.startsWith(home + path.sep) ? '~' + folder.slice(home.length) : folder
}

const normalize = text => text.normalize('NFC').toLowerCase()

// Browse one directory at a time. Only an explicit open changes the workspace.
export async function projectPicker({ root, project, file, recent, open, back, direct, language = 'en' }) {
  const page = { kind: 'folders', title: language === 'ko' ? '프로젝트 열기' : 'Open project', back, text: '', index: 0, items: [], recent: false, hidden: false }
  let folders = []
  function filter(text, focus) {
    page.text = text
    page.cursor = [...text].length
    const query = normalize(text)
    const entries = page.recent ? recent : folders
    page.items = entries.filter(folder => {
      const name = path.basename(folder)
      if (!page.recent && !page.hidden && name.startsWith('.') && !query.startsWith('.')) return false
      return normalize(page.recent ? shortPath(folder) : name).includes(query)
    }).map(folder => ({
      label: path.basename(folder) || folder, folder, hint: shortPath(folder), choose: () => open(folder),
    }))
    page.index = Math.max(0, page.items.findIndex(entry => entry.folder === focus))
  }
  async function browse(directory, focus) {
    const entries = await readdir(directory, { withFileTypes: true })
    const paths = []
    for (const entry of entries) {
      const folder = path.join(directory, entry.name)
      if (entry.isDirectory() || (entry.isSymbolicLink() && (await stat(folder).catch(() => null))?.isDirectory())) paths.push(folder)
    }
    const collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' })
    folders = paths.sort(collator.compare)
    page.directory = directory
    page.recent = false
    filter('', focus)
  }
  page.filter = filter
  page.toggle = () => { page.recent = !page.recent; filter('') }
  page.toggleHidden = () => { page.hidden = !page.hidden; filter(page.text) }
  page.parent = () => browse(path.dirname(page.directory), page.directory)
  page.home = () => browse(homedir())
  page.enter = () => {
    const item = page.items[page.index]
    if (item) return browse(item.folder)
  }
  page.remove = async () => {
    const item = page.items[page.index]
    if (!item || !page.recent) return
    recent = await updateRecent(file, item.folder, true)
    filter(page.text)
  }
  page.direct = () => direct(page)
  await browse(project && root !== homedir() ? path.dirname(root) : root, root)
  return page
}
