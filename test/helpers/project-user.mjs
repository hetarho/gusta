import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// Loading the hyper users registers the project user as the owner Git falls back to (src/workspace.mjs).
import '../../src/hyper-users.mjs'

// Git run as this process refuses every project as another user's. `sudo` to the project user, played on PATH, may run
// it. A session started through systemd-run answers `hi`. Returns the lines of what sudo and the agent tools received.
export function refusedGit(t) {
  const bin = mkdtempSync(path.join(os.tmpdir(), 'gusta-project-user-')), log = path.join(bin, 'log')
  const script = (name, text) => { const file = path.join(bin, name); writeFileSync(file, `#!/bin/sh\n${text}\n`); chmodSync(file, 0o755) }
  script('getent', 'echo "$2:x:4242:4242::/home/$2:/bin/sh"')
  script('stat', 'shift 2; for file in "$@"; do case $file in /etc/gusta-hyper/*) echo "0 81a4";; *) echo "0 41ed";; esac; done')
  script('cat', 'echo 4242')
  script('sudo', `echo "sudo $*" >> "${log}"
if [ "$2" = systemd-run ]; then echo '{"type":"result","subtype":"success","session_id":"s1","result":"hi"}'; exit; fi
while [ "$1" != -- ]; do shift; done; shift
unset GIT_TEST_ASSUME_DIFFERENT_OWNER; exec "$@"`)
  for (const tool of ['claude', 'codex', 'agy']) script(tool, `echo "${tool} in $PWD" >> "${log}"; exit 1`)
  // The refusal must not depend on the machine: a system or global `safe.directory` lets Git in, and a hosted CI runner
  // allows every folder that way. An empty entry given with the command clears that list.
  const refusal = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '' }
  const saved = ['PATH', ...Object.keys(refusal)].map(key => [key, process.env[key]])
  Object.assign(process.env, { PATH: bin + path.delimiter + process.env.PATH, ...refusal })
  writeFileSync(log, '')
  t.after(() => {
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(bin, { recursive: true, force: true })
  })
  return () => readFileSync(log, 'utf8').trimEnd().split('\n')
}
