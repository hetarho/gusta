// The learned defaults of a room for the web client (WEB-56, ARCH-39): the card of an asked candidate and the routes
// of the menu's sheet, with the writing style beside them (WEB-76, ARCH-70). No model and no session: a press is written at
// once through src/learned-defaults.mjs and src/answer-style.mjs.
import { styleDropWaiting, styleKeep, styleNames, styleRemove, styleState } from './answer-style.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { projectAccess } from './host-users.mjs'
import { defaultAdd, defaultConfirm, defaultList, defaultRefuse, defaultRemove, LEARNED_LIMITS } from './learned-defaults.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'

const REASON_CHARS = 300
const STORE = { list: defaultList, confirm: defaultConfirm, refuse: defaultRefuse, remove: defaultRemove, add: defaultAdd,
  // The project's file holds the waiting pick only: the kept style is the server's.
  styleWaiting: async ({ runtime }) => (await styleState({ runtime, machine: null })).waiting, styleDrop: styleDropWaiting }
const STYLE_ACTIONS = ['keepStyle', 'refuseStyle', 'removeStyle']
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, ...(data && { data }) })
const day = at => String(at).slice(0, 10)

// The project's file lies in the runtime folder of its Git common directory and belongs to the project user: this runs
// as that user when there is one (ARCH-18). There the file of every project is none of the server's.
export async function projectStore(root, name, input) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  if (!workspace.git) throw new Error('The project is no Git project.')
  return STORE[name]({ runtime: runtimeRoot(workspace) }, input)
}

const viaUsers = (users, call = projectStore) => (root, name, input) => users ? users.invoke('./web-defaults.mjs', 'projectStore', root, name, input) : call(root, name, input)

// The candidate whose third conversation was counted in `conversation` and that waits for the owner's answer, or
// undefined. `at`: when that conversation was counted.
export async function askedCard({ root, conversation, users, call }) {
  const { candidates } = await viaUsers(users, call)(root, 'list')
  const waiting = candidates.filter(candidate => candidate.asked === conversation && !candidate.refused)
    .map(candidate => ({ id: candidate.id, line: candidate.line, days: candidate.conversations.map(entry => day(entry.at)), at: candidate.conversations.find(entry => entry.id === conversation)?.at ?? '' }))
  return waiting.sort((a, b) => a.at.localeCompare(b.at)).at(-1)
}

