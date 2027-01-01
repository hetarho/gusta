// The writing style of GUSTA's messages (ARCH-70): the samples the owner picks from blind, what is kept and the guide a
// conversation with the owner carries. Only a language and two style names are ever kept, never a text.
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { controlTransaction } from './loop-control.mjs'
import { machineFile, optional, savePrivate } from './project-registry.mjs'
import { globalsHandedOver } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'

export const STYLE_NAMES = ['full', 'spoken', 'notes', 'plain']
export const STYLE_KINDS = ['report', 'decision']
export const STYLE_LANGUAGES = ['ko', 'en']
export const ANSWER_STYLE = 'GUSTA_ANSWER_STYLE'
const SCHEMA = 1
const ORDERS = 12
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS'])
const fail = message => { throw new SkillPackageError(message) }

const SAMPLES = {
  ko: {
    report: {
      full: '채팅에 사진을 올리는 기능을 완성했습니다. 사진은 한 번에 다섯 장까지 올릴 수 있으며, 10MB가 넘는 사진은 올라가지 않습니다. 자동 검사는 모두 통과했습니다. 다만 실제 휴대전화에서는 아직 확인하지 못했습니다. 이대로 반영해도 될지 알려 주시기 바랍니다.',
      spoken: '이제 채팅에 사진을 올릴 수 있어요. 한 번에 다섯 장까지 되고, 10MB가 넘는 사진은 안 올라가요. 자동 검사는 다 통과했는데, 실제 휴대전화에서는 아직 못 봤어요. 이대로 반영할까요?',
      notes: '채팅 사진 올리기 완성.\n- 한 번에 다섯 장까지, 10MB 초과는 불가\n- 자동 검사 모두 통과\n- 실제 휴대전화에서는 미확인\n\n이대로 반영할까요?',
      plain: '채팅에 사진을 올릴 수 있습니다. 한 번에 다섯 장까지입니다. 10MB가 넘으면 안 올라갑니다. 자동 검사는 통과했습니다. 휴대전화 확인이 남았습니다. 반영할까요?',
    },
    decision: {
      full: '로그인이 자꾸 풀리는 원인을 확인했습니다. 서버를 다시 켤 때마다 로그인 기록이 지워지고 있었으며, 기록을 파일에 저장하면 해결됩니다. 다만 로그인을 얼마 동안 유지할지 정해 주셔야 합니다. 30일로 하면 편리하지만 휴대전화를 잃어버렸을 때 위험하고, 7일로 하면 더 안전하지만 매주 다시 로그인해야 합니다. 혼자 쓰는 서버이고 잃어버린 기기는 따로 로그아웃시킬 수 있으므로 30일을 추천합니다. 30일로 정해도 될지 알려 주시기 바랍니다.',
      spoken: '로그인이 왜 자꾸 풀리는지 찾았어요. 서버를 다시 켤 때마다 로그인 기록이 지워지고 있었어요. 기록을 파일에 저장하면 해결돼요.\n\n로그인을 얼마나 유지할지만 정해 주세요. 30일이면 편하지만 휴대전화를 잃어버렸을 때 위험하고, 7일이면 더 안전한 대신 매주 다시 로그인해야 해요. 혼자 쓰는 서버이고 잃어버린 기기는 따로 로그아웃시킬 수 있으니 30일을 추천해요. 30일로 할까요?',
      notes: '로그인이 자꾸 풀리는 원인 확인.\n- 원인: 서버를 다시 켤 때마다 로그인 기록 삭제\n- 해결: 기록을 파일에 저장\n\n정할 것: 로그인 유지 기간\n- 30일: 편함, 휴대전화 분실 시 위험\n- 7일: 더 안전, 매주 다시 로그인\n\n추천은 30일. 혼자 쓰는 서버이고, 분실한 기기는 따로 로그아웃 가능.\n30일로 할까요?',
      plain: '로그인이 자꾸 풀리는 원인을 찾았습니다. 서버를 다시 켤 때마다 로그인 기록이 지워지고 있었습니다. 기록을 파일에 저장하면 해결됩니다.\n\n정하실 것은 로그인을 유지할 기간입니다.\n- 30일: 편하지만, 휴대전화를 잃어버리면 위험합니다\n- 7일: 더 안전하지만, 매주 다시 로그인해야 합니다\n\n저는 30일을 추천합니다. 혼자 쓰는 서버이고, 잃어버린 기기는 따로 로그아웃시킬 수 있습니다. 30일로 할까요?',
    },
  },
  en: {
    report: {
      full: 'I have finished photo uploads in chat. Up to five photos can be sent at once, and a photo over 10MB is not accepted. All automated checks passed. However, I have not yet tried it on a real phone. Please let me know whether I may apply it as it is.',
      spoken: "You can put photos in the chat now. Up to five at a time, and anything over 10MB won't go up. The automated checks all passed, but I haven't tried it on a real phone yet. Shall I apply it as is?",
      notes: 'Chat photo upload done.\n- Five at a time, nothing over 10MB\n- All automated checks pass\n- Not tried on a real phone\n\nApply as is?',
      plain: 'Photos can be sent in chat. Five at most at a time. Over 10MB is refused. Automated checks passed. The phone check is still open. Apply it?',
    },
    decision: {
      full: 'I have found why you keep being logged out. The login records were erased each time the server restarted, and saving them to a file solves this. You still need to decide how long a login lasts. With 30 days it is convenient but risky if your phone is lost, while 7 days is safer but means logging in every week. Since only you use this server and a lost device can be logged out separately, I recommend 30 days. May I set it to 30 days?',
      spoken: "I found why you keep getting logged out. Every server restart was wiping the login records. Saving them to a file fixes it.\n\nJust pick how long a login lasts. 30 days is easy but risky if you lose your phone, and 7 days is safer but you'd log in weekly. It's only you on this server and you can log a lost device out, so I'd go with 30. Shall I?",
      notes: 'Cause of the logouts found.\n- Cause: a server restart erases login records\n- Fix: save the records to a file\n\nTo decide: how long a login lasts\n- 30 days: easy, risky if the phone is lost\n- 7 days: safer, weekly login\n\nSuggest 30. One user, and a lost device can be logged out.\nGo with 30?',
      plain: 'I found why you are logged out. A server restart erased the login records. Saving them to a file solves it.\n\nYou decide how long a login lasts.\n- 30 days: easy, but risky if the phone is lost\n- 7 days: safer, but you log in weekly\n\nI recommend 30 days. Only you use this server, and you can log a lost device out. Use 30 days?',
    },
  },
}
const NAMES = {
  ko: { full: '격식체', spoken: '대화체', notes: '메모체', plain: '짧은 문장' },
  en: { full: 'formal and full', spoken: 'spoken', notes: 'notes', plain: 'plain sentences' },
}

