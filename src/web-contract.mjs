// What every module of the screen, the host and the publishing agrees on. The web client imports the same JSON.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENV } from './env-names.mjs'

/**
 * @typedef {{id: number, at: string, stream: string, kind: string, data: any, conversation?: string}} ServerEvent
 *   `at` is an ISO time. A `frame` event carries a Chat engine frame unchanged. `conversation` is the id of the
 *   conversation the event belongs to. Without it the event is about the whole stream or comes from an earlier version.
 *   A `conversations` event on the stream of a place carries one ConversationRecord that changed.
 *   The `start` frame of a turn that goes on by itself after a restart cut it has `again: true` (WEB-9): such a turn
 *   stays cut when a restart ends it once more. Its `text` is the owner's message of the cut turn.
 *   A `session` event names the native session of a conversation's tool as { tool, id }, or ends it without an `id`.
 *   Only the start of the server reads it, for a cut turn that goes on (src/web-turns.mjs).
 *
 * @typedef {object} Journal
 * @property {(stream: string, kind: string, data?: any, conversation?: string) => number} append returns the event id
 * @property {(id: number, streams?: string[]) => ServerEvent[]} since events after `id`; no `streams` = every stream
 * @property {() => (() => void)} hold until the returned function is called, `since` reads and parses each file once and
 *   gives every caller its own copy of the events. The start of the server holds while its services read the log one by one.
 * @property {(fn: (event: ServerEvent) => void) => (() => void)} subscribe returns unsubscribe
 *
 * @typedef {{id: string, name: string, root: string}} Project
 * @typedef {object} Projects
 * @property {() => Promise<Project[]>} list
 * @property {(idOrName: string) => Promise<Project | undefined>} find
 * @property {(source: {url: string} | {name: string}) => Promise<Project & {notInstalled?: string}>} add `notInstalled`: why the
 *   project was added without GUSTA, as one line for the owner (WEB-7). Its room is then held and offers Install.
 * @property {(id: string) => Promise<void>} remove
 *
 * @typedef {'idle' | 'working' | 'question' | 'locked' | 'stopped'} RoomState
 * @typedef {object} KitState the project's GUSTA beside the server's (WEB-46). `missing` and `older` hold the room: it
 *   starts nothing new, and a message is refused with 409 and the reason.
 *   In a room that is not held, a message for a tool that the project has no GUSTA for is refused with 409 and, beside the
 *   state of the conversation, `reason` (one of CONTRACT.messageRefusals: `tool-kit`) and `tool`. `POST …/kit` with that
 *   tool installs it. An external session reads neither field (WEB-32).
 * @property {string} state one of CONTRACT.kitStates
 * @property {string | null} installed the project's version, null when it is missing
 * @property {string} server the version the server runs
 *   A room carries it as `kit` in the list and in its `rooms` event, null while it is not known. A `rooms` event follows
 *   each change. It is read at the server's start, when a client opens a room (it asks for `rights` then) and before a
 *   message that opens an engine or comes into a held room.
 *
 * @typedef {object} KitChange the install or update of a project's GUSTA (WEB-46): `GET /api/rooms/:id/kit`, and a `kit`
 *   event with the project's `id` beside it on the `system` stream when it starts and ends. The server forgets it when it stops.
 *   The server starts the update of an older GUSTA by itself too: after each start of prod, and after the end of a turn or
 *   a run in the room. It is told the same way. One that waits for work in the room is not told.
 * @property {string} state one of CONTRACT.kitChanges. `idle`, without another field: none ran since the server's start
 * @property {'install' | 'update'} action
 * @property {string} [tool] an install of GUSTA for this tool beside what the project has, in a room that is not held
 * @property {string | null} from the version before, null for an install
 * @property {string} to the server's version, or the newer one that the project turned out to have and kept
 * @property {string} at when it started or ended
 * @property {string} [commit] `done`: the commit with GUSTA's own files
 * @property {string} [publish] `done`: whether `commit` is on the remote, one of CONTRACT.kitPublishing. The project's push
 *   setting has no say. `published`: it is. `off`: the project has no remote. `absent`: its branch is not on the remote, and
 *   none was created there. `apart`: the branch and the remote one differ in other commits too, so nothing was pushed.
 *   `failed`: the remote refused the push or could not be read. The commit stays in each case.
 * @property {string} [publishDetail] `failed` in `publish`: why, as one line of Git
 * @property {'committed' | 'same' | 'refused' | null} [land] `done`: what the land branch got when the folder is on another
 *   one. `committed`: the same files in a commit of their own. `same`: it had them. `refused`: it could not take them, and
 *   the folder's commit stays. null: the folder is on the land branch, or the project names none.
 * @property {string} [landPublish] `committed`: whether the land branch's own commit is on the remote, with the values of `publish`
 * @property {string} [landPublishDetail] `failed` in `landPublish`: why, as one line of Git
 * @property {string} [landDetail] `refused`: why, in one line
 * @property {string} [reason] `failed`: one of CONTRACT.kitRefusals
 * @property {string[]} [files] `failed`: the files that `uncommitted` and `changed` mean
 * @property {string} [error] `failed`: the reason in the owner's words
 *
 * `POST /api/rooms/:id/kit` does it and answers the KitChange when it is done. A second one meanwhile starts
 * nothing and gets the same answer. A refusal carries `reason` and `files`: 424 for `failed`, else 409. `not-held`,
 * `working`, `tool` and `moving`, while the server moves to another version, are refused before anything starts and leave the KitChange as it was.
 * With the body `{tool}` in a room that is not held it installs GUSTA for that tool beside what the project has. The tool
 * is one that the room's ModelState lists as able to run, else `tool`. A project with a newer GUSTA than the server's gets
 * nothing: `newer`. A project that has it already answers `done` without `commit` and `publish`. A held room ignores `tool`, and
 * without it a room that is not held is refused `not-held`.
 *
 * @typedef {object} ToolsState the server's agent tools (WEB-51): `GET /api/tools`, and with `event` a `tools` event on the
 *   `system` stream at the end of each check and each update
 * @property {'on' | 'off'} setting `host-tools-update` as saved now
 * @property {boolean} running an update runs
 * @property {boolean} waiting an update asked in a lobby turn waits for that turn to end
 * @property {string | null} checkedAt when the versions were last read
 * @property {{tool: string, installed: boolean, service: string | null, project: string | null, newest: string | null,
 *   behind: boolean, behindSince: string | null, last: object | null}[]} tools `service`, `project`: the version of each
 *   user's copy. `last`: the server's last update {at, result, newest, before, after, reason?, notWorking?}
 * @property {'check' | 'update' | 'refused'} [event] in an event only. `held`: the names of what works and held the update
 *   back. `mode`: `scheduled` or `hand`. `results`: [{tool, result, reason?, notWorking?}] of the tools the update took.
 *
 * `POST /api/tools` takes no body, starts the update by hand and answers the ToolsState once it runs. While work goes on
 * or an update runs it is refused with 409, with `working`, the names of what works.
 *
 * @typedef {object} MoveState a move that restarts prod, an upgrade as well as a move back (WEB-20): `GET /api/move`, and
 *   a `move` event on the `system` stream when it changes
 * @property {string} state one of CONTRACT.moveStates. `idle`, without another field: none. `starting`: the server restarts
 *   as soon as no install or update of a project's GUSTA works. No turn and no such change starts from then on: what is
 *   sent waits, and is delivered after the restart. After the restart it is `idle`, also when a move stopped without one.
 * @property {string | null} from the version prod runs
 * @property {string | null} to
 * @property {boolean} undo it goes back
 *
 * An external session does not reach the route and gets no event (WEB-32).
 *
 * @typedef {{conversation: string, number: number, title: string | null, state: string}} YammyProposal one proposal of a run, in a
 *   conversation of its own. `number`: from 1. `title`: null until it has one, and a client shows that of the conversation.
 *   `state`: one of CONTRACT.yammyProposalStates. `working`: also while the request to the owner is written. `waiting`: the owner
 *   was asked. `taken`: the owner wrote there. `stopped`: it ended in another way, or the owner closed or refused it.
 *
 * @typedef {{conversation: string, deadline: string, step: string, focus: string | null, proposals: YammyProposal[]}} YammyNow the
 *   Yammy run that works in a room (WEB-64), as the `yammy` of the room, null without one. `conversation`: that of the newest
 *   proposal. `deadline`: ISO time of the time limit of the whole run. `step`: one of CONTRACT.yammySteps, `next` between two
 *   proposals. `focus`: the `text` it was started with, on one line and cut, null without one. `proposals`: in the order made.
 *   The conversation of a proposal that works is `working`, and `idle` while the run waits in a held room: the update of the
 *   project's GUSTA does not wait for it.
 *   The frame `stopRun` with the `conversation` of the proposal that works stops that one, and the run goes on with the next.
 *   `POST /api/rooms/:id/yammy/stop` ends the whole run and answers `{ state, status, yammy }` of the room. Without a run it
 *   refuses with 409, those three and the `reason` `no-run`.
 *   `POST /api/rooms/:id/yammy` with `{ hours?, level?, text?, replaceEmpty? }` starts one and answers the ConversationPage of its new
 *   conversation. `hours`: one of CONTRACT.yammyHours or the project's `yammy-hours`, which is also meant without it. `text`:
 *   as long as a message may be. A refusal carries `reason`, one of CONTRACT.yammyRefusals: `value` (400), `failed` (424, and
 *   409 in a project without Git), and with 409 `held`, `quota` (no allowed account can run now) and `working` (a run works),
 *   with the `conversation` of its newest proposal. The frame `send` with `/gusta-yammy <text>` does the same and answers the
 *   state of the room with its `yammy`. For either manual start a trusted client may send `replaceEmpty`, the starting
 *   conversation id (on `send` it must match `conversation`). Only if that tab is still open, idle and empty with nothing
 *   waiting does the first proposal take its place and the reply include top-level `replaced` with the old id. Otherwise
 *   the proposal opens last, as for external sessions, interval starts and later proposals.
 *   The coordinator's request links the Showcase view as `/rooms/<room id>?view=showcase&topic=<slug>`.
 *
 * @typedef {{step: string, landed: number, planned: number, deadline: string, state: string, named: boolean,
 *   waitUntil: string | null, conversation: string}} OmakaseRoom the Yammy Omakase project of a room (ARCH-59, WEB-68), as
 *   the `omakase` of the room in the list and in its `rooms` event. null for an ordinary room and for one taken over.
 *   `step`: one of CONTRACT.omakaseSteps, which alone tells `waiting` and `resting`. `state`: the core's, one of
 *   CONTRACT.omakaseStates. `planned` counts every feature of the cycle, those left out too and those dropped not, and is 0 before the approval.
 *   `named` false: no name is settled, as before the first approval, and a client shows its own words in place of the room's `name`. `conversation`: the
 *   first one, where the stage stands.
 *
 * @typedef {{line: string, detail: string}} OmakaseAnswer a main sentence and its supporting one, each a nonempty line of plain text
 * @typedef {{what: OmakaseAnswer, why: OmakaseAnswer, value: OmakaseAnswer, appeal: OmakaseAnswer, audience: OmakaseAnswer}} OmakaseReport
 *   the five answers in the order in which they are read: what was made, why, what value it can offer, why it is appealing and
 *   who would use it. `vibe omakase status --json` gives the same as `record.end.report`
 *
 * @typedef {object} OmakaseRecord `GET /api/rooms/:id/omakase`: the core's record for the stage, the card and the decisions.
 *   It answers after a take-over too, and 404 for a project that never was one. Every text of it is shown as plain text:
 *   sessions wrote it. The `omakase` event on the stream of the room is the changed record without the `text` of the
 *   messages the client has: a new message comes with its whole text.
 * @property {string} state one of CONTRACT.omakaseStates
 * @property {string} step one of CONTRACT.omakaseSteps
 * @property {string} deadline ISO time
 * @property {number} hours
 * @property {string} direction '' when none was given
 * @property {number} cycle from 1; `more` begins the next one
 * @property {string | null} waitUntil
 * @property {string} conversation that of OmakaseRoom, here too because the stage stays in it after a take-over (WEB-69). It is
 *   the one the server keeps, never a value of the project's own file, and an external session reads it too
 * @property {{id: string, tool: string, model: string | null, effort: string | null, account: string | null, replaces?: string}[]} participants
 *   `replaces`: the id of the one whose place it took
 * @property {string | null} orchestrator a participant id
 * @property {{id: string, round: string, participant: string, line: string, text?: string, objections?: {idea: string, text: string}[],
 *   points: {[idea: string]: number}, at: string}[]} messages `round`: one of CONTRACT.omakaseRounds. `points`: those of the
 *   ideas after this message, as the core computed them
 * @property {{id: string, name: string, purpose: string, message: string, points: number, barred: boolean,
 *   withdrawn: {reason: string, message: string} | null, rejected: {reason: string, message: string} | null}[]} ideas `message`: the id of the one that named or withdrew it
 * @property {{name: string, purpose: string}} product both '' before the first approval
 * @property {{version: number, at: string, cycle: number, discussion: number, plan: {name: string, purpose: string, who: string,
 *   instead: string, better: string, features: {title: string, want: string}[], without: string[]},
 *   changes: {part: string, kind: 'new' | 'changed' | 'gone', text: string}[], approvedAt: string | null,
 *   questions?: {question: string, mark: string, state: 'passed' | 'changed' | 'untried', value: string, how: string,
 *   limits: string, judges: string[], missed: string | null, change: string | null}[],
 *   objection?: {text: string, answer: string} | null, departure?: {what: string, why: string, better: string} | null,
 *   beforeCore?: boolean, canOpen?: boolean,
 *   turnedDown: {at: string, text: string | null} | null}[]} proposals every version of what was proposed (WEB-73), the newest
 *   last. The numbers go on over ideas and cycles. The versions of one proposal share `cycle` and `discussion`. `changes`:
 *   from the version before, [] in the first one of a proposal. Only the newest has the five trial fields, with participant
 *   ids as judges. Without trials these are [], null, null, false, false. For an end by trials, ask.missing lists misses by idea.
 * @property {{id: string, at: string, cycle: number, discussion: number, by: string, text: string, answers?: string[],
 *   version?: number}[]} talk what was written about the proposals. `by`: `owner` or a participant id. `answers`: the ids of
 *   the owner's messages it answers. `version`: the one it brought
 * @property {boolean} answering a message of the owner about the proposal has no answer yet, so it cannot be approved
 * @property {{id: string, title: string, want: string, state: string, reason: string | null}[]} features `state`: one of
 *   CONTRACT.omakaseFeatureStates. `dropped`: a look took it out of the plan before it began
 * @property {{id: string, feature: string, at: string, seen: boolean, state: 'open' | 'done' | 'skipped', pictures: {path: string, width: number}[],
 *   changes: {kind: 'add' | 'change' | 'drop' | 'reorder' | 'revisit' | 'concept', feature: string | null, reason: string, decision: string}[]}[]} looks
 *   the looks at the product (ARCH-59), the newest last. `seen`: false without pictures. A picture has no address here: it is
 *   `GET /api/rooms/:id/omakase/looks/<id of the look>/pictures/<its place in pictures, from 0>`, a PNG, for an external
 *   session with the room in its scope too
 * @property {{id: string, at: string, about: string, choice: string, reason: string}[]} decisions what the orchestrator decided
 * @property {{id: string, at: string, text: string, readAt: string | null}[]} advice
 * @property {{reason: string, at: string} | null} end `reason`: one of CONTRACT.omakaseEndReasons
 * @property {{deployed: boolean, reason: string | null, address: string | null, purpose: string, landed: string[],
 *   left: {title: string, reason: string}[], missing: string[], report?: OmakaseReport} | null} ask the request to the owner (WEB-70), null before it.
 *   `reason`: that of an end without a deployment. `missing`: the findings of the last review that do not block.
 *   `report`: what the orchestrator wrote at the handover, as the core saved it. It is there only once all of it is, so it can
 *   follow in a later event of the same request, and an older record has none
 *
 *   `GET /api/omakase` answers `{ agents: [{ tool, ready, reason }], refusal, hours, atWork }` for the start sheet:
 *   `refusal`: why a start would be refused now, or null. `hours`: the periods offered. `atWork`: the number of projects that
 *   count as working, a notice alone. A start counts from its request on, and not one whose proposal waits, whose owner is
 *   asked at the end, or that was taken over or put away. Any number of them can work at once.
 *   `POST /api/omakase` with `{ hours, direction?, language?, press? }` starts one and answers `{ room, conversation }`.
 *   `hours`: one of CONTRACT.omakaseHours. `direction`: CONTRACT.omakaseTextLength characters at most. `language`: `ko` or
 *   `en`, that of the screen. Without it the server's display language counts. `press`: 1 to 64 characters that name one
 *   press of the owner. Requests with the same one share one answer, also a refusal, and make one project: for an hour after
 *   a success the first room is answered, whatever the other values say. After a failure it can start again.
 *   `POST /api/rooms/:id/omakase/<one of CONTRACT.omakaseAnswers>` answers the record as `GET` gives it. `more` takes
 *   `{ hours, text, language? }` and needs its text, of the same length at most. Without `language` the recorded one stays.
 *   `away` takes `{ yes: true }`: the project leaves the list, and its folder, its conversations and the product's data are
 *   then deleted in the background (ARCH-74). What stays is told in one notice of the lobby. `approve` takes `{ version }`, the one the device shows, and `another` `{ text? }`, while
 *   the state is `proposing`. A message of the owner in the room is part of the talk then.
 *   `POST /api/rooms/:id/omakase/trial` takes { version } from a trusted device and answers { address } when ready.
 *   Refusals after the trust check use CONTRACT.omakaseTrialRefusals. The start covers trial quota, only approval covers publishing.
 *   `POST /api/rooms/:id/omakase/language` with `{ language }` sets the language of what is written from then on and answers
 *   `{ changed }`: false when it is the recorded one already, and for work without a recorded one or that has ended.
 *   A refusal carries `reason`, a key of CONTRACT.omakaseRefusals with its status. `trusted` is checked first and answers
 *   without any state. `changed`, for
 *   an approval of an older version or before the owner's message has its answer, also carries `record`, the newest one.
 *   An external session does not start one, approve, ask for another idea, give more, put away or set the language. What it reads of the record names no
 *   tool, account, model or effort, and its act marks the room (WEB-33).
 *
 * @typedef {object} Rooms Each conversation of a room has a session of its own. A method that takes `conversation` means the
 *   one used last without it. An id of no conversation of the room is refused with 404 where a client sends it.
 * @property {() => Promise<{id: string, name: string, state: RoomState, status: string, kit: KitState | null, yammy: YammyNow | null, omakase?: OmakaseRoom | null, lastChat: string | null, result: number | null}[]>} list
 *   `lastChat`: ISO time of the newest message of the room (WEB-10), null without one or when its conversations cannot be
 *   read. `result`: event id of the newest ended turn or run of the room's conversations, null without one. The `rooms`
 *   event carries neither: a client reads the list again after one. It carries `yammy`.
 * @property {(id: string) => RoomState} state the most urgent one of its conversations, as in `list`
 * @property {(id: string) => Promise<KitState | null>} kit reads the project's GUSTA again
 * @property {<T>(id: string, change: (kit: KitState | null, tool?: string) => Promise<T>, tool?: string) => Promise<T>} changeKit
 *   runs `change` while the room stays held, whatever the project's folder says meanwhile. It throws an Error with
 *   `refused`, `not-held` or `working`, without it. With `tool` a room that is not held runs it too, and `change` gets the tool.
 * @property {(id: string, text: string, conversation?: string) => Promise<{ok: boolean, state: RoomState, status: string}>} send
 *   a hand-over. Refuses while that conversation works or needs an answer, and answers its state. A held room throws.
 * @property {(id: string, frame: object, options?: {external?: boolean}) => Promise<{state: RoomState, status: string}>} receive
 *   takes a client frame with its `conversation` and answers the state of that conversation. `external`: a command of an
 *   external session, which marks the conversation and the room (WEB-33)
 * @property {(id: string, conversation: string, waiting: string) => Promise<WaitingMessage>} waiting opens no engine
 * @property {(id: string) => Promise<{id: string, title: string, state: RoomState}[]>} externalHolders the conversations
 *   an external session commanded that keep the mark of the room from ending now, in the order they were commanded. Empty
 *   while the room is not marked (WEB-33).
 * @property {(id: string, options?: {external?: boolean}) => Promise<ConversationRecord>} newConversation
 * @property {(id: string, name: string, on: boolean, conversation?: string) => Promise<void>} flag something waits for the
 *   owner outside the engine
 * @property {(id: string, text: string, conversation?: string) => Promise<void>} tell a notice from the server itself. The history
 *   keeps it, and the session of the conversation gets it with its next message. No model is called for it.
 * @property {(id: string, conversation: string, preview: string, topic: {kind: 'sketch' | 'showcase', slug: string, title: string}) => void} shows
 *   a preview opened by the conversation, under its topic and its own name `preview` (WEB-6). One `tell` with a link to
 *   each topic follows the answer of the turn that works there, however it ends, and at once when none works. A topic is
 *   named once for a turn. Not kept over a restart, and nothing is told in a conversation of a Yammy run (WEB-64).
 * @property {(id: string, preview: {kind: 'sketch' | 'showcase', name: string}) => void} unshows that preview closed: a
 *   topic whose previews opened in the turn all did gets no link
 * @property {(id: string, account: string, conversation?: string) => void} routed the engine runs on another account now
 * @property {(id: string) => Promise<{conversation: string, bytes: number | null, age: number | null, commits: number, dirty: number | null}[]>} workspaces
 *   `GET /api/rooms/:id/workspaces`: the work folders that hold work not landed (WEB-41). `bytes` on disk, `age` in
 *   milliseconds, `commits` not landed, `dirty` changed and untracked files; null: not known. It measures at each call.
 * @property {(id: string, conversation: string) => Promise<{removed: true}>} removeWorkspace
 *   `DELETE /api/rooms/:id/workspaces/:conversation`: removes that work folder with the work it holds and its branch here and
 *   on the remote, after the owner's yes in the client. 409 while the conversation works or waits for an answer, 404
 *   without a work folder, 424 when Git refused; the `error` is for the owner. An external session reaches neither (WEB-32).
 * @property {Promise<void>} cutShown the turns the last stop cut have their ends. The lobby has it too. The server waits for
 *   it before it creates the next service.
 * @property {() => {project: {id: string, name: string}, conversation: string}[]} answering the conversations that answer a
 *   message or are about to. A run is not one. The lobby's gives ids alone.
 *   Also those where an answer to an open proposal waits for the agent tools, unless called with false.
 * @property {(tries?: Map<string, Promise<void>>) => Promise<void>} deliverKept starts the turns of the messages that waited
 *   when the server stopped. The lobby has it too. `tries`: project id → the end of the first try to update its older GUSTA,
 *   from the kit service at the start of prod. The server calls it once no move is at work. Until then `paused()` of the
 *   owner service is true, and no turn starts in the lobby or a room.
 * @property {() => Promise<void>} resume reads every project's GUSTA and opens every conversation with a stored run.
 *   The server calls it once, after every service is created.
 * @property {(id: string) => Promise<void>} close
 *
 * @typedef {object} ConversationRecord
 * @property {string} id
 * @property {string} title the start of the first message, '' for an empty conversation
 * @property {RoomState} state
 * @property {string} status
 * @property {boolean} open whether it is a tab
 * @property {string} at ISO time of the last message, or of the opening while there is none
 * @property {number | null} result the journal id of its last ended turn or run, for the read marks of a device
 * @property {'yammy' | null} mark the conversation of a Yammy run until the owner's first message there (WEB-64). Closing and
 *   reading it leave the mark.
 * @property {true} [removed] its project was removed
 *
 * @typedef {object} ConversationTurn a saved turn. It has `provider` and `answer`, or `ended`.
 * @property {string} id
 * @property {string} [at]
 * @property {string} request
 * @property {string} [provider]
 * @property {string} [answer]
 * @property {'failed' | 'stopped' | 'cut'} [ended]
 * @property {{tool?: string, model?: string, effort?: string}} [answerDetails] known facts for the completed answers only.
 *   Also top-level on `answered` and `answer` frames for clients accepting `model`.
 * @property {number} [completedAnswers] on an ended turn and its model-aware `answer` frame, how many retained texts
 *   in order are finished, including a last finished text when nothing followed it.
 * @property {string} [written] of an ended turn: the answer text written until then. Its `answer` frame has it too.
 * @property {{messages: string[], authors?: ('owner' | 'planner' | 'server')[], text?: string, at?: string, told?: string[]}[]} [parts] of a turn whose session read more than one message
 *   or answered more than once: the messages it read together, then what it wrote after reading them, if anything, and
 *   `at`, when (ARCH-13). An answer that followed the end of background work has no message. While the turn works, the frame
 *   `answered` { text, at } tells each answer that ends before the turn does, and later `progress` frames have only the text after it. Text after the finished answers of an ended turn
 *   is unfinished. `request`, `answer` and `written` stay joined. The `answer` frame of the turn has `parts` too. While the
 *   turn works, the `passed` frame with `read` has as `written` what was written since the read before it, and later
 *   `progress` frames have only the text after it. A saved turn of one message has them too when the server told a line while it
 *   worked: `told` has the lines told after the messages of the part, shown between them and `text` (WEB-48).
 *   So has one whose message the planning agent of a Yammy run wrote (ARCH-51), or the server itself, which asks for the
 *   request to the owner (ARCH-50): `authors` has the author of each message of the part. Without it all are the owner's.
 *   The `start`, `passed` and `waiting` frames that carry the text of a message have its `author`, absent for the owner. The
 *   server alone sets it.
 * @property {string} [message] the id that the server gave the message of another author that began the turn. The `start`
 *   frame has it too.
 * @property {string[]} [told] the lines the server told between the turn before and this one, shown before it (WEB-48)
 *
 * @typedef {{conversations: ConversationRecord[], next: string | null, last: string | null, at: number}} ConversationList
 *   `GET …/conversations?limit=&before=` newest first, `next` is the `before` of the following page. With `open=1`
 *   the tabs in their order. With `closed=1` every closed conversation that is not idle or has a result, on one page:
 *   the ones that can need the owner (WEB-40). `last` is the conversation used last. `at` is the journal id of this answer: a client that
 *   enters reads the tabs before all it keeps and follows the events from there, so it is sent no older one (WEB-47).
 *
 * @typedef {object} ConversationPage `GET …/conversations/:conversation?before=`
 * @property {ConversationRecord} conversation
 * @property {ConversationTurn[]} turns the newest page first, oldest first within it
 * @property {string[]} [told] on the newest page: the lines the server told after the last turn that `frames` does not hold
 * @property {string | null} next the `before` of the page before this one
 * @property {number} at the journal id of this answer: take only later events after it
 * @property {ServerEvent[]} standing on the newest page: the frames from before `frames` that still hold (`ready`, `plan`,
 *   `questions`, `run`, `waiting`) and the `answer` of the last saved turn, for its buttons and its proposal
 * @property {ServerEvent[]} frames on the newest page: the frames since the last turn in `turns`, without `history` frames
 *
 * @typedef {{text: string, photos: {mediaType: string, data: string}[]}} WaitingMessage
 *   `GET …/conversations/:conversation/waiting/:waiting`: a message that waits in the open engine, as its writer sent it, by the
 *   `id` of its `waiting` frame. `data` is base64. 404 when it does not wait there. No journal holds the photos, and
 *   a file only from a move or a stop of the server until the message is delivered or withdrawn (src/web-waiting.mjs).
 *
 * `POST …/conversations/:conversation` takes `{open: boolean}` and answers the ConversationRecord.
 * `POST …/conversation` begins a new conversation, or goes to the open empty one, and answers its ConversationRecord.
 * The frame routes take `conversation` beside the fields of the frame. The model routes take it in the query (GET)
 * or the body (POST). Without it the conversation used last is meant.
 *
 * @typedef {{tool: string, available: boolean, reason: string | null, kit?: boolean}} ToolState whether a tool can run in a place.
 *   `reason` is one of CONTRACT.toolReasons when it cannot, else null. `kit`, in a room: whether the project has GUSTA
 *   for the tool (WEB-46). A tool without it can be chosen, and its message is refused with `tool-kit`.
 *
 * @typedef {object} ModelState the answer of the model routes
 * @property {{tool: string | null}} choice the tool the owner chose, null for automatic
 * @property {string | null} tool the tool of the conversation's next turn, null when none can run
 * @property {string | null} model the model chosen for that tool, null for automatic
 * @property {string[]} models the models that tool lists
 * @property {ToolState[]} tools
 * @property {Record<string, string>} [names] what a screen shows for `models` and for `model`, with the version where
 *   the tool reported one. `model` and a ModelRequest keep the tool's own name.
 * @property {{model: string, name: string}} [ran] the model of the last turn of `tool` since the server started, as its
 *   `answer` frame named it, and what a screen shows for it
 *
 * @typedef {{at: number, minutes: number, least?: true}} PromptCache how long the next message still reads the prompt cache
 *   (WEB-65). An `answer` frame has it as `cache`, only beside its `model` and only when it is known. `at`: the time of the
 *   tool's last response in ms. `least`: the lifetime is at least `minutes`, else it is `minutes`. No external session gets it.
 *
 * @typedef {object} Account one row of `GET /api/accounts` and of `POST /api/accounts/refresh` (WEB-10). The first
 *   asks each account by its tool's command that calls no model. The second reads every account once (ARCH-16), and a
 *   request while that read runs gets the same answer.
 * @property {string} tool
 * @property {string} label
 * @property {boolean | null} loggedIn the lobby's sign-in. null: the tool does not say.
 * @property {string | null} identifier what the tool reports for the lobby's sign-in
 * @property {{lobby: AccountSide, rooms: AccountSide} | null} sides the two sign-ins of an account whose tool cannot
 *   share its sign-in on a server with the two users (ARCH-18), else null: one sign-in serves the lobby and the rooms.
 * @property {number | null} usage the used share of the account's figure in percent, null without a figure
 * @property {string} [usageAt] when the figure was reported, with `usage`
 * @property {string} [usageResetAt] when the figure's window resets. Absent for a figure without a reset time.
 * @property {string} [usageReason] `no-report-yet` or `tool-reports-none`, with `usage: null`
 * @property {true} [usageReadFailed] in the answer of a refresh: this account's read failed and the figure is the earlier one
 * @typedef {{signedIn: boolean | null, identifier: string | null}} AccountSide `identifier` is read for the answer and never stored.
 *
 * `POST /api/accounts/:tool/:label/sign-in` takes an optional `{side}`, one of SIGN_IN_SIDES. `rooms` starts the project
 * user's sign-in of an account with `sides` and is refused with 400 for every other account. Without it: `lobby`.
 * The `signedIn` and `signIn` data of an `accounts` event carry `side` for an account with `sides`.
 *
 * @typedef {object} SetupTool one of the `tools` in the result of a `setup` frame, what the `agents` sheet reads
 * @property {string} tool
 * @property {boolean} available
 * @property {object | null} usage
 * @property {string} [usageReason]
 * @property {string[]} models the models that can be chosen
 * @property {string | null} model the saved choice or the default: null for the tool's own setting, `difficulty` for by difficulty, else a model.
 *   A model outside `models` is no longer listed: sessions ignore it and run as by difficulty.
 * @property {Record<string, string>} [names] what a screen shows for each of `models` and for the model in `model`
 * @property {{model: string, name: string} | null} [own] the model of the tool's own setting, null when it cannot be read
 *
 * @typedef {object} ModelRequest the body of a choice. Without `choice` it changes only the model, without `model` only the tool.
 * @property {{tool: string | null}} [choice]
 * @property {string} [tool] the tool that `model` is for: the one the conversation has after `choice`
 * @property {string | null} [model]
 *
 * A refused choice answers 409 with the present ModelState, and with `reason` for a tool that cannot run.
 * A `model` event carries `choice`, `tool` and `model` of the ModelState.
 *
 * `GET /api/theme` answers {theme}, one of `THEMES.names` (WEB-15). `POST /api/theme` takes {theme}, answers the
 * same and refuses another name with 400. A change is a `theme` event with {theme} on the `system` stream.
 * `GET /api/session` carries `theme` as well for a device that is not paired. The external listener's never does.
 * The external listener's carries `reconnect` instead: whether the device may ask for a new session without a code (WEB-52).
 * `GET /api/external` gives a waiting request its `kind`, `code` in `request` and `reconnect` in the `reconnects` list, and
 * lists the devices that may reconnect as `rights`: {id, device, projects, lobby, minutes, until}.
 *
 * @typedef {object} Conversations A place is `lobby` or `room:<projectId>`. An id that is not one of the place is refused with 404.
 * @property {(place: string, page?: {limit?: number, before?: string, open?: boolean, closed?: boolean}) => Promise<ConversationList>} list
 * @property {(place: string, id: string, page?: {before?: string}) => Promise<ConversationPage>} read
 * @property {(place: string, id: string, open: boolean) => Promise<ConversationRecord>} setOpen
 * @property {(place: string, options?: {passOver?: (id: string) => boolean}) => Promise<ConversationRecord>} create answers
 *   the open empty conversation when there is one. An open empty one that `passOver` names is closed instead. A marked one is
 *   never answered and stays open.
 * @property {(place: string, options?: {replaceEmpty?: string, accept?: (id: string) => Promise<boolean>}) => Promise<(ConversationRecord & {replaced?: string}) | null>} startRun
 *   Gives a fresh id to `accept` before opening a marked Yammy tab. False leaves all tabs alone and returns null.
 *   Opens last unless it replaces the named empty tab. It is never the one used last and does not take the project folder.
 * @property {(place: string, id: string) => void} unmark the owner wrote there: the mark ends for good
 * @property {(place: string, id: string) => boolean} replaceable whether `create` closes the tab of this one when
 *   `passOver` names it: it is empty and nothing waits in it. It answers for what `list` has loaded.
 * @property {(place: string, id: string) => boolean} marked whether the mark of a run is still on it
 * @property {(place: string, id?: string) => Promise<string | null>} resolve checks an id from outside. Without one: `last`.
 * @property {(place: string, id: string, options?: {fromServer?: boolean}) => void} used a message goes into it: it becomes a tab
 *   and the one used last. With `fromServer` it is the server's own message, which only keeps it from counting as empty.
 * @property {(place: string, id: string, now: {state: RoomState, status?: string}) => void} setState
 *   not stored. A new status alone announces nothing.
 * @property {() => {place: string, id: string}[]} asking the conversations whose last answer has option buttons and that no
 *   turn followed, as the journal tells it
 * @property {(place: string) => string | null} last the conversation used last
 * @property {(place: string) => Promise<string | null>} lastChat ISO time of the newest message of the place, closed
 *   conversations included. null without one: an empty or a cleared conversation has none.
 * @property {(place: string) => number | null} lastResult event id of the newest ended turn or run of the place, closed
 *   conversations included. null without one.
 * @property {(place: string) => string | null} folder the conversation that works in the project folder
 * @property {(place: string) => void} forget the project is removed: its tabs end and its history stays
 * @property {(place: string) => void} erase the history of the removed project is deleted: nothing of the place is kept
 * @property {() => Promise<void>} dispose
 *
 * @typedef {object} RoomProgress the answer of `GET /api/rooms/:id/progress`: what Progress shows of the room's project
 *   (WEB-54). A time is an ISO time or null. It carries no landing state and no inbox entry. `remaining`, `free`, `ready`
 *   and `lanes` are what `vibe status --section progress` gives (ARCH-43), read without the remote. A count is null where
 *   the core gives none. An external session gets none of these four that an older production server, asked by a
 *   development one, leaves out.
 * @property {string} at when it was read
 * @property {number | null} remaining the tasks left
 * @property {number | null} free those of them that no session holds (ARCH-53)
 * @property {number | null} ready the free ones that can start now
 * @property {ProgressLane[]} lanes those with a free task. The row without a lane comes last.
 * @property {{kind: 'yammy', id: string, title: string}[]} proposals the Yammy candidates without a choice. A sketch, a
 *   comparison without one or a branch's working screen is in RoomExhibits.
 * @property {{count: number, sessions: ProgressSession[]}} running
 *
 * @typedef {object} RoomWork the answer of `GET /api/rooms/:id/work`: the running work of the room by conversation
 *   (WEB-71), newest first. A count, a phase or a time that is not known is null.
 * @property {string} at when it was read
 * @property {{conversation: string | null, title: string | null, finished: number | null, total: number | null,
 *   phase: 'implementation' | 'review' | 'integration' | 'verification' | 'waiting' | 'search' | null,
 *   startedAt: string | null}[]} work one row for each conversation, and one for each run whose conversation is not
 *   known: `conversation` is null there, and `title` is that of its task or null
 *
 * @typedef {object} ProgressLane
 * @property {string | null} lane its name as written. null: the tasks without a lane.
 * @property {number} free
 * @property {number} ready
 * @property {{id: string, title: string, state: ProgressState, tag?: string}[]} tasks the free ones. A title is cut at
 *   120 characters. `tag`, in the state `files` alone, names the session whose files the task waits for.
 * @typedef {'ready' | 'files' | 'waiting' | 'blocked'} ProgressState `waiting`: for another task.
 *
 * @typedef {object} ProgressSession
 * @property {string} kind one of CONTRACT.progressKinds. `session`: one that a person talks to, or one of
 *   the coordination record while no loop or worker of it is seen running, as on another machine.
 * @property {string | null} tag the name of the session or of its work group
 * @property {string | null} task
 * @property {string | null} question what a scout was asked
 * @property {string | null} tool
 * @property {string | null} model
 * @property {string | null} account its label
 * @property {string | null} startedAt
 * @property {string | null} seenAt its last sign of life
 * @property {number | null} reserved how many tasks it reserved. null without a reservation.
 * @property {number | null} finished how many of those are finished. null without a reservation.
 *
 * A refused read answers 424 with `reason`, one of CONTRACT.progressRefusals.
 *
 * @typedef {{sketch: ExhibitView & {unsaved: UnsavedSketch[]}, showcase: ExhibitView}} RoomExhibits the answer of `GET /api/rooms/:id/exhibits` (WEB-53).
 *   A refused read answers 424 with `reason`, one of CONTRACT.progressRefusals, and no list. An external session reads it
 *   for a room in its scope (WEB-32).
 * @typedef {{waiting: ExhibitTopic[], past: PastExhibit[]}} ExhibitView both newest first. `waiting`: those without a choice.
 * @typedef {object} ExhibitTopic
 * @property {string} slug
 * @property {string} title
 * @property {string | null} day YYYY-MM-DD: when it was made, or else when its preview opened
 * @property {string} [conversation] the conversation that made it. Absent where none is recorded.
 * @property {ExhibitOption[]} options
 * @property {string} [pick] the `name` of the option that the planning agent of a Yammy run picked. It is provisional: the
 *   topic still waits (ARCH-51). Absent without one.
 * @property {string} [unserved] of a sketch whose saved wireframes the server could not open a preview for: why, on one
 *   line (WEB-6). A later read tries again. A sketch without it and without an address on any option is still opening.
 * @property {true} [single] a showcase of one option, a branch's working screen (WEB-53): `title` is the branch, and it
 *   leaves `waiting` when its preview closes without standing in `past`
 * @typedef {object} UnsavedSketch an open sketch preview without a saved record. It is no topic and is not counted. Newest first.
 * @property {string} slug
 * @property {string} address its preview address
 * @property {string | null} day YYYY-MM-DD: when its preview opened
 * @property {string} [conversation] the conversation that serves it. Absent where none is recorded.
 * @typedef {object} ExhibitOption Everything but `name` and `address` is what the session that made it wrote, and absent
 *   where it wrote nothing.
 * @property {string} name a wireframe's file name without `.html`, or a variant's letter
 * @property {string} [address] its preview address, while it is served
 * @property {string} [title]
 * @property {string} [approach] one line
 * @property {string[]} [strengths]
 * @property {string[]} [weaknesses]
 * @property {boolean} [recommended]
 * @typedef {object} PastExhibit one with a recorded choice or dropped. It has no address.
 * @property {string} slug
 * @property {string} title
 * @property {string | null} day YYYY-MM-DD: when the choice was recorded
 * @property {string | null} chosen the name of the chosen option. null when it was dropped.
 * @property {boolean} dropped
 * @property {boolean} [showcase] of a sketch with a chosen wireframe: whether a showcase of that slug exists
 *
 * @typedef {object} RoomReleases the answer of `GET /api/rooms/:id/releases` (WEB-55): the release line and one page of
 *   the record. It names no branch and no commit. A refused read answers 424 with `reason`, one of
 *   CONTRACT.progressRefusals. An external session reads it for a room in its scope (WEB-32).
 * @property {boolean} record false: the project has no release record, and every other field is empty
 * @property {ReleaseName | null} newest the newest release of the release branch. null before the first release.
 * @property {ReleaseName | null} published the release the hosted product is at, when that is not the newest. null when
 *   the room hosts nothing, or what it hosts is the newest.
 * @property {string | null} publishedAt when the hosted version that `published` was read for was published: `commit.publishedAt`
 *   of the same version in the Live answer. null when the room hosts nothing. An external session does not get it.
 * @property {ReleaseEntry[]} waiting what the land branch holds for the next release
 * @property {Array<ReleaseName & {entries: ReleaseEntry[]}>} releases newest first: the first page, or with
 *   `?before=<name>` the releases after that one
 * @property {string | null} next the `before` of the next page. null on the last page.
 * @typedef {{name: string, date: string}} ReleaseName `date`: YYMMDD
 * @typedef {{task: string | null, text: string}} ReleaseEntry `task`: T###, or null for code that landed without a task
 *
 * @typedef {object} SettingList the answer of `GET` and `POST` on `/api/rooms/:id/settings` and `/api/settings` (WEB-44)
 * @property {SettingRow[]} settings every key of the registry
 * @property {string[]} errors what is wrong in the files. Such a key shows the value it falls back to.
 * @typedef {object} SettingRow
 * @property {string} key
 * @property {string} group one of CONTRACT.settingGroups
 * @property {string} kind one of CONTRACT.settingKinds
 * @property {string[] | null} values of a choice
 * @property {string | boolean} value the effective one. A boolean stands for the choice of the same name.
 * @property {boolean} own the place that was asked, the project or the settings for every project, has a value of its own
 * @property {string | boolean} inherited what holds without an own value: for a project the value for every project, else the default
 * @property {string | null} confirm what a change allows or publishes, when it needs the owner's yes
 * @property {boolean} lobbyOnly in a project: a setting of the server, which only the lobby changes
 * @property {string} note the registry's own line, in English
 *
 * The `POST` takes `{key, value, confirmed?: true}`; `value` null removes the own value. A refusal carries `reason`, one of
 * CONTRACT.settingRefusals: `value` (400), `confirm`, `sheet` (it changes in a place of its own) and `lobby-only` (409), `failed` (424). Its `error` is for the owner.
 *
 * @typedef {object} LearnedList the answer of `GET` and `POST` on `/api/rooms/:id/defaults` (WEB-56). No lobby route.
 * @property {{id: string, line: string, scope: string, at: string}[]} defaults the project's first, then those of every
 *   project. `scope` is one of CONTRACT.learnedScopes and `at` the day of the confirmation, YYYY-MM-DD.
 * @property {{id: string, line: string, counted: number, days: string[], asked: string | null}[]} candidates without the
 *   refused ones. `days`: of the counted conversations. `asked`: the conversation whose card waits for the answer.
 * @property {number} conversations how many a candidate counts before it is asked about
 * @property {string} [told] of a `POST` that answered a card: the closed line the asking conversation keeps
 * @property {{kept: {line: string, at: string} | null, waiting: {line: string, asked: string} | null}} style the writing
 *   style of GUSTA's messages (WEB-76). `line`: the names of the two styles in the server's language. `kept` is the one of
 *   every project, `waiting` the pick whose card waits in the conversation `asked`.
 *
 * `keepStyle`, `refuseStyle` (both of the waiting pick) and `removeStyle` (of the kept one) take no id.
 * The `POST` takes `{action, id, scope?}`: `action` one of CONTRACT.learnedActions, `scope` (of `confirm`, default
 * `project`) one of CONTRACT.learnedScopes. A refusal carries `reason`, one of CONTRACT.learnedRefusals: `value` (400),
 * `gone` (404), `full` (409, with `scope`, nothing written) and `failed` (424). Its `error` is for the owner.
 * The `answer` frame of a room's turn that counted a candidate's third conversation carries `learned` {id, line, days}.
 *
 * @typedef {object} InboxPage the answer of `GET /api/rooms/:id/inbox?level=&before=` (WEB-45). `level` is `1` to `4` or
 *   `none`. Without it the entries of every level come. It is what `vibe inbox list --level` gives.
 * @property {{1: number, 2: number, 3: number, 4: number, none: number, requests: number, waiting: number}} counts of the
 *   whole inbox, whatever `level` asks. `none`: saved without a level. `requests`: the answers that wait for a planning.
 *   `waiting`: the entries of that kind, counted in their level too.
 * @property {InboxEntry[]} entries newest first, at most INBOX_VIEW.pageSize
 * @property {string | null} next the `before` cursor of the following page with the same `level`, or null on the last page.
 *   An entry can come twice when the inbox changed between two pages, so a client keeps one row for each id.
 *
 * @typedef {object} InboxEntry
 * @property {string} id
 * @property {number | null} level null with `subject`, `why`, `result` and `detail` for a line saved without a level
 * @property {string | null} subject its key in ARCH-48, which the client labels
 * @property {string | null} why
 * @property {string | null} result
 * @property {string | null} detail
 * @property {string} kind one of CONTRACT.inboxKinds
 * @property {string[]} refs
 * @property {string} date YYMMDD
 * @property {string} text the whole text as saved
 * @property {{approve: InboxOutcome, reject: InboxOutcome}} answers what each answer does to this entry (ARCH-49)
 *
 * @typedef {object} InboxOutcome
 * @property {'leave' | 'request' | 'refused'} outcome
 * @property {'until-command'} [reason] of `refused`
 * @property {'built' | 'not-built' | 'unknown'} [built] of a rejected decision
 *
 * `POST /api/rooms/:id/inbox/:entry` takes `{answer}`, `approve` or `reject`, and answers `{answerId, already}`. `already`: it
 * was settled before or changed since it was read, and `answerId` is null.
 * `POST /api/rooms/:id/inbox/undo` takes `{answerId}` and answers `{answerId, restored}`, the count of lines that came back.
 *
 * @typedef {object} InboxLevelAnswer the answer of `POST /api/rooms/:id/inbox/level/:level`, which approves. The body is
 *   `{dryRun: true}`, which changes nothing, or `{ids}`, which approves those entries alone.
 * @property {number} stay those that take no answer
 * @property {number} leave those that leave the inbox without a request: what was decided is kept
 * @property {number} requests
 * @property {number | null} skipped the ids that were settled or changed since they were read. null of a dry run.
 * @property {string | null} answerId null when nothing changed
 * @property {string[]} [ids] of a dry run: the entries it counted
 *
 * A refusal carries `reason`, one of CONTRACT.inboxRefusals: `failed` (424), and with 409 `until-command` (its command settles
 * the entry), `remote` (the latest record could not be read, so nothing changed), `level` (level 1 and `none` have no answer as a whole), and of an
 * undo `gone` (no such answer), `taken` (a planning took a request of it) and `undone`.
 *
 * @typedef {object} LiveState what a project hosts (WEB-48): `GET /api/rooms/:id/live`. It holds no saved value: each `subject` and `reason` has the
 *   secret ones masked.
 * @property {boolean} hosting false on a server without the project user and on dev, with `reason`
 * @property {string} [reason]
 * @property {string} state one of CONTRACT.liveStates. `failed`: the last publishing failed, or the published version is not up.
 * @property {boolean} running whether the published version is up, whatever `state` says
 * @property {string[]} addresses the URLs that open the product, the first one first. Empty until one is connected.
 * @property {boolean} commands whether the build and the serve command are kept
 * @property {{id: string, subject: string, at: string, publishedAt: string, version: string} | null} commit the published one
 * @property {number | null} ahead commits of the release branch that the published one lacks. With a remote its branch counts,
 *   asked seconds ago at most. null when nothing is published, the remote did not answer or Git cannot tell.
 * @property {{id: string, commit: string, subject: string, committedAt: string, publishedAt: string, published: boolean}[]} versions
 *   the kept ones, oldest first
 * @property {{version: string, commit: string, ok: boolean, reason: string | null, at: string} | null} lastBuild of the last publishing
 * @property {boolean} valuesNewer the saved values differ from the copy the published version runs with. Their kinds do not count.
 * @property {number} neededEmpty the values the project names as needed that have no saved value. It refuses no publishing.
 * @property {boolean} keepsEnding the published version was left stopped after too many starts
 * @property {{step: string, commit: string | null} | null} publishing while a version is published or returned to. `step` is
 *   one of CONTRACT.liveSteps.
 * @property {'stop' | 'start' | null} changing the stop or start that runs. Until it has ended, `state` does not tell its outcome,
 *   and after a stop that failed the product does not count as stopped.
 *
 * `POST …/live/publish`, `…/live/versions/:version` (return to a kept version), `…/live/stop` and `…/live/start` take no body
 * and answer the LiveState. Publishing answers once the build begins, and its end comes as an event. The others answer at
 * their end. A refusal is 409 when nothing was changed and 424 when the change failed.
 * `GET …/live/values` answers `{names, values}`: `values` is the LiveValue list, the ones the project named first in its
 * order, then the saved ones it does not name. `POST …/live/values` takes one of three bodies and answers `{names}` as
 * they are then. `{name, value, open?}` saves a value, and without `open` its kind stays. `{name, open: false}` turns it
 * secret, also one that is not saved. `{name, undo}` takes back the change a session made at `undo`, its `change.at`.
 * A save of an open value and a turn to secret leave no `change`. 400 refuses `{name, open: true}` without a value and,
 * of an open value, a name or a value that holds a credential. 409 refuses an undo when the value has changed since.
 * `DELETE …/live/values/:name` takes nothing and answers `{names}` too. `GET …/live/builds/:version` answers
 * `{version, commit, ok, reason, at, output}`, and `GET …/live/output` `{version, lines}` of the published version,
 * `version` null without one. Both are masked.
 * `GET …/live/hosts` answers the HostsState. `POST …/live/hosts` takes `{host}` and answers it once the connection begins, and
 * `DELETE …/live/hosts/:host` answers it when the name is gone. A refusal is 409 with the reason.
 * `GET /project/live` answers a project session with the LiveState of its token's project, `hosts`, the owner's host
 * names, `valueNames`, the names of its saved values, and `values`, the LiveValue list.
 * `PUT /project/live/values` takes `{values: [{name, needed, open?, about, form?, without?}]}`, the whole list of values the
 * product needs, and answers `{values, neededEmpty}`. A newer list replaces the earlier one and no list changes a saved value.
 * 400 with the reason refuses a list and keeps the earlier one: more than LIVE.namedValues
 * names, a text longer than LIVE.namedTextChars, a name that is no environment variable name, a name twice, no `about`,
 * or `open` on a name with a word of a credential. A changed list sends the `live` event with the change `values`.
 * `POST /project/live/values` takes `{name, value}`, a session's change of an open value, and answers what the PUT
 * answers. 400 refuses a secret name, a name without a saved value that the list does not mark open, and a name or a
 * value that holds a credential. A change sends the `live` event `values`; the value that is saved already changes nothing.
 * No project route takes or answers a secret value.
 *
 * `POST /project/runs` tells the end of a `vibe loop` run that a conversation started (ARCH-47). It takes `{run, conversation,
 * summary}`: the id of the run and the fields `finished`, `inbox`, `leftParked`, `checks` and `next` of finishedSummary
 * (src/loop-control.mjs). It answers nothing and posts one `done` notice for a run, whose data holds the id as `run`. 400 refuses
 * a body without these, and 404 a conversation that the token's project does not have.
 *
 * The data of a `notice` that a Yammy run or the work of an omakase project posts (WEB-68) has `omakase: true` when its room
 * was that of an omakase project then. Such a notice is no result of the room.
 *
 * @typedef {object} LiveValue one environment value of a product, with its value only when it is open
 * @property {string} name
 * @property {boolean} saved whether a value is entered. An empty text counts.
 * @property {boolean} asked whether the project names it now. A saved one that left the list stays, with false.
 * @property {boolean} open whether a session may read and set it. A secret one, false, has no `value` and no `change`.
 * @property {string} [value] of an open saved one
 * @property {{at: string, previous: string | null}} [change] of an open saved one that a session changed last: when,
 *   in ISO 8601, and the value before, null when there was none
 * @property {boolean} [needed] of an asked one: false when the product runs without it
 * @property {string} [about] of an asked one: what it is, the project's own text, shown as plain text and masked
 * @property {string} [form] of an asked one: the form of a value, or empty
 * @property {string} [without] of an asked one: what happens without it, or empty
 *
 * A `live` event on the project's `room:` stream tells a change, and a client reads the state again. Its data is
 * `{change, step?, commit?, version?, reason?}`, `change` one of CONTRACT.liveChanges. `publishing` comes at each step. It ends
 * with `published`, `failed` or `refused`, which changed nothing. `reason` is masked. `hosts` tells that the change of the
 * name `host` ended, with the `reason` when it failed: a client reads the HostsState again.
 *
 * @typedef {object} HostsState the owner's host names of one product
 * @property {string | null} zone the names must lie inside it. null: no preview domain is connected, so none can be added.
 * @property {{host: string, state: string, reason?: string}[]} names `state` is one of CONTRACT.liveHostStates. `reason` says
 *   why one is `unconnected`. Adding such a name again tries it again. A new name is `connecting` until it is kept.
 * @property {{host: string, reason: string} | null} failed the last change since the server started that did not end well: a
 *   name that was not connected, or what is left of a removed one. The next change of a name clears it.
 *
 * @typedef {object} Letter a request of one project to another (WEB-74), as `GET /api/rooms/:id/letters` gives it to a trusted device
 * @property {string} id
 * @property {{project: string | null, name: string, conversation: string | null}} from `project` is null once it is removed
 * @property {{project: string | null, name: string, conversation: string | null, work: string | null}} to `conversation`: where
 *   its card stands. `work`: the one that works on it.
 * @property {string} what
 * @property {string} why
 * @property {string} done how the sender will know that it works
 * @property {string | null} parent the letter that the sending conversation works on
 * @property {string} state one of CONTRACT.letterStates
 * @property {string} at ISO time of sending
 * @property {string | null} commit of a done one, the full hash
 * @property {string | null} text the answer, the reason of a failure or the owner's words of a refusal
 *
 * `GET /api/rooms/:id/letters` answers `{letters, stopped}`: the letters of both directions, oldest first, and the projects
 * `{id, name}` whose letters the room takes no more. `POST …/letters/:letter` takes `{answer, words?, stop?}`, `answer` one of
 * CONTRACT.letterAnswers, and answers the same: `allow` and `refuse` in the receiving room, `withdraw` and `end` in the
 * sending one. `DELETE …/letters/stopped/:project` takes a stop back. A `letter` event `{project, id}` on the `room:` stream of each
 * side tells a change, and a client reads the letters again. `id` is null when only the stopped projects changed.
 * `GET /project/letters` answers `{projects: [{id, name, root}]}`, the others of the server, and with `?id=` one letter of the
 * token's project. `POST` takes `{action}` with `send` `{to, what, why, done, conversation?}`, `done` `{id, commit, text}`, `fail`
 * `{id, text}` or `withdraw` `{id}`, and answers the letter. A project reads no conversation of the other side.
 * Refusals: 400 for the form, 404 for what is not known, 409 for a guard.
 *
 * @typedef {object} Previews
 * @property {(preview: {project: string, kind: 'branch' | 'variant' | 'sketch', name: string, port: number, conversation?: string, keepPrevious?: boolean}) => Promise<{id: string, url: string}>} open
 *   `conversation`: the one whose session opens it. Its closing is told there, and in none when it is not the project's
 *   (WEB-6). The registry keeps it with the entry. No view carries it. A new branch closes the earlier landed branch
 *   previews of the same conversation, unless `keepPrevious` is true. That is never kept.
 * @property {(id: string) => Promise<void>} close
 * @property {(project?: string) => Promise<PreviewRow[]>} list closes what has to close first
 * @property {(asked: {project: string}) => Promise<{closed: string[]}>} closeLanded closes the project's branch previews whose
 *   work has landed, whichever conversation opened them, and never the land branch's own. `closed` holds their ids.
 *
 * @typedef {object} PreviewRow an open preview as the list shows it, with what closes it next (WEB-6)
 * @property {string} id
 * @property {'branch' | 'variant' | 'sketch'} kind
 * @property {string} name
 * @property {string} url
 * @property {'landed' | 'ahead' | 'unknown' | 'land-branch' | 'not-applicable'} landing
 * @property {'idle' | 'landing' | 'unknown' | 'settlement'} closesOn
 * @property {string} [idleUntil] ISO time: when it closes if nobody opens it. Only with closesOn `idle`.
 * @property {boolean} replaceable the next branch showcase of its conversation closes it
 *
 * @typedef {object} WebContext passed to every service module
 * @property {NodeJS.ProcessEnv} env
 * @property {string} root the folder that holds the project clones
 * @property {object} settings
 * @property {Journal} journal
 * @property {{projects?: Projects, conversations?: Conversations, rooms?: Rooms, previews?: Previews, [name: string]: any}} services
 *   filled in SERVICES order; a service whose module is absent stays undefined
 * @property {() => number} clock milliseconds, like Date.now
 * @property {object} deps injected outside world
 * @property {'prod' | 'dev'} instance `prod` unless the server was started as dev
 * @property {() => Promise<{build?: string}>} clientBuild the name of the client build served now, for a session answer
 * @property {() => string[]} pairedDevices the ids of the devices paired now
 *
 * @typedef {object} WebRequest
 * @property {{[name: string]: string}} params URL-decoded `:name` segments of the route path
 * @property {URLSearchParams} query
 * @property {any} body the parsed JSON body, or the IncomingMessage for a stream route
 * @property {string} [project] the project id of the token, on a `/project/` route only
 * @property {string} [device] the paired device's id, on an `/api/` route of the control listener only
 *
 * @typedef {(request: WebRequest) => any} WebHandler
 *   Returns the JSON value of a 200 answer, or a promise of it. undefined answers 204 without a body.
 *   To refuse, throw an Error with an integer `statusCode` from 400 to 499 or 507 and optional `data`, an object:
 *   `throw Object.assign(new Error('The room is working.'), { statusCode: 409, data: { state: 'working' } })`
 *   answers 409 with `{...data, error: message}`. Any other throw answers 500 with a fixed `{error}`
 *   that does not carry the thrown message.
 *   The server checks pairing, the local token and the host before it calls a handler. Stream handlers own their body limit.
 *
 * @typedef {object} WebRoute
 * @property {'GET' | 'POST' | 'DELETE'} method a local route uses GET or POST, the two callLocal sends
 * @property {string} path one of CONTRACT.routes, CONTRACT.localRoutes or CONTRACT.projectRoutes
 * @property {boolean} [local] true for a `/local/` route
 * @property {boolean} [project] true for a `/project/` route, which only a project token opens.
 *   Its handler receives `request.project`.
 * @property {boolean} [stream] true for an octet-stream upload. The handler receives the raw request as `body`.
 * @property {WebHandler} handler
 *
 * A service module exports `create(context)`, which returns its service object or a promise of it, and
 * optionally `routes(context, service)`, which returns WebRoute[].
 * A service that holds a listener, a timer or a child process also has `dispose()`. The server awaits it
 * once at shutdown, in reverse SERVICES order. It is not `close(id)`, which ends one room or preview.
 */

