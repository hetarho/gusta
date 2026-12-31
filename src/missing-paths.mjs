// Index directory prefixes as well as files. A directory mentioned without a
// trailing slash is not a missing file.
export function pathIndex(files) {
  const paths = new Set(files)
  for (const file of files) {
    for (let i = file.indexOf('/'); i >= 0; i = file.indexOf('/', i + 1)) {
      paths.add(file.slice(0, i + 1))
    }
  }
  return paths
}

export function missingPaths(text, tracked) {
  const missing = new Set()
  for (const [, literal] of text.matchAll(/`([^`\n]*)`/g)) {
    const file = literal.replace(/^\.\//, '')
    if (!/^(?:[\p{L}\p{N}_.@+-]+\/)+[\p{L}\p{N}_.@+-]+$/u.test(file)) continue
    if (file.split('/').some(part => /^\.+$/.test(part))) continue
    if (!tracked.has(file.slice(0, file.indexOf('/') + 1))) continue
    if (!tracked.has(file) && !tracked.has(file + '/')) missing.add(file)
  }
  return [...missing]
}