export const styleSample = (language, kind, style) => SAMPLES[language][kind][style]
export const styleNames = (language, pick) => language === 'ko'
  ? `보고: ${NAMES.ko[pick.report]} · 결정: ${NAMES.ko[pick.decision]}`
  : `Reports: ${NAMES.en[pick.report]} · Decisions: ${NAMES.en[pick.decision]}`

// null in a project session of a server with the two users (ARCH-18), as for the learned defaults of every project.
export const globalStyleFile = () => globalsHandedOver() ? null : machineFile('STYLE.json')
export const styleFile = runtime => path.join(runtime, 'answer-style.json')

const known = record => Boolean(record) && STYLE_LANGUAGES.includes(record.language) && STYLE_KINDS.every(kind => STYLE_NAMES.includes(record[kind]))
const keptOf = record => known(record) ? { language: record.language, report: record.report, decision: record.decision, at: record.at ?? null } : null

async function read(file, { tolerant = false } = {}) {
  let text = null
  try { text = await optional(file) } catch (error) {
    if (!(tolerant && DENIED.has(error.code))) throw error
  }
  if (text === null) return null
  const doc = JSON.parse(text)
  if (doc?.schemaVersion !== SCHEMA) fail('Unknown writing style format: ' + file)
  return doc
}

const machineOf = machine => machine === undefined ? globalStyleFile() : machine

// The kept style. A session without a machine file has what the server handed over, names only.
async function kept(machine, env) {
  const file = machineOf(machine)
  if (file !== null) return keptOf(await read(file, { tolerant: true }))
  if (!globalsHandedOver()) return null
  try { return keptOf(JSON.parse(env[ANSWER_STYLE] ?? 'null')) } catch { return null }
}

export async function handOverStyle() {
  const file = globalStyleFile()
  const style = file === null ? null : keptOf(await read(file, { tolerant: true }))
  return style ? { [ANSWER_STYLE]: JSON.stringify({ language: style.language, report: style.report, decision: style.decision }) } : {}
}

// The project's file: the shown orders of each conversation and one waiting pick.
const projectDoc = async runtime => await read(styleFile(runtime)) ?? { schemaVersion: SCHEMA, orders: [], waiting: null }
async function updateProject(runtime, change) {
  const file = styleFile(runtime)
  return controlTransaction(file, async () => {
    const doc = await projectDoc(runtime)
    const [result, changed = true] = change(doc)
    if (changed) await savePrivate(file, doc)
    return result
  })
}

export async function styleState({ runtime, machine, env = process.env } = {}) {
  const waiting = runtime ? (await projectDoc(runtime)).waiting : null
  return {
    kept: await kept(machine, env),
    waiting: known(waiting) ? { language: waiting.language, report: waiting.report, decision: waiting.decision, conversation: waiting.conversation, at: waiting.at } : null,
  }
}

const shuffled = random => {
  const order = [...STYLE_NAMES]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}
const validOrder = order => Array.isArray(order) && order.length === STYLE_NAMES.length && STYLE_NAMES.every(name => order.includes(name))

// A terminal without a conversation id uses one shared order.
const entryOf = (doc, conversation) => doc.orders.find(item => item.conversation === (conversation ?? ''))
const forget = (doc, conversation) => { doc.orders = doc.orders.filter(item => item.conversation !== (conversation ?? '')) }