const packageRoot = fileURLToPath(new URL('../', import.meta.url))

export const CONTRACT = JSON.parse(readFileSync(new URL('./web-contract.json', import.meta.url), 'utf8'))
// {names, default}: the themes of the web client. The client keeps their colours.
export const THEMES = CONTRACT.themes
// The two sign-ins of an account whose tool cannot share its sign-in between the two users (ARCH-16).
export const SIGN_IN_SIDES = Object.freeze(['lobby', 'rooms'])
// {pageSize}: how many entries of the inbox one read answers.
export const INBOX_VIEW = CONTRACT.inboxView
// The states a rights request ends in. `interrupted`: a server restart cut the administrator's turn (WEB-18).
export const RIGHTS_FINISHED = new Set(['refused', 'done', 'failed', 'interrupted'])
// The LiveState of a server that hosts nothing.
export const notHosting = reason => ({
  hosting: false, reason, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null,
  versions: [], lastBuild: null, valuesNewer: false, neededEmpty: 0, keepsEnding: false, publishing: null, changing: null,
})
export const CLIENT_DIST = path.join(packageRoot, 'web', 'dist')
// The name of the client build in `dist`, which that client also holds (WEB-47). Undefined when it was built without one.
export async function clientBuild(dist, fs) {
  try {
    const { build } = JSON.parse(await fs.promises.readFile(path.join(dist, 'build.json'), 'utf8'))
    return typeof build === 'string' && build ? build : undefined
  } catch { return undefined }
}
export const LOCAL_TOKEN_HEADER = 'x-gusta-local'
export const PROJECT_TOKEN_HEADER = 'x-gusta-project'
// What a project session finds in its environment to reach its own project channel. A session of an older version has the
// former names alone, so read each with readEnv (src/env-names.mjs).
export const PROJECT_ENV = { token: ENV.token, control: ENV.control, project: ENV.project, conversation: ENV.conversation }
export { conversationOfEnv } from './env-names.mjs'
// Holds one of CONTRACT.instances.
export const INSTANCE_ENV = ENV.instance

