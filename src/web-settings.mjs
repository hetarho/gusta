// Every GUSTA setting for the web client, of one project or of every project (WEB-44). No model and no session: a saved
// value holds from the next session on.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { CONTRACT } from './web-contract.mjs'
import { validateHostPorts } from './host-dev.mjs'
import { projectAccess } from './host-users.mjs'
import { effectiveSettings, parseSettings, projectFilesEdit, readGlobalSettings, settingName, SETTINGS, SETTINGS_FILE, vibeSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const REASON_CHARS = 300
// Public names of a running server: the service that ends such a connection, and the field of its answer.
const CONNECTIONS = { 'publish-external-hostname': ['externalHost', 'host'], 'publish-preview-base': ['domain', 'base'] }
// These have a sheet of their own (ARCH-9).
const SHEETS = ['agents', 'yammy-level']
// Named buttons beside a field for any other value (WEB-44). `quiet` is the one of them that needs no yes.
const WITH_FIELD = { 'yammy-interval': { values: ['off', '6h', '12h', '1d', '3d', '7d'], quiet: SETTINGS['yammy-interval'].quiet } }

const refuse = (statusCode, message, reason) => Object.assign(new Error(message), { statusCode, ...(reason && { data: { reason } }) })
const forServer = key => SETTINGS[key].group === 'server'

// A switch of the web client is true or false, whichever pair of words the key is saved with.
const ON_OFF = 'on|off'
const worded = key => SETTINGS[key].values === ON_OFF
const shown = (key, value) => worded(key) ? value === 'on' : value
const saved = (key, value) => worded(key) && typeof value === 'boolean' ? (value ? 'on' : 'off') : value

// A key that takes free input beside its named values is a text, unless it has buttons of its own with a field.
export function kindOf(key) {
  const { values } = SETTINGS[key]
  if (SHEETS.includes(key)) return { kind: 'sheet', values: null }
  // The kind stays `choice`, so that a page of an earlier build still shows the buttons.
  if (Object.hasOwn(WITH_FIELD, key)) return { kind: 'choice', field: true, ...WITH_FIELD[key] }
  if (values === 'true|false' || values === ON_OFF) return { kind: 'switch', values: null }
  return values.includes('|') && !values.includes('<') ? { kind: 'choice', values: values.split('|') } : { kind: 'text', values: null }
}

// Runs as the project user when there is one.
export async function readProjectFiles(root) {
  const read = file => readFile(path.join(root, file), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error })
  const [text, state] = await Promise.all([read(SETTINGS_FILE), read('spec/STATE.md')])
  return { text, state }
}

// Pure. `global` is the text of the settings for every project. Without `project`, its files, the rows are those settings.
export function settingRows({ global, project }, t) {
  // The settings for every project also hold the keys no project file takes.
  const every = project ? effectiveSettings(global) : effectiveSettings(global, null, null, 'global')
  const { settings, errors } = project ? effectiveSettings(project.text, project.state, global) : every
  return {
    settings: settings.map(({ key, value, source, note }, index) => {
      const lobbyOnly = Boolean(project) && forServer(key), { kind, ...control } = kindOf(key)
      const inherited = shown(key, project ? every.settings[index].value : SETTINGS[key].default)
      const [en, ko] = SETTINGS[key].about
      return { key, group: SETTINGS[key].group, kind, ...control, value: lobbyOnly ? inherited : shown(key, value), own: !lobbyOnly && (project ? ['file', 'legacy-cfg'] : ['global']).includes(source),
        inherited, confirm: SETTINGS[key].confirm ? t(...SETTINGS[key].confirm) : null, lobbyOnly, note, about: { en, ko } }
    }),
    errors,
  }
}

// Pure: the change of `key` as vibeSettings takes it. Throws the registry's reason when the files would not hold the value.
function planChange({ key, value }, { text, state = null, global = null }) {
  const change = value === null
    // An interpretation without its policy would be left behind.
    ? { set: [], unset: key === 'agents' ? ['agents', 'agents-route'] : [key] }
    : { set: [`${key}=${value}`], unset: [] }
  let next
  try { next = projectFilesEdit({ text, state }, change) } catch (error) { throw refuse(400, error.message, 'value') }
  const before = effectiveSettings(text, state, global), after = effectiveSettings(next.text, next.state, global)
  const added = after.errors.filter(error => !before.errors.includes(error))
  const row = after.settings.find(entry => entry.key === key)
  // What the file reads back: a line that is there twice is not edited, and a `#` would cut the value.
  const holds = value === null ? !['file', 'legacy-cfg'].includes(row.source) : String(parseSettings(next.text ?? '').values[key]) === String(value).trim()
  if (added.length || !holds) throw refuse(400, (added.length ? added : before.errors).join('\n') || `${key}: ${value ?? '-'} (${SETTINGS[key].values})`, 'value')
  return { change, values: Object.fromEntries(after.settings.map(entry => [entry.key, entry.value])) }
}

