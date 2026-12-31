// Imported by NODE_OPTIONS in the launcher, each test and its descendants.
// Keep the recorder's own I/O off the public methods we instrument.
import fs from 'node:fs'
import promises from 'node:fs/promises'
import children from 'node:child_process'
import threads from 'node:worker_threads'
import Module, { createRequire, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { readFileSync, writeFileSync, statSync, lstatSync } = fs
const directory = process.env.NODE_GUSTA_TRACE_DIR
if (directory) {
  const { root, files } = JSON.parse(readFileSync(path.join(directory, 'manifest'), 'utf8'))
  const inherited = process.env.NODE_GUSTA_TRACE_FILE
  const index = inherited ?? files.indexOf(path.resolve(process.argv[1] ?? ''))
  if (index >= 0 && (inherited !== undefined || process.env.NODE_TEST_CONTEXT)) record(root, String(index), inherited === undefined)
}

function record(root, index, primary) {
  process.env.NODE_GUSTA_TRACE_FILE = index
  const output = path.join(directory, `${index}.${process.pid}.${threads.threadId}`)
  // A signal can skip exit handlers. Identify the interrupted test even without its reads.
  writeFileSync(output, JSON.stringify({ primary, interrupted: true }))
  const reads = new Map()
  // All --require preloads run before --import, even those in child processes.
  // Earlier imports in NODE_OPTIONS also run before the appended recorder.
  const options = process.env.NODE_OPTIONS ?? ''
  const earlyPreload = process.execArgv.some(arg => /^(-r|--require(?:=|$))/.test(arg))
    || /(?:^|[\s"])(?:-r|--require\b)/.test(options)
    || options.split('--import=' + import.meta.url)[0].includes('--import')
  let complete = typeof Module.registerHooks === 'function' && !earlyPreload, launched = 0
  const local = (value, cwd = process.cwd()) => {
    if (value instanceof URL) value = fileURLToPath(value)
    if (Buffer.isBuffer(value)) value = value.toString()
    if (typeof value !== 'string') return null
    const filename = path.resolve(cwd, value), relative = path.relative(root, filename)
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)
      || relative.split(path.sep).includes('node_modules')) return null
    return filename
  }
  const observe = (value, kind) => {
    try {
      const filename = local(value)
      if (!filename) return
      if (kind === 'write') { complete = false; return }
      const key = kind + ':' + filename
      if (reads.has(key)) return
      let stamp = null
      try {
        const stat = (kind === 'link' ? lstatSync : statSync)(filename, { bigint: true })
        stamp = String(stat.ctimeNs)
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) complete = false
      }
      reads.set(key, { filename, kind, stamp })
    } catch { complete = false }
  }
  // Node resolves imports, self exports and module type without calling public fs.
  // Include absent manifests too, since adding a nearer package changes the scope.
  const scopes = new Set()
  function observeScope(url) {
    if (!url?.startsWith('file:')) return
    const filename = local(new URL(url))
    if (!filename) return
    let folder = path.dirname(filename)
    while (local(folder) && !scopes.has(folder)) {
      scopes.add(folder)
      observe(path.join(folder, 'package.json'), 'content')
      folder = path.dirname(folder)
    }
  }
  // Node reads startup env files before imports, bypassing public fs.
  for (const [index, arg] of process.execArgv.entries()) {
    const option = /^--env-file(?:-if-exists)?(?:=(.*))?$/s.exec(arg)
    if (option) observe(option[1] ?? process.execArgv[index + 1], 'content')
  }
  observe(process.argv[1], 'content')
  const extensions = createRequire(import.meta.url).extensions
  function observeRequire(specifier, parentURL, url) {
    if (!url.startsWith('file:') || !local(new URL(url))) return
    if (!path.isAbsolute(specifier) && !specifier.startsWith('.')) { complete = false; return }
    const base = path.resolve(path.dirname(fileURLToPath(parentURL)), specifier)
    const target = fileURLToPath(url)
    if (base === target) return
    // Node tries the literal path before extensions, in registration order.
    observe(base, 'existence')
    for (const extension of Object.keys(extensions)) {
      if (base + extension === target) return
      observe(base + extension, 'existence')
    }
    // Directory entry points and redirected paths need more than extension probes.
    complete = false
  }
  Module.registerHooks?.({
    load(url, context, next) {
      observeScope(url)
      if (url.startsWith('file:')) observe(new URL(url), 'content')
      return next(url, context)
    },
    resolve(specifier, context, next) {
      observeScope(context.parentURL)
      let resolved
      try { resolved = next(specifier, context) } catch (error) {
        // CommonJS can probe extensions and directory entries beyond the literal path.
        if (error.code === 'MODULE_NOT_FOUND') complete = false
        else if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:')) {
          observe(new URL(specifier, context.parentURL), 'existence')
        } else complete = false
        throw error
      }
      if (Array.from(context.conditions).includes('require')) {
        try { observeRequire(specifier, context.parentURL, resolved.url) } catch { complete = false }
      }
      return resolved
    },
  })
  function wrap(api, name, before) {
    const original = api[name]
    if (!original) return
    api[name] = new Proxy(original, {
      apply(target, receiver, args) {
        try { before(...args) } catch { complete = false }
        return Reflect.apply(target, receiver, args)
      },
    })
  }
  wrap(process, 'loadEnvFile', file => observe(file ?? '.env', 'content'))
  const watch = (name, before) => {
    wrap(fs, name, before)
    wrap(fs, name + 'Sync', before)
    wrap(promises, name, before)
  }
  for (const name of ['readFile', 'createReadStream', 'openAsBlob', 'stat']) watch(name, file => observe(file, 'content'))
  for (const name of ['lstat', 'readlink']) watch(name, file => observe(file, 'link'))
  for (const name of ['access', 'exists', 'realpath']) watch(name, file => observe(file, 'existence'))
  for (const name of ['readdir', 'opendir']) watch(name, (file, options) => {
    if (options?.recursive && local(file)) complete = false
    observe(file, 'listing')
  })
  watch('open', (file, flags = 'r') => {
    const writing = typeof flags === 'string' ? /[wa+]/.test(flags) : flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)
    observe(file, writing ? 'write' : 'content')
  })
  for (const name of ['writeFile', 'appendFile', 'createWriteStream', 'unlink', 'truncate', 'mkdir', 'mkdtemp',
    'rmdir', 'rm', 'chmod', 'chown', 'utimes']) watch(name, file => observe(file, 'write'))
  watch('rename', (from, to) => { observe(from, 'write'); observe(to, 'write') })
  for (const name of ['copyFile', 'cp', 'link', 'symlink']) watch(name, (from, to, options) => {
    // Native recursive copies can bypass every per-file read hook.
    if (name === 'cp' && options?.recursive && local(from)) complete = false
    observe(from, 'content')
    observe(to, 'write')
  })
  for (const name of ['glob', 'watch', 'watchFile']) watch(name, () => { complete = false })

  const hasHook = env => env.NODE_GUSTA_TRACE_DIR === directory && env.NODE_GUSTA_TRACE_FILE === index
    && env.NODE_OPTIONS?.includes(import.meta.url)
  const containsRoot = value => String(value).includes(root)
  function launch(program, args, options) {
    const cwd = path.resolve(options?.cwd instanceof URL ? fileURLToPath(options.cwd) : options?.cwd ?? process.cwd())
    if (options?.shell) { complete = false; return }
    if (program === process.execPath || program === 'node' || program === 'node.exe') {
      if (!hasHook(options?.env ?? process.env)) complete = false
      launched++
    } else if (local(cwd) || [program, ...args].some(arg => containsRoot(arg) || local(arg, cwd))
      || Object.entries(options?.env ?? {}).some(([key, value]) => value !== process.env[key] && containsRoot(value))) {
      complete = false
    }
  }
  // The prototype also covers promisified execFile and fork.
  wrap(children.ChildProcess.prototype, 'spawn', options => {
    const env = Object.fromEntries(options.envPairs.map(pair => {
      const split = pair.indexOf('=')
      return [pair.slice(0, split), pair.slice(split + 1)]
    }))
    launch(options.file, options.args, { ...options, env })
  })
  wrap(children, 'execSync', () => { complete = false })
  for (const name of ['spawnSync', 'execFileSync']) wrap(children, name, (program, args, options) => {
    if (!Array.isArray(args)) { options = args; args = [] }
    launch(program, args, options)
  })
  threads.Worker = class extends threads.Worker {
    constructor(file, options) {
      if (!hasHook(options?.env === threads.SHARE_ENV ? process.env : options?.env ?? process.env)
        || (options?.execArgv && !options.execArgv.includes(import.meta.url))) complete = false
      launched++
      super(file, options)
    }
  }
  syncBuiltinESMExports()
  process.on('exit', code => {
    writeFileSync(output, JSON.stringify({ primary, code, complete, launched, reads: [...reads.values()] }))
  })
}