// In creation order. Load each with loadModule: a module that is not in this build is skipped.
export const SERVICES = {
  projects: './web-projects.mjs',
  conversations: './web-conversations.mjs',
  files: './web-files.mjs',
  rooms: './web-rooms.mjs',
  notices: './web-notices.mjs',
  push: './web-push-devices.mjs',
  lobby: './web-lobby.mjs',
  previews: './publish-previews.mjs',
  live: './publish-live.mjs',
  accounts: './web-accounts-view.mjs',
  rights: './host-rights.mjs',
  letters: './web-letters.mjs',
  progress: './web-progress.mjs',
  exhibits: './web-exhibits.mjs',
  releases: './web-releases.mjs',
  settings: './web-settings.mjs',
  defaults: './web-defaults.mjs',
  inbox: './web-inbox.mjs',
  kit: './web-kit.mjs',
  external: './publish-external.mjs',
  externalHost: './publish-external-hostname.mjs',
  domain: './publish-domain.mjs',
  owner: './web-owner-view.mjs',
  memory: './web-memory.mjs',
  upgrade: './host-upgrade.mjs',
  tools: './host-tools-service.mjs',
  theme: './web-theme.mjs',
}

// `gusta web <command>` and `gusta vps <command>` call the named export as run(command, args, deps). The groups and their
// order are those of `--help` (WEB-57). `anywhere`: the command also answers on a machine with neither a host nor a
// server of the caller's own. Every other one refuses there.
export const COMMAND_GROUPS = {
  screen: {
    serve: { module: './web-server.mjs', run: 'serveCLI', anywhere: true },
    rooms: { module: './web-handover.mjs', run: 'handoverCLI' },
    handover: { module: './web-handover.mjs', run: 'handoverCLI' },
    memory: { module: './web-memory.mjs', run: 'memoryCLI' },
    screens: { module: './web-screens.mjs', run: 'screensCLI', anywhere: true },
  },
  host: {
    setup: { module: './host-first-run.mjs', run: 'firstRunCLI', anywhere: true },
    doctor: { module: './host-doctor.mjs', run: 'doctorCLI', anywhere: true },
    start: { module: './host-service.mjs', run: 'serviceCLI' },
    stop: { module: './host-service.mjs', run: 'serviceCLI' },
    status: { module: './host-service.mjs', run: 'serviceCLI' },
    upgrade: { module: './host-upgrade.mjs', run: 'upgradeCLI' },
    owner: { module: './host-promote.mjs', run: 'ownerCLI' },
    tools: { module: './host-tools-service.mjs', run: 'toolsCLI' },
    pair: { module: './web-pairing.mjs', run: 'pairingCLI' },
    devices: { module: './web-pairing.mjs', run: 'pairingCLI' },
    projects: { module: './web-projects.mjs', run: 'projectsCLI' },
    add: { module: './web-projects.mjs', run: 'projectsCLI' },
    remove: { module: './web-projects.mjs', run: 'projectsCLI' },
    request: { module: './host-request-cli.mjs', run: 'requestCLI' },
    letter: { module: './web-letters-cli.mjs', run: 'letterCLI' },
    rights: { module: './host-rights-cli.mjs', run: 'rightsCLI' },
    containers: { module: './host-containers.mjs', run: 'containersCLI' },
  },
  publishing: {
    preview: { module: './publish-preview-cli.mjs', run: 'previewCLI' },
    live: { module: './publish-live-cli.mjs', run: 'liveCLI' },
    domain: { module: './publish-domain.mjs', run: 'domainCLI' },
    external: { module: './publish-external-hostname.mjs', run: 'externalCLI' },
  },
}
export const WEB_COMMANDS = Object.assign({}, ...Object.values(COMMAND_GROUPS))

