// Whether a project's GUSTA fits the server's (HYPER-46). A project whose GUSTA is missing or older is held: its room
// starts nothing new. The version comes from the project's lock, and no model is called.
import { readLock } from './installer.mjs'
import { SEMVER } from './spec-format.mjs'
import { compareVersions } from './toolkit-manifest.mjs'

/** @typedef {import('./hyper-contract.mjs').KitState} KitState */

// The version of GUSTA installed in a project, or null without one. Files changed locally do not count. The server calls
// it as the project user when there is one. It throws for a lock that names no version.
export async function installedVersion(root) {
  const { files, packageVersion } = await readLock(root)
  if (!Object.keys(files).length) return null
  if (!SEMVER.test(packageVersion ?? '')) throw new Error('The project\'s GUSTA lock names no version.')
  return packageVersion
}

/** @returns {KitState} */
export function kitState(installed, server) {
  const order = installed === null ? null : compareVersions(installed, server)
  return { state: order === null ? 'missing' : order < 0 ? 'older' : order > 0 ? 'newer' : 'current', installed, server }
}

/** @returns {Promise<KitState>} */
export async function readKit({ root, users, server }) {
  return kitState(await (users ? users.invoke('./hyper-kit.mjs', 'installedVersion', root) : installedVersion(root)), server)
}

// null: the state could not be read. Such a room is not held, and says what is wrong when it opens.
export const isHeld = kit => kit?.state === 'missing' || kit?.state === 'older'

// Why a held room takes no message, for the owner. The message returns to the input box with it.
export const heldReason = (t, { state, installed, server }) => state === 'missing'
  ? t('GUSTA is not installed in this project. Install it first, then send the message again.',
    '이 프로젝트에 GUSTA가 설치되어 있지 않습니다. 먼저 설치한 뒤 다시 보내세요.')
  : t(`This project's GUSTA ${installed} is older than the server's ${server}. Update it first, then send the message again.`,
    `이 프로젝트의 GUSTA ${installed}이 서버의 ${server}보다 오래되었습니다. 먼저 업데이트한 뒤 다시 보내세요.`)
