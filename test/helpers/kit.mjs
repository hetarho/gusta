import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// The version the tests run as, and so the version a server started here takes for its own.
export const SERVER_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

// The lock an install leaves in a project. A room starts work only with one of the server's version or a newer one.
export const lockKit = (root, packageVersion = SERVER_VERSION) => writeFileSync(path.join(root, '.gusta-lock.json'), JSON.stringify({
  schemaVersion: 1, packageName: '@haeram/gusta', packageVersion, files: { '.claude/skills/gusta/SKILL.md': { sha256: '0'.repeat(64) } },
}))

// What the list of rooms says about such a project.
export const CURRENT_KIT = { state: 'current', installed: SERVER_VERSION, server: SERVER_VERSION }