// null = the file is not in this build. A module that exists and fails to load still throws.
export async function loadModule(specifier) {
  const url = new URL(specifier, import.meta.url)
  return existsSync(url) ? import(url.href) : null
}

const webDir = (base, fallback) => path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), fallback), 'gusta', 'hyper')

export const webStateDir = (env = process.env) => webDir(env.XDG_STATE_HOME, '.local/state')

// The owner's theme, screens and additions. Data, not state: the owner's work lives here.
export const ownerDir = (env = process.env) => path.join(webDir(env.XDG_DATA_HOME, '.local/share'), 'owner')

// The running server writes this file with mode 0600:
// {pid, root, control: {host, port}, preview: {port}, localToken, startedAt}
// control is what server.address() returned after listen: an IP literal, never the web-bind setting.
// callLocal sends the token there and nowhere else.
export const serverFile = (env = process.env) => path.join(webStateDir(env), 'server.json')

// A move of prod to another version (src/host-promote.mjs): its record while it works, and how the last one ended.
export const transactionFile = env => path.join(webStateDir(env), 'owner-transaction.json')
export const resultFile = env => path.join(webStateDir(env), 'owner-transaction-result.json')

// The control-plane address of a topic in the Sketch or Showcase view of a room (WEB-53).
export const topicAddress = (id, view, slug) => `/rooms/${encodeURIComponent(id)}?view=${view}&topic=${encodeURIComponent(slug)}`

export const projectId = root => createHash('sha256').update(realpathSync(root)).digest('hex').slice(0, 12)