// deps: { runtime, conversation, random() }. The same conversation gets the same order until a pick.
export async function styleSamples({ runtime, conversation, random = Math.random }, { kind, language }) {
  if (!STYLE_KINDS.includes(kind)) fail('Give --kind report or --kind decision.')
  if (!STYLE_LANGUAGES.includes(language)) fail(`There are writing samples in Korean (ko) and English (en) only, and cfg.lang of this project is ${language ?? 'not set'}. Nothing was kept.`)
  return updateProject(runtime, doc => {
    const entry = entryOf(doc, conversation) ?? { conversation: conversation ?? '' }
    const order = validOrder(entry[kind]?.order) ? entry[kind].order : shuffled(random)
    entry[kind] = { order, language }
    forget(doc, conversation)
    doc.orders = [...doc.orders, entry].slice(-ORDERS)
    return [{ kind, language, samples: order.map((style, index) => ({ number: index + 1, text: SAMPLES[language][kind][style] })) }]
  })
}

// A write of the machine's file. Without one, or without the right to write it, the session is refused.
async function updateMachine(machine, refusal, change) {
  const file = machineOf(machine)
  if (file === null) fail(refusal)
  try { return await controlTransaction(file, () => change(file)) } catch (error) {
    if (!DENIED.has(error.code)) throw error
    fail(refusal)
  }
}

export async function styleKeep({ machine, now = () => new Date() }, { language, report, decision }) {
  const record = { language, report, decision, at: now().toISOString() }
  if (!known(record)) fail('Unknown writing style.')
  return updateMachine(machine, 'This session cannot write the writing style of every project. The owner\'s press on the card or in the menu writes it.', async file => {
    await savePrivate(file, { schemaVersion: SCHEMA, ...record })
    return record
  })
}

export async function styleRemove({ machine } = {}) {
  return updateMachine(machine, 'This session cannot remove the writing style of every project. The owner removes it in the menu.', async file => {
    const removed = await optional(file) !== null
    await rm(file, { force: true })
    return { removed }
  })
}

export async function styleDropWaiting({ runtime }) {
  return updateProject(runtime, doc => {
    const dropped = Boolean(doc.waiting)
    doc.waiting = null
    return [{ dropped }, dropped]
  })
}

const NUMBERS = ['1', '2', '3', '4', 'none']

// The owner's two answers. `room`: the pick waits for the owner's press on the room's card (ARCH-18).
export async function stylePick({ runtime, machine, conversation, room = false, now = () => new Date() }, { report, decision }) {
  const answers = { report, decision }
  if (STYLE_KINDS.some(kind => !NUMBERS.includes(answers[kind]))) fail('Give --report <1-4|none> and --decision <1-4|none>.')
  if (room && !conversation) fail('This session has no conversation id, so the pick cannot wait for the owner\'s press. Nothing was kept.')
  const entry = entryOf(await projectDoc(runtime), conversation)
  const clear = doc => { forget(doc, conversation); return [null] }
  if (STYLE_KINDS.some(kind => answers[kind] === 'none')) {
    await updateProject(runtime, clear)
    return { outcome: 'none' }
  }
  const missing = STYLE_KINDS.filter(kind => !validOrder(entry?.[kind]?.order))
  if (missing.length) fail(`Nothing was kept: the owner has not seen both kinds in this conversation. Show them first: ${missing.map(kind => `gusta taste style samples --kind ${kind}`).join(' and ')}.`)
  const { language } = entry.report
  if (entry.decision.language !== language) fail('Nothing was kept: the two kinds were shown in different languages. Show them again: gusta taste style samples --kind report, then --kind decision.')
  const pick = { language, ...Object.fromEntries(STYLE_KINDS.map(kind => [kind, entry[kind].order[Number(answers[kind]) - 1]])) }
  if (!room) {
    await styleKeep({ machine, now }, pick)
    await updateProject(runtime, clear)
    return { outcome: 'kept', ...pick }
  }
  await updateProject(runtime, doc => {
    doc.waiting = { report: pick.report, decision: pick.decision, language, conversation, at: now().toISOString() }
    return clear(doc)
  })
  return { outcome: 'waiting', ...pick }
}

// What a conversation with the owner carries, '' without a kept style. It is the package's own text.
export async function styleGuide({ machine, env = process.env } = {}) {
  const style = await kept(machine, env)
  if (!style) return ''
  const sample = kind => `"""\n${SAMPLES[style.language][kind][style[kind]]}\n"""\n`
  return 'Writing style the owner picked, for what you write to them (not spec/ documents, code, commits or fixed screen words). An explicit instruction on an answer\'s form wins. ' +
    'Conclusion first. Say each thing once. Options only for a real choice. Everyday words, nothing that reads translated. End with one easy question.\n' +
    'Example of form, not content, for a report of finished work:\n' + sample('report') +
    'For a cause with a decision to take:\n' + sample('decision')
}
