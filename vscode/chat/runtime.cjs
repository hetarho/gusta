const { execFile } = require('node:child_process')
const { readFile, realpath } = require('node:fs/promises')
const { homedir } = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')

// npm 11 holds back install scripts it was not told to allow; GUSTA's maintains registered projects.
const installArgs = ['install', '--global', '--no-audit', '--no-fund', '--allow-scripts=@haeram/gusta', '--registry=https://registry.npmjs.org', '@haeram/gusta@latest']
const installCommand = ['npm', ...installArgs].join(' ')
// Set up with the copy just installed: an older gusta earlier on PATH would answer instead.
const installAndSetup = installCommand + ' && "$(npm prefix --global)/bin/gusta" setup'

// The oldest CLI whose chat this extension speaks to. An older one, or one that does not say, is
// offered an update before the conversation opens.
const minimumCli = '0.24.3'
function olderCli(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return true
  const [a, b] = [version, minimumCli].map(text => text.split('.').map(Number))
  const index = a.findIndex((part, i) => part !== b[i])
  return index >= 0 && a[index] < b[index]
}

// Resolve npm's global package outside the workspace. Never run a workspace
// dependency, use a project .npmrc or interpolate a project path in a shell.
function globalRuntime(execute = promisify(execFile)) {
  const npm = async args => {
    const windows = process.platform === 'win32'
    const command = windows ? 'cmd.exe' : 'npm'
    const argv = windows ? ['/d', '/s', '/c', 'npm.cmd', ...args] : args
    return (await execute(command, argv, { cwd: homedir(), windowsHide: true, timeout: 120000 })).stdout.trim()
  }
  async function find() {
    const base = await npm(['root', '--global'])
    if (!path.isAbsolute(base)) throw new Error('Cannot determine the global npm directory.')
    const dir = path.join(base, '@haeram', 'gusta')
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
      if (pkg.name !== '@haeram/gusta' || pkg.bin?.gusta !== 'bin/gusta.mjs') return
      const root = await realpath(dir)
      await realpath(path.join(root, 'src', 'onboarding.mjs'))
      return await realpath(path.join(root, 'bin', 'gusta.mjs'))
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return {
    find,
    async install() {
      await npm(installArgs)
      const cli = await find()
      if (!cli) throw new Error('Check the global GUSTA installation and npm prefix.')
      return cli
    },
  }
}

module.exports = { globalRuntime, installCommand, installAndSetup, minimumCli, olderCli }
