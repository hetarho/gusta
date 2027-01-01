// Delivers a message of the server into a room's conversation until a turn with it ended well (WEB-18).
// The caller owns the messages and stores them, so an undelivered one outlives a restart.

const ROOM = 'room:'
const keyOf = (project, conversation) => `${project}/${conversation}`

/** The project's conversation of this id, or else the one used last. A session can name any (ARCH-18). */
export async function standing(conversations, project, asked) {
  if (!conversations) return null
  const found = await conversations.resolve(ROOM + project, asked).catch(error => { if (error.statusCode !== 404) throw error })
  return found ?? conversations.last(ROOM + project)
}

/**
 * @typedef {{ id: string, project: string, conversation: string | null, text: string }} DeliveryItem
 * @param {object} options
 * @param {number[]} options.retryMs how long a message waits after each failed turn with it before it is sent again
 * @param {(project: string, conversation: string | null) => DeliveryItem[]} options.due the undelivered messages of a conversation, in the order to send them
 * @param {(item: DeliveryItem) => void} options.heard a turn had the message, or its project is gone
 * @param {(items: DeliveryItem[], conversation: string | null) => void} options.move the conversation of the items is gone: `due` names them under this one from now on
 */
export function createDelivery({ journal, services, clock = Date.now, retryMs, due, heard, move }) {
  const { conversations } = services
  const telling = new Set() // `keyOf` of the conversations with a message on its way
  const retries = new Map() // `keyOf` a conversation → the timer of its next try after a failed turn
  // `keyOf` the conversations whose last answer has option buttons and proposes nothing to approve.
  const offering = new Set()

  // How the turns of a conversation went, by the message each began with. It is read from the journal, so it holds
  // after a restart too. `had`: messages with a turn that ended well or that the owner stopped. `failed`: the
  // failed turns of each message since its last good one. A cut turn has no end and counts as neither.
  function turns(project, conversation) {
    const had = new Set(), failed = new Map()
    // An earlier version named no conversation in its events. It had the one in the project folder.
    const unnamed = conversations?.folder(ROOM + project) ?? null
    let began = null
    for (const event of journal.since(0, [ROOM + project])) {
      const { at, kind, data } = event
      if (kind !== 'frame' || (event.conversation ?? unnamed) !== conversation) continue
      if (data?.type === 'start') began = data.text
      else if (data?.type === 'answer') {
        if (!data.error) failed.clear()
        if (!data.error || data.stopped) had.add(began)
        else failed.set(began, { count: (failed.get(began)?.count ?? 0) + 1, at, resetAt: data.failure?.resetAt })
      }
      if (data?.type === 'answer' || data?.type === 'fatal') began = null
    }
    return { had, failed }
  }

  // Infinity: the tries are used up, so the message waits for a turn of its conversation that ends well.
  function pause(failure) {
    if (!failure) return 0
    const delay = retryMs[failure.count - 1]
    if (delay === undefined) return Infinity
    return Math.max(0, Date.parse(failure.at) + delay - clock(), (Date.parse(failure.resetAt) || 0) - clock())
  }

  function tellLater(project, conversation, ms) {
    const key = keyOf(project, conversation)
    clearTimeout(retries.get(key))
    // A longer timer than this fires at once. `tell` looks again and sets the rest.
    const timer = setTimeout(() => tell(project, conversation), Math.min(ms, 2 ** 31 - 1))
    timer.unref?.()
    retries.set(key, timer)
  }

  // One message at a time in a conversation. It is heard once a turn with it ended well. Until then it is sent
  // again when the conversation is idle: at once after a cut turn, and after a pause when the turn failed.
  async function tell(project, conversation) {
    const key = keyOf(project, conversation)
    const waiting = due(project, conversation)
    if (!waiting.length || !services.rooms || telling.has(key)) return
    telling.add(key)
    let item
    try {
      const to = await standing(conversations, project, conversation)
      // The conversation is gone, or the room had none before.
      if (to !== conversation) {
        move(waiting, to)
        tell(project, to)
        return
      }
      const { had, failed } = turns(project, conversation)
      for (item of waiting) {
        // The engine trims what it takes.
        const text = item.text.trim()
        if (had.has(text)) {
          heard(item)
          continue
        }
        const wait = pause(failed.get(text))
        if (wait === Infinity) continue
        if (wait) tellLater(project, conversation, wait)
        // A conversation with a turn going takes no other message.
        else await services.rooms.send(project, item.text, conversation ?? undefined, { fromServer: true })
        break
      }
    } catch (error) {
      // The project is removed, so there is no session left to tell.
      if (error.statusCode === 404 && item) heard(item)
      // A conversation that does not open says so on its own stream.
      else if (error.statusCode !== 409) process.emitWarning(`A message of the server did not reach its conversation: ${error.message}`)
    } finally { telling.delete(key) }
  }

  const unsubscribe = journal.subscribe(({ stream, kind, data, conversation }) => {
    if (!stream.startsWith(ROOM)) return
    const project = stream.slice(ROOM.length)
    if (kind === 'frame' && ['start', 'answer', 'fatal'].includes(data?.type)) {
      const key = keyOf(project, conversation)
      if (data.type === 'answer' && data.choices?.length && !data.approval) offering.add(key)
      else offering.delete(key)
    }
    if (kind === 'conversations') {
      // Option buttons are a question to the owner (WEB-34), but no turn goes on behind them: the message is told as when idle.
      const rests = data.state === 'idle' || data.state === 'question' && offering.has(keyOf(project, data.id))
      // `null`: messages from before the room had a conversation.
      if (rests) for (const id of [data.id, null]) tell(project, id)
    }
  })

  return {
    /** Sends the oldest undelivered message of the conversation if it can take one. Call it for stored messages at the start. */
    tell,
    dispose() {
      unsubscribe()
      for (const timer of retries.values()) clearTimeout(timer)
      retries.clear()
    },
  }
}
