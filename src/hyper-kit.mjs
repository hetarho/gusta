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

// Why a conversation takes no message although its room is not held: its folder has no GUSTA for its tool, or an older one.
// `kit`: the state of its workspace. `shared`: it works in the project's folder, whose state the room shows.
export function unfitReason(t, { kit, provider, shared }) {
  if (shared) return t(`GUSTA is not installed for ${provider} in this project. Choose another tool for this conversation, or run gusta install --agent ${provider} in the project's folder. Then send the message again.`,
    `이 프로젝트에 ${provider}용 GUSTA가 설치되어 있지 않습니다. 이 대화의 도구를 바꾸거나 프로젝트 폴더에서 gusta install --agent ${provider}를 실행한 뒤 다시 보내세요.`)
  const found = kit?.state === 'older'
    ? t(`The workspace of this conversation has GUSTA ${kit.installed}, which is older than the server's ${kit.server}.`,
      `이 대화의 작업 공간에 있는 GUSTA ${kit.installed}이 서버의 ${kit.server}보다 오래되었습니다.`)
    : t(`The workspace of this conversation has no GUSTA for ${provider}.`, `이 대화의 작업 공간에 ${provider}용 GUSTA가 없습니다.`)
  return `${found} ${t('Ask in the first conversation of this room to commit the GUSTA files on the land branch, and to merge that branch into the branch of this conversation when it has work that has not landed. Then send the message again.',
    '이 방의 첫 대화에서 GUSTA 파일을 land 브랜치에 커밋해 달라고 하고, 이 대화에 아직 반영되지 않은 작업이 있으면 land 브랜치를 이 대화의 브랜치에 병합해 달라고 요청하세요. 그런 다음 다시 보내세요.')}`
}

// The same for an external session, which learns nothing of the tools and the setup (HYPER-32).
export const unfitOutside = t => t('GUSTA is not ready in the folder of this conversation. Prepare it from a trusted device, then send the message again.',
  '이 대화의 폴더에 GUSTA가 준비되어 있지 않습니다. 신뢰 기기에서 준비한 뒤 다시 보내세요.')
