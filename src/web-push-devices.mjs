// The devices whose owner turned notifications on, and what is sent to them (WEB-34, ARCH-24).
// The signing key, the endpoints and the device keys stay in one file: no event, log line or error carries one.
import { createECDH } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { createVapidKeys, readSubscription, sendPush } from './web-push.mjs'

// What the notice service marks a notice with → what a locked screen may show of it, per language of a device.
const TEXTS = {
  en: { question: 'Asks you a question', proposal: 'Proposes what to build', rights: 'Asks for administrator rights', letter: 'A letter of another project waits', ended: 'A run ended', failed: 'A turn failed',
    external: 'External access', reconnect: 'An external device asks to reconnect' },
  ko: { question: '질문이 있습니다', proposal: '만들 것을 제안했습니다', rights: '관리자 권한을 요청했습니다', letter: '다른 프로젝트의 편지가 기다립니다', ended: '실행이 끝났습니다', failed: '턴이 실패했습니다',
    external: '외부 접속', reconnect: '외부 기기가 다시 연결을 요청합니다' },
}
// The topic of a reconnect notification and the place it opens: one name, so a later one replaces the earlier one.
const EXTERNAL_TOPIC = 'external'
const refuse = message => Object.assign(new Error(message), { statusCode: 400 })
const isLanguage = value => typeof value === 'string' && Object.hasOwn(TEXTS, value)

function isKeyPair(keys) {
  try {
    const pair = createECDH('prime256v1')
    pair.setPrivateKey(keys.privateKey, 'base64url')
    return pair.getPublicKey('base64url') === keys.publicKey
  } catch { return false }
}

export function create({ env, journal, pairedDevices, deps = {} }) {
  const fs = deps.fs ?? nodeFs
  const request = deps.pushRequest ?? globalThis.fetch
  const file = path.join(webStateDir(env), 'push.json')
  const closing = new AbortController()
  const open = new Set()
  let state = load()
  if (!state) save({ keys: createVapidKeys(), subscriptions: [] })

  // null when there is no usable file: devices turn notifications on again.
  function load() {
    let text
    try { text = fs.readFileSync(file, 'utf8') } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
    try {
      const { keys, subscriptions } = JSON.parse(text)
      if (isKeyPair(keys)) {
        return { keys, subscriptions: subscriptions.filter(entry => typeof entry?.device === 'string' && isLanguage(entry.language) && readSubscription(entry.subscription)) }
      }
    } catch { /* Not a push file. */ }
    process.emitWarning(`${file} was damaged and is replaced. Turn notifications on again on each device.`)
    return null
  }

  // The new state counts only once it is stored.
  function save(next) {
    const draft = `${file}.tmp`
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.rmSync(draft, { force: true })
    fs.writeFileSync(draft, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(draft, file)
    state = next
  }

  // Outside a request nobody can retry, so an entry that must go is gone even when the file cannot be written now.
  function keep(wanted) {
    const subscriptions = state.subscriptions.filter(wanted)
    if (subscriptions.length === state.subscriptions.length) return
    const next = { ...state, subscriptions }
    try { save(next) } catch (error) {
      state = next
      process.emitWarning(`The server cannot update ${file}: ${error?.code}`)
    }
  }

  function dropRevoked() {
    const paired = new Set(pairedDevices())
    keep(({ device }) => paired.has(device))
  }

  // `topic` takes 32 characters. A later message of one topic replaces the earlier one that is not delivered yet.
  async function deliver(entry, topic, payload) {
    const result = await sendPush(
      { subscription: entry.subscription, keys: state.keys, topic, urgency: 'high', payload },
      { request: (url, options) => request(url, { ...options, signal: AbortSignal.any([options.signal, closing.signal]) }) },
    )
    // The device can have subscribed again meanwhile.
    if (result === 'gone') keep(other => other !== entry)
  }

  // `message(language)` → [topic, payload] for a device of that language.
  function send(message) {
    dropRevoked()
    for (const entry of state.subscriptions) {
      const sending = deliver(entry, ...message(entry.language)).finally(() => open.delete(sending))
      open.add(sending)
    }
  }

  dropRevoked()
  // Only live events come here, never what the journal replays at a start.
  const unsubscribe = journal.subscribe(({ stream, kind, data }) => {
    if (stream !== 'lobby' || kind !== 'notice' || !data?.alert || !data.project) return
    const { alert, project, conversation } = data
    // The proposal and the request of an omakase project name its recorded language, which goes before that of each device (WEB-34).
    const recorded = ['question', 'proposal'].includes(alert) && isLanguage(data.language) ? data.language : null
    // A conversation id is 32 characters without its hyphens.
    // `room` stays: an installed worker of an earlier client opens it. The title of the conversation is never sent.
    send(language => [conversation?.id.replaceAll('-', '') ?? project.id,
      { title: project.name, body: TEXTS[recorded ?? language][alert], room: project.id, ...(conversation && { conversation: conversation.id }) }])
  })

  return {
    state: device => ({ publicKey: state.keys.publicKey, on: state.subscriptions.some(entry => entry.device === device) }),
    subscribe(device, { subscription: value, language } = {}) {
      const subscription = readSubscription(value)
      if (!subscription) throw refuse('This browser\'s notification service is not supported.')
      if (!isLanguage(language)) throw refuse('The language is not supported.')
      save({ ...state, subscriptions: [...state.subscriptions.filter(entry => entry.device !== device), { device, language, subscription }] })
    },
    unsubscribe(device) {
      if (state.subscriptions.some(entry => entry.device === device)) save({ ...state, subscriptions: state.subscriptions.filter(entry => entry.device !== device) })
    },
    // An external device asks to reconnect (WEB-52). The message names no project, device, scope or confirmation
    // number: the owner reads them on the approval. `open` is the place of the client the worker opens at a press.
    reconnectAsked() {
      send(language => [EXTERNAL_TOPIC, { title: TEXTS[language].external, body: TEXTS[language].reconnect, open: EXTERNAL_TOPIC }])
    },
    async dispose() {
      unsubscribe()
      closing.abort()
      await Promise.all(open)
    },
  }
}

export function routes(context, service) {
  const { push, subscribePush, unsubscribePush } = CONTRACT.routes
  return [
    { ...push, handler: ({ device }) => service.state(device) },
    { ...subscribePush, handler: ({ device, body }) => service.subscribe(device, body ?? {}) },
    { ...unsubscribePush, handler: ({ device }) => service.unsubscribe(device) },
  ]
}
