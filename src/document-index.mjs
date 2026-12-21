import { lstat, open, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ancestors, metadata, withMetadata } from './frontmatter.mjs'
import { quoteLine, quoteFields, splitRefs } from './spec-format.mjs'
import { settingsRoot } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'

const single = { 'TASTE.md': 'taste', 'STATE.md': 'state', 'FORMAT.md': 'format', 'SETTINGS.md': 'settings', 'NARRATIVE.md': 'narrative' }
const folders = { ssot: 'ssot', tasks: 'task', review: 'review', ideation: 'ideation', reports: 'report' }
async function entries(directory) {
  try { return await readdir(directory, { withFileTypes: true }) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
}

// Only owned live document locations. Never traverse payloads, archives or symlinks.
async function documents(root) {
  const directory = path.join(root, 'spec')
  if (!(await lstat(directory)).isDirectory()) throw new SkillPackageError('Expected a spec directory')
  const files = []
  for (const entry of await entries(directory)) {
    if (entry.isFile() && Object.hasOwn(single, entry.name)) files.push([entry.name, single[entry.name]])
    if (!entry.isDirectory()) continue
    if (Object.hasOwn(folders, entry.name)) {
      for (const child of await entries(path.join(directory, entry.name))) {
        if (child.isFile() && child.name.endsWith('.md')) files.push([entry.name + '/' + child.name, folders[entry.name]])
      }
    } else if (entry.name === 'kits') {
      for (const kit of await entries(path.join(directory, 'kits'))) {
        if (!kit.isDirectory()) continue
        for (const child of await entries(path.join(directory, 'kits', kit.name))) {
          if (child.isFile() && ['KIT.md', 'INTAKE.md'].includes(child.name)) files.push(['kits/' + kit.name + '/' + child.name, child.name.slice(0, -3).toLowerCase()])
        }
      }
    }
  }
  return files.sort(([a], [b]) => a.localeCompare(b)).map(([name, kind]) => ({ file: 'spec/' + name, kind }))
}

async function prefix(file) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(buffer)
    const head = buffer.toString('utf8', 0, bytesRead)
    if (bytesRead < buffer.length) return head
    const complete = head.slice(0, head.lastIndexOf('\n') + 1)
    if (metadata(complete).errors.includes('Unclosed frontmatter')) throw new SkillPackageError('Frontmatter exceeds 8 KiB: ' + file)
    return complete
  } finally { await handle.close() }
}

export async function outline(options = {}) {
  const root = await settingsRoot(options)
  const nodes = [], edges = [], parents = new Map()
  for (const { file, kind } of await documents(root)) {
    if (options.kind && options.kind !== kind) continue
    const head = await prefix(path.join(root, file))
    const { parent, first, errors } = metadata(head, kind)
    if (errors.length) throw new SkillPackageError(file + ': ' + errors.join(', '))
    const title = head.match(/^# (.+)$/m)?.[1] ?? path.basename(file, '.md')
    const node = { file, kind, title }
    if (kind === 'task' || kind === 'ideation' || kind === 'review') {
      const fields = quoteFields(quoteLine(head) ?? '')
      node.status = fields.get('st')
      if (kind === 'task') {
        node.id = path.basename(file).split('.')[0]
        node.cites = splitRefs(fields.get('ssot'))
        node.dependsOn = splitRefs(fields.get('dep'))
      }
    }
    if (kind === 'ssot') {
      const id = path.basename(file, '.md')
      if (!/^[A-Z]{2,6}$/.test(id)) throw new SkillPackageError('Invalid SSOT path: ' + file)
      parents.set(id, parent)
      Object.assign(node, { id, parent, first: first.map(n => id + '-' + n), purpose: quoteLine(head)?.replace(/^r\d+\s*\|\s*/, '') })
      if (parent) edges.push({ from: parent, to: id, kind: 'contains' })
    }
    nodes.push(node)
  }
  for (const node of nodes) if (node.kind === 'ssot') node.depth = ancestors(node.id, parents).length - 1
  nodes.sort((a, b) => (a.depth ?? Infinity) - (b.depth ?? Infinity))
  return { schemaVersion: 1, nodes, edges }
}

export async function migrateHeaders(options = {}) {
  const root = await settingsRoot(options)
  const changes = []
  for (const { file, kind } of await documents(root)) {
    const before = await readFile(path.join(root, file), 'utf8')
    const after = withMetadata(before, kind)
    if (before !== after) changes.push({ file, after })
  }
  if (!options.dryRun) for (const { file, after } of changes) await writeFile(path.join(root, file), after)
  const files = changes.map(change => change.file)
  return { schemaVersion: 1, ok: true, dryRun: !!options.dryRun, applied: files.length ? [{ id: 'document-headers', files }] : [] }
}