export function create({ env, services, deps = {} }) {
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const words = async () => translator(await readUiLanguage())
  let last = Promise.resolve()

  // Each save reads the file and writes it whole, so two of them never overlap.
  function inTurn(save) {
    const next = last.then(save)
    last = next.catch(() => {})
    return next
  }

  async function rootOf(id) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    return entry.root
  }

  // A file that cannot be read or written is told with its reason.
  async function files(work) {
    try { return await work() } catch (error) {
      throw refuse(424, `The settings could not be read or saved: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, 'failed')
    }
  }

  const readFiles = (users, root) => users ? users.invoke('./web-settings.mjs', 'readProjectFiles', root) : readProjectFiles(root)
  const write = (users, options) => users ? users.invoke('./settings.mjs', 'vibeSettings', options) : vibeSettings(options)

  const list = async root => {
    const [global, project, t] = await files(async () => Promise.all([readGlobalSettings(), root && readFiles(await access(), root), words()]))
    return settingRows({ global, project }, t)
  }

  // Everything that needs no file is decided first. `value` null removes the value of this place. A page of an earlier
  // build names a renamed setting by its former key.
  async function check(body, inProject) {
    const { value, confirmed } = body ?? {}, key = settingName(body?.key), t = await words()
    if (typeof key !== 'string' || !Object.hasOwn(SETTINGS, key)) throw refuse(400, t('There is no such setting.', '그런 설정은 없습니다.'), 'value')
    if (value !== null && typeof value !== 'boolean' && (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value))) {
      throw refuse(400, t('The value must be one line of text, or on or off.', '값은 한 줄 글이거나 켬·끔이어야 합니다.'), 'value')
    }
    if (inProject && forServer(key)) throw refuse(409, t('This setting belongs to the server. Change it in the lobby.', '서버 전체의 설정입니다. 로비에서 바꾸세요.'), 'lobby-only')
    if (key === 'agents' && value !== null) throw refuse(409, t('Change the policy in its sheet: the coordinator interprets it first.', '정책은 전용 시트에서 바꾸세요. 조정자가 먼저 해석합니다.'), 'sheet')
    // `values` are those in effect after the change, so removing a value asks by what it uncovers.
    const needsYes = values => {
      const { confirm, quiet } = SETTINGS[key]
      if (confirm && confirmed !== true && values[key] !== quiet) throw refuse(409, t(...confirm), 'confirm')
    }
    return { key, value: saved(key, value), needsYes }
  }

  // A public name: what the setting says is what the server does, so it changes with its connection alone. A name is
  // connected with its DNS record and channel. null and `-` end the connection.
  async function saveConnection({ key, value }) {
    const t = await words(), [name, field] = CONNECTIONS[key], service = services[name]
    if (!service) throw refuse(409, t('This server has no such connection.', '이 서버에는 이 연결이 없습니다.'), 'sheet')
    if (value !== null && String(value).trim() !== '-') {
      throw refuse(409, t('Connect this name where the lobby settings connect the external host name and the preview domain. Here it can only be turned off, with -.',
        '이 이름은 로비 설정의 외부 호스트 이름·미리보기 도메인 연결에서 연결하세요. 여기서는 -로 끄기만 할 수 있습니다.'), 'sheet')
    }
    const { [field]: left } = await files(() => service.turnOff())
    if (left !== '-') throw refuse(424, t(`${left} is still connected. See its connection in the lobby settings.`, `${left} 연결이 아직 남아 있습니다. 로비 설정의 연결 상태를 보세요.`), 'failed')
    return list(null)
  }

  // A key of this machine alone: no project file takes it, so the check of a project edit does not apply.
  async function saveMachine({ key, value }) {
    const { errors } = value === null ? { errors: [] } : parseSettings(`# SETTINGS\n- ${key}: ${value}\n`, undefined, 'global')
    if (errors.length) throw refuse(400, errors.join('\n'), 'value')
    await files(() => vibeSettings({ global: true, ...(value === null ? { unset: [key] } : { set: [`${key}=${value}`] }) }))
    return list(null)
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').SettingList>} */
    project: async id => list(await rootOf(id)),
    /** @returns {Promise<import('./web-contract.mjs').SettingList>} */
    every: () => list(null),
    async saveProject(id, body) {
      const root = await rootOf(id), { needsYes, ...asked } = await check(body, true)
      return inTurn(async () => {
        const [users, global] = await files(() => Promise.all([access(), readGlobalSettings()]))
        const { change, values } = planChange(asked, { ...await files(() => readFiles(users, root)), global })
        needsYes(values)
        await files(() => write(users, { root, ...change }))
        return list(root)
      })
    },
    async saveEvery(body) {
      const { needsYes, ...asked } = await check(body, false)
      if (Object.hasOwn(CONNECTIONS, asked.key)) return inTurn(() => saveConnection(asked))
      if (SETTINGS[asked.key].globalOnly) return inTurn(() => saveMachine(asked))
      return inTurn(async () => {
        const text = await files(readGlobalSettings)
        const { change, values } = planChange(asked, { text })
        // The server would not start again.
        if (forServer(asked.key)) try { validateHostPorts(values) } catch (error) { throw refuse(400, error.message, 'value') }
        needsYes(values)
        // The sessions of a project get these values from the server (handOverSettings), whoever saved them.
        await files(() => vibeSettings({ global: true, ...change }))
        return list(null)
      })
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomSettings, handler: ({ params }) => service.project(params.id) },
    { ...CONTRACT.routes.saveRoomSetting, handler: ({ params, body }) => service.saveProject(params.id, body) },
    { ...CONTRACT.routes.settings, handler: () => service.every() },
    { ...CONTRACT.routes.saveSetting, handler: ({ body }) => service.saveEvery(body) },
  ]
}