// deps: { projectAccess, project(root, name, input): the project's store without a project user, global(name, input):
// the store of every project, styleFile: the machine file of the writing style, now() }.
export function create({ env, services, deps = {} }) {
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const words = async () => translator(await readUiLanguage())
  // The server's own process writes the defaults of every project (ARCH-18). Its state folder stands in for a project's
  // runtime folder: it holds no candidate.
  const every = deps.global ?? ((name, input) => STORE[name]({ runtime: webStateDir(env), now: deps.now }, input))
  let last = Promise.resolve()

  // Each press reads the lists and then writes, so two of them never overlap.
  function inTurn(press) {
    const next = last.then(press)
    last = next.catch(() => {})
    return next
  }

  async function rootOf(id) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    return entry.root
  }

  async function files(work) {
    try { return await work() } catch (error) {
      if (error.statusCode) throw error
      throw refuse(424, `The learned defaults could not be read or saved: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, { reason: 'failed' })
    }
  }

  async function read(root) {
    const project = viaUsers(await access(), deps.project)
    const [own, shared, waiting, { kept }] = await Promise.all([project(root, 'list'), every('list'), project(root, 'styleWaiting'),
      // No handed variable: the server's own process reads its machine file.
      styleState({ machine: deps.styleFile, env: {} })])
    return { project, defaults: { project: own.defaults.project, global: shared.defaults.global }, candidates: own.candidates, style: { kept, waiting } }
  }

  /** @returns {import('./web-contract.mjs').LearnedList} */
  const shown = ({ defaults, candidates, style: { kept, waiting } }, language) => ({
    defaults: [['project', defaults.project], ['global', defaults.global]].flatMap(([scope, items]) => items.map(item => ({ id: item.id, line: item.line, scope, at: day(item.at) }))),
    candidates: candidates.filter(candidate => !candidate.refused).map(candidate => ({ id: candidate.id, line: candidate.line, counted: candidate.conversations.length,
      days: candidate.conversations.map(entry => day(entry.at)), asked: candidate.asked ?? null })),
    conversations: LEARNED_LIMITS.conversations,
    style: {
      kept: kept && { line: styleNames(language, kept), at: day(kept.at ?? '') },
      waiting: waiting && { line: styleNames(language, waiting), asked: waiting.conversation },
    },
  })
  const answered = async root => shown(await files(() => read(root)), await readUiLanguage())

  // The closed line of an answered card (WEB-56). It is kept with the conversation that asked, so reopening it and a
  // restart show the same line, and the next session of the conversation reads the owner's answer.
  async function close(id, candidate, result) {
    if (!candidate.asked) return
    const t = await words(), menu = t(' The menu\'s learned defaults remove it.', ' 메뉴의 학습된 기본값에서 지울 수 있습니다.')
    const text = {
      project: t(`Now a default of this project: "${candidate.line}".`, `이 프로젝트의 기본값으로 정했습니다: "${candidate.line}".`) + menu,
      global: t(`Now a default of every project: "${candidate.line}".`, `모든 프로젝트의 기본값으로 정했습니다: "${candidate.line}".`) + menu,
      refused: t(`Not a default: "${candidate.line}".`, `기본값으로 두지 않습니다: "${candidate.line}".`),
    }[result]
    return say(id, text, candidate.asked)
  }

  // The answer is written already: a line that cannot be told does not take it back.
  async function say(id, text, conversation) {
    await services.rooms?.tell(id, text, conversation).catch(error => process.emitWarning(`The answer about a learned default is not in the conversation: ${error.code ?? error.message}`))
    return text
  }

  // One style waits and one is kept, so a press names none.
  async function pressStyle(id, root, action, now, gone) {
    const { project, style: { kept, waiting } } = now
    if (action === 'removeStyle') {
      if (!kept) throw gone()
      await files(() => styleRemove({ machine: deps.styleFile }))
      return
    }
    if (!waiting) throw gone()
    const t = await words(), line = styleNames(await readUiLanguage(), waiting)
    if (action === 'keepStyle') await files(() => styleKeep({ machine: deps.styleFile, now: deps.now }, waiting))
    await files(() => project(root, 'styleDrop'))
    return say(id, action === 'keepStyle'
      ? t(`Every project now uses this writing style: ${line}.`, `모든 프로젝트에 이 문체를 씁니다: ${line}.`) + t(' The menu\'s learned defaults remove it.', ' 메뉴의 학습된 기본값에서 지울 수 있습니다.')
      : t(`Not used as the writing style: ${line}.`, `이 문체를 쓰지 않습니다: ${line}.`), waiting.conversation)
  }

  async function press(id, root, { action, id: target, scope = 'project' }) {
    const t = await words(), now = await files(() => read(root)), { project } = now
    const gone = () => refuse(404, t('This line is no longer there.', '이 줄은 이제 없습니다.'), { reason: 'gone' })
    const candidate = now.candidates.find(item => item.id === target)
    let told
    if (STYLE_ACTIONS.includes(action)) told = await pressStyle(id, root, action, now, gone)
    else if (action === 'remove') {
      const own = [...now.defaults.project, ...now.candidates].some(item => item.id === target)
      if (!own && !now.defaults.global.some(item => item.id === target)) throw gone()
      await files(() => own ? project(root, 'remove', { id: target }) : every('remove', { id: target, global: true }))
    } else if (!candidate || candidate.refused) throw gone()
    else if (action === 'refuse') {
      await files(() => project(root, 'refuse', { id: target }))
      told = await close(id, candidate, 'refused')
    } else {
      const held = now.defaults[scope], limit = LEARNED_LIMITS[scope === 'global' ? 'global' : 'defaults']
      if (held.length >= limit && !held.some(item => item.line === candidate.line)) {
        throw refuse(409, scope === 'global'
          ? t(`Every project already holds ${limit} defaults. Remove one first.`, `모든 프로젝트의 기본값이 이미 ${limit}개입니다. 하나를 먼저 지우세요.`)
          : t(`This project already holds ${limit} defaults. Remove one first.`, `이 프로젝트의 기본값이 이미 ${limit}개입니다. 하나를 먼저 지우세요.`), { reason: 'full', scope })
      }
      if (scope === 'global') {
        await files(() => every('add', { line: candidate.line, global: true }))
        await files(() => project(root, 'remove', { id: target }))
      } else await files(() => project(root, 'confirm', { id: target }))
      told = await close(id, candidate, scope)
    }
    return { ...await answered(root), ...(told && { told }) }
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').LearnedList>} */
    list: async id => answered(await files(() => rootOf(id))),
    async change(id, body) {
      const { action, id: target, scope } = body ?? {}
      if (!CONTRACT.learnedActions.includes(action) || (!STYLE_ACTIONS.includes(action) && (typeof target !== 'string' || !target)) || (scope !== undefined && !CONTRACT.learnedScopes.includes(scope))) {
        throw refuse(400, 'Name the action, the id and the scope.', { reason: 'value' })
      }
      const root = await rootOf(id)
      return inTurn(() => press(id, root, body))
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomDefaults, handler: ({ params }) => service.list(params.id) },
    { ...CONTRACT.routes.changeRoomDefault, handler: ({ params, body }) => service.change(params.id, body) },
  ]
}
