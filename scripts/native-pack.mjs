export const releaseEngines = [
  'bin/native/linux-x64/gusta',
  'bin/native/darwin-arm64/gusta',
  'bin/native/darwin-x64/gusta',
  'bin/native/win32-x64/gusta.exe',
]

// Check npm's actual file list after artifact download and permission restoration.
export function checkEngines(files, required, { release = false } = {}) {
  const engines = files.filter(file => file.path.startsWith('bin/native/'))
  for (const name of required) {
    const file = engines.find(entry => entry.path === name)
    if (!file?.size) throw new Error(`Missing or empty native executable: ${name}`)
    if (!name.endsWith('.exe') && !(file.mode & 0o111)) throw new Error(`Missing executable bit: ${name}`)
  }
  if (!release) return
  for (const file of engines) {
    if (!required.includes(file.path)) throw new Error(`Unexpected native file: ${file.path}`)
  }
}
