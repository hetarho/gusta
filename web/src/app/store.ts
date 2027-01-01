import {
  externalRoutes, HttpError, lobbyStream, READ, roomStream, routes,
  type Connection, type Notice, type PairResult, type Room, type ServerEvent, type Session, type Transport,
} from '../api/transport';
import {
  accountPath, readAccounts, readSignInChunk, signInPath,
  type Account, type AccountActions, type Answer,
} from '../api/accounts';
import {
  applyDomainEvent, readDomain, readDomainProgress, type Domain, type DomainActions, type DomainProgress,
} from '../api/domain';
import {
  applyHostStep, readExternal, readExternalCode, readExternalHost, readHostEvent,
  type External, type ExternalActions, type ExternalHost,
} from '../api/external';
import {
  conversationKey, conversationOfPage, isTemporary, newConversationPath, openTabsPath, pagePath, readWaitingMessage, waitingPath, pastPath, closedPath, uploadFilePath,
  readConversationList, readConversationPage, readConversationRecord, setOpenPath, splitKey, temporaryId, turnMessages,
  type ConversationList, type ConversationPage, type ConversationRecord, type FrameEvent, type Turn,
} from '../api/conversations';
import {
  LIVE_VIEW, liveBuildPath, liveChangePath, liveHostPath, liveHostsPath, livePath, liveValuePath, liveValuesPath, readBuild,
  readHosts, readLive, readValueNames, readValues, type LiveChange, type LiveRoom, type LiveSource, type LiveState,
} from '../api/live';
import { heldKit, kitPath, lackedTool, readKitChange, type KitChange, type ToolKit } from '../api/kit';
import { memoryPath, readMemory, type MemoryEntry } from '../api/memory';
import { createDefaultActions, type DefaultActions, type LearnedList } from '../api/defaults';
import {
  inboxAnswerPath, inboxLevelPath, inboxPath, inboxUndoPath, readInboxAnswer, readInboxPage, readLevelAnswer, UNDO_ENDED, type InboxActions,
  type InboxCounts,
} from '../api/inbox';
import { readWorkspaces, workspacePath, workspacesPath, type WorkspaceActions } from '../api/workspaces';
import { readTools, TOOLS_UPDATE_SETTING, type ToolsActions, type ToolsState } from '../api/tools';
import { readSettingList, saveSettingPath, settingsPath, type SettingActions } from '../api/settings';
import { createExhibitReads } from '../api/exhibits';
import { omakaseLanguagePath, omakaseWorks, readOmakaseRecord, roomOmakasePath } from '../api/omakase';
import { createRecordReads } from '../api/progress';
import { createReleaseReads } from '../api/releases';
import {
  answerPublishPath, publishesPath, readPublishes, settlePresses, type PublishAnswer, type PublishPress, type RoomPublishes,
} from '../api/publish';
import {
  answerLetterPath, lettersPath, readLetters, settleLetterPresses, takeLettersPath, type LetterAnswer, type LetterPress, type RoomLetters,
} from '../api/letters';
import {
  applyRightsChange, readRights, readRightsMark, readRightsRequest, rightsPath, type RightsAnswer, type RoomRights,
} from '../api/rights';
import {
  answeredOptions, emptyConversation, questionOpen, reduceConversation, type ChatFrame, type Conversation, type InputFrame, type SettingSuggestion,
} from '../chat/reduce';
import {
  DEFAULT_IMAGE_LIMIT, prepareImage, type Attachment as Photo, type ImageIssue, type ImagePreparer,
} from '../features/attach/image';
import {
  deleteFile, fileLabels, isPhoto, isPhotoMime, isReady, isUploaded, readDraftAttachments, readFiles, restoreFileLabels,
  uploadFile, type Attachment, type FileUploader, type UploadRow,
} from '../features/attach/file';

import { createModelChoices, type ModelChoice } from '../features/model/choice';
import { createPushControl, readPushState, type PushPort } from '../features/push/push';
import { canSave, changedModels, changes, followUp, MESSAGE_LENGTH, openSheet, receiveSetup, type Sheet } from '../features/setup/sheet';
import {
  EXTERNAL_YAMMY, readYammySetup, runIn, runOf, SETUP_WAIT_MS, startBody, startRefusal, startsRun, type YammyChoices, type YammySetup,
} from '../features/yammy/message';
import { language, t, type Language } from '../i18n/strings';
import { asTheme, readTheme, THEME_KEY, THEMES, type Theme } from '../api/theme';
import { OUTBOX, frameText, matches, reconcile, returnDraft, withFileLabels, type Outgoing } from './outbox';
import {
  CONVERSATION_READ_KEY, isUnread, markConversationRead, parseConversationMarks, type ConversationMarks,
} from './conversation-read';
import { conversationRoom, emptyRecord, placeTabs, recordOf, shownKey, tabToShow, withList, type Place } from './places';
import { FILE_DRAFT_BUILD_SUFFIX, UNNAMED_BUILD, type ClientBuild, type Handover } from './client-build';
import { NOTICE_READ_KEY, markAllNoticesRead, markNoticeRead, noticeIsRead, parseNoticeMarks, type NoticeMarks } from './notice-read';

/** The tabs of the lobby's Settings (WEB-61). */
export type SettingsTab = 'screen' | 'gusta' | 'connection';
export type View = {
  stream: string; id?: string; title?: string;
  /** The conversation a link leads to. It is opened and not kept with the view. */
  conversation?: string;
  screen?: 'accounts' | 'settings' | 'additions' | 'memory' | 'owner';
  /** Of Settings: the tab to open on, for a link that leads to one part. */
  tab?: SettingsTab;
  /** Of an owner's screen. `id` is a room's. */
  screenId?: string;
};
/** The Yammy sheet of a room. `pending` is the id of the `setup` frame that waits for its reply. */
export type YammySheet = {
  pending?: number; info?: YammySetup;
  error?: 'setupError' | 'yammyNoAnswer' | 'yammyStartError' | NonNullable<ReturnType<typeof startRefusal>> | { text: string };
  /** What the owner had chosen for a run that is being started or was refused. */
  choices?: YammyChoices;
  /** The start waits for its answer. `hidden`: the owner closed the sheet meanwhile, and only a refusal shows it again. */
  starting?: boolean; hidden?: boolean;
  /** Later sends wait until the server says which ordinary tab can take them. */
  replaceEmpty?: string;
};
export type OwnerScreen = { id: string; title: string; definition: unknown };
/** `interrupt`, `stopRun`, `dismissRun` or `withdraw:<id of the waiting message>`. */
export type PressKey = string;
export type Addition = { name: string; purpose: string; off: boolean };

/** How much of a conversation this page has read from the server. */
export type HistoryState = {
  page: 'loading' | 'ready' | 'failed';
  earlier: 'none' | 'more' | 'loading' | 'failed';
  /** It was read before, and reading it again failed: what is shown may be behind. */
  behind?: true;
};
/** The list of every conversation of a place, as far as it was read. `unsupported`: the server has no such list. */
export type PastList = { ids: string[]; next: string | null; state: 'loading' | 'ready' | 'failed' | 'unsupported' };

export const ownerView = ({ id }: OwnerScreen): View => ({ stream: `screen:${id}`, screen: 'owner', screenId: id });
// A key names one conversation: `<stream>/<conversation id>`, or the stream alone with a server that has one
// conversation per place. `shownKey` gives the one that is shown.
export type State = {
  /** 'external': the code and waiting screens of the external page. */
  phase: 'loading' | 'unavailable' | 'pair' | 'external' | 'home';
  /** The page is under the external host name (WEB-31). null on a trusted device. */
  external: ExternalMode | null;
  lang: Language;
  /** The theme that is shown: the server's, or the one just pressed. */
  theme: Theme;
  themePending: boolean;
  /** Why a choice was taken back. `true` when the server gave no reason. */
  themeError: true | string | null;
  connection: Connection;
  rooms: Room[];
  view: View | null;
  /** By stream, once the lobby or a room was entered. Empty with a server that has one conversation per place. */
  places: Record<string, Place>;
  /** By key, from the first showing on. */
  histories: Record<string, HistoryState>;
  /** By stream, once the list of past conversations was asked for. */
  past: Record<string, PastList>;
  conversationMarks: ConversationMarks | null;
  /** By stream, the tab that was not opened or closed, and why. `true` when the server gave no reason. */
  tabErrors: Record<string, { id: string; reason: true | string }>;
  /** By key, as every record below but the lists of rooms, projects and streams. */
  drafts: Record<string, string>;
  /** By key, what was typed and attached before a request that is sent by itself. It comes back when that one is sent or emptied. */
  heldDrafts: Record<string, { text: string; photos: Attachment[] }>;
  unread: Record<string, boolean>;
  pairError: PairResult | null;
  pairing: boolean;
  sending: boolean;
  sendError: boolean | string;
  messageErrors: Record<string, boolean | string>;
  outbox: Record<string, Outgoing[]>;
  /** Number of message acceptances observed, by conversation. */
  sentMessages: Record<string, number>;
  /** By key, the presses that wait for their frame. They show their effect at once (WEB-35). */
  pressed: Record<string, PressKey[]>;
  /** By key, why a press was taken back. `true` when the server gave no reason. */
  pressErrors: Record<string, Record<PressKey, true | string>>;
  conversations: Record<string, Conversation>;
  /** By stream, why a new conversation was taken back. `true` when the server gave no reason. */
  conversationErrors: Record<string, true | string>;
  notices: Notice[];
  unreadNotices: Notice[];
  /** The photo projection used by the image controls. */
  attachments: Record<string, Photo[]>;
  /** By conversation, the ordered rows in its draft. */
  draftAttachments: Record<string, Attachment[]>;
  draftStorageError: boolean;
  /** Images of a conversation that are still being fitted. */
  preparing: Record<string, number>;
  imageIssues: Record<string, ImageIssue | undefined>;
  sheet: Sheet | null;
  /** By key. Only the shown conversation's is on the screen; a refused run's waits for its room. */
  yammy: Record<string, YammySheet>;
  /** By project id, the Stop all that waits for the end of its run, and why one was taken back. `true` without the server's words. */
  yammyStopping: Record<string, boolean>;
  yammyStopErrors: Record<string, true | string>;
  /** The orchestrator's model by key, of the conversations this page showed. */
  modelChoices: Record<string, ModelChoice>;
  /** By project id, the install or update of its GUSTA as last read (WEB-46). */
  kits: Record<string, KitChange>;
  /** By project id, one that this page saw end well: the room says what changed until the owner closes it. */
  kitResults: Record<string, KitChange>;
  /** By project id, the presses that wait for their answer, and why one was not taken. */
  kitStarting: Record<string, boolean>;
  kitRefusals: Record<string, true | string>;
  /** By key, the tool of a refused message that the project has no GUSTA for, and its install. */
  kitTools: Record<string, ToolKit>;
  accounts: Account[] | null;
  accountsError: boolean;
  /** By project id, for the rooms this page opened. */
  rights: Record<string, RoomRights>;
  rightsErrors: Record<string, boolean>;
  /** By project id, the hosted products of the rooms whose Live view was opened. */
  live: Record<string, LiveRoom>;
  /** By project id, the requests to publish of the rooms this page opened. */
  publishes: Record<string, RoomPublishes>;
  /** By project id, the letters of the rooms this page opened (WEB-75). */
  letters: Record<string, RoomLetters>;
  /** By project id, the counts of the inbox as last read. */
  inboxCounts: Record<string, InboxCounts>;
  /** By project, the learned defaults and the candidates as the server last answered (WEB-56). */
  learned: Record<string, LearnedList>;
  domain: Domain | null;
  domainError: boolean;
  domainProgress: DomainProgress | null;
  externalAccess: External | null;
  externalAccessError: boolean;
  externalHost: ExternalHost | null;
  externalHostError: boolean;
  ownerScreens: OwnerScreen[];
  additions: Addition[] | null;
  additionsError: boolean;
  memory: MemoryEntry[] | null;
  /** 'unavailable': the server has no such route. */
  memoryError: 'unavailable' | 'failed' | null;
  /** The page shows the dev instance: it starts and continues no session (ARCH-19). */
  dev: boolean;
  version: Version | null;
  upgrade: UpgradeState | null;
  /** The agent tools and the server's updates of them. null: not read yet, or the server has no such route. */
  tools: ToolsState | null;
  upgradeStarting: boolean;
  /** Why the last start was refused. '' when the server gave no reason. */
  upgradeRefusal: string | null;
  /** The version whose upgrade notice the owner closed on this device. */
  upgradeClosed: string;
  move: MoveState | null;
};
/** `latest` is null when the server does not know it. */
export type Version = { running: string; latest: string | null };

/** The requests of the external page's own rules: the waiting poll, and the touch of an owner who acts. */
export const EXTERNAL_PAGE = { pollMs: 2000, touchMs: 10_000 };
// What counts as the owner's action, when the browser made the event.
const ACTIONS = ['pointerdown', 'keydown'];

export type ExternalMode = {
  state: 'none' | 'waiting' | 'active';
  /** While waiting, the number a trusted device shows for the same request. */
  confirm: string;
  /** The label a trusted device shows for this device, to compare beside the number (WEB-31). '' when the answer has none. */
  device: string;
  projects: NonNullable<Session['projects']>;
  lobby: boolean;
  /** The chosen length. 0 until the session answer tells it. */
  minutes: number;
  /** Why the code screen is shown again. */
  notice: 'ended' | 'unapproved' | null;
  /** Why the last code was not taken. `status` is 0 when the server did not answer. */
  error: { status: number; refusal: string; triesLeft?: number; reconnect?: boolean } | null;
  entering: boolean;
  /** Whether the session answer offers Reconnect to this device (WEB-52). It never says why not. */
  reconnect: boolean;
  /** Reconnect was pressed and the server has not answered yet. */
  reconnecting: boolean;
};
const externalMode = (patch: Partial<ExternalMode> = {}): ExternalMode => ({
  state: 'none', confirm: '', device: '', projects: [], lobby: false, minutes: 0,
  notice: null, error: null, entering: false, reconnect: false, reconnecting: false, ...patch,
});
const readMode = ({ state, confirm, device, projects, lobby, minutes, reconnect }: Session & { reconnect?: boolean }) => externalMode({
  state: state === 'waiting' || state === 'active' ? state : 'none',
  confirm: confirm ?? '', device: device ?? '', projects: projects ?? [], lobby: lobby === true, minutes: minutes ?? 0,
  reconnect: reconnect === true,
});

const upgradeStates = ['idle', 'running', 'waiting', 'moving', 'done', 'failed'] as const;
const additionResults = ['kept', 'changed', 'not-possible'] as const;
export type AdditionReport = { name: string; result: typeof additionResults[number]; lines: string[] };
/** The server's upgrade state. A field the server leaves out is ''. */
export type UpgradeState = {
  state: typeof upgradeStates[number]; from: string; to: string; step: string; reason: string; address: string;
  additions: AdditionReport[];
};

const textOf = (value: unknown) => typeof value === 'string' ? value : '';
const readReport = ({ name, result, changes, missing }: Record<string, unknown>): AdditionReport | undefined => {
  const known = additionResults.find((entry) => entry === result);
  if (typeof name !== 'string' || !known) return undefined;
  const lines = [changes].flat().map(textOf);
  for (const item of [missing].flat()) {
    const { name: part, expected } = (item ?? {}) as Record<string, unknown>;
    lines.push([textOf(part), textOf(expected)].filter(Boolean).join(': '));
  }
  return { name, result: known, lines: lines.filter(Boolean) };
};

export function readUpgrade(data: unknown): UpgradeState | undefined {
  const { state, from, to, step, reason, address, report } = (data ?? {}) as Record<string, unknown>;
  const known = upgradeStates.find((entry) => entry === state);
  return known ? {
    state: known, from: textOf(from), to: textOf(to), step: textOf(step), reason: textOf(reason), address: textOf(address),
    additions: readList(report, 'additions', readReport) ?? [],
  } : undefined;
}

export const upgrading = (upgrade: UpgradeState | null) => upgrade?.state === 'running' || upgrade?.state === 'moving';

const moveStates = ['idle', 'starting'] as const;
/** A move that restarts prod (WEB-20). `starting`: the server restarts. */
export type MoveState = { state: typeof moveStates[number] };

export function readMove(data: unknown): MoveState | undefined {
  const { state } = (data ?? {}) as Record<string, unknown>;
  const known = moveStates.find((entry) => entry === state);
  return known && { state: known };
}

type NoticeEvent = Extract<ServerEvent, { kind: 'notice' }>;
type NoticeItem = Notice | NoticeEvent;

export type PairCode = { code: string; expiresAt: string };
function readPairCode(data: unknown): PairCode | undefined {
  const { code, expiresAt } = (data ?? {}) as Record<string, unknown>;
  return typeof code === 'string' && typeof expiresAt === 'string' && Date.parse(expiresAt) ? { code, expiresAt } : undefined;
}

/** A turn or a run works. */
export function isWorking(conversation?: Conversation, room?: Room) {
  return Boolean(conversation?.active || conversation?.run || room?.state === 'working' || room?.state === 'locked');
}

/** The conversation that is shown in a place, or the one a key names. */
export const shownConversation = (state: Pick<State, 'conversations' | 'places'>, stream: string): Conversation | undefined =>
  state.conversations[shownKey(state, stream)];

/** Whether a conversation has a result that was not shown on this device. */
export const isUnreadConversation = ({ conversationMarks }: Pick<State, 'conversationMarks'>, record: ConversationRecord) =>
  isUnread(conversationMarks, record);

/** The past list, the one used last first. */
export const pastConversations = ({ places, past }: Pick<State, 'places' | 'past'>, stream: string) =>
  (past[stream]?.ids ?? []).flatMap((id) => places[stream]?.records[id] ?? [])
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));

/** Whether a closed conversation of the place needs an answer or has an unread result. */
export const pastNeedsOwner = (state: Pick<State, 'places' | 'conversationMarks'>, stream: string) =>
  Object.values(state.places[stream]?.records ?? {})
    .some((record) => !record.open && (record.state === 'question' || isUnreadConversation(state, record)));

/** Whether a conversation of the place has an unread result, closed ones included unless `openOnly`. */
export const hasUnreadResult = (state: Pick<State, 'places' | 'conversationMarks'>, stream: string, openOnly: boolean) =>
  Object.values(state.places[stream]?.records ?? {})
    .some((record) => (record.open || !openOnly) && isUnreadConversation(state, record));

const without = <T,>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

export function isSendBlocked(conversation?: Conversation, room?: Room) {
  // A server that keeps messages waiting takes them during a turn and a run (ARCH-13).
  return !conversation?.canWait && isWorking(conversation, room);
}

// What the engine would refuse with a notice instead of keeping it waiting. Unposted, the draft and photos stay.
function refusedToWait(conversation: Conversation | undefined, room: Room | undefined, text: string) {
  if (!conversation?.canWait || startsRun(text)) return undefined;
  const turn = conversation.active || room?.state === 'working';
  const waiting = conversation.waiting ?? [];
  if (!turn && !waiting.length) return undefined;
  if (text.startsWith('/')) return turn ? 'waitCommand' : undefined;
  return [...waiting.map((message) => message.text), text].join('\n\n').length > MESSAGE_LENGTH ? 'waitTooLong' : undefined;
}

/** The entries `read` accepts, or undefined when the reply holds no such list. */
function readList<T>(data: unknown, key: string, read: (entry: Record<string, unknown>) => T | undefined) {
  const list = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.flatMap((entry) => read((entry ?? {}) as Record<string, unknown>) ?? []) : undefined;
}
const readScreen = ({ id, title, definition }: Record<string, unknown>): OwnerScreen | undefined =>
  typeof id === 'string' && id && typeof title === 'string' ? { id, title, definition } : undefined;
const readAddition = ({ name, purpose, off }: Record<string, unknown>): Addition | undefined =>
  typeof name === 'string' && typeof purpose === 'string' ? { name, purpose, off: Boolean(off) } : undefined;

const roomList = (data: Room[] | { rooms: Room[] }) => Array.isArray(data) ? data : data.rooms;

function refusalText(error: HttpError) {
  const message = (error.data as { error?: unknown } | null)?.error;
  return typeof message === 'string' && message.trim() ? message : '';
}

// How the engine names the photos of a message that waits, behind its text.
const PHOTO_LABELS = /(?:^|\n)\[Image 1\](?: \[Image \d+\])*$/;

const LANGUAGE_KEY = 'hyper:language';
const UPGRADE_CLOSED_KEY = 'hyper:upgrade-closed';
// A decision that matches no approval only makes the engine drop the images an unfinished send left staged.
const DROP_STAGED: InputFrame = { type: 'decision', id: '', approve: false };
const roomPrefix = roomStream('');

function pressKey(frame: InputFrame): PressKey | undefined {
  if (frame.type === 'withdraw') return `withdraw:${frame.id}`;
  return frame.type === 'interrupt' || frame.type === 'stopRun' || frame.type === 'dismissRun' ? frame.type : undefined;
}

// Whether the frame tells how the press ended.
function answersPress(frame: ChatFrame, key: PressKey) {
  if (frame.type === 'ready' || frame.type === 'fatal') return true;
  if (frame.type === 'answer') return key === 'interrupt';
  if (frame.type === 'waiting') return key === `withdraw:${frame.id}`;
  if (frame.type !== 'run') return false;
  if (frame.state !== 'working') return key === 'stopRun' || key === 'dismissRun';
  if (key === 'stopRun') return Boolean(frame.stopFailed);
  // A run that reads again is not closed by the server.
  return key === 'dismissRun' && !frame.stopFailed && !frame.unreadable;
}

const framePath = (stream: string) => stream === lobbyStream ? routes.lobbyFrame.path
  : routes.roomFrame.path.replace(':id', encodeURIComponent(stream.slice(roomPrefix.length)));
const shownStorageKey = (stream: string) => `hyper:shown:${stream}`;
// One for the device, whatever the room (WEB-54).
const STATUS_TAB_KEY = 'gusta:status-tab';

export function orderRooms(rooms: Room[], unread: State['unread']) {
  const rank = ({ id, state }: Room) => {
    if (state === 'question') return 0;
    if (state === 'working' || state === 'locked') return 1;
    return unread[id] ? 2 : 3;
  };
  // Times are ISO strings of one form. A room without one stands last.
  const at = ({ lastChat }: Room) => lastChat ?? '';
  return [...rooms].sort((a, b) => rank(a) - rank(b) || at(b).localeCompare(at(a)));
}

const FILE_DRAFTS_KEY = 'gusta:file-drafts';

function tabStorage() {
  try { return globalThis.sessionStorage; } catch { return undefined; }
}

export function createStore(transport: Transport, storage?: Pick<Storage, 'getItem' | 'setItem'>,
  { prepare = prepareImage, upload = uploadFile, fileDraftStorage = tabStorage(), clock = Date.now, page = globalThis.document, push, client }: {
    prepare?: ImagePreparer; upload?: FileUploader; clock?: () => number;
    fileDraftStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    /** Absent in a browser that cannot show pushed notifications. */
    push?: PushPort;
    /** This client's build. Absent where none is compared. */
    client?: ClientBuild;
    /** Where the owner's pointer and key events arrive. */
    page?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  } = {}) {
  // The language the owner chose on this device wins over the CLI's display language.
  let chosen = readLanguage();
  let cliLanguage: Language = 'en';
  // The server's theme as it was last heard. `themeHeard` counts what was heard, so that an older answer is dropped.
  let serverTheme = readStoredTheme();
  let themeHeard = 0;
  let themeRequest = 0;
  let state: State = {
    theme: serverTheme, themePending: false, themeError: null,
    phase: 'loading', external: null, lang: chosen ?? 'en', connection: 'connecting', rooms: [], view: null,
    places: {}, histories: {}, past: {}, conversationMarks: null, tabErrors: {}, drafts: {}, heldDrafts: {}, unread: {}, pairError: null, pairing: false, sending: false, sendError: false, messageErrors: {}, outbox: {}, sentMessages: {},
    pressed: {}, pressErrors: {}, conversations: {}, conversationErrors: {}, notices: [], unreadNotices: [], attachments: {}, draftAttachments: {}, draftStorageError: false, preparing: {}, imageIssues: {}, sheet: null, yammy: {}, yammyStopping: {}, yammyStopErrors: {},
    modelChoices: {}, accounts: null, accountsError: false, rights: {}, rightsErrors: {}, live: {}, publishes: {}, letters: {}, inboxCounts: {}, learned: {},
    kits: {}, kitResults: {}, kitStarting: {}, kitRefusals: {}, kitTools: {},
    domain: null, domainError: false, domainProgress: null, externalAccess: null, externalAccessError: false,
    externalHost: null, externalHostError: false,
    ownerScreens: [], additions: null, additionsError: false,
    memory: null, memoryError: null, dev: false, version: null,
    upgrade: null, tools: null, upgradeStarting: false, upgradeRefusal: null, upgradeClosed: readUpgradeClosed(),
    move: null,
  };
  const listeners = new Set<() => void>();
  const results = new Map<string, number>();
  const seen = new Map<string, number>();
  let noticeMarks: NoticeMarks | null = null;
  let generation = 0;
  let cursor = 0;
  let stopEvents: (() => void) | undefined;
  const statusRequests = new Map<string, symbol>();
  let roomRefresh: { generation: number; pending: boolean; reconnected: boolean } | undefined;
  let ownerRefresh: { generation: number; pending: boolean } | undefined;
  // The server has one conversation per place and names none: a stream is the key of its conversation.
  let single = true;
  let temporaries = 0;
  // By stream, the read of its tabs that is on its way.
  const tabLoads = new Map<string, { pending: boolean }>();
  /**
   * What was read of a conversation. `last`: the event it is shown up to. `request`: the read on its way. `buffer`: the
   * events since a page was asked for, kept until one is read. `early`: the events a page told before they came,
   * and whether each settled a message then. `listed`: the list of the tabs told its last result since the connection came back.
   */
  type Loaded = {
    turns: Turn[]; next: string | null; last: number; ready: boolean; stale: boolean; listed?: boolean;
    request?: symbol; buffer?: FrameEvent[]; early?: Map<number, boolean>;
  };
  const pages = new Map<string, Loaded>();
  // By key, the reads of a page that failed in a row, and the next one.
  const failedReads = new Map<string, { count: number; timer?: ReturnType<typeof setTimeout> }>();
  /**
   * The request of a new conversation. `back` is the one shown before it. `instead`: the empty tab it was pressed on in a
   * marked room. The server can answer another one in its place (WEB-33), and until then nothing is posted into it.
   */
  type Creation = { back?: string; instead?: string; request?: symbol; retry?: ReturnType<typeof setTimeout>; done: Promise<boolean>; resolve: (started: boolean) => void };
  const creations = new Map<string, Creation>();
  // The key of a temporary or a replaced conversation → the one its draft and messages went to.
  const moved = new Map<string, string>();
  // The photos being prepared, each with the conversation it goes to.
  const picks = new Set<{ key: string; held?: boolean }>();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  // Keys this page opened, and the language each engine was last told (undefined = not sure).
  const opened = new Set<string>();
  const told = new Map<string, Language | undefined>();
  // Keys whose engine may still hold the images of an unfinished send.
  const staged = new Set<string>();
  let nextMessage = 0;
  type Delivery = { resolve: (posted: boolean) => void; view: View };
  const deliveries = new Map<number, Delivery>();
  const posting = new Map<string, number>();
  const settlement = new Map<string, ReturnType<typeof setTimeout>>();
  // By key, the last message the server took before a frame told what became of it.
  const unheard = new Map<string, Outgoing>();
  // By message, the last event that was here when it was posted, and whether the connection was lost since. `blind`: an
  // earlier turn could end then that is unknown here, and the server did not say yet that it took the message.
  // `repeats`: the turn at work then has the same text, and neither its end nor that word of the server is here yet.
  const posted = new Map<number, { after: number; cut: boolean; blind: boolean; repeats: boolean }>();
  // By waiting id, the messages with photos as they were written: this page sent them, or read them from their engine.
  // The frames only count the photos.
  const waitingPhotos = new Map<string, Draft & { outgoing?: Outgoing }>();
  const refusedWaiting = new Set<string>();
  // By waiting id, the reads on their way.
  const photoReads = new Map<string, Promise<void>>();
  // By waiting id, the messages with photos the owner takes back here, until a frame or a page tells the end.
  const takenBackHere = new Map<string, { stream: string } & Draft>();
  // Commands a notice came for while they were on their way.
  const noticed = new Set<number>();
  type Draft = ReturnType<typeof returnDraft>;
  const returned = new Map<string, { entry: Outgoing; restored: Draft; remaining: Draft }>();
  const imageQueues = new Map<string, Promise<void>>();
  const uploads = new Map<string, AbortController>();
  const uploadQueues = new Map<string, Promise<void>>();
  let nextUpload = 0;
  let hasFileDrafts = false;
  const rightsLoads = new Map<string, symbol>();
  const liveLoads = new Map<string, symbol>();
  const publishLoads = new Map<string, symbol>();
  const letterLoads = new Map<string, symbol>();
  // By project id, when its product was last heard of with the timer that marks it as old, and the press that waits for an
  // answer. `cut`: the connection was lost since, so the answer may never come.
  const liveHeard = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  const livePresses = new Map<string, { cut: boolean }>();
  // By project id, the read of its GUSTA change that is on its way, and the changes this page saw run.
  const kitLoads = new Map<string, { pending: boolean }>();
  const kitWatched = new Set<string>();
  let accountsLoad: symbol | undefined;
  let domainLoad: symbol | undefined;
  let externalLoad: symbol | undefined;
  let hostLoad: symbol | undefined;
  let memoryLoad: symbol | undefined;
  let versionLoad: symbol | undefined;
  // The server's build this page is to be loaded again for, until nothing here would be lost by it.
  let awaitedBuild: string | undefined;
  // Whether what is typed can go over that reload. Else the reload waits until nothing is typed.
  let handsOver = false;
  let renewCheck = false;
  // The photos that were there when the device could not keep the handover.
  let tooLarge: State['draftAttachments'] | undefined;
  // The reload was asked for. The page shows on until the new one comes, when it can hand over what is typed.
  let leaving = false;
  let lastRequest = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let touchedAt = -Infinity;
  let touchTimer: ReturnType<typeof setTimeout> | undefined;
  const pushControl = push && createPushControl(push, {
    load: () => ask(() => transport.get(routes.push.path), readPushState),
    save: (body) => ask(() => transport.post(routes.subscribePush.path, body)),
    remove: () => ask(() => transport.del(routes.unsubscribePush.path)),
  }, () => state.lang);

  const models = createModelChoices(transport, {
    get: () => state.modelChoices,
    set: (modelChoices) => set({ modelChoices }),
    held: () => {
      const current = generation;
      return () => current === generation;
    },
    unpair: () => unpair(),
  });

  // An external session has no model control and asks for none of its routes (WEB-32).
  function loadModel(key: string) {
    if (state.phase === 'home' && !state.external) void models.load(key);
  }

  function chooseModel(key: string, tool: string | null, model?: string | null) {
    if (state.phase !== 'home' || state.external || state.dev || state.connection !== 'online') return;
    // The card of a tool without GUSTA is of that tool.
    if (state.kitTools[key] && state.kitTools[key].tool !== tool) set({ kitTools: without(state.kitTools, key) });
    void models.choose(key, tool, model);
  }

  // An external session writes nothing on the device (WEB-31). Before the session answer nothing writes.
  function keep(key: string, value: string) {
    if (state.external) return;
    try { storage?.setItem(key, value); } catch { /* Keep it for this page only. */ }
  }

  function readLanguage(): Language | undefined {
    try {
      const value = storage?.getItem(LANGUAGE_KEY);
      return value === 'ko' || value === 'en' ? value : undefined;
    } catch { return undefined; }
  }

  function readStoredTheme(): Theme {
    try { return asTheme(storage?.getItem(THEME_KEY)) ?? THEMES.default; } catch { return THEMES.default; }
  }

  function takeTheme(theme: Theme) {
    themeHeard++;
    serverTheme = theme;
    keep(THEME_KEY, theme);
    // A press that waits for its answer keeps its look.
    if (!state.themePending) set({ theme });
  }

  async function loadTheme() {
    const current = generation;
    const heard = themeHeard;
    try {
      const theme = readTheme(await transport.get(routes.theme.path));
      if (theme && current === generation && heard === themeHeard) takeTheme(theme);
    } catch { /* The one read last stays. */ }
  }

  async function chooseTheme(next: Theme) {
    if (state.themePending || state.external || next === state.theme) return;
    const current = generation;
    const request = ++themeRequest;
    const heard = themeHeard;
    set({ theme: next, themePending: true, themeError: null });
    try {
      const taken = readTheme(await transport.post(routes.chooseTheme.path, { theme: next }));
      if (current !== generation || request !== themeRequest) return;
      set({ themePending: false });
      // What the stream told meanwhile is the newer word, unless it is older than this very choice.
      takeTheme(heard === themeHeard ? taken ?? next : serverTheme);
    } catch (error) {
      if (current !== generation || request !== themeRequest) return;
      set({
        theme: serverTheme, themePending: false,
        themeError: (error instanceof HttpError && refusalText(error)) || true,
      });
    }
  }

  function readUpgradeClosed() {
    try { return storage?.getItem(UPGRADE_CLOSED_KEY) ?? ''; } catch { return ''; }
  }

  function set(patch: Partial<State>, saveDraft = true) {
    const edited = patch.drafts || patch.draftAttachments || patch.heldDrafts;
    const changed = leaving && handsOver && (saveDraft && edited || 'view' in patch);
    const draftAttachments = patch.draftAttachments;
    const attachments = draftAttachments && Object.fromEntries(Object.entries(draftAttachments)
      .map(([key, rows]) => [key, rows.filter(isPhoto)]));
    state = { ...state, ...patch, ...(attachments && { attachments }) };
    if (edited && saveDraft && state.phase === 'home' && !state.external) {
      state.draftStorageError = !keepFileDrafts();
    }
    if (changed) client?.hand(handover());
    if (awaitedBuild !== undefined && !renewCheck) {
      renewCheck = true;
      // After the change is complete: one change can take more than one step.
      queueMicrotask(() => {
        renewCheck = false;
        renew();
      });
    }
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  // Who holds a room's mark follows the state of the commanded conversations: read again when one changes, opens or closes (WEB-33).
  const heldStates = new Map<string, string>();
  listeners.add(() => {
    for (const [project, rights] of Object.entries(state.rights)) {
      if (!rights.external || !rights.commanded.length || !rightsLoads.has(project)) { heldStates.delete(project); continue; }
      const records = state.places[roomStream(project)]?.records ?? {};
      const seen = rights.commanded.map((id) => `${id}:${records[id]?.open}:${records[id]?.state}`).join(' ');
      if (heldStates.get(project) === seen) continue;
      const first = !heldStates.has(project);
      heldStates.set(project, seen);
      if (!first) void loadRights(project);
    }
  });

  function seenId(stream: string) {
    if (!seen.has(stream)) {
      let id = 0;
      try { id = Number(storage?.getItem(`hyper:seen:${stream}`)) || 0; } catch { /* Storage may be unavailable. */ }
      seen.set(stream, id);
    }
    return seen.get(stream) ?? 0;
  }

  function markRead(stream: string) {
    const id = results.get(stream) ?? 0;
    if (id <= seenId(stream)) return;
    seen.set(stream, id);
    keep(`hyper:seen:${stream}`, String(id));
  }

  // Only up: the journal replays earlier states. Returns whether it is a newer one.
  function raiseResult(stream: string, id: number | null | undefined) {
    if (!id || id <= (results.get(stream) ?? 0)) return false;
    results.set(stream, id);
    return true;
  }

  function showResults() {
    if (state.view) markRead(state.view.stream);
    updateUnread();
  }

  // An ordinary answer has no notice (WEB-4): the list tells the room's last result.
  function takeRoomResults() {
    for (const { id, result } of state.rooms) raiseResult(roomStream(id), result);
    showResults();
  }

  function updateUnread() {
    set({ unread: Object.fromEntries(state.rooms.map(({ id }) => {
      const stream = roomStream(id);
      return [id, (results.get(stream) ?? 0) > seenId(stream)];
    })) });
  }

  function disconnect() {
    stopEvents?.();
    stopEvents = undefined;
    statusRequests.clear();
  }

  // What a page does by itself in one session: the waiting poll and the watch for the owner's actions.
  function release() {
    clearTimeout(pollTimer);
    clearTimeout(touchTimer);
    touchTimer = undefined;
    watch(false);
  }

  function watch(on: boolean) {
    for (const type of ACTIONS) page?.[on ? 'addEventListener' : 'removeEventListener'](type, onAction, true);
    page?.[on ? 'addEventListener' : 'removeEventListener']('visibilitychange', onVisibility);
  }

  function sendTouch() {
    clearTimeout(touchTimer);
    touchTimer = undefined;
    const sentAt = touchedAt = clock();
    const current = generation;
    void ask(() => transport.post(externalRoutes.touch.path, {})).then((answer) => {
      if (!answer.ok && answer.status === 0 && current === generation && touchedAt === sentAt) touchedAt = -Infinity;
    });
  }

  function onVisibility() {
    if (page?.visibilityState === 'hidden' && touchTimer !== undefined) sendTouch();
  }

  // Only trusted actions schedule a report; elapsed time alone does not.
  function onAction({ isTrusted }: Event) {
    if (!isTrusted) return;
    const remaining = EXTERNAL_PAGE.touchMs - (clock() - touchedAt);
    if (remaining <= 0) sendTouch();
    else if (touchTimer === undefined) touchTimer = setTimeout(sendTouch, remaining);
  }

  // In an external session there is nothing to pair: a refusal says the session ended.
  function unpair() {
    if (state.external) leave('ended');
    else clear({ phase: 'pair', external: null });
  }

  function leave(notice: ExternalMode['notice']) {
    // Without a session the external page shows nothing of the server, the chosen theme included (WEB-15).
    serverTheme = THEMES.default;
    clear({ phase: 'external', external: externalMode({ notice }) });
    // A session that ended by its idle time may be reconnected: the session answer says so (WEB-52).
    if (notice === 'ended') void readOffer(generation);
  }

  async function readOffer(current: number) {
    let session: Session;
    try {
      session = await transport.get<Session>(routes.session.path);
    } catch { return; }
    const mode = state.external;
    if (current !== generation || state.phase !== 'external' || mode?.state !== 'none') return;
    set({ external: { ...mode, reconnect: readMode(session).reconnect } });
  }

  // Everything read or typed in a pairing or a session leaves the store with it.
  function clear(next: Pick<State, 'phase' | 'external'>) {
    generation++;
    omakaseTelling.clear();
    awaitedBuild = undefined;
    client?.forget();
    release();
    disconnect();
    cursor = 0;
    resetOutbox();
    stopUploads();
    forgetFileDrafts();
    results.clear();
    noticeMarks = null;
    single = true;
    forgetConversations();
    forgetLive();
    for (const collection of [opened, told, staged, imageQueues, rightsLoads, kitLoads, kitWatched]) collection.clear();
    accountsLoad = domainLoad = externalLoad = hostLoad = undefined;
    models.clear();
    set({ ...next, connection: 'lost', rooms: [], view: null, unread: {},
      places: {}, histories: {}, past: {}, conversationMarks: null, tabErrors: {}, drafts: {}, heldDrafts: {}, pairError: null, pairing: false, sending: false, sendError: false, messageErrors: {}, outbox: {}, sentMessages: {}, pressed: {}, pressErrors: {}, conversations: {}, conversationErrors: {}, notices: [], unreadNotices: [],
      attachments: {}, draftAttachments: {}, draftStorageError: false, preparing: {}, imageIssues: {}, sheet: null, yammy: {}, yammyStopping: {}, yammyStopErrors: {}, modelChoices: {},
      kits: {}, kitResults: {}, kitStarting: {}, kitRefusals: {}, kitTools: {},
      accounts: null, accountsError: false, rights: {}, rightsErrors: {}, live: {}, publishes: {}, letters: {}, inboxCounts: {}, learned: {},
      domain: null, domainError: false, domainProgress: null, externalAccess: null, externalAccessError: false,
      externalHost: null, externalHostError: false,
      ownerScreens: [], additions: null, additionsError: false, memory: null, memoryError: null, version: null,
      upgrade: null, tools: null, upgradeStarting: false, upgradeRefusal: null, move: null,
      theme: serverTheme, themePending: false, themeError: null });
  }

  const omakaseListeners = new Set<(stream: string, data: unknown) => void>();

  function onEvent(event: ServerEvent) {
    cursor = event.id;
    if (event.kind === 'rooms') void refreshRooms();
    if (event.kind === 'accounts' && accountsLoad) void loadAccounts();
    if (event.kind === 'rights') onRights(event.data);
    // The transport's event type does not name this kind.
    if ((event.kind as string) === 'live') onLive(event.stream, (event as { data?: { change?: unknown } }).data?.change);
    // The transport's event type does not name this kind either. The journal replays old changes, so the event only says
    // that there is something to read.
    if ((event.kind as string) === 'kit') {
      const id = (event as { data?: { id?: unknown } }).data?.id;
      if (typeof id === 'string') void loadKit(id);
    }
    // Nor this one, for the same reason.
    if ((event.kind as string) === 'publish') onPublish(event.stream);
    if ((event.kind as string) === 'letter') onLetter(event.stream);
    if (event.kind === 'domain') onDomain(event.data);
    // The transport's event type does not name this kind either.
    if ((event.kind as string) === 'external') onExternal((event as { data?: unknown }).data);
    if (event.kind === 'owner') void loadOwner();
    if (event.kind === 'omakase') for (const tell of omakaseListeners) tell(event.stream, event.data);
    // The transport's event type does not name this kind either.
    if ((event.kind as string) === 'theme') {
      const theme = readTheme((event as { data?: unknown }).data);
      if (theme) takeTheme(theme);
    }
    // Nor this one.
    if ((event.kind as string) === 'model') {
      const { stream, conversation } = event;
      models.changed(conversation ? conversationKey(stream, conversation) : stream);
    }
    // The transport's event type does not name this kind of the contract.
    if ((event.kind as string) === 'upgrade') onUpgrade(event.data);
    if ((event.kind as string) === 'tools') onTools((event as { data?: unknown }).data);
    if ((event.kind as string) === 'move') onMove((event as { data?: unknown }).data);
    if (event.kind === 'conversations') onConversation(event.stream, event.data);
    if (event.kind === 'frame' && event.data) {
      if (single) takeFrame(event.stream, event, true);
      // One of an earlier version names none. It is older than every page.
      else if (event.conversation) onConversationFrame(conversationKey(event.stream, event.conversation), event);
    }
    if (event.kind === 'notice' && event.stream === lobbyStream && event.data) {
      addNotices([event]);
    }
  }

  // `shown`: it changes what is shown of the conversation. A page that was read holds the earlier ones.
  // `early`: its page told it already, and whether it settled a message then. It settles one once.
  function takeFrame(key: string, event: FrameEvent, shown: boolean, early?: boolean) {
    const { data, at } = event;
    const before = state.conversations[key] ?? emptyConversation;
    const conversation = shown ? reduceConversation(before, data, Date.parse(at ?? '') || Date.now()) : before;
    if (!early) receiveMessage(key, event, conversation, early === undefined ? 'stream' : 'again', shown);
    forgetPresses(key, (press) => answersPress(data, press));
    // A new engine speaks the CLI's language again.
    if (data.type === 'ready') told.delete(key);
    if (state.sheet?.stream === key) onSheetFrame(data, conversation);
    onYammyFrame(key, data);
  }

  function onConversationFrame(key: string, event: FrameEvent) {
    const page = pages.get(key);
    if (page?.buffer) page.buffer.push(event);
    else if (page) showFrame(key, page, event);
  }

  function showFrame(key: string, page: Loaded, event: FrameEvent) {
    const { id, data } = event;
    const newer = id > page.last;
    page.last = Math.max(page.last, id);
    // An engine that opens tells the saved history. The page has it, and more.
    const known = data.type === 'history' && data.messages.length > 0;
    const early = page.early?.get(id);
    page.early?.delete(id);
    takeFrame(key, event, newer && !known, early);
    if (!newer) return;
    if (data.type === 'ready') opened.add(key);
    if (data.type === 'history' && !data.messages.length && !state.conversations[key]?.messages.length) {
      Object.assign(page, { turns: [], next: null });
      set({ histories: { ...state.histories, [key]: { page: 'ready', earlier: 'none' } } });
    }
  }

  function addNotices(items: NoticeItem[]) {
    const incoming = items.flatMap((item) => {
      const notice = 'data' in item ? { ...item.data, id: item.id, at: item.data?.at ?? item.at } : item;
      return typeof notice.summary === 'string' ? [notice] : [];
    });
    const key = (notice: Notice) => notice.id ?? JSON.stringify([notice.project?.id, notice.at, notice.kind, notice.summary]);
    const notices = [...new Map([...incoming, ...state.notices].map((notice) => [key(notice), notice])).values()]
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || (b.id ?? 0) - (a.id ?? 0));
    set({ notices, unreadNotices: noticeMarks ? notices.filter((notice) => !noticeIsRead(noticeMarks!, notice)) : [] });
    // A notice of a project is a result of its room.
    for (const { id, project, omakase } of incoming) if (project && !omakase) raiseResult(roomStream(project.id), id);
    showResults();
  }

  async function loadNotices() {
    const current = generation;
    try {
      const data = await transport.get<NoticeItem[] | { notices: NoticeItem[] }>(routes.notices.path);
      if (current === generation) {
        const notices = Array.isArray(data) ? data : data?.notices;
        if (Array.isArray(notices)) {
          if (!noticeMarks) {
            let saved: NoticeMarks | null = null;
            if (!state.external) {
              try { saved = parseNoticeMarks(storage?.getItem(NOTICE_READ_KEY)); } catch { /* Unavailable storage. */ }
            }
            const ids = notices.map((item) => item.id).filter((id): id is number => typeof id === 'number');
            noticeMarks = saved ?? { before: Math.max(0, ...ids), read: [] };
            if (!saved) keep(NOTICE_READ_KEY, JSON.stringify(noticeMarks));
          }
          addNotices(notices);
        }
      }
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      // No event brings the earlier ones.
      else if (!(error instanceof HttpError && error.status === 404)) later(() => void loadNotices());
    }
  }

  const progress = createRecordReads(transport, () => {
    const current = generation;
    return () => { if (current === generation) unpair(); };
  });

  const exhibits = createExhibitReads(transport, () => {
    const current = generation;
    return () => { if (current === generation) unpair(); };
  });

  const releases = createReleaseReads(transport, () => {
    const current = generation;
    return () => { if (current === generation) unpair(); };
  });

  // Journal events may predate the current room snapshot after a restart.
  async function refreshRooms(reconnected = false) {
    if (roomRefresh?.generation === generation) {
      roomRefresh.pending = true;
      roomRefresh.reconnected ||= reconnected;
      return;
    }
    const refresh = { generation, pending: false, reconnected };
    roomRefresh = refresh;
    try {
      do {
        refresh.pending = false;
        const response = await transport.get<Room[] | { rooms: Room[] }>(routes.rooms.path);
        if (refresh.generation !== generation) return;
        if (!refresh.pending) {
          const before = state.rooms;
          set({ rooms: roomList(response) });
          takeYammyEnds(before);
          takeRoomResults();
          if (refresh.reconnected) void refreshRunStatus();
        }
      } while (refresh.pending && refresh.generation === generation);
    } catch (error) {
      if (refresh.generation === generation && error instanceof HttpError && error.status === 401) unpair();
    } finally {
      if (roomRefresh === refresh) roomRefresh = undefined;
    }
  }

  // No frame tells the end of a Yammy proposal or run, so the room's state answers its Stop.
  function takeYammyEnds(before: Room[]) {
    const runBy = (rooms: Room[], id: string) => runOf(rooms.find((room) => room.id === id));
    // The press of one proposal ends with it, also when the next one has begun already.
    for (const room of before) {
      for (const { conversation, state: work } of runOf(room)?.proposals ?? []) {
        const key = conversationKey(roomStream(room.id), conversation);
        if (work === 'working' && !yammyRunOf(key)) forgetPresses(key, (press) => press === 'stopRun');
      }
    }
    // A run is told from the next one by its time limit.
    for (const id of new Set([...Object.keys(state.yammyStopping), ...Object.keys(state.yammyStopErrors)])) {
      const run = runBy(state.rooms, id);
      if (run && run.deadline === runBy(before, id)?.deadline) continue;
      set({ yammyStopping: without(state.yammyStopping, id), yammyStopErrors: without(state.yammyStopErrors, id) });
    }
    // An empty sheet shows a run at work. Without one it would wait for a setup that nobody asked for.
    for (const [key, { pending, info, error, choices }] of Object.entries(state.yammy)) {
      if (pending !== undefined || info || error || choices) continue;
      const { stream } = splitKey(key);
      if (!runOf(state.rooms.find((room) => roomStream(room.id) === stream))) closeYammy(key, true);
    }
  }

  // A server without a route has nothing of that kind. Undefined: the list could not be read.
  async function readOwnerList<T>(path: string, key: string, read: (entry: Record<string, unknown>) => T | undefined) {
    const current = generation;
    try {
      return readList(await transport.get(path), key, read);
    } catch (error) {
      if (!(error instanceof HttpError)) return undefined;
      if (error.status === 401 && current === generation) unpair();
      return error.status === 404 ? [] : undefined;
    }
  }

  // The owner's screens and additions. Replayed events share one more read instead of one each.
  async function loadOwner() {
    if (state.phase !== 'home' || state.external) return;
    if (ownerRefresh?.generation === generation) {
      ownerRefresh.pending = true;
      return;
    }
    const refresh = { generation, pending: false };
    ownerRefresh = refresh;
    try {
      do {
        refresh.pending = false;
        const [screens, additions] = await Promise.all([
          readOwnerList(routes.ownerScreens.path, 'screens', readScreen),
          readOwnerList(routes.additions.path, 'additions', readAddition),
        ]);
        if (refresh.generation !== generation) return;
        if (refresh.pending) continue;
        const gone = screens && state.view?.screen === 'owner' && !screens.some(({ id }) => id === state.view?.screenId);
        set({
          ...(screens ? { ownerScreens: screens } : {}),
          ...(additions ? { additions } : {}),
          additionsError: !additions,
          ...(gone ? { view: null } : {}),
        });
      } while (refresh.pending && refresh.generation === generation);
    } finally {
      if (ownerRefresh === refresh) ownerRefresh = undefined;
    }
  }

  function subscribeEvents() {
    const current = generation;
    stopEvents = transport.events([], cursor, onEvent, (connection) => {
      if (current !== generation) return;
      if (connection === 'unpaired') unpair();
      else {
        const reconnected = connection === 'online' && state.connection === 'lost';
        set({ connection: connection === 'connecting' && state.connection === 'lost' ? 'lost' : connection });
        if (connection === 'lost') {
          statusRequests.clear();
          for (const telling of omakaseTelling.values()) telling.next = undefined;
          // Nothing is read while the device is offline. After reconnecting every one is read at once.
          forgetFailedReads();
          for (const message of posted.values()) message.cut = true;
          for (const press of livePresses.values()) press.cut = true;
          cutPublishPresses();
          cutLetterPresses();
          if (state.themePending) {
            // The answer may never come: the server's theme is read after reconnecting.
            themeRequest++;
            set({ theme: serverTheme, themePending: false });
          }
          // No press stays in progress: the conversation the server sends after reconnecting decides.
          set({ pressed: {}, kitStarting: {}, yammyStopping: {} });
          for (const creation of creations.values()) creation.request = undefined;
          for (const [stream, id] of posting) {
            cancelSettlement(stream);
            const entry = state.outbox[stream]?.find((message) => message.id === id);
            // Its frame came before the answer, which may never come now.
            if (!entry) confirmMessage(stream, id);
            // Also one whose photos were still on their way: that request may never end either.
            else changeMessage(stream, id, 'unsure');
          }
        }
        if (reconnected) {
          // The server can have restarted, with new engines.
          for (const stream of told.keys()) told.set(stream, undefined);
          for (const stream of Object.keys(state.outbox)) {
            const id = posting.get(stream);
            if (id === undefined) void postNextMessage(stream);
            else if (state.outbox[stream].some((entry) => entry.id === id && entry.state === 'unsure')) {
              settleAfterReconnect(stream, id);
            }
          }
          void refreshRooms(true);
          refreshConversations();
          void loadOwner();
          void loadTheme();
          // The server can have restarted as another version, and an upgrade can have ended meanwhile.
          void loadVersion();
          void loadBuild();
          void loadUpgrade();
          void loadMove();
          if (state.view?.id) {
            void loadRights(state.view.id);
            void loadPublishes(state.view.id);
            void loadLetters(state.view.id);
          }
          for (const id of new Set([...kitWatched, ...Object.keys(state.kits)])) void loadKit(id);
          if (state.view && !state.view.screen) loadModel(shownKey(state, state.view.stream));
        }
      }
    });
    if (current !== generation) disconnect();
  }

  const readRooms = async () => roomList(await transport.get<Room[] | { rooms: Room[] }>(routes.rooms.path));

  // The first list of tabs that can be read. Every list tells the same place in the events, so a room's does as well
  // when the lobby's cannot be read or is not in reach. 'none': there is no place to ask.
  async function findStart(current: number, lobby: boolean): Promise<{ stream: string; list: ConversationList } | 'single' | 'none' | 'failed'> {
    if (lobby) {
      const list = await findConversations(lobbyStream);
      if (list) return list === 'single' ? list : { stream: lobbyStream, list };
    }
    if (current !== generation) return 'failed';
    const streams = (await readRooms()).map(({ id }) => roomStream(id));
    let missing = 0;
    for (const stream of streams) {
      if (current !== generation) return 'failed';
      const list = await findConversations(stream);
      if (typeof list === 'object') return { stream, list };
      if (list) missing++;
    }
    if (lobby) return 'failed';
    if (!streams.length) return 'none';
    // One room can be gone by now. Only a server without the route has the list of none.
    return missing === streams.length ? 'single' : 'failed';
  }

  async function loadHome(current: number) {
    try {
      const lobby = !state.external || state.external.lobby;
      // The tabs come before everything that is kept here, with the place the events are followed from: nothing falls
      // between them. The rooms may have been read to ask for their tabs, and are read again.
      const found = await findStart(current, lobby);
      if (current !== generation) return;
      if (found === 'failed') {
        // From the first event on it would be sent the whole journal (WEB-47).
        set({ phase: 'unavailable' });
        later(() => { if (current === generation) void loadHome(current); });
        return;
      }
      const rooms = await readRooms();
      if (current !== generation) return;
      single = found === 'single';
      // A server that tells no place sends its events from the first one on.
      if (typeof found === 'object') cursor = found.list.at ?? cursor;
      forgetConversations();
      set({ phase: 'home', rooms, connection: 'connecting', places: {}, histories: {}, past: {} });
      takeRoomResults();
      if (!single) {
        readConversationMarks();
        // An external session without the lobby has no list of it.
        if (lobby && typeof found === 'object') {
          enter(lobbyStream, found.stream === lobbyStream ? found.list : undefined);
          void loadLastClosed();
        }
      }
      takeHandover(rooms);
      void loadNotices();
      subscribeEvents();
      if (state.external) {
        touchedAt = -Infinity;
        watch(true);
      }
      void loadOwner();
      void loadTheme();
      void loadVersion();
      void loadUpgrade();
      void loadMove();
      // An install or update that works now: its room says what changed when it ends.
      for (const room of rooms) if (heldKit(room)) void loadKit(room.id);
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ phase: 'unavailable' });
    }
  }

  // Another build than the server's shows the other version's screens (WEB-47). True when the page leaves now.
  function meetBuild(session: Session) {
    if (leaving) return false;
    const isExternal = session.plane === 'external';
    // Only a paired device and an open session are told the build. For them a missing one is an earlier server's.
    const isTold = isExternal ? session.state === 'active' : session.paired;
    awaitedBuild = client?.meet(isTold ? session.build ?? UNNAMED_BUILD : undefined, !isExternal);
    // An external session leaves nothing typed on the device (WEB-31).
    handsOver = !isExternal && awaitedBuild !== UNNAMED_BUILD;
    tooLarge = undefined;
    return renew();
  }

  function renew() {
    if (awaitedBuild === undefined || !client) return false;
    // Without a connection the browser would show its error page. After reconnecting the build is read again.
    if (state.phase === 'home' && state.connection !== 'online') return false;
    if (isUnsettled() || tooLarge === state.draftAttachments) return false;
    const typed = handover();
    const isTyped = Object.keys(typed.drafts).length > 0 || Object.keys(typed.attachments).length > 0
      || Object.values(state.draftAttachments).some((rows) => rows.length) || Object.keys(state.heldDrafts).length > 0;
    // Before home, what an earlier reload handed over still waits there.
    if (!handsOver && (isTyped || client.handedOver())) return false;
    if (handsOver && !awaitedBuild.endsWith(FILE_DRAFT_BUILD_SUFFIX)) {
      const hasFiles = wholeDrafts().some(([, { photos }]) => photos.some((item) => !isPhoto(item)));
      if (hasFiles || (state.phase !== 'home' && keptFileDrafts().size)) return false;
    }
    if (handsOver && !keepFileDrafts()) {
      if (!state.draftStorageError) set({ draftStorageError: true });
      return false;
    }
    const early = state.phase !== 'home' && !isTyped;
    if (!client.renew(awaitedBuild, handsOver && !early ? typed : undefined)) {
      tooLarge = state.draftAttachments;
      return false;
    }
    awaitedBuild = undefined;
    leaving = true;
    // What is typed from here on would be lost: nothing can be typed or attached until the new page comes.
    if (!handsOver) set({ phase: 'loading' });
    return true;
  }

  // Only this page knows of these, and each ends by itself or by the owner.
  function isUnsettled() {
    return Object.values(state.outbox).some((entries) => entries.length) || Object.values(state.preparing).some((count) => count > 0)
      || Object.values(state.pressed).some((keys) => keys.length) || creations.size > 0 || takenBackHere.size > 0
      || Boolean(state.sheet) || Boolean(state.view && state.yammy[shownKey(state, state.view.stream)]);
  }

  function wholeDrafts() {
    const keys = [...new Set([state.drafts, state.draftAttachments, state.heldDrafts].flatMap((record) => Object.keys(record)))];
    return keys.map((key) => [key, joinDrafts(draftOf(key), state.heldDrafts[key])] as const);
  }

  function handover(): Handover {
    // Mixed drafts are already kept together in file draft storage. Older clients can reload only after those drafts are gone.
    const whole = wholeDrafts().filter(([, draft]) => !hasFileRows(draft));
    return {
      view: state.view,
      drafts: Object.fromEntries(whole.flatMap(([key, { text }]) => text ? [[key, text]] : [])),
      attachments: Object.fromEntries(whole.flatMap(([key, { photos }]) => {
        const images = photos.filter(isPhoto);
        return images.length ? [[key, images]] : [];
      })),
    };
  }

  function hasFileRows({ photos }: Draft) {
    return photos.some((row) => !isPhoto(row));
  }

  function forgetFileDrafts() {
    hasFileDrafts = false;
    try { fileDraftStorage?.removeItem(FILE_DRAFTS_KEY); } catch { /* Storage may be unavailable. */ }
  }

  function keepFileDrafts() {
    const drafts = wholeDrafts().filter(([, draft]) => hasFileRows(draft));
    if (!drafts.length) {
      if (hasFileDrafts) forgetFileDrafts();
      return true;
    }
    try {
      const text = JSON.stringify(drafts);
      fileDraftStorage?.setItem(FILE_DRAFTS_KEY, text);
      hasFileDrafts = true;
      return fileDraftStorage?.getItem(FILE_DRAFTS_KEY) === text;
    } catch { return false; }
  }

  function keptFileDrafts(): Map<string, Draft> {
    try {
      const stored: unknown = JSON.parse(fileDraftStorage?.getItem(FILE_DRAFTS_KEY) ?? 'null');
      if (Array.isArray(stored)) {
        hasFileDrafts = true;
        return new Map(stored.flatMap((entry) => {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1]?.text !== 'string') return [];
          return [[entry[0], { text: entry[1].text, photos: readDraftAttachments(entry[1].photos) }]];
        }));
      }
    } catch { /* A saved draft is optional. */ }
    return new Map();
  }

  // What the page before the reload held. A place that is gone, or not in reach, takes nothing.
  function takeHandover(rooms: Room[]) {
    if (state.external) return;
    const kept = client?.handedOver();
    const files = keptFileDrafts();
    client?.forget();
    const inReach = (stream: string) => stream === lobbyStream || rooms.some(({ id }) => roomStream(id) === stream);
    const keys = new Set([...Object.keys(kept?.drafts ?? {}), ...Object.keys(kept?.attachments ?? {}), ...files.keys()]);
    for (const key of keys) {
      const { stream, id } = splitKey(key);
      if (!inReach(stream)) continue;
      // A temporary id was the earlier page's own.
      const target = single ? stream : isTemporary(id) ? keyOf(stream) : keyOf(key);
      const prior = files.get(key) ?? { text: kept?.drafts[key] ?? '', photos: kept?.attachments[key] ?? [] };
      const interrupted = prior.photos.some((item) => 'status' in item && item.status === 'interrupted');
      set({
        ...draftPatch(target, joinDrafts(prior, draftOf(target))),
        ...(interrupted && { messageErrors: { ...state.messageErrors,
          [target]: state.lang === 'ko' ? '끝나지 않은 업로드가 있습니다. 파일을 다시 선택하세요.' : 'An upload was interrupted. Pick the file again.',
        } }),
      }, false);
    }
    const draftStorageError = !keepFileDrafts();
    if (draftStorageError !== state.draftStorageError) set({ draftStorageError });
    const view = kept?.view as View | null;
    if (view && !state.view && (view.id === undefined || rooms.some(({ id }) => id === view.id))) navigate(view);
  }

  // The server can have come back as another version. Every plane tells its build with the session.
  async function loadBuild() {
    if (!client?.known) return;
    const current = generation;
    try {
      const session = await transport.get<Session>(routes.session.path);
      if (current === generation) meetBuild(session);
    } catch {
      if (current === generation && state.connection === 'online') later(() => { if (current === generation) void loadBuild(); });
    }
  }

  async function start() {
    const current = ++generation;
    release();
    disconnect();
    set({ phase: 'loading' });
    try {
      const session = await transport.get<Session>(routes.session.path);
      if (current !== generation) return;
      cliLanguage = language(session.language);
      // The external page follows the session answer alone.
      set({ lang: session.plane === 'external' ? cliLanguage : chosen ?? cliLanguage, dev: session.instance === 'dev' });
      if (meetBuild(session)) return;
      if (session.plane === 'external') await applyMode(current, readMode(session));
      else if (session.paired) await loadHome(current);
      else {
        const theme = readTheme(session);
        if (theme) takeTheme(theme);
        unpair();
      }
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ phase: 'unavailable' });
    }
  }

  async function applyMode(current: number, next: ExternalMode) {
    if (next.state === 'active') {
      set({ phase: 'loading', external: next });
      await loadHome(current);
      return;
    }
    client?.forget();
    const unapproved = next.state === 'none' && state.external?.state === 'waiting';
    serverTheme = THEMES.default;
    set({ phase: 'external', external: unapproved ? externalMode({ notice: 'unapproved', reconnect: next.reconnect }) : next, theme: serverTheme });
    // The server never counts this request as the owner's action.
    if (next.state === 'waiting') poll(current);
  }

  function poll(current: number) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void readWaiting(current), EXTERNAL_PAGE.pollMs);
  }

  async function readWaiting(current: number) {
    let session: Session;
    try {
      session = await transport.get<Session>(routes.session.path);
    } catch {
      if (current === generation) poll(current);
      return;
    }
    if (current !== generation || meetBuild(session)) return;
    await applyMode(current, readMode(session));
  }

  /** With a code, or without one as a device the session answer offers Reconnect to. */
  async function enterExternal(code?: string) {
    const mode = state.external;
    if (state.phase !== 'external' || mode?.state !== 'none' || mode.entering || mode.reconnecting) return;
    const reconnect = code === undefined;
    if (reconnect && !mode.reconnect) return;
    const current = generation;
    set({ external: externalMode({ reconnect: mode.reconnect, ...(reconnect ? { reconnecting: true } : { entering: true }) }) });
    let answer: { confirm?: string } | undefined;
    try {
      answer = reconnect ? await transport.post(externalRoutes.reconnect.path, {}) : await transport.post(externalRoutes.enter.path, { code });
    } catch (error) {
      if (current !== generation) return;
      const refused = error instanceof HttpError ? error : undefined;
      set({ external: externalMode({
        // A refused reconnect request is of a device that may not reconnect. Another failure leaves the offer.
        reconnect: mode.reconnect && !(reconnect && refused?.status === 403),
        error: {
          status: refused?.status ?? 0, refusal: refused ? refusalText(refused) : '', reconnect,
          triesLeft: (refused?.data as { triesLeft?: number } | null | undefined)?.triesLeft,
        },
      }) });
      return;
    }
    if (current !== generation) return;
    set({ external: externalMode({ state: 'waiting', confirm: answer?.confirm ?? '' }) });
    await readWaiting(current);
  }

  /** Resolves to false when the server did not hear it: the session is then still open. */
  async function logout() {
    if (!state.external) return false;
    const current = generation;
    try {
      await transport.post(externalRoutes.logout.path, {});
    } catch (error) {
      if (current === generation && !(error instanceof HttpError && error.status === 401)) return false;
    }
    if (current === generation) leave(null);
    return true;
  }

  async function pair(code: string) {
    if (state.pairing || state.phase !== 'pair') return;
    const current = generation;
    set({ pairing: true, pairError: null });
    try {
      const response = await transport.post<PairResult>(routes.pair.path, { code });
      if (current !== generation) return;
      if (response?.paired === false || response?.error) set({ pairError: response });
      else await loadHome(current);
    } catch (error) {
      if (current === generation) set({ pairError: error instanceof HttpError ? (error.data ?? {}) as PairResult : {} });
    } finally {
      if (current === generation) set({ pairing: false });
    }
  }

  async function refreshRunStatus() {
    const view = state.view;
    if (state.dev || !view?.id || state.connection !== 'online') return;
    const key = shownKey(state, view.stream);
    if (statusRequests.has(key)) return;
    const room = roomOf(key);
    const conversation = state.conversations[key];
    if (!room || (!conversation?.run && !(conversation?.active && room.state === 'idle'))) return;
    const current = generation;
    const request = Symbol();
    statusRequests.set(key, request);
    try {
      await postTo(key, { type: 'runStatus' });
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else if (statusRequests.get(key) === request && state.view === view) set({ sendError: true });
    } finally {
      if (statusRequests.get(key) === request) statusRequests.delete(key);
    }
  }

  // Posts one frame outside the composer: no send lock and no composer error.
  async function deliver(stream: string, frame: InputFrame) {
    if (state.phase !== 'home' || state.dev) return false;
    const current = generation;
    try {
      const made = creationOf(stream);
      if (made && !await made) return false;
      if (current !== generation) return false;
      await postTo(realKey(stream), frame);
      return current === generation;
    } catch (error) {
      if (current === generation && error instanceof HttpError && error.status === 401) unpair();
      return false;
    }
  }

  // Best effort: the engine's own notices and previews follow the chosen language.
  async function tell(stream: string) {
    const lang = state.lang;
    const current = generation;
    if (await deliver(stream, { type: 'language', language: lang }) && current === generation) told.set(stream, lang);
  }

  // The rooms whose omakase work is being told a language, each with the choice made meanwhile.
  const omakaseTelling = new Map<string, { next?: Language }>();

  // Best effort (WEB-68): a choice that could not be sent is not sent later, since another device may have chosen since.
  async function tellOmakase(project: string, lang: Language) {
    const running = omakaseTelling.get(project);
    if (running) {
      running.next = lang;
      return;
    }
    const telling: { next?: Language } = { next: lang };
    omakaseTelling.set(project, telling);
    while (telling.next && canPost() && omakaseWorks(state.rooms.find(({ id }) => id === project)?.omakase)) {
      const language = telling.next;
      telling.next = undefined;
      await ask(() => transport.post(omakaseLanguagePath(project), { language }), () => true);
      // Another session began meanwhile.
      if (omakaseTelling.get(project) !== telling) return;
    }
    omakaseTelling.delete(project);
  }

  const canPost = () => state.phase === 'home' && !state.dev && !leaving && state.connection === 'online';

  // The conversations of the lobby and of each room (WEB-39).

  const isRead = (key: string) => single || Boolean(pages.get(key)?.ready);
  const isViewed = (key: string) => {
    const { view } = state;
    return Boolean(view && !view.screen && shownKey(state, view.stream) === key);
  };
  // Its page is needed: it is on the screen, or a message waits for it.
  const isWanted = (key: string) => isViewed(key) || Boolean(state.outbox[key]?.length);
  const isBehind = (key: string) => Boolean(pages.get(key)?.buffer);
  const roomOf = (key: string) => {
    const { stream } = splitKey(key);
    return conversationRoom(state, state.rooms.find(({ id }) => roomStream(id) === stream), key);
  };
  const yammyRunOf = (key: string) => {
    const { stream, id } = splitKey(key);
    return runIn(state.rooms.find((room) => roomStream(room.id) === stream), id);
  };
  const realKey = (key: string) => moved.get(key) ?? key;

  function keyOf(stream: string) {
    const key = realKey(stream);
    if (single || state.phase !== 'home' || splitKey(key).id !== undefined) return key;
    enter(key);
    return shownKey(state, key);
  }
  const inConversation = (view: View): View => ({ ...view, stream: keyOf(view.stream) });

  function postTo(key: string, frame: InputFrame) {
    const { stream, id } = splitKey(key);
    return transport.post<unknown>(framePath(stream), id === undefined ? frame : { ...frame, conversation: id });
  }

  // Asked again later, while the page waits for it.
  function later(run: () => void) {
    const timer = setTimeout(() => {
      retries.delete(timer);
      run();
    }, OUTBOX.settleMs);
    retries.add(timer);
  }

  function forgetFailedReads() {
    for (const { timer } of failedReads.values()) clearTimeout(timer);
    failedReads.clear();
  }

  // Each try waits twice as long as the one before, up to a ceiling.
  function readAgain(key: string) {
    if (state.connection === 'lost') return;
    const count = failedReads.get(key)?.count ?? 0;
    const timer = setTimeout(() => {
      failedReads.set(key, { count: count + 1 });
      if (pages.get(key)?.ready || isWanted(key)) void loadPage(key);
    }, Math.min(READ.firstMs * 2 ** count, READ.mostMs));
    failedReads.set(key, { count, timer });
  }

  function forgetConversations() {
    forgetFailedReads();
    for (const timer of retries) clearTimeout(timer);
    for (const { retry, resolve } of creations.values()) {
      clearTimeout(retry);
      resolve(false);
    }
    for (const collection of [retries, creations, tabLoads, pages, moved]) collection.clear();
  }

  function readConversationMarks() {
    if (state.external) return;
    try {
      set({ conversationMarks: parseConversationMarks(storage?.getItem(CONVERSATION_READ_KEY)) });
    } catch { /* Storage may be unavailable. */ }
  }

  function setMarks(conversationMarks: ConversationMarks) {
    set({ conversationMarks });
    keep(CONVERSATION_READ_KEY, JSON.stringify(conversationMarks));
  }

  // What is on the screen is read.
  function markShown(stream: string) {
    const key = shownKey(state, stream);
    const record = recordOf(state, key);
    if (!record || !state.conversationMarks || !isViewed(key)) return;
    const marks = markConversationRead(state.conversationMarks, record);
    if (marks !== state.conversationMarks) setMarks(marks);
  }

  function changePlace(stream: string, change: (place: Place) => Partial<Place>) {
    const place = state.places[stream];
    if (place) set({ places: { ...state.places, [stream]: { ...place, ...change(place) } } });
  }

  function keepRecord(stream: string, record: ConversationRecord) {
    changePlace(stream, ({ records }) => ({ records: { ...records, [record.id]: record } }));
    markShown(stream);
  }

  // The list of a place says which kind of server this is. Undefined: it has the routes, and there is no list yet.
  async function findConversations(stream: string): Promise<ConversationList | 'single' | undefined> {
    try {
      return readConversationList(await transport.get(openTabsPath(stream))) ?? 'single';
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) throw error;
      return error instanceof HttpError && error.status === 404 ? 'single' : undefined;
    }
  }

  // A temporary conversation takes the draft and the messages until the server's tabs are known.
  function enter(stream: string, list?: ConversationList) {
    if (state.places[stream]) return;
    const id = temporaryId(++temporaries);
    set({ places: { ...state.places, [stream]: {
      listed: false, records: { [id]: emptyRecord(id, new Date(clock()).toISOString()) }, order: [], last: null,
      opening: [], closing: [], temporary: id, shown: id,
    } } });
    if (list) takeList(stream, list);
    else void loadTabs(stream);
    void loadClosed(stream);
  }

  // The button of the past conversations tells of a closed one that needs the owner (WEB-40), before their list is
  // opened and wherever it stands in that list. What an event told meanwhile is newer.
  async function loadClosed(stream: string) {
    // An external session is shown no closed conversation of the lobby (WEB-32).
    if (state.external && stream === lobbyStream) return;
    await readClosed(stream, closedPath(stream), () => void loadClosed(stream));
  }

  // Home shows the lobby's last conversation, also a closed one that needs nobody (WEB-10). The past list has the newest
  // first and empty ones among them, so it is read up to the first with a title.
  async function loadLastClosed(before: string | null = null) {
    if (state.external) return;
    const list = await readClosed(lobbyStream, pastPath(lobbyStream, before), () => void loadLastClosed(before));
    if (list?.next && !list.conversations.some(({ title }) => title)) await loadLastClosed(list.next);
  }

  // Keeps the closed ones of a list. The open ones come from the list of tabs alone.
  async function readClosed(stream: string, path: string, again: () => void): Promise<ConversationList | undefined> {
    const current = generation;
    const before = state.places[stream]?.records ?? {};
    try {
      const list = readConversationList(await transport.get(path));
      if (current !== generation) return;
      changePlace(stream, ({ records }) => ({ records: { ...records, ...Object.fromEntries((list?.conversations ?? [])
        .filter(({ id, open }) => !open && records[id] === before[id]).map((record) => [record.id, record])) } }));
      return list;
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else later(again);
    }
  }

  // After a past conversation was read here, entering the place shows a tab again.
  function backToTab(stream: string) {
    const place = state.places[stream];
    if (!place?.listed || placeTabs(place).some(({ id }) => id === place.shown)) return;
    const id = tabToShow(place, savedTab(stream));
    if (id) changePlace(stream, () => ({ shown: id }));
  }

  function savedTab(stream: string) {
    if (state.external) return null;
    try { return storage?.getItem(shownStorageKey(stream)) ?? null; } catch { return null; }
  }

  // An external session keeps nothing on the device (WEB-32).
  function statusTab() {
    if (state.external) return null;
    try { return storage?.getItem(STATUS_TAB_KEY) ?? null; } catch { return null; }
  }

  function keepStatusTab(tab: string) {
    if (!state.external) keep(STATUS_TAB_KEY, tab);
  }

  // Events that arrive during a read share one more read: the last word is the server's.
  async function loadTabs(stream: string) {
    const running = tabLoads.get(stream);
    if (running) {
      running.pending = true;
      return;
    }
    const current = generation;
    const load = { pending: false };
    tabLoads.set(stream, load);
    try {
      do {
        load.pending = false;
        const list = readConversationList(await transport.get(openTabsPath(stream)));
        if (current !== generation || tabLoads.get(stream) !== load) return;
        if (!load.pending && list) takeList(stream, list);
      } while (load.pending);
    } catch (error) {
      if (current !== generation || tabLoads.get(stream) !== load) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else if (!state.places[stream]?.listed) later(() => { if (!state.places[stream]?.listed) void loadTabs(stream); });
    } finally {
      if (tabLoads.get(stream) === load) tabLoads.delete(stream);
    }
  }

  function takeList(stream: string, list: ConversationList) {
    changePlace(stream, (place) => withList(place, list));
    for (const { id } of list.conversations) {
      const key = conversationKey(stream, id);
      moved.delete(key);
      const page = pages.get(key);
      if (page) page.listed = true;
    }
    settleTemporary(stream);
    // The server's events bring a list often. They do not hurry a page that is tried again.
    if (failedReads.get(shownKey(state, stream))?.timer) markShown(stream);
    else present(stream);
  }

  /** Input still in the box, including what a command is holding aside. */
  const holdsInput = (key: string) => Boolean(state.drafts[key] || state.heldDrafts[key] || state.draftAttachments[key]?.length
    || state.preparing[key]);
  const holdsWords = (key: string) => holdsInput(key) || Boolean(state.outbox[key]?.length || state.yammy[key]);

  // A temporary conversation that was not asked of the server gives way to a tab. The tab of a Yammy run opens by itself
  // (WEB-64): it takes the place only when this device showed it last, and never what the owner typed.
  function settleTemporary(stream: string) {
    const place = state.places[stream];
    if (!place?.temporary || creations.has(stream)) return;
    const { temporary } = place;
    const saved = savedTab(stream), typed = holdsWords(conversationKey(stream, temporary));
    const id = tabToShow({ ...place, temporary: undefined }, saved, (record) => !record.mark || (!typed && record.id === saved));
    if (id) replaceTemporary(stream, id);
    else if (state.outbox[conversationKey(stream, temporary)]?.length) void create(stream);
  }

  function replaceTemporary(stream: string, id: string) {
    const { temporary } = state.places[stream] ?? {};
    if (!temporary) return;
    moveLocal(conversationKey(stream, temporary), conversationKey(stream, id));
    changePlace(stream, ({ shown, records }) => ({
      temporary: undefined, records: without(records, temporary), shown: shown === temporary ? id : shown,
    }));
  }

  // The server closed the empty tab and gave another conversation (WEB-33). The closed one keeps nothing of this page: opened
  // again, it is read anew.
  function replaceTab(stream: string, id: string, by: string) {
    const from = conversationKey(stream, id), to = conversationKey(stream, by);
    const { images, canWait } = state.conversations[from] ?? {};
    set({
      conversations: { [to]: { ...emptyConversation, images, canWait }, ...without(state.conversations, from) },
      histories: without(state.histories, from),
    });
    const page = pages.get(from);
    if (page) page.request = undefined;
    pages.delete(from);
    clearTimeout(failedReads.get(from)?.timer);
    failedReads.delete(from);
    told.delete(from);
    opened.delete(from);
    moveLocal(from, to);
    changePlace(stream, ({ order, opening, records, shown }) => ({
      order: order.filter((entry) => entry !== id), opening: opening.filter((entry) => entry !== id),
      records: { ...records, [id]: { ...records[id]!, open: false } }, shown: shown === id ? by : shown,
    }));
  }

  // The draft, its photos and the messages on their way go along. What the other one holds comes first.
  function moveLocal(from: string, to: string) {
    const one = <T,>(record: Record<string, T>, join: (kept: T | undefined, added: T) => T) =>
      record[from] === undefined ? record : { ...without(record, from), [to]: join(record[to], record[from]) };
    for (const [key, target] of moved) if (target === from) moved.set(key, to);
    moved.set(from, to);
    moved.delete(to);
    for (const pick of picks) if (pick.key === from) pick.key = to;
    const queue = imageQueues.get(from), other = imageQueues.get(to);
    imageQueues.delete(from);
    if (queue) imageQueues.set(to, Promise.all([other, queue]).then(() => {}));
    set({
      drafts: one(state.drafts, (kept, added) => [kept, added].filter(Boolean).join('\n')),
      heldDrafts: one(state.heldDrafts, (kept, added) => kept ? joinDrafts(kept, added) : added),
      draftAttachments: one(state.draftAttachments, (kept, added) => [...kept ?? [], ...added]),
      preparing: one(state.preparing, (kept, added) => (kept ?? 0) + added),
      imageIssues: one(state.imageIssues, (kept, added) => added ?? kept),
      messageErrors: one(state.messageErrors, (kept, added) => added || kept || false),
      outbox: one(state.outbox, (kept, added) => [...kept ?? [], ...added]),
      yammy: one(state.yammy, (kept, added) => added ?? kept),
      conversations: one(state.conversations, (kept, added) => kept ?? added),
      ...(state.sheet?.stream === from ? { sheet: { ...state.sheet, stream: to } } : {}),
    });
  }

  // Shows the shown conversation: its page is read, and its result counts as read.
  function present(stream: string) {
    const key = shownKey(state, stream);
    const { id } = splitKey(key);
    if (id === undefined || isTemporary(id)) return;
    markShown(stream);
    const page = pages.get(key);
    if (isWanted(key) && (!page?.ready || page.stale)) void loadPage(key);
  }

  /** The key of a tab or of a past conversation. Showing one opens no session and no tab. */
  function showConversation(stream: string, id: string) {
    const place = state.places[stream];
    if (!place?.records[id]) return;
    // One that was replaced and is shown again is itself.
    moved.delete(conversationKey(stream, id));
    if (place.shown === id) return;
    if (state.sheet) closeSheet();
    changePlace(stream, () => ({ shown: id }));
    afterShowing(stream, id);
  }

  function afterShowing(stream: string, id: string) {
    if (!isTemporary(id) && placeTabs(state.places[stream]).some((record) => record.id === id)) keep(shownStorageKey(stream), id);
    set({ sendError: false });
    present(stream);
    void refreshRunStatus();
  }

  function setHistory(key: string, change: Partial<HistoryState>) {
    const { page = 'loading', earlier = 'none', behind } = state.histories[key] ?? {};
    set({ histories: { ...state.histories, [key]: { page, earlier, behind, ...change } } });
  }

  // Once a page is read, what came since is told in its order. `seen`: the event the conversation was shown up to before.
  // The page also has what was missed while the connection was lost: the journal may no longer hold those frames.
  function takeMeanwhile(key: string, page: Loaded, { turns, standing, frames }: ConversationPage, seen = Infinity) {
    const buffer = page.buffer ?? [];
    page.buffer = undefined;
    const kept = new Set(buffer.map(({ id }) => id));
    const missed = [...standing, ...frames].filter(({ id }) => id > seen && !kept.has(id));
    const early = page.early = new Map<number, boolean>(missed.map(({ id }) => [id, false]));
    const events = [...buffer, ...missed].sort((a, b) => a.id - b.id);
    const settle = (event: FrameEvent) => {
      if (receiveMessage(key, event, state.conversations[key] ?? emptyConversation, 'page', true)) early.set(event.id, true);
    };
    let started = false;
    for (const event of events) {
      const { id, at, data } = event;
      // The answer of the last turn can be there without the start of that turn.
      const turn = data.type === 'answer' && !started && id > seen && standing.some((entry) => entry.id === id)
        ? turns.at(-1) : undefined;
      if (turn?.request) settle({ id, at, data: { type: 'start', text: turn.request, author: turn.parts?.[0]?.authors?.[0] } });
      if (data.type === 'start' || data.type === 'answer') started = data.type === 'start';
      if (kept.has(id)) showFrame(key, page, event);
      else settle(event);
    }
  }

  // The newest page. The events that arrive until one is read wait, and those the page does not hold follow it.
  async function loadPage(key: string) {
    const { stream, id } = splitKey(key);
    if (single || !id || isTemporary(id) || pages.get(key)?.request) return;
    const current = generation;
    const page: Loaded = pages.get(key) ?? { turns: [], next: null, last: 0, ready: false, stale: false };
    const request = page.request = Symbol();
    page.stale = false;
    page.buffer ??= [];
    pages.set(key, page);
    clearTimeout(failedReads.get(key)?.timer);
    if (!page.ready) setHistory(key, { page: 'loading' });
    const latest = () => current === generation && page.request === request;
    try {
      const answer = readConversationPage(await transport.get(pagePath(stream, id)));
      if (!latest()) return;
      if (!answer) throw new Error('unreadable');
      // Earlier pages that were read stay, when this one joins them.
      const joint = Math.max(0, page.turns.findIndex((turn) => turn.id === answer.turns[0]?.id));
      const turns = [...page.turns.slice(0, joint), ...answer.turns];
      const seen = page.ready ? page.last : undefined;
      const conversation = conversationOfPage(turns, answer, state.conversations[key], seen);
      Object.assign(page, { turns, next: joint ? page.next : answer.next, last: Math.max(page.last, answer.at), ready: true });
      page.request = undefined;
      failedReads.delete(key);
      set({ conversations: { ...state.conversations, [key]: withPhotos(conversation) } });
      setHistory(key, { page: 'ready', earlier: page.next ? 'more' : 'none', behind: undefined });
      // A device without marks counts what is there as read.
      if (!state.conversationMarks) setMarks({ before: answer.at, seen: {} });
      keepRecord(stream, { ...answer.conversation, open: state.places[stream]?.records[id]?.open ?? answer.conversation.open });
      takeMeanwhile(key, page, answer, seen);
      // The turn it waited for ended while the connection was lost: whatever became of it, nothing is lost here.
      for (const [id, message] of takenBackHere) {
        if (message.stream === key && !waitingMessage(key, id)) returnTakenBack(id);
      }
      readMissingPhotos(key);
      void postNextMessage(key);
      if (isViewed(key)) void refreshRunStatus();
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      page.request = undefined;
      page.stale = true;
      // What was shown stays as it is, and `last` with it: the next page tells everything after it.
      if (page.ready) setHistory(key, { behind: true });
      else {
        pages.delete(key);
        setHistory(key, { page: 'failed' });
        const [first] = state.outbox[key] ?? [];
        if (error instanceof HttpError && first) failMessages(key, first, refusalText(error) || true);
      }
      readAgain(key);
    }
  }

  /** One more page of the shown conversation, back to its first message. */
  async function loadEarlier(stream: string) {
    const key = keyOf(stream);
    const { stream: place, id } = splitKey(key);
    const page = pages.get(key);
    if (!id || !page?.ready || !page.next || state.histories[key]?.earlier === 'loading') return;
    const current = generation;
    const { next } = page;
    setHistory(key, { earlier: 'loading' });
    try {
      const answer = readConversationPage(await transport.get(pagePath(place, id, next)));
      if (current !== generation) return;
      if (!answer) throw new Error('unreadable');
      const now = pages.get(key);
      const conversation = state.conversations[key];
      // The conversation was cleared, or its newest page no longer joins this one.
      if (!now || now.next !== next || !conversation) return setHistory(key, { earlier: now?.next ? 'more' : 'none' });
      Object.assign(now, { turns: [...answer.turns, ...now.turns], next: answer.next });
      set({ conversations: { ...state.conversations,
        [key]: { ...conversation, messages: [...turnMessages(answer.turns), ...conversation.messages] } } });
      setHistory(key, { earlier: answer.next ? 'more' : 'none' });
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else setHistory(key, { earlier: 'failed' });
    }
  }

  /** The list of every conversation of a place from its start, or with `more` its next page. */
  async function loadPast(stream: string, more = false) {
    if (state.phase !== 'home') return;
    // A server with one conversation for each place is known by having no route for the list.
    if (single) return set({ past: { ...state.past, [stream]: { ids: [], next: null, state: 'unsupported' } } });
    enter(stream);
    const before = state.past[stream];
    if (before?.state === 'loading' || (more && !before?.next)) return;
    const current = generation;
    const kept = more ? before!.ids : [];
    const setPast = (past: PastList) => set({ past: { ...state.past, [stream]: past } });
    setPast({ ids: before?.ids ?? [], next: before?.next ?? null, state: 'loading' });
    try {
      const list = readConversationList(await transport.get(pastPath(stream, more ? before!.next : null)));
      if (current !== generation) return;
      if (!list) throw new Error('unreadable');
      changePlace(stream, ({ records }) => ({
        records: { ...records, ...Object.fromEntries(list.conversations.map((record) => [record.id, record])) },
      }));
      setPast({ ids: [...new Set([...kept, ...list.conversations.map(({ id }) => id)])], next: list.next, state: 'ready' });
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else setPast({ ...state.past[stream]!, state: 'failed' });
    }
  }

  // Home moves a room up without reading the list. An empty conversation has no title, and the time it was opened.
  function raiseLastChat(stream: string, { title, at }: ConversationRecord) {
    const chatted = state.rooms.find(({ id }) => roomStream(id) === stream);
    if (!chatted || chatted.lastChat === undefined || !title || at <= (chatted.lastChat ?? '')) return;
    set({ rooms: state.rooms.map((room) => room === chatted ? { ...room, lastChat: at } : room) });
    // A list that is being read can be older than this message.
    if (roomRefresh?.generation === generation) roomRefresh.pending = true;
  }

  // The journal replays earlier states, so the server's list has the last word on its tabs.
  function onConversation(stream: string, data: unknown) {
    const record = readConversationRecord(data);
    if (!record || (data as { removed?: unknown }).removed) return;
    raiseLastChat(stream, record);
    // What the agents of an omakase project write among themselves is no result for its owner (WEB-68).
    const omakase = state.rooms.find(({ id }) => roomStream(id) === stream)?.omakase;
    const agents = omakase && (record.id === omakase.conversation || record.mark);
    if (!agents && raiseResult(stream, record.result)) showResults();
    const place = state.places[stream];
    if (!place) return;
    const tab = place.order.includes(record.id) || place.opening.includes(record.id);
    if (!tab) keepRecord(stream, record);
    const past = state.past[stream];
    if (past && !past.ids.includes(record.id)) set({ past: { ...state.past, [stream]: { ...past, ids: [record.id, ...past.ids] } } });
    if (tab || record.open) void loadTabs(stream);
  }

  // After a lost connection the server can have restarted, and its journal can have dropped events.
  function refreshConversations() {
    if (single) return;
    const current = generation;
    // A request from before may never end.
    tabLoads.clear();
    const reads = new Set<string>();
    for (const [key, page] of pages) {
      page.request = undefined;
      page.stale = true;
      page.listed = false;
      if ((page.ready && page.buffer) || isWanted(key)) reads.add(key);
      if (!page.ready) pages.delete(key);
    }
    set({
      histories: Object.fromEntries(Object.entries(state.histories)
        .map(([key, history]) => [key, history.earlier === 'loading' ? { ...history, earlier: 'failed' } : history])),
      past: Object.fromEntries(Object.entries(state.past)
        .map(([stream, past]) => [stream, past.state === 'loading' ? { ...past, state: 'failed' } : past])),
    });
    for (const stream of Object.keys(state.places)) {
      const tabs = loadTabs(stream);
      // After the tabs: one that was closed meanwhile takes its newer record from the past list.
      if (stream === lobbyStream) void tabs.then(() => { if (current === generation) void loadLastClosed(); });
      if (creations.has(stream)) void postCreation(stream);
      const key = shownKey(state, stream);
      if (isViewed(key)) reads.add(key);
    }
    for (const key of reads) void loadPage(key);
  }

  function takenBack(stream: string, id: string, error: unknown) {
    set({ tabErrors: { ...state.tabErrors, [stream]: { id, reason: error instanceof HttpError && refusalText(error) || true } } });
    void loadTabs(stream);
  }

  // A message into a past conversation makes it a tab (WEB-40).
  function openByMessage(key: string) {
    const { stream, id } = splitKey(key);
    const place = state.places[stream];
    if (!id || !place || placeTabs(place).some((record) => record.id === id)) return;
    changePlace(stream, ({ opening }) => ({ opening: [...opening, id] }));
    keep(shownStorageKey(stream), id);
  }

  /** Shows a conversation as a tab. Resolves to whether the server took it. */
  async function openConversation(stream: string, id: string) {
    if (single || !canPost()) return false;
    const current = generation;
    enter(stream);
    const known = Boolean(state.places[stream]?.records[id]);
    const before = state.places[stream]!.shown;
    if (!known) keepRecord(stream, { ...emptyRecord(id, ''), open: false });
    const isTab = placeTabs(state.places[stream]).some((record) => record.id === id);
    if (!isTab) changePlace(stream, ({ opening }) => ({ opening: [...opening, id] }));
    set({ tabErrors: without(state.tabErrors, stream) });
    showConversation(stream, id);
    if (isTab) return true;
    try {
      const record = readConversationRecord(await transport.post(setOpenPath(stream, id), { open: true }));
      if (current !== generation) return false;
      if (record) keepRecord(stream, record);
      void loadTabs(stream);
      return true;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      else {
        changePlace(stream, ({ opening }) => ({ opening: opening.filter((entry) => entry !== id) }));
        // Only a link names a conversation this page does not know. One that is not there leaves the room as it was.
        if (!known && error instanceof HttpError && error.status === 404) forgetUnknown(stream, id, before);
        else takenBack(stream, id, error);
      }
      return false;
    }
  }

  function forgetUnknown(stream: string, id: string, before: string) {
    const place = state.places[stream]!;
    if (place.shown === id) {
      // The one shown before can have been a temporary one that the server's list has replaced since.
      showConversation(stream, place.records[before] ? before : tabToShow(place, savedTab(stream)) ?? addTemporary(stream));
    }
    changePlace(stream, ({ records }) => ({ records: without(records, id) }));
  }

  // The latest link. An earlier one that still waits for the connection no longer counts.
  let linked: symbol | undefined;

  /** The conversation a notice or a notification names. It opens as a tab unless it is one. */
  async function openLinked(stream: string, id: string) {
    const link = linked = Symbol();
    // The id can come from the address of the page.
    if (single) return;
    if (isTemporary(id) || splitKey(conversationKey(stream, id)).id !== id) return t(state.lang, 'actionFailed');
    enter(stream);
    if (state.places[stream]?.records[id] && (state.external || placeTabs(state.places[stream]).some((record) => record.id === id))) return showConversation(stream, id);
    const current = generation;
    // A client that a notification opened is not connected yet.
    if (state.connection !== 'online') {
      await new Promise<void>((resolve) => {
        const stop = subscribe(() => {
          if (current === generation && state.connection !== 'online') return;
          stop();
          resolve();
        });
      });
    }
    // The owner can have gone elsewhere meanwhile.
    if (current !== generation || link !== linked || state.view?.stream !== stream) return;
    // A link can name an ID the lists have never mentioned. Read it before showing anything, including for an external
    // session, whose past list may be paginated and which cannot open a tab.
    if (!state.places[stream]?.records[id]) {
      try {
        const page = readConversationPage(await transport.get(pagePath(stream, id)));
        if (current !== generation || link !== linked || state.view?.stream !== stream) return;
        if (!page || page.conversation.id !== id) return t(state.lang, 'actionFailed');
        keepRecord(stream, page.conversation);
      } catch (error) {
        if (current !== generation || link !== linked || state.view?.stream !== stream) return;
        if (error instanceof HttpError && error.status === 401) { unpair(); return; }
        return error instanceof HttpError && refusalText(error) || t(state.lang, 'actionFailed');
      }
    }
    if (state.external) return showConversation(stream, id);
    await openConversation(stream, id);
  }

  /** Words into the input box of that conversation, after what is typed there. Where it cannot be opened they go to the shown one. */
  async function quoteInLinked(stream: string, id: string, text: string) {
    await openLinked(stream, id);
    // The owner can have shown another tab while it opened: the words still belong to the one they named.
    if (placeTabs(state.places[stream]).some((record) => record.id === id)) restoreDraft(conversationKey(stream, id), text);
    else if (state.view?.stream === stream) restoreDraft(keyOf(stream), text);
  }

  // The conversation of a Yammy run is never one to begin in, also before its first message (WEB-64).
  function isEmpty(stream: string, { id, title, state: work, result, mark }: ConversationRecord, command?: number) {
    const key = conversationKey(stream, id);
    return !mark && !title && work === 'idle' && result === null
      && !state.outbox[key]?.some(({ id }) => id !== command) && !state.conversations[key]?.messages.length;
  }

  /** Takes a tab out of the line. It stops nothing (WEB-39). */
  async function closeConversation(stream: string, id: string) {
    const place = state.places[stream];
    const tabs = placeTabs(place);
    const tab = tabs.find((record) => record.id === id);
    if (!place || !tab || isTemporary(id) || !canPost()) return false;
    // It is already the empty conversation that closing the last tab leaves.
    if (tabs.length === 1 && isEmpty(stream, tab)) return true;
    const current = generation;
    const wasShown = place.shown === id;
    changePlace(stream, ({ closing }) => ({ closing: [...closing, id] }));
    set({ tabErrors: without(state.tabErrors, stream) });
    if (wasShown) {
      const next = placeTabs(state.places[stream]).at(-1)?.id ?? addTemporary(stream);
      showConversation(stream, next);
    }
    const instead = state.places[stream]!.shown;
    const ended = ({ closing }: Place) => closing.filter((entry) => entry !== id);
    try {
      const record = readConversationRecord(await transport.post(setOpenPath(stream, id), { open: false }));
      if (current !== generation) return false;
      changePlace(stream, (now) => ({ closing: ended(now), order: now.order.filter((entry) => entry !== id),
        records: { ...now.records, [id]: record ?? { ...tab, open: false } } }));
      set({ kitTools: without(state.kitTools, conversationKey(stream, id)) });
      void loadTabs(stream);
      return true;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) {
        unpair();
        return false;
      }
      changePlace(stream, (now) => ({ closing: ended(now) }));
      if (wasShown && state.places[stream]?.shown === instead) showConversation(stream, id);
      settleTemporary(stream);
      takenBack(stream, id, error);
      return false;
    }
  }

  function dismissTabError(stream: string) {
    set({ tabErrors: without(state.tabErrors, stream) });
  }

  function addTemporary(stream: string) {
    const existing = state.places[stream]?.temporary;
    if (existing) return existing;
    const id = temporaryId(++temporaries);
    const { images, canWait } = shownConversation(state, stream) ?? {};
    changePlace(stream, ({ records }) => ({
      temporary: id, records: { ...records, [id]: emptyRecord(id, new Date(clock()).toISOString()) },
    }));
    set({ conversations: { ...state.conversations, [conversationKey(stream, id)]: { ...emptyConversation, images, canWait } } });
    return id;
  }

  // The room shows the external mark to a trusted device. A new conversation can end it, and only the server knows (WEB-33).
  const showsMark = (stream: string) => stream !== lobbyStream && !state.external
    && Boolean(state.rights[stream.slice(roomPrefix.length)]?.external);

  /** Shows an empty conversation at once. Resolves to whether the server has it. The others go on. */
  async function newConversation(stream: string) {
    if (!canPost()) return false;
    set({ conversationErrors: without(state.conversationErrors, stream) });
    if (single) return newSingleConversation(stream);
    enter(stream);
    const place = state.places[stream]!;
    const back = place.shown;
    const running = creations.get(stream);
    if (running?.instead) {
      showConversation(stream, running.instead);
      return running.done;
    }
    const marked = showsMark(stream);
    const empties = placeTabs(place).filter((record) => isEmpty(stream, record)).map(({ id }) => id);
    // What the owner typed is in the shown one. A request that is under way is of the temporary one.
    const empty = (marked ? [running && place.temporary, back].find((id) => id && empties.includes(id)) : undefined) ?? empties[0];
    showConversation(stream, empty ?? addTemporary(stream));
    if (!empty || isTemporary(empty)) return create(stream, back);
    return marked ? create(stream, back, empty) : true;
  }

  /** A new conversation with words in its input box, after what is typed there. Nothing is sent. */
  function newConversationWith(stream: string, text: string) {
    // Without a connection the conversation shown stays, and its input box is not the one the words are for.
    if (!canPost()) return Promise.resolve(false);
    const made = newConversation(stream);
    // It is shown already, under its temporary key: the draft follows it when the server names it.
    restoreDraft(keyOf(stream), text);
    return made;
  }

  // The frames of the server empty the one conversation.
  async function newSingleConversation(stream: string) {
    const current = generation;
    try {
      await transport.post(newConversationPath(stream), {});
      return current === generation;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ conversationErrors: { ...state.conversationErrors, [stream]: error instanceof HttpError && refusalText(error) || true } });
      return false;
    }
  }

  // Undefined for a conversation the server has. Else it is asked for, and the promise tells whether it was made.
  // An empty tab that may be replaced is waited for: after the answer, or a refusal, the server has the one that counts.
  function creationOf(key: string): Promise<boolean> | undefined {
    const { stream, id } = splitKey(realKey(key));
    const creation = creations.get(stream);
    if (id && creation?.instead === id) return creation.done.then(() => true);
    if (!isTemporary(id)) return undefined;
    if (!state.places[stream]) return Promise.resolve(false);
    if (creations.has(stream) || state.places[stream]?.listed) return create(stream);
    return new Promise((resolve) => {
      const stop = subscribe(() => {
        if (state.phase === 'home' && state.places[stream] && !state.places[stream].listed) return;
        stop();
        // This is told while the list is being taken. Only after that is it known whether a tab stands in.
        queueMicrotask(() => resolve(creationOf(key) ?? state.phase === 'home'));
      });
    });
  }

  function create(stream: string, back?: string, instead?: string) {
    const running = creations.get(stream);
    if (running) return running.done;
    let resolve!: Creation['resolve'];
    const done = new Promise<boolean>((settle) => { resolve = settle; });
    creations.set(stream, { back, instead, done, resolve });
    void postCreation(stream);
    return done;
  }

  // Asking twice is safe: the server answers the empty conversation that is open.
  async function postCreation(stream: string) {
    const creation = creations.get(stream);
    if (!creation || creation.request || !canPost()) return;
    const current = generation;
    const request = creation.request = Symbol();
    clearTimeout(creation.retry);
    const waits = () => current === generation && creations.get(stream) === creation;
    try {
      const record = readConversationRecord(await transport.post(newConversationPath(stream), {}));
      if (!waits()) return;
      if (!record) return refuseCreation(stream, creation, true);
      creations.delete(stream);
      changePlace(stream, ({ order, records }) => ({
        records: { ...records, [record.id]: record }, last: record.id,
        order: order.includes(record.id) ? order : [...order, record.id],
      }));
      const { instead } = creation;
      if (instead && instead !== record.id) replaceTab(stream, instead, record.id);
      replaceTemporary(stream, record.id);
      if (state.places[stream]?.shown === record.id) keep(shownStorageKey(stream), record.id);
      creation.resolve(true);
      void loadTabs(stream);
      present(stream);
      void postNextMessage(conversationKey(stream, record.id));
    } catch (error) {
      if (!waits()) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      if (error instanceof HttpError) return refuseCreation(stream, creation, refusalText(error) || true);
      if (creation.request !== request) return;
      creation.request = undefined;
      creation.retry = setTimeout(() => void postCreation(stream), OUTBOX.settleMs);
    }
  }

  // The conversation shown before comes back. What was typed or sent into the new one returns to its input box.
  function refuseCreation(stream: string, creation: Creation, reason: true | string) {
    creations.delete(stream);
    if (creation.instead) return keepEmptyTab(stream, creation, creation.instead, reason);
    const { temporary } = state.places[stream] ?? {};
    if (temporary) {
      const key = conversationKey(stream, temporary);
      const [first] = state.outbox[key] ?? [];
      // A message alone asked for the conversation: then the reason stands at the input box.
      if (first) failMessages(key, first, creation.back ? false : reason);
      const tabs = placeTabs(state.places[stream]).filter(({ id }) => id !== temporary);
      const back = tabs.find(({ id }) => id === creation.back) ?? tabs.findLast(({ mark }) => !mark);
      if (back) replaceTemporary(stream, back.id);
    }
    if (creation.back) set({ conversationErrors: { ...state.conversationErrors, [stream]: reason } });
    creation.resolve(false);
    present(stream);
  }

  // The empty tab stays as it was, with its draft. A message that waited goes into it, and then it stays shown (WEB-35).
  function keepEmptyTab(stream: string, { back, resolve }: Creation, id: string, reason: true | string) {
    const key = conversationKey(stream, id);
    if (back && state.places[stream]?.shown === id && !state.outbox[key]?.length) showConversation(stream, back);
    set({ conversationErrors: { ...state.conversationErrors, [stream]: reason } });
    resolve(false);
    settleTemporary(stream);
    present(stream);
    for (const waiting of new Set([key, shownKey(state, stream)])) void postNextMessage(waiting);
  }

  function forgetPresses(stream: string, ended: (key: PressKey) => boolean) {
    const keys = state.pressed[stream] ?? [];
    const errors = Object.entries(state.pressErrors[stream] ?? {});
    if (!keys.some(ended) && !errors.some(([key]) => ended(key))) return;
    set({
      pressed: { ...state.pressed, [stream]: keys.filter((key) => !ended(key)) },
      pressErrors: { ...state.pressErrors, [stream]: Object.fromEntries(errors.filter(([key]) => !ended(key))) },
    });
  }

  // Shown before the server answers. It waits behind no message and no other press.
  async function press(view: View, frame: InputFrame, key: PressKey) {
    const { stream } = view;
    if (!canPost() || state.pressed[stream]?.includes(key)) return false;
    const current = generation;
    forgetPresses(stream, (other) => other === key);
    const refuse = (reason: true | string) =>
      set({ pressErrors: { ...state.pressErrors, [stream]: { ...state.pressErrors[stream], [key]: reason } } });
    if (frame.type === 'withdraw') {
      const waiting = waitingMessage(stream, frame.id);
      if (state.external && waiting && fileLabels(waiting.text.trimEnd().replace(PHOTO_LABELS, '')).length) {
        refuse(t(state.lang, 'filesNotHere'));
        return false;
      }
      if (photosOutOfReach(stream, frame.id)) {
        refuse(t(state.lang, 'photosNotHere'));
        return false;
      }
    }
    set({ pressed: { ...state.pressed, [stream]: [...state.pressed[stream] ?? [], key] }, sendError: false });
    try {
      if (frame.type === 'withdraw') {
        // Once taken back its photos are nowhere else, so without them it goes on waiting.
        if (lacksPhotos(stream, frame.id)) await readPhotos(stream, frame.id);
        if (current !== generation) return false;
        const restoring = takeBackHere(stream, frame.id, current);
        if (restoring) await restoring;
        if (current !== generation) return false;
      }
      await postTo(stream, frame);
      return current === generation;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      // Its frame, or a lost connection, can have taken the press back already.
      else if (state.pressed[stream]?.includes(key)) {
        const reason = error instanceof HttpError ? postRefusal(view, error) : true;
        if (error instanceof HttpError && frame.type === 'withdraw') takenBackHere.delete(frame.id);
        forgetPresses(stream, (other) => other === key);
        refuse(reason);
      }
      return false;
    }
  }

  async function postFrame(view: View, frame: InputFrame) {
    const key = pressKey(frame);
    if (key) return press(view, frame, key);
    if (!canPost() || state.sending) return false;
    const current = generation;
    set({ sending: true, sendError: false });
    try {
      await postTo(view.stream, frame);
      return current === generation;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ sendError: error instanceof HttpError ? postRefusal(view, error) : true });
      return false;
    } finally {
      if (current === generation) set({ sending: false });
    }
  }

  function postRefusal(view: View, error: HttpError) {
    const conflict = error.status === 409 ? error.data as { state?: Room['state']; status?: string } | null : null;
    const currentRoom = state.rooms.find(({ id }) => id === view.id);
    const record = recordOf(state, view.stream);
    if (record && conflict?.state) {
      keepRecord(splitKey(view.stream).stream, { ...record, state: conflict.state, status: conflict.status ?? '' });
    } else if (currentRoom && conflict?.state) {
      set({ rooms: state.rooms.map((room) => room === currentRoom
        ? { ...room, state: conflict.state!, status: conflict.status ?? '' } : room) });
    }
    // The status is of the conversation and can be an old one. The reason of this refusal comes first.
    return refusalText(error) || conflict?.status || true;
  }

  function messageRefusal(view: View, entry: Pick<Outgoing, 'text' | 'photos' | 'origin'>) {
    const conversation = state.conversations[view.stream];
    const room = roomOf(view.stream);
    if (!canPost() || (view.id && !room)) return true;
    // A message waits for the page of its conversation, which says whether it can be taken.
    if (isRead(view.stream) && isSendBlocked(conversation, room)) return true;
    if (entry.photos.filter(isPhoto).length > imageLimit(view.stream).count) return t(state.lang, 'sendImageCount');
    if (entry.text.length > MESSAGE_LENGTH) return t(state.lang, 'messageTooLong');
    const refusal = refusedToWait(conversation, room, entry.text);
    return refusal ? t(state.lang, refusal) : false;
  }

  function box(stream: string, entries: Outgoing[]) {
    const outbox = { ...state.outbox };
    if (entries.length) outbox[stream] = entries;
    else delete outbox[stream];
    return outbox;
  }

  function changeMessage(stream: string, id: number, next: Outgoing['state']) {
    set({ outbox: box(stream, state.outbox[stream].map((entry) => entry.id === id ? { ...entry, state: next } : entry)) });
  }

  function cancelSettlement(stream: string) {
    clearTimeout(settlement.get(stream));
    settlement.delete(stream);
  }

  function resetOutbox() {
    for (const stream of settlement.keys()) cancelSettlement(stream);
    for (const job of deliveries.values()) job.resolve(false);
    deliveries.clear();
    posting.clear();
    returned.clear();
    unheard.clear();
    posted.clear();
    noticed.clear();
    waitingPhotos.clear();
    refusedWaiting.clear();
    photoReads.clear();
    takenBackHere.clear();
  }

  function nextSentMessages(stream: string) {
    return { ...state.sentMessages, [stream]: (state.sentMessages[stream] ?? 0) + 1 };
  }

  function acceptMessage(stream: string, id: number) {
    cancelSettlement(stream);
    posting.delete(stream);
    const delivery = deliveries.get(id);
    deliveries.delete(id);
    if (delivery) {
      set({ sentMessages: nextSentMessages(stream) });
      delivery.resolve(true);
    }
    void postNextMessage(stream);
  }

  // Its frame says that the server took the message, with the photos staged for it.
  function confirmMessage(stream: string, id: number) {
    staged.delete(stream);
    acceptMessage(stream, id);
  }

  const draftOf = (stream: string): Draft => ({
    text: state.drafts[stream] ?? '', photos: state.draftAttachments[stream] ?? [],
  });

  const joinDrafts = (first: Draft, second?: Draft): Draft => second
    ? { text: [first.text, second.text].filter(Boolean).join('\n'), photos: [...first.photos, ...second.photos] } : first;

  /** The box as it is once its request has left: what was held for it comes back. */
  const releasePatch = (stream: string, photos: Draft['photos'] = []) => ({
    ...draftPatch(stream, joinDrafts({ text: '', photos }, state.heldDrafts[stream])), heldDrafts: without(state.heldDrafts, stream),
  });

  function draftPatch(stream: string, { text, photos }: Draft) {
    return { drafts: { ...state.drafts, [stream]: text }, draftAttachments: { ...state.draftAttachments, [stream]: photos } };
  }

  function failMessages(stream: string, first: Outgoing, reason: string | boolean, late = false) {
    const entries = state.outbox[stream] ?? [];
    const failed = [first, ...entries.filter(({ id }) => id > first.id)];
    const { text, photos } = draftOf(stream);
    const restored = returnDraft(failed, text, photos);
    if (late) returned.set(stream, { entry: first, restored, remaining: returnDraft(failed.slice(1), text, photos) });
    for (const { id } of failed) {
      deliveries.get(id)?.resolve(false);
      deliveries.delete(id);
    }
    cancelSettlement(stream);
    posting.delete(stream);
    set({ outbox: box(stream, entries.filter(({ id }) => id < first.id)),
      messageErrors: { ...state.messageErrors, [stream]: reason }, ...draftPatch(stream, restored) });
    // The conversation is a tab only when the server says so.
    const { stream: place, id } = splitKey(stream);
    if (id !== undefined && state.places[place]?.opening.includes(id)) {
      changePlace(place, ({ opening }) => ({ opening: opening.filter((entry) => entry !== id) }));
      void loadTabs(place);
    }
  }

  // The photos stay with their message also when the conversation is read again.
  function withPhotos(conversation: Conversation): Conversation {
    if (!conversation.waiting?.some(({ id, photos }) => !photos && waitingPhotos.has(id))) return conversation;
    return { ...conversation, waiting: conversation.waiting.map((message) => {
      const draft = waitingPhotos.get(message.id);
      return draft ? { ...message, text: withFileLabels(draft.text, draft.photos.filter(isReady)), photos: draft.photos.filter(isPhoto) } : message;
    }) };
  }

  const waitingMessage = (key: string, id: string) => state.conversations[key]?.waiting?.find((entry) => entry.id === id);

  // Another page sent it, or this one was loaded again since (ARCH-13).
  function lacksPhotos(key: string, id: string) {
    const message = waitingMessage(key, id);
    return Boolean(message?.images && !message.photos && splitKey(key).id);
  }

  // Taken back here, its photos would be lost. An external session may not read them and gets no count of them (WEB-32):
  // there only the labels behind the text tell.
  function photosOutOfReach(key: string, id: string) {
    const message = waitingMessage(key, id);
    if (!message || message.photos?.length) return false;
    return message.images ? !splitKey(key).id : Boolean(state.external) && PHOTO_LABELS.test(message.text);
  }

  function readPhotos(key: string, id: string) {
    const current = generation;
    const { stream, id: conversation } = splitKey(key);
    const read = photoReads.get(id) ?? transport.get(waitingPath(stream, conversation!, id)).then((data) => {
      if (current !== generation) return;
      const message = readWaitingMessage(data);
      if (!message) throw new Error('unreadable');
      if (!lacksPhotos(key, id)) return;
      waitingPhotos.set(id, message);
      set({ conversations: { ...state.conversations, [key]: withPhotos(state.conversations[key]) } });
    }).finally(() => { if (photoReads.get(id) === read) photoReads.delete(id); });
    photoReads.set(id, read);
    return read;
  }

  // One that fails is read again when the message is taken back.
  function readMissingPhotos(key: string) {
    for (const { id } of state.conversations[key]?.waiting ?? []) if (lacksPhotos(key, id)) readPhotos(key, id).catch(() => {});
  }

  function takeBackHere(stream: string, id: string, current: number) {
    const known = waitingPhotos.get(id);
    if (known) {
      takenBackHere.set(id, { ...known, stream });
      // A waiting-message read can have supplied the photo bytes with the labels still in its text.
      if (known.photos.some(isUploaded)) return;
    }
    const message = waitingMessage(stream, id);
    if (!message) return;
    if (!known && message.photos?.length) takenBackHere.set(id, { stream, text: message.text, photos: message.photos });
    if (state.external || !fileLabels(message.text).length) return;
    return readFiles(transport, stream).then(({ files }) => {
      if (current !== generation || !waitingMessage(stream, id)) return;
      const restored = restoreFileLabels(message.text, files);
      takenBackHere.set(id, { stream, text: restored.text, photos: [...message.photos ?? [], ...restored.files] });
    });
  }

  // A message with photos that was taken back returns to the input box, ahead of what was typed since (WEB-35).
  function returnTakenBack(id: string) {
    const message = takenBackHere.get(id);
    if (!message) return;
    takenBackHere.delete(id);
    waitingPhotos.delete(id);
    const { stream, text, photos } = message;
    const draft = draftOf(stream);
    set(draftPatch(stream, { text: [text, draft.text].filter(Boolean).join('\n'), photos: [...photos, ...draft.photos] }));
  }

  // Whether an event can be about a message. One that was here before the message was posted is not.
  // `stream`: it came by itself. `page`: only a page told it. That says nothing about a message posted since the connection
  // came back: the same text can be of an earlier turn, and the message's own event still comes by itself. Nor about one
  // posted blind, also when the connection was lost again: without its own event or an answer it goes back to the input box.
  // A `start` it tells, made from an answer, can be of the turn whose text the message repeats.
  // `again`: it came by itself after a page told it. It can be older than the message, so only its text counts.
  type Source = 'stream' | 'page' | 'again';
  function canSettle({ id: event, data }: FrameEvent, entry: Outgoing, source: Source) {
    const { after = 0, cut = true, blind = false, repeats = false } = posted.get(entry.id) ?? {};
    if (event <= after) return false;
    return source === 'page' ? cut && !blind && !(repeats && data.type === 'start') : source === 'stream' || matches(entry, frameText(data));
  }

  /** The last event of a conversation that is known here, also when only its page or the list of the tabs told it. */
  function lastKnown(key: string) {
    const { stream, id } = splitKey(key);
    const result = id === undefined ? null : state.places[stream]?.records[id]?.result;
    return Math.max(cursor, pages.get(key)?.last ?? 0, result ?? 0);
  }

  /** Whether a page can still tell a turn that `lastKnown` does not cover: a missed one, or one that was running. */
  function missesTurns(key: string) {
    const { stream, id } = splitKey(key);
    if (!isBehind(key)) return false;
    return !pages.get(key)?.listed || state.places[stream]?.records[id!]?.state !== 'idle';
  }

  /** Whether the turn at work has the text of the message. A page that is behind does not know: see `missesTurns`. */
  function repeatsTurn(key: string, entry: Outgoing) {
    const { active, asked } = state.conversations[key] ?? emptyConversation;
    return !isBehind(key) && active && matches(entry, asked?.trim());
  }

  /** Whether the event settled a message. */
  function receiveMessage(stream: string, event: FrameEvent, conversation: Conversation, source: Source, shown: boolean) {
    const { data: frame } = event;
    // A passed message the turn gave back waits under its id. It left the outbox when it was passed.
    if (frame.type === 'waiting' && conversation.returned?.includes(frame.id)) {
      set({ conversations: { ...state.conversations, [stream]: conversation } });
      return false;
    }
    const entries = state.outbox[stream] ?? [];
    const previous = returned.get(stream);
    const heard = entries.filter((entry) => canSettle(event, entry, source));
    const settled = reconcile(heard, frame);
    const late = previous && canSettle(event, previous.entry, source)
      && (!settled || previous.entry.id < settled.id) && matches(previous.entry, frameText(frame));
    const own = settled ?? (late ? previous.entry : undefined);
    // The turn a message repeats has ended: a later `start` is of another one.
    if (frame.type === 'answer' || frame.type === 'fatal') {
      for (const { id } of previous ? [...entries, previous.entry] : entries) {
        const post = posted.get(id);
        if (post) post.repeats = false;
      }
    }
    const attachments = own?.attachments ?? own?.photos;
    if (frame.type === 'waiting' && own && attachments?.length && matches(own, frameText(frame))) {
      waitingPhotos.set(frame.id, { text: own.draft ?? own.text, photos: attachments, outgoing: settled });
    }
    const patch: Partial<State> = { conversations: { ...state.conversations, [stream]: withPhotos(conversation) } };
    // Local sends refresh on acknowledgement. Other devices' messages are known here by their conversation frames.
    if (shown && !settled && frameText(frame, true) !== undefined) patch.sentMessages = nextSentMessages(stream);
    // The same text can have been sent again since it was returned. The frame then settles both.
    if (settled) patch.outbox = box(stream, entries.filter(({ id }) => id !== settled.id));
    if (late) {
      returned.delete(stream);
      const { text, photos } = draftOf(stream);
      if (text === previous.restored.text && photos === previous.restored.photos) {
        Object.assign(patch, draftPatch(stream, previous.remaining));
      }
    }
    const command = frame.type === 'notice' && heard.find((entry) => entry.state === 'posting' && entry.text.startsWith('/'));
    if (command) noticed.add(command.id);
    set(patch);
    if (frame.type === 'waiting' && frame.withdrawn) {
      const outgoing = frame.refused && waitingPhotos.get(frame.id)?.outgoing;
      if (outgoing) {
        refusedWaiting.add(stream);
        takenBackHere.delete(frame.id);
        waitingPhotos.delete(frame.id);
        if (unheard.get(stream)?.id === outgoing.id) unheard.delete(stream);
        failMessages(stream, outgoing, true);
      } else returnTakenBack(frame.id);
    }
    // The engine follows a refused waiting frame with the reason in a notice.
    if (frame.type === 'notice' && refusedWaiting.delete(stream)) {
      set({ messageErrors: { ...state.messageErrors, [stream]: frame.text || true } });
    }
    if (frame.type === 'waiting' && frame.images) readMissingPhotos(stream);
    if (frame.type === 'waiting' && frame.delivered) {
      takenBackHere.delete(frame.id);
      waitingPhotos.delete(frame.id);
    }
    if (settled?.state === 'unsure') confirmMessage(stream, settled.id);
    const before = unheard.get(stream);
    if (before && canSettle(event, before, source)
      && (matches(before, frameText(frame)) || frame.type === 'notice' || frame.type === 'fatal')) {
      unheard.delete(stream);
      void postNextMessage(stream);
    }
    return Boolean(own);
  }

  // During a turn the engine drops a command with a notice alone. The answer for the message before it can come ahead of
  // the frame that starts its turn, so it stays here until that frame, or goes back when it does not come.
  function holdBack(stream: string, entry: Outgoing) {
    if (!unheard.has(stream) || !entry.text.startsWith('/') || startsRun(entry.text)) return false;
    settleLater(stream, () => {
      unheard.delete(stream);
      failMessages(stream, entry, t(state.lang, 'waitCommand'));
    });
    return true;
  }

  // The frame that decides can be among those that wait for a page, so nothing is decided before that is read.
  function settleLater(stream: string, decide: () => void, ms = OUTBOX.settleMs) {
    settlement.set(stream, setTimeout(() => {
      if (isBehind(stream)) settleLater(stream, decide);
      else decide();
    }, ms));
  }

  function settleAfterReconnect(stream: string, id: number) {
    cancelSettlement(stream);
    if (state.connection !== 'online') return;
    const deadline = clock() + OUTBOX.settleMs;
    const expire = () => {
      const remaining = deadline - clock();
      if (remaining > 0) {
        settleLater(stream, expire, remaining);
        return;
      }
      const entry = state.outbox[stream]?.find((message) => message.id === id);
      if (entry?.state !== 'unsure') return;
      failMessages(stream, entry, t(state.lang, 'sendUnconfirmed'), true);
    };
    settleLater(stream, expire);
  }

  async function postNextMessage(stream: string) {
    if (posting.has(stream) || state.yammy[stream]?.replaceEmpty || !canPost()) return;
    const entry = state.outbox[stream]?.find(({ state }) => state === 'queued');
    if (!entry) return;
    const { stream: place, id: conversation } = splitKey(stream);
    if (isTemporary(conversation)) {
      // Before the server's tabs are known, one of them may take what was typed.
      if (state.places[place]?.listed) void create(place);
      return;
    }
    // A message into a tab that is replaced would open it again, and mark the room again.
    if (conversation && creations.get(place)?.instead === conversation) return;
    if (!isRead(stream)) return void loadPage(stream);
    cancelSettlement(stream);
    if (holdBack(stream, entry)) return;
    const { id, text, photos } = entry;
    const view = { ...deliveries.get(id)!.view, stream };
    const current = generation;
    const active = () => generation === current && posting.get(stream) === id;
    posting.set(stream, id);
    try {
      // A refused or withdrawn message can add files to a draft after the upload limit check.
      const fileCount = entry.attachments?.filter(isUploaded).length ?? 0;
      if (fileCount) {
        const limits = await readFiles(transport, stream).then((list) => list.limits, () => undefined);
        if (!active()) return;
        if (!limits) return failMessages(stream, entry, state.lang === 'ko'
          ? '파일 첨부 한도를 확인하지 못했습니다. 다시 보내세요.'
          : 'Could not check the file limit. Try sending again.');
        if (fileCount > limits.count) return failMessages(stream, entry, fileCountReason(limits.count));
      }
      if (told.has(stream) ? told.get(stream) !== state.lang : state.lang !== cliLanguage) await tell(stream);
      if (!active()) return;
      const refusal = messageRefusal(view, entry);
      if (refusal) return failMessages(stream, entry, refusal);
      if (staged.has(stream)) await postTo(stream, DROP_STAGED);
      if (!active()) return;
      if (photos.length) staged.add(stream);
      for (const [index, { mediaType, data }] of photos.entries()) {
        await postTo(stream, { type: 'attach', index, mediaType, data });
        if (!active()) return;
      }
      const changed = messageRefusal(view, entry);
      if (changed) return failMessages(stream, entry, changed);
      const post = { after: lastKnown(stream), cut: false, blind: missesTurns(stream), repeats: repeatsTurn(stream, entry) };
      posted.set(id, post);
      changeMessage(stream, id, 'posting');
      const starting = startsRun(text);
      const placement = starting ? yammyPlacement(stream, id) : {};
      const answer = await postTo(stream, { type: 'send', text, ...(photos.length ? { images: photos.length } : {}), ...placement });
      if (!active()) return;
      // `/gusta-yammy` started a run in a conversation of its own (WEB-28): nothing went into this one, so no frame follows.
      const reply = answer as (Pick<Room, 'yammy'> & { replaced?: unknown; proposalTalk?: boolean }) | null;
      const run = starting && reply?.yammy;
      if (run) {
        set({ outbox: box(stream, state.outbox[stream]?.filter((message) => message.id !== id) ?? []) });
        const record = readConversationRecord({ id: run.conversation, open: true, mark: 'yammy' });
        if (record) placeYammy(stream, record, placement.replaceEmpty, reply?.replaced);
        acceptMessage(stream, id);
        void refreshRooms();
        return;
      }
      post.blind = post.repeats = false;
      staged.delete(stream);
      // A command answered by a notice and a message kept only in the proposal talk (WEB-73) have no further frame.
      if (noticed.delete(id) || reply?.proposalTalk === true) set({ outbox: box(stream, state.outbox[stream]?.filter((message) => message.id !== id) ?? []) });
      else if (state.outbox[stream]?.some((message) => message.id === id)) {
        changeMessage(stream, id, 'taken');
        unheard.set(stream, entry);
      }
      acceptMessage(stream, id);
    } catch (error) {
      if (!active()) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      // A matching event may have arrived while the HTTP response was in flight.
      if (!state.outbox[stream]?.some((message) => message.id === id)) return confirmMessage(stream, id);
      if (error instanceof HttpError) {
        const tool = lackedTool(error.data);
        failMessages(stream, entry, postRefusal(view, error));
        // The card says what the project lacks, so the refusal does not come back when the card leaves.
        if (tool && view.id && !state.external) {
          set({ kitTools: { ...state.kitTools, [stream]: { tool } }, messageErrors: { ...state.messageErrors, [stream]: false } });
        }
        return;
      }
      changeMessage(stream, id, 'unsure');
      settleAfterReconnect(stream, id);
    }
  }

  function addToOutbox(view: View, message: Omit<Outgoing, 'id' | 'state'>, patch: Partial<State>) {
    const { stream } = view;
    const entry: Outgoing = { ...message, id: ++nextMessage, state: 'queued' };
    const result = new Promise<boolean>((resolve) => deliveries.set(entry.id, { view, resolve }));
    set({ outbox: box(stream, [...state.outbox[stream] ?? [], entry]),
      messageErrors: { ...state.messageErrors, [stream]: false }, sendError: false, ...patch });
    void postNextMessage(stream);
    return result;
  }

  function dismissConversationError(stream: string) {
    set({ conversationErrors: without(state.conversationErrors, stream) });
  }

  function enqueue(view: View, message: Omit<Outgoing, 'id' | 'state'>) {
    const { stream } = view;
    const reason = messageRefusal(view, message);
    if (reason) {
      if (canPost()) set({ messageErrors: { ...state.messageErrors, [stream]: reason } });
      return Promise.resolve(false);
    }
    openByMessage(stream);
    return addToOutbox(view, message, message.origin === 'draft' ? {
      ...releasePatch(stream, draftOf(stream).photos.filter((item) => 'status' in item)),
      imageIssues: { ...state.imageIssues, [stream]: undefined },
    } : {});
  }

  /** Resolves to whether the message was posted. */
  async function send(view: View) {
    const { stream } = view;
    const { text: draft, photos: attachments } = draftOf(stream);
    if (attachments.some((item) => 'status' in item && item.status === 'uploading')) return false;
    const ready = attachments.filter(isReady);
    const photos = ready.filter(isPhoto);
    const trimmed = draft.trim();
    // The first line of a message keeps its indent: it can be code.
    const text = trimmed.startsWith('/') ? trimmed : draft.trimEnd();
    if ((!text && !ready.length) || state.preparing[stream] || !canPost()) return false;
    if (ready.length && text.startsWith('/')) {
      if (photos.length) setImageIssue(stream, { kind: 'command', limit: imageLimit(stream) });
      else fileIssue(stream, 'Send the files in a message without a command.', '명령 없이 메시지로 파일을 보내세요.');
      return false;
    }
    const files = ready.filter(isUploaded);
    return enqueue(view, { text: withFileLabels(text, ready), draft, photos, ...(files.length ? { attachments: ready } : {}), origin: 'draft' });
  }

  async function choose(view: View, text: string) {
    const conversation = state.conversations[view.stream];
    const asked = conversation?.messages.findLastIndex(({ choices }) => choices) ?? -1;
    // Of a question that takes several, the ticked options come as its lines (ARCH-23).
    if (!conversation || asked < 0 || !answeredOptions(conversation.messages[asked], text).length || !questionOpen(conversation.messages, asked) || conversation.waiting?.length
      || state.outbox[view.stream]?.length || isWorking(conversation, roomOf(view.stream))) return false;
    return enqueue(view, { text, photos: [], origin: 'option' });
  }

  // The request of a button on an owner's screen travels in the lobby.
  async function sendRequest(text: string) {
    const view = { stream: keyOf(lobbyStream) };
    if (state.dev || isSendBlocked(state.conversations[view.stream])) return false;
    const entry = { text, photos: [], origin: 'screen' as const };
    if (!messageRefusal(view, entry)) return enqueue(view, entry);
    if (state.phase === 'home') restoreDraft(view.stream, text);
    return false;
  }

  function editDraft(stream: string, text: string) {
    if (!text && state.heldDrafts[stream]) return set(releasePatch(stream, state.draftAttachments[stream]));
    set({ drafts: { ...state.drafts, [stream]: text } });
  }

  function restoreDraft(stream: string, text: string) {
    const draft = state.drafts[stream] ?? '';
    if (!draft.includes(text)) editDraft(stream, draft.trim() ? `${draft}\n${text}` : text);
  }

  /**
   * Words put into the box to be sent. `alone`: as a message of their own. What stands in the box is held meanwhile. So it is
   * for a command, which would take the words for its arguments.
   */
  function quoteInDraft(stream: string, text: string, alone = false) {
    const draft = draftOf(stream);
    if (draft.text === text || !(alone || draft.text.trimStart().startsWith('/'))) return restoreDraft(stream, text);
    // Photos still being prepared belong to what is held, not to these words.
    const pending = [...picks].filter(({ key }) => key === stream);
    if (!draft.text.trim() && !draft.photos.length && !pending.length) return editDraft(stream, text);
    for (const pick of pending) pick.held = true;
    set({ heldDrafts: { ...state.heldDrafts, [stream]: joinDrafts(draft, state.heldDrafts[stream]) }, ...draftPatch(stream, { text, photos: [] }) });
  }

  const imageLimit = (stream: string) => state.conversations[stream]?.images ?? DEFAULT_IMAGE_LIMIT;

  function setImageIssue(stream: string, issue?: ImageIssue) {
    set({ imageIssues: { ...state.imageIssues, [stream]: issue } });
  }

  function prepareImages(from: string, files: readonly Blob[]) {
    if (!files.length || state.phase !== 'home') return Promise.resolve();
    const current = generation;
    const key = realKey(from);
    const pick: { key: string; held?: boolean } = { key };
    // Once the held draft is back in the box, its photos go there again.
    const heldDraft = () => pick.held ? state.heldDrafts[pick.key] : undefined;
    picks.add(pick);
    set({ preparing: { ...state.preparing, [key]: (state.preparing[key] ?? 0) + files.length } });
    setImageIssue(key);
    // One file at a time, so successive picks cannot pass the count limit together.
    const run = (imageQueues.get(key) ?? Promise.resolve()).then(async () => {
      for (const file of files) {
        const limit = imageLimit(pick.key);
        const full = () => ((heldDraft()?.photos ?? state.draftAttachments[pick.key])?.filter(isPhoto).length ?? 0) >= limit.count;
        const result = full() ? undefined : await prepare(file, limit).catch(() => ({ refused: 'type' as const }));
        if (current !== generation) return;
        const stream = pick.key, held = heldDraft();
        if (result && 'refused' in result) setImageIssue(stream, { kind: result.refused, limit });
        else if (!result || full()) setImageIssue(stream, { kind: 'count', limit });
        else if (held) set({ heldDrafts: { ...state.heldDrafts, [stream]: { ...held, photos: [...held.photos, result.image] } } });
        else set({ draftAttachments: { ...state.draftAttachments, [stream]: [...state.draftAttachments[stream] ?? [], result.image] } });
        set({ preparing: { ...state.preparing, [stream]: (state.preparing[stream] ?? 1) - 1 } });
      }
    }).finally(() => picks.delete(pick));
    imageQueues.set(key, run);
    return run;
  }

  function stopUploads() {
    for (const controller of uploads.values()) controller.abort();
    uploads.clear();
    uploadQueues.clear();
  }

  function fileIssue(key: string, en: string, ko: string) {
    set({ messageErrors: { ...state.messageErrors, [key]: state.lang === 'ko' ? ko : en } });
  }

  function fileCountReason(count: number) {
    const files = count === 1 ? 'file' : 'files';
    return state.lang === 'ko' ? `메시지에는 파일을 ${count}개까지 첨부할 수 있습니다.` : `Attach up to ${count} ${files} per message.`;
  }

  function addFiles(key: string, files: readonly Blob[]) {
    if (!files.length) return Promise.resolve();
    if (state.external) {
      fileIssue(key, 'An external session can attach photos only.', '외부 세션에서는 사진만 첨부할 수 있습니다.');
      return Promise.resolve();
    }
    const place = splitKey(key).stream;
    const current = generation;
    const pending = files.map((blob) => {
      const row: UploadRow = {
        id: `upload-${++nextUpload}`, name: ('name' in blob && typeof blob.name === 'string' ? blob.name : 'file'),
        bytes: blob.size, progress: 0, status: 'uploading',
      };
      const controller = new AbortController();
      uploads.set(row.id, controller);
      return { row, controller, blob };
    });
    set({ draftAttachments: { ...state.draftAttachments, [key]: [...draftOf(key).photos, ...pending.map(({ row }) => row)] } });
    const run = (uploadQueues.get(place) ?? Promise.resolve()).then(async () => {
      let limits: Awaited<ReturnType<typeof readFiles>>['limits'];
      for (const { row, controller, blob } of pending) {
        const stream = () => realKey(key);
        const active = () => current === generation && !controller.signal.aborted;
        const locate = () => {
          const held = state.heldDrafts[stream()];
          return held?.photos.some((item) => 'id' in item && item.id === row.id)
            ? { draft: held, held: true } : { draft: draftOf(stream()), held: false };
        };
        const replace = (next?: Attachment, saveDraft = true) => {
          if (!active()) return;
          const target = stream(), { draft, held } = locate();
          const photos = draft.photos.flatMap((item) => 'id' in item && item.id === row.id ? next ?? [] : item);
          if (held) set({ heldDrafts: { ...state.heldDrafts, [target]: { ...draft, photos } } }, saveDraft);
          else set({ draftAttachments: { ...state.draftAttachments, [target]: photos } }, saveDraft);
        };
        try {
          if (!active()) continue;
          limits ??= (await readFiles(transport, place)).limits;
          if (!active()) continue;
          if (!limits) throw new Error('File limits unavailable');
          if (locate().draft.photos.filter(isUploaded).length >= limits.count) {
            set({ messageErrors: { ...state.messageErrors, [stream()]: fileCountReason(limits.count) } });
          } else if (row.bytes > limits.bytes) {
            fileIssue(stream(), `${row.name} exceeds the ${limits.bytes.toLocaleString('en')} byte limit.`,
              `${row.name} 파일이 ${limits.bytes.toLocaleString('ko')}바이트 제한을 초과합니다.`);
          } else {
            const file = await upload(uploadFilePath(place, row.name), blob, {
              signal: controller.signal,
              progress: (progress) => replace({ ...row, progress }, false),
            });
            if (active()) replace(file);
            else if (current === generation) void deleteFile(transport, place, file.id).catch(() => {});
            continue;
          }
          replace();
        } catch (error) {
          if (!active()) continue;
          if (error instanceof HttpError && error.status === 401) return unpair();
          replace();
          const detail = error instanceof HttpError ? (error.data as { reason?: unknown } | null)?.reason : undefined;
          const reason = typeof detail === 'string' && detail.trim() || (error instanceof HttpError && refusalText(error));
          if (reason) set({ messageErrors: { ...state.messageErrors, [stream()]: reason } });
          else fileIssue(stream(), `Could not upload ${row.name}.`, `${row.name} 파일을 업로드하지 못했습니다.`);
        } finally {
          uploads.delete(row.id);
        }
      }
    }).finally(() => { if (uploadQueues.get(place) === run) uploadQueues.delete(place); });
    uploadQueues.set(place, run);
    return run;
  }

  /** `imagesOnly`: the owner asked for images, so another file is refused and not uploaded. */
  function addImages(key: string, files: readonly Blob[], imagesOnly = false) {
    if (state.phase !== 'home') return Promise.resolve();
    // The photo path also accepts unnamed blobs from callers that supply the image bytes directly.
    const photo = (file: Blob) => imagesOnly || isPhotoMime(file.type) || (!file.type && !('name' in file));
    const images = files.filter(photo);
    const other = files.filter((file) => !photo(file));
    return Promise.all([prepareImages(key, images), addFiles(realKey(key), other)]).then(() => {});
  }

  function removeAttachment(stream: string, index: number) {
    const rows = draftOf(stream).photos;
    const row = rows[index];
    if (!row) return;
    if ('status' in row && row.status === 'uploading') uploads.get(row.id)?.abort();
    set({ draftAttachments: { ...state.draftAttachments, [stream]: rows.filter((_, at) => at !== index) } });
    if (isUploaded(row)) void deleteFile(transport, stream, row.id).catch(() => {});
    if (isPhoto(row)) setImageIssue(stream);
  }

  function removeImage(stream: string, index: number) {
    const image = state.attachments[stream]?.[index];
    if (image) removeAttachment(stream, draftOf(stream).photos.indexOf(image));
  }

  function setLanguage(lang: Language) {
    if (lang === state.lang) return;
    chosen = lang;
    keep(LANGUAGE_KEY, lang);
    set({ lang });
    if (!state.external && !state.dev) void pushControl?.resend();
    // Only streams that have an engine: telling another room would open one.
    for (const stream of new Set([...told.keys(), ...[...opened].filter((stream) => state.conversations[stream])])) void tell(stream);
    if (!state.external && canPost()) for (const { id, omakase: work } of state.rooms) if (omakaseWorks(work)) void tellOmakase(id, lang);
  }

  function dismissSuggestion(stream: string) {
    const conversation = state.conversations[stream];
    if (conversation?.suggestion) {
      set({ conversations: { ...state.conversations, [stream]: { ...conversation, suggestion: undefined } } });
    }
  }

  const nextRequest = () => lastRequest = Math.max(clock(), lastRequest + 1);

  function failSheet(request: number) {
    if (state.sheet?.pending === request) set({ sheet: { ...state.sheet, pending: undefined, phase: 'editing', error: 'setupError' } });
  }

  async function openSetup(view: View, suggestion: SettingSuggestion) {
    if (state.sheet || state.connection !== 'online') return;
    const request = nextRequest();
    set({ sheet: openSheet(view.stream, splitKey(view.stream).stream === lobbyStream, suggestion, request) });
    if (!await deliver(view.stream, { type: 'setup', request })) failSheet(request);
  }

  function editSheet(patch: Partial<Pick<Sheet, 'policy' | 'level' | 'global' | 'models'>>) {
    if (state.sheet?.phase === 'editing') set({ sheet: { ...state.sheet, ...patch, error: undefined } });
  }

  // Cancel returns the request to the composer. A request that already ran again stays where it went.
  function closeSheet() {
    const sheet = state.sheet;
    if (!sheet) return;
    set({ sheet: null });
    if (sheet.phase !== 'saved') restoreDraft(sheet.stream, sheet.suggestion.request);
  }

  async function runAgain(stream: string, message: string) {
    dismissSuggestion(stream);
    const { stream: place } = splitKey(stream);
    const view = { stream, ...(place === lobbyStream ? {} : { id: place.slice(roomPrefix.length) }) };
    const entry = { text: message, photos: [], origin: 'screen' as const };
    if (!messageRefusal(view, entry)) {
      if (await enqueue(view, entry)) return;
    } else restoreDraft(stream, message);
    if (state.sheet?.stream === stream) set({ sheet: { ...state.sheet, error: 'requestReturned' } });
  }

  // From the settings no request waits to run again, and nothing is suggested.
  const openSetting = (view: View, key: string) => openSetup(view,
    { key: key === 'yammy-level' ? key : 'agents', value: '', why: '', current: '', request: '' });

  async function saveSheet() {
    const sheet = state.sheet;
    if (!sheet || !canSave(sheet)) return;
    const message = followUp(state.lang, sheet);
    if (message.length > MESSAGE_LENGTH) return set({ sheet: { ...sheet, error: 'tooLong' } });
    // Only the coordinator changes the policy: one message carries the change and the request.
    const changed = changes(sheet);
    if (!changed.scope && !changed.models) {
      set({ sheet: null });
      return runAgain(sheet.stream, message);
    }
    const request = nextRequest();
    set({ sheet: { ...sheet, message, phase: 'saving', pending: request, error: undefined } });
    const save = {
      type: 'saveSetup', request, yammyLevel: sheet.level, global: sheet.global,
      ...(changed.models ? { models: changedModels(sheet) } : {}),
    } as const;
    if (!await deliver(sheet.stream, save)) failSheet(request);
  }

  function onSheetFrame(frame: ChatFrame, conversation: Conversation) {
    const sheet = state.sheet;
    if (!sheet) return;
    // A turn or a run started elsewhere comes first: the sheet gives the request back.
    const taken = frame.type === 'start' || (frame.type === 'run' && frame.state === 'working');
    if (taken && sheet.suggestion.request && (sheet.phase === 'loading' || sheet.phase === 'editing')) return closeSheet();
    if (frame.type !== 'setup' || !conversation.setup) return;
    const next = receiveSetup(sheet, conversation.setup);
    set({ sheet: next.sheet });
    const message = next.sheet.message ?? next.sheet.suggestion.request;
    if (next.saved && message) void runAgain(next.sheet.stream, message);
  }

  function setYammy(stream: string, sheet: YammySheet) {
    set({ yammy: { ...state.yammy, [stream]: sheet } });
  }

  function failYammy(key: string, request: number) {
    const stream = realKey(key);
    if (state.yammy[stream]?.pending === request) setYammy(stream, { error: 'setupError' });
  }

  async function openYammy({ stream, id }: View) {
    const open = state.yammy[stream];
    if (open?.hidden) return setYammy(stream, { ...open, hidden: false });
    if (open || !id) return;
    // While a run works the sheet has no inputs: the empty one holds the way to it. The development server starts none.
    const working = runOf(state.rooms.find((room) => room.id === id));
    if (working || state.dev) {
      if (working) setYammy(stream, {});
      return;
    }
    // The server shows an external session no setting, so its sheet asks for none.
    if (state.external) return setYammy(stream, { info: EXTERNAL_YAMMY });
    const request = nextRequest();
    setYammy(stream, { pending: request });
    // A later sheet has another id, so a timer that outlives its own sheet changes nothing.
    setTimeout(() => failYammy(stream, request), SETUP_WAIT_MS);
    if (!await deliver(stream, { type: 'setup', request })) failYammy(stream, request);
  }

  function onYammyFrame(stream: string, frame: ChatFrame) {
    const pending = state.yammy[stream]?.pending;
    if (frame.type !== 'setup' || pending === undefined || pending !== frame.request) return;
    const info = frame.error === undefined ? readYammySetup(frame.result) : undefined;
    setYammy(stream, info ? { info } : { error: frame.error === undefined ? 'setupError' : { text: frame.error } });
  }

  // The sheet and the submitted command belong to the run. Everything else stays in the ordinary chat.
  function yammyPlacement(key: string, command?: number): { replaceEmpty?: string } {
    const { stream, id } = splitKey(key);
    const place = state.places[stream];
    const tab = id && place?.records[id];
    if (state.external || !stream.startsWith(roomPrefix) || !tab || !tab.open || !place.order.includes(id)
      || place.closing.includes(id) || !isEmpty(stream, tab, command) || holdsInput(key)
      || state.conversations[key]?.waiting?.length) return {};
    return { replaceEmpty: id };
  }

  function placeYammy(key: string, record: ConversationRecord, requested: string | undefined, replaced: unknown, inChat = true) {
    const { stream } = splitKey(key);
    const source = requested && requested === replaced ? requested : undefined;
    const show = isViewed(key) && inChat;
    if (show && state.sheet) closeSheet();
    changePlace(stream, ({ order, records, shown, opening }) => {
      const selection = { shown: show ? record.id : shown, opening: opening.filter((id) => id !== source) };
      // A list delivered before the reply already has the server's order and may have a newer title.
      if (order.includes(record.id)) return selection;
      const swap = source && order.includes(source);
      return {
        order: swap ? order.map((id) => id === source ? record.id : id) : [...order, record.id],
        records: { ...records, ...(swap && { [source]: { ...records[source], open: false } }), [record.id]: record },
        ...selection,
      };
    });
    if (show) afterShowing(stream, record.id);
    // The closed empty id can no longer receive anything. Give later input its own ordinary tab.
    if (source && (holdsInput(key) || state.outbox[key]?.length)) {
      const temporary = addTemporary(stream);
      moveLocal(key, conversationKey(stream, temporary));
      if (state.places[stream]?.shown === source) changePlace(stream, () => ({ shown: temporary }));
      void create(stream);
    }
    void loadTabs(stream);
  }

  /**
   * Starts the run in a conversation of its own (WEB-28). The sheet waits for it, and a refusal leaves the sheet with its reason and
   * the choices. `inChat`: whether the room's chat is still on the screen when the conversation is there.
   */
  async function startYammy({ stream, id }: View, choices: YammyChoices, inChat: () => boolean) {
    const { info, starting } = state.yammy[stream] ?? {};
    if (!info || starting || !id || !canPost()) return;
    const current = generation;
    setYammy(stream, { info, choices, starting: true });
    // The conversation can get its name from the server meanwhile.
    const refuse = (error: YammySheet['error']) => setYammy(realKey(stream), { info, choices, error });
    try {
      const creation = creationOf(stream);
      if (creation && !await creation) {
        if (current === generation) refuse('yammyStartError');
        return;
      }
      if (current !== generation) return;
      const key = realKey(stream);
      const placement = yammyPlacement(key);
      if (placement.replaceEmpty) setYammy(key, { ...state.yammy[key], ...placement });
      const page = await transport.post<{ conversation?: unknown; replaced?: unknown } | null>(
        routes.startYammy.path.replace(':id', encodeURIComponent(id)), { ...startBody(choices), ...placement });
      if (current !== generation) return;
      const record = readConversationRecord(page?.conversation);
      closeYammy(key, true);
      void refreshRooms();
      if (record) placeYammy(key, record, placement.replaceEmpty, page?.replaced, inChat());
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      // What works in the room may be what the owner has not seen yet.
      void refreshRooms();
      if (!(error instanceof HttpError)) return refuse('yammyNoAnswer');
      const text = refusalText(error);
      refuse(startRefusal(error.data) ?? (text ? { text } : 'yammyStartError'));
    } finally {
      if (current === generation) void postNextMessage(realKey(stream));
    }
  }

  /** A start on its way goes on. `ended`: it has its answer. */
  function closeYammy(stream: string, ended = false) {
    const sheet = state.yammy[stream];
    if (sheet?.starting && !ended) setYammy(stream, { ...sheet, hidden: true });
    else set({ yammy: without(state.yammy, stream) });
  }

  /** Ends the whole run of a room. Resolves to whether the server took it. The press stays until the run has ended. */
  async function stopYammyRun(id: string) {
    if (!canPost() || state.yammyStopping[id]) return false;
    const current = generation;
    set({ yammyStopping: { ...state.yammyStopping, [id]: true }, yammyStopErrors: without(state.yammyStopErrors, id) });
    try {
      await transport.post(routes.stopYammy.path.replace(':id', encodeURIComponent(id)), {});
      if (current !== generation) return false;
      void refreshRooms();
      return true;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) {
        unpair();
        return false;
      }
      // The end of the run, or a lost connection, can have taken the press back already.
      if (state.yammyStopping[id]) {
        const reason = error instanceof HttpError && refusalText(error) || true;
        set({ yammyStopping: without(state.yammyStopping, id), yammyStopErrors: { ...state.yammyStopErrors, [id]: reason } });
      }
      if (error instanceof HttpError && error.status === 409) void refreshRooms();
      return false;
    }
  }

  function takeKit(project: string, change: KitChange) {
    if (change.state === 'running') kitWatched.add(project);
    const ended = change.state === 'done' && kitWatched.delete(project);
    set({
      kits: { ...state.kits, [project]: change },
      ...(change.state === 'running' || ended ? { kitRefusals: without(state.kitRefusals, project) } : {}),
      // The install for a tool ends with the message that waited for it, not with a card.
      ...(ended && !change.tool ? { kitResults: { ...state.kitResults, [project]: change } } : {}),
    });
  }

  // An external session has no route for it (WEB-32). Changes told during a read share one more read.
  async function loadKit(project: string) {
    if (state.phase !== 'home' || state.external) return;
    const running = kitLoads.get(project);
    if (running) {
      running.pending = true;
      return;
    }
    const current = generation;
    const load = { pending: false };
    kitLoads.set(project, load);
    try {
      do {
        load.pending = false;
        const change = readKitChange(await transport.get(kitPath(project)));
        if (current !== generation) return;
        if (change) takeKit(project, change);
      } while (load.pending);
    } catch (error) {
      if (current === generation && error instanceof HttpError && error.status === 401) unpair();
    } finally {
      if (kitLoads.get(project) === load) kitLoads.delete(project);
    }
  }

  /** Installs or updates the GUSTA of a held room's project. The server answers when that has ended. */
  async function changeKit(project: string) {
    if (!canPost() || state.external || state.kitStarting[project]) return;
    const current = generation;
    kitWatched.add(project);
    set({
      kitStarting: { ...state.kitStarting, [project]: true },
      kitRefusals: without(state.kitRefusals, project), kitResults: without(state.kitResults, project),
    });
    try {
      const change = readKitChange(await transport.post(kitPath(project), {}));
      if (current !== generation) return;
      if (change) takeKit(project, change);
      else await loadKit(project);
      await refreshRooms();
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      // Without an answer the server's state decides, now or after reconnecting.
      if (error instanceof HttpError) {
        set({ kitRefusals: { ...state.kitRefusals, [project]: refusalText(error) || true } });
      }
      void loadKit(project);
      void refreshRooms();
    } finally {
      if (current === generation) set({ kitStarting: without(state.kitStarting, project) });
    }
  }

  /**
   * Installs GUSTA for the tool that the conversation's message was refused for, then sends what stands in the input box.
   * The server answers when the install has ended.
   */
  async function installToolKit(view: View) {
    const key = view.stream;
    const { tool, starting } = state.kitTools[key] ?? {};
    if (!view.id || !tool || starting || !canPost() || state.external) return;
    const current = generation;
    // Another tool chosen meanwhile took the card away.
    const mine = () => current === generation && state.kitTools[key]?.tool === tool;
    const tell = (change: Partial<ToolKit>) => set({ kitTools: { ...state.kitTools, [key]: { tool, ...change } } });
    tell({ starting: true });
    try {
      const change = readKitChange(await transport.post(kitPath(view.id), { tool }));
      if (!mine()) return;
      if (change?.state !== 'done') return tell({ refusal: change?.error || true });
      // Installed in the folder but not on the land branch: the message stays until the owner has seen why.
      if (change.land === 'refused') {
        return tell({ refusal: [t(state.lang, 'kitNotLanded'), change.landDetail].filter(Boolean).join('\n') });
      }
      set({ kitTools: without(state.kitTools, key) });
      void models.load(key);
      await send(view);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401 && current === generation) return unpair();
      if (mine()) tell({ refusal: (error instanceof HttpError && refusalText(error)) || true });
    }
  }

  function dismissKitResult(project: string) {
    set({ kitResults: without(state.kitResults, project) });
  }

  async function loadRights(project: string) {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = Symbol();
    rightsLoads.set(project, request);
    const latest = () => current === generation && rightsLoads.get(project) === request;
    const failed = (value: boolean) => set({ rightsErrors: { ...state.rightsErrors, [project]: value } });
    try {
      const data = await transport.get<object>(rightsPath(routes.rights.path, { id: project }));
      // An external session's answer has no always-allowed list (WEB-32).
      const rights = readRights(state.external ? { ...data, always: [] } : data);
      if (!latest()) return;
      if (rights) set({ rights: { ...state.rights, [project]: rights } });
      failed(!rights);
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      // A server without the route has no request to show.
      else failed(!(error instanceof HttpError && error.status === 404));
    }
  }

  function onRights(data: unknown) {
    const change = readRightsRequest(data);
    const project = change?.project ?? readRightsMark(data);
    // Only a room that was opened: opening one reads the whole list.
    if (!project || !rightsLoads.has(project)) return;
    if (change) {
      const { requests = [], always = [], external = false, commanded = [], holding } = state.rights[project] ?? {};
      set({ rights: { ...state.rights, [project]: { always, external, commanded, ...(holding && { holding }), requests: applyRightsChange(requests, change) } } });
    }
    // The event does not say what is always allowed now.
    void loadRights(project);
  }

  // The conversations that keep the room's mark: closed one by one, then a new one starts and ends the mark (WEB-33).
  // The press stops nothing: the first that cannot be closed ends it, and what was closed stays closed.
  async function endMark(project: string) {
    const stream = roomStream(project);
    const holders = new Set(state.rights[project]?.holding?.map(({ id }) => id));
    for (const { id } of placeTabs(state.places[stream])) {
      if (holders.has(id) && !await closeConversation(stream, id)) return false;
    }
    return newConversation(stream);
  }

  async function answerRights(project: string, request: string, answer: RightsAnswer, words?: string) {
    const reply = await ask(() => transport.post(rightsPath(routes.answerRights.path, { id: project, request }),
      { answer, ...(words ? { words } : {}) }));
    // Also after a refusal: the request can have been answered elsewhere.
    void loadRights(project);
    return reply;
  }

  async function withdrawRights(project: string, kind: string) {
    const reply = await ask(() => transport.del(rightsPath(routes.withdrawRights.path, { id: project, kind })));
    const rights = state.rights[project];
    if (reply.ok && rights) {
      set({ rights: { ...state.rights, [project]: { ...rights, always: rights.always.filter((entry) => entry !== kind) } } });
      // A list asked for before the change must not bring the entry back.
      void loadRights(project);
    }
    return reply;
  }

  const setLive = (project: string, patch: LiveRoom) =>
    set({ live: { ...state.live, [project]: { ...state.live[project], ...patch } } });

  function forgetLive() {
    for (const { timer } of liveHeard.values()) clearTimeout(timer);
    for (const collection of [liveLoads, liveHeard, livePresses, publishLoads, letterLoads]) collection.clear();
  }

  function showLive(project: string, shown: LiveState, patch?: LiveRoom) {
    clearTimeout(liveHeard.get(project)?.timer);
    // By itself, because the read that would refresh it can wait long for its answer.
    const timer = setTimeout(() => setLive(project, { stale: true }), LIVE_VIEW.staleMs);
    liveHeard.set(project, { at: clock(), timer });
    setLive(project, { shown, failed: false, stale: false, ...patch });
  }

  async function loadLive(project: string) {
    if (state.phase !== 'home' || state.external) return;
    const current = generation;
    const heard = liveHeard.get(project);
    // The timer of a page that slept is late.
    if (heard && clock() - heard.at >= LIVE_VIEW.staleMs) setLive(project, { stale: true });
    const press = livePresses.get(project);
    const request = Symbol();
    liveLoads.set(project, request);
    const latest = () => current === generation && liveLoads.get(project) === request;
    try {
      const shown = readLive(await transport.get(livePath(project)));
      if (!latest()) return;
      if (!shown) return setLive(project, { failed: true });
      // Asked after the connection was lost: what the server tells now decides, the change it still runs included.
      const settled = press?.cut && livePresses.get(project) === press;
      if (settled) livePresses.delete(project);
      showLive(project, shown, settled ? { changing: undefined } : undefined);
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else setLive(project, { failed: true });
    }
  }

  // The journal replays old changes, so the event only says that there is something to read.
  function onLive(stream: string, change: unknown) {
    for (const project of liveLoads.keys()) {
      if (roomStream(project) !== stream) continue;
      // What was refused before a change that went well is over.
      if (change === 'published' || change === 'stopped' || change === 'started') setLive(project, { refusal: undefined });
      void loadLive(project);
    }
    // A waiting card counts the needed values that are empty, and no `publish` event follows a value.
    if (change === 'values') onPublish(stream);
  }

  async function changeLive(project: string, change: LiveChange) {
    if (state.external || state.connection !== 'online' || state.live[project]?.changing) return;
    const current = generation;
    const press = { cut: false };
    livePresses.set(project, press);
    setLive(project, { changing: change, refusal: undefined });
    const reply = await ask(() => transport.post(liveChangePath(project, change), {}), readLive);
    if (current !== generation) return;
    // A read has settled this press already, and its answer can be older than that.
    if (livePresses.get(project) !== press) return void loadLive(project);
    if (reply.ok || reply.status) livePresses.delete(project);
    if (reply.ok) showLive(project, reply.data, { changing: undefined });
    else if (reply.status) setLive(project, { changing: undefined, refusal: { change, reason: reply.refusal || true } });
    // Also after an answer: an event can have told a later state. Without an answer this read decides.
    await loadLive(project);
    if (current !== generation || livePresses.get(project) !== press) return;
    livePresses.delete(project);
    setLive(project, { changing: undefined });
  }

  const setPublishes = (project: string, patch: Partial<RoomPublishes>) => set({ publishes: { ...state.publishes,
    [project]: { ...state.publishes[project] ?? { requests: [], failed: false, presses: {} }, ...patch } } });
  const publishPresses = (project: string) => state.publishes[project]?.presses ?? {};
  const setPublishPress = (project: string, request: string, press: PublishPress) =>
    setPublishes(project, { presses: { ...publishPresses(project), [request]: press } });

  // The answers to these may never come over the lost connection.
  function cutPublishPresses() {
    for (const [project, { presses }] of Object.entries(state.publishes)) {
      for (const [request, press] of Object.entries(presses)) {
        if (press.state === 'sent') setPublishPress(project, request, { ...press, state: 'unsure' });
      }
    }
  }

  async function loadPublishes(project: string) {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = Symbol();
    publishLoads.set(project, request);
    const latest = () => current === generation && publishLoads.get(project) === request;
    const before = publishPresses(project);
    try {
      const requests = readPublishes(await transport.get(publishesPath(project)));
      if (!latest()) return;
      setPublishes(project, requests
        ? { requests, failed: false, presses: settlePresses(publishPresses(project), before, requests) } : { failed: true });
      // Its card tells the step, which the product's state holds. The `live` events keep that state fresh from here.
      if (requests?.some(({ state }) => state === 'publishing')) void loadLive(project);
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      // A server without the route has no request to show.
      else setPublishes(project, { failed: !(error instanceof HttpError && error.status === 404) });
    }
  }

  // The journal replays old changes here too. Only a room that was opened is read.
  function onPublish(stream: string) {
    for (const project of publishLoads.keys()) if (roomStream(project) === stream) void loadPublishes(project);
  }

  async function answerPublish(project: string, request: string, answer: PublishAnswer) {
    const current = generation;
    const press = { key: Symbol(), answer };
    setPublishPress(project, request, { ...press, state: 'sent' });
    const reply = await ask(() => transport.post(answerPublishPath(project, request), { answer }));
    if (current !== generation) return;
    // None when a read settled this press already. A later press has a key of its own.
    const shown = publishPresses(project)[request];
    if (!shown || shown.key === press.key) {
      if (reply.ok) {
        if (shown) setPublishPress(project, request, { ...press, state: 'taken' });
      // A gateway's or a server's failure does not tell whether the press was taken.
      } else if (reply.status && reply.status < 500) setPublishPress(project, request, { ...press, state: 'refused', reason: reply.refusal });
      else if (shown?.state === 'sent') setPublishPress(project, request, { ...press, state: 'unsure' });
    }
    // Also after a refusal: the request can have been answered elsewhere.
    await loadPublishes(project);
  }

  const noLetters: RoomLetters = { letters: [], stopped: [], failed: false, presses: {}, takeBacks: {} };
  const setLetters = (project: string, patch: Partial<RoomLetters>) =>
    set({ letters: { ...state.letters, [project]: { ...state.letters[project] ?? noLetters, ...patch } } });
  type PressList = 'presses' | 'takeBacks';
  const letterPresses = (project: string, list: PressList) => state.letters[project]?.[list] ?? {};
  const setLetterPress = (project: string, list: PressList, id: string, press: LetterPress) =>
    setLetters(project, { [list]: { ...letterPresses(project, list), [id]: press } });

  /** No answer of a press that was on its way may come any more. */
  function cutLetterPresses() {
    for (const [project, room] of Object.entries(state.letters)) {
      for (const list of ['presses', 'takeBacks'] as const) {
        for (const [id, press] of Object.entries(room[list])) {
          if (press.state === 'sent') setLetterPress(project, list, id, { ...press, state: 'unsure' });
        }
      }
    }
  }

  async function loadLetters(project: string) {
    if (state.phase !== 'home' || state.external) return;
    const current = generation;
    const request = Symbol();
    letterLoads.set(project, request);
    const latest = () => current === generation && letterLoads.get(project) === request;
    const before = { presses: letterPresses(project, 'presses'), takeBacks: letterPresses(project, 'takeBacks') };
    try {
      const read = readLetters(await transport.get(lettersPath(project)));
      if (!latest()) return;
      if (!read) return setLetters(project, { failed: true });
      setLetters(project, {
        ...read, failed: false,
        presses: settleLetterPresses(letterPresses(project, 'presses'), before.presses,
          (id, { on }) => read.letters.some((letter) => letter.id === id && letter.state === on)),
        takeBacks: settleLetterPresses(letterPresses(project, 'takeBacks'), before.takeBacks,
          (id) => read.stopped.some((sender) => sender.id === id)),
      });
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      // A server without the route has no letters.
      else if (error instanceof HttpError && error.status === 404) setLetters(project, noLetters);
      else setLetters(project, { failed: true });
    }
  }

  function onLetter(stream: string) {
    // Only a room that was opened: opening one reads the whole list.
    for (const project of letterLoads.keys()) if (roomStream(project) === stream) void loadLetters(project);
  }

  /** Sends one press once. A refusal of the server stays with the press and is returned as text. */
  async function pressLetter(
    project: string, list: PressList, id: string, pressed: Pick<LetterPress, 'answer' | 'on'>, request: () => Promise<unknown>,
  ) {
    const current = generation;
    const press = { key: Symbol(), ...pressed };
    setLetterPress(project, list, id, { ...press, state: 'sent' });
    const reply = await ask(request);
    if (current !== generation) return reply;
    // None when a read settled this press already. A later press has a key of its own.
    const shown = letterPresses(project, list)[id];
    if (!shown || shown.key === press.key) {
      if (reply.ok) {
        if (shown) setLetterPress(project, list, id, { ...press, state: 'taken' });
      // A gateway's or a server's failure does not tell whether the press was taken.
      } else if (reply.status && reply.status < 500) setLetterPress(project, list, id, { ...press, state: 'refused', reason: reply.refusal });
      else if (shown?.state === 'sent') setLetterPress(project, list, id, { ...press, state: 'unsure' });
    }
    // Also after a refusal: the letter can have been answered elsewhere.
    await loadLetters(project);
    return reply;
  }

  /** `stop`: with a refusal, no more letters of that sender are taken. */
  async function answerLetter(project: string, id: string, answer: LetterAnswer, words?: string, stop?: boolean) {
    const letter = state.letters[project]?.letters.find((item) => item.id === id);
    if (state.phase !== 'home' || state.external || !letter) return;
    return pressLetter(project, 'presses', id, { answer, on: letter.state }, () => transport.post(answerLetterPath(project, id),
      { answer, ...(words ? { words } : {}), ...(stop ? { stop } : {}) }));
  }

  async function takeLetters(project: string, sender: string) {
    if (state.phase !== 'home' || state.external) return;
    return pressLetter(project, 'takeBacks', sender, { answer: 'take-back', on: null },
      () => transport.del(takeLettersPath(project, sender)));
  }

  const live: LiveSource = {
    subscribe,
    offered: () => !state.external,
    room: (project) => state.live[project],
    load: (project) => void loadLive(project),
    change: (project, change) => void changeLive(project, change),
    readHosts: (project) => ask(() => transport.get(liveHostsPath(project)), readHosts),
    addHost: (project, host) => ask(() => transport.post(liveHostsPath(project), { host }), readHosts),
    removeHost: (project, host) => ask(() => transport.del(liveHostPath(project, host)), readHosts),
    readValues: (project) => ask(() => transport.get(liveValuesPath(project)), readValues),
    setValue: (project, name, value, open) => ask(() => transport.post(liveValuesPath(project), { name, value, ...(open && { open }) }), readValueNames),
    secretValue: (project, name) => ask(() => transport.post(liveValuesPath(project), { name, open: false }), readValueNames),
    undoValue: (project, name, undo) => ask(() => transport.post(liveValuesPath(project), { name, undo }), readValueNames),
    removeValue: (project, name) => ask(() => transport.del(liveValuePath(project, name)), readValueNames),
    readBuild: (project, version) => ask(() => transport.get(liveBuildPath(project, version)), readBuild),
  };
  // A room gets its reads as one object.
  const roomReads = { ...progress, ...exhibits, ...releases, live };

  async function loadDomain() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = domainLoad = Symbol();
    try {
      const data = await transport.get(routes.domain.path);
      if (current !== generation || domainLoad !== request) return;
      const domain = readDomain(data);
      const progress = readDomainProgress(data);
      set({
        ...(domain ? { domain, domainError: false } : { domainError: true }),
        ...(progress !== undefined ? { domainProgress: progress } : {}),
      });
    } catch (error) {
      if (current !== generation || domainLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ domainError: true });
    }
  }

  function onDomain(data: unknown) {
    // Kept before the settings are opened too: an older server tells the step and the owner's part in the events only.
    set({ domainProgress: applyDomainEvent(state.domainProgress, data) });
    if (domainLoad) void loadDomain();
  }

  async function changeDomain(request: () => Promise<unknown>) {
    const answer = await ask(request);
    if (answer.ok) void loadDomain();
    return answer;
  }

  const domainActions: DomainActions = {
    load: () => { void loadDomain(); },
    connect: (request) => changeDomain(() => transport.post(routes.connectDomain.path, request)),
    disconnect: () => changeDomain(() => transport.del(routes.disconnectDomain.path)),
  };

  async function loadExternal() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = externalLoad = Symbol();
    try {
      const external = readExternal(await transport.get(routes.external.path));
      if (current !== generation || externalLoad !== request) return;
      set(external ? { externalAccess: external, externalAccessError: false } : { externalAccessError: true });
    } catch (error) {
      if (current !== generation || externalLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ externalAccessError: true });
    }
  }

  async function loadExternalHost() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = hostLoad = Symbol();
    try {
      const externalHost = readExternalHost(await transport.get(routes.externalHost.path));
      if (current !== generation || hostLoad !== request) return;
      set(externalHost ? { externalHost, externalHostError: false } : { externalHostError: true });
    } catch (error) {
      if (current !== generation || hostLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ externalHostError: true });
    }
  }

  // The event says only that something changed, but for a step of the host name.
  function onExternal(data: unknown) {
    const step = readHostEvent(data);
    if (step && state.externalHost) set({ externalHost: applyHostStep(state.externalHost, step) });
    if (step && hostLoad) void loadExternalHost();
    if (externalLoad) void loadExternal();
  }

  async function changeExternalHost(request: () => Promise<unknown>) {
    const answer = await ask(request);
    void loadExternalHost();
    void loadExternal();
    return answer;
  }

  // Read again after a refusal too: it can say the request or the session is already gone.
  async function changeExternal<T>(request: () => Promise<unknown>, read?: (data: unknown) => T | undefined) {
    const answer = await ask<T>(request, read);
    void loadExternal();
    return answer;
  }

  const externalActions: ExternalActions = {
    load: () => { void loadExternal(); void loadExternalHost(); },
    connect: (host, token) => changeExternalHost(() => transport.post(routes.connectExternalHost.path, { host, token })),
    disconnect: () => changeExternalHost(() => transport.del(routes.disconnectExternalHost.path)),
    issue: (grant) => changeExternal(() => transport.post(routes.issueExternalCode.path, grant), readExternalCode),
    cancel: () => changeExternal(() => transport.del(routes.cancelExternalCode.path)),
    answer: (id, approve) => changeExternal(() =>
      transport.post(routes.answerExternal.path.replace(':id', encodeURIComponent(id)), { approve })),
    end: (id) => changeExternal(() => transport.del(routes.endExternalSession.path.replace(':id', encodeURIComponent(id)))),
    endAll: () => changeExternal(() => transport.del(routes.endExternalSessions.path)),
    removeRight: (id) => changeExternal(() => transport.del(routes.removeExternalRight.path.replace(':id', encodeURIComponent(id)))),
    removeRights: () => changeExternal(() => transport.del(routes.removeExternalRights.path)),
  };

  // One request of a view. Its answer goes to the view that asked and is not kept here.
  async function ask<T = unknown>(request: () => Promise<unknown>, read = (data: unknown) => (data ?? null) as T | undefined): Promise<Answer<T>> {
    const none = { ok: false, refusal: '', status: 0 } as const;
    if (state.phase !== 'home') return none;
    const current = generation;
    try {
      const data = read(await request());
      return current === generation && data !== undefined ? { ok: true, data } : none;
    } catch (error) {
      if (current !== generation || !(error instanceof HttpError)) return none;
      if (error.status === 401) unpair();
      return { ok: false, refusal: refusalText(error), status: error.status };
    }
  }

  // The record of an omakase project (WEB-69), for the view that shows it. Nothing of it is kept here.
  const omakase = {
    read: (project: string) => ask(() => transport.get(roomOmakasePath(project)), readOmakaseRecord),
    /** `tell` gets the stream and the data of each `omakase` event. The answer ends that. */
    listen(tell: (stream: string, data: unknown) => void) {
      omakaseListeners.add(tell);
      return () => { omakaseListeners.delete(tell); };
    },
  };

  const workspaceActions: WorkspaceActions = {
    load: (project) => ask(() => transport.get(workspacesPath(project)), readWorkspaces),
    remove: (project, conversation) => ask(() => transport.del(workspacePath(project, conversation))),
  };

  const settingActions: SettingActions = {
    load: (project) => ask(() => transport.get(settingsPath(project)), readSettingList),
    async save(project, change) {
      const answer = await ask(() => transport.post(saveSettingPath(project), change), readSettingList);
      // The tools' state carries this setting and no event follows a change of it: the part that shows it reads again.
      // A first read still on its way may carry the value from before the save: it counts as read, and one more follows.
      if (answer.ok && change.key === TOOLS_UPDATE_SETTING && (state.tools || toolsAsked)) void loadTools();
      return answer;
    },
  };

  // By project, the answers that are on their way: a read waits for them, or it could show their entries again.
  const answering = new Map<string, Promise<void>>();
  // By project, the number of the read the counts are from: an older answer never replaces a newer one.
  const waitingFrom = new Map<string, number>();
  // The card of a conversation and the menu's sheet show one list: every answer of the route replaces it, a read or a
  // press, unless a later request was answered first.
  const learnedRoutes = createDefaultActions(transport, ask);
  const learnedFrom = new Map<string, number>();
  let learnedAsked = 0;
  const learnedAnswer = async (project: string, request: Promise<Answer<LearnedList>>) => {
    const asked = ++learnedAsked;
    const answer = await request;
    if (answer.ok && asked > (learnedFrom.get(project) ?? 0)) {
      learnedFrom.set(project, asked);
      set({ learned: { ...state.learned, [project]: answer.data } });
    }
    return answer;
  };
  const defaultActions: DefaultActions = {
    keepStyle: (project) => learnedAnswer(project, learnedRoutes.keepStyle(project)),
    refuseStyle: (project) => learnedAnswer(project, learnedRoutes.refuseStyle(project)),
    removeStyle: (project) => learnedAnswer(project, learnedRoutes.removeStyle(project)),
    list: (project) => learnedAnswer(project, learnedRoutes.list(project)),
    confirm: (project, id, scope) => learnedAnswer(project, learnedRoutes.confirm(project, id, scope)),
    refuse: (project, id) => learnedAnswer(project, learnedRoutes.refuse(project, id)),
    remove: (project, id) => learnedAnswer(project, learnedRoutes.remove(project, id)),
  };

  let inboxReads = 0;
  /** Every answer changes the same record, and a read asked for meanwhile waits for it. */
  function changeInbox<T>(project: string, path: string, body: unknown, read?: (data: unknown) => T | undefined) {
    const sent = ask<T>(() => transport.post(path, body), read);
    answering.set(project, Promise.all([sent, answering.get(project)]).then(() => {}));
    return sent;
  }
  const inboxActions: InboxActions = {
    async load(project, level, before) {
      await answering.get(project);
      const read = ++inboxReads;
      const answer = await ask(() => transport.get(inboxPath(project, level, before)), readInboxPage);
      if (answer.ok && read > (waitingFrom.get(project) ?? 0)) {
        waitingFrom.set(project, read);
        set({ inboxCounts: { ...state.inboxCounts, [project]: answer.data.counts } });
      }
      return answer;
    },
    answer: (project, entry, answer) => changeInbox(project, inboxAnswerPath(project, entry), { answer }, readInboxAnswer),
    approveLevel: (project, level, ids) => changeInbox(project, inboxLevelPath(project, level), ids ? { ids } : { dryRun: true }, readLevelAnswer),
    async undo(project, answerId) {
      let reason: unknown;
      const answer = await ask(async () => {
        try {
          return await transport.post(inboxUndoPath(project), { answerId });
        } catch (error) {
          if (error instanceof HttpError) reason = (error.data as { reason?: unknown } | null)?.reason;
          throw error;
        }
      });
      return answer.ok ? answer : { ...answer, final: UNDO_ENDED.includes(String(reason)) };
    },
  };

  async function changeAccounts(request: () => Promise<unknown>) {
    const answer = await ask(request);
    if (answer.ok) void loadAccounts();
    return answer;
  }

  const accountActions: AccountActions = {
    add: ({ tool, label }) => changeAccounts(() => transport.post(routes.addAccount.path, { tool, label })),
    remove: (account) => changeAccounts(() => transport.del(accountPath(routes.removeAccount.path, account))),
    startSignIn: (account, side) => ask(() => transport.post(accountPath(routes.signIn.path, account), side ? { side } : {}), (data) => {
      const id = (data as { id?: unknown } | null)?.id;
      return typeof id === 'string' && id ? id : undefined;
    }),
    readSignIn: (id, after) =>
      ask(() => transport.get(`${signInPath(routes.signInState.path, id)}?after=${after}`), readSignInChunk),
    sendSignInLine: (id, text) => ask(() => transport.post(signInPath(routes.signInInput.path, id), { text })),
    cancelSignIn: (id) => ask(() => transport.del(signInPath(routes.signInCancel.path, id))),
    async refresh() {
      // A list asked for before the answer must not replace it.
      const request = accountsLoad = Symbol();
      const answer = await ask(() => transport.post(routes.refreshAccounts.path, {}), readAccounts);
      if (answer.ok && accountsLoad === request) set({ accounts: answer.data, accountsError: false });
      return answer;
    },
  };

  function closeUpgrade(version: string) {
    keep(UPGRADE_CLOSED_KEY, version);
    set({ upgradeClosed: version, upgradeRefusal: null });
  }

  function setUpgrade(upgrade: UpgradeState | null) {
    const ended = upgrade?.state === 'done' && state.upgrade?.state !== 'done';
    set({ upgrade, ...(upgrading(upgrade) ? { upgradeRefusal: null } : {}) });
    // The server now runs another version.
    if (ended) void loadVersion();
  }

  // Reads a record that system events change. Events that arrive during a read, replayed ones too, share one more
  // read: the last word is the server's. `none`: the server has no such route.
  function followed<T>(path: string, read: (data: unknown) => T | undefined, take: (record: T) => void, none: () => void) {
    let running: { generation: number; pending: boolean } | undefined;
    return async () => {
      if (state.phase !== 'home' || state.external) return;
      if (running?.generation === generation) {
        running.pending = true;
        return;
      }
      const refresh = { generation, pending: false };
      running = refresh;
      try {
        do {
          refresh.pending = false;
          const record = read(await transport.get(path));
          if (refresh.generation !== generation) return;
          if (!refresh.pending && record) take(record);
        } while (refresh.pending && refresh.generation === generation);
      } catch (error) {
        // A lost connection keeps the last state: the server restarts during a move.
        if (refresh.generation !== generation || !(error instanceof HttpError)) return;
        if (error.status === 401) unpair();
        else if (error.status === 404) none();
      } finally {
        if (running === refresh) running = undefined;
      }
    };
  }

  const loadUpgrade = followed(routes.upgrade.path, readUpgrade, (upgrade) => {
    // An upgrade that runs now, however it was started, shows its result even for a closed version.
    // Only a read says so: a replayed event can be of an upgrade long over.
    if (upgrading(upgrade) && state.upgradeClosed) closeUpgrade('');
    setUpgrade(upgrade);
  }, () => setUpgrade(null));

  function onUpgrade(data: unknown) {
    const upgrade = readUpgrade(data);
    if (!upgrade) return;
    setUpgrade(upgrade);
    void loadUpgrade();
  }

  async function startUpgrade() {
    if (state.phase !== 'home' || state.dev || state.upgradeStarting) return;
    const current = generation;
    set({ upgradeStarting: true, upgradeRefusal: null });
    const answer = await ask(() => transport.post(routes.startUpgrade.path, {}));
    if (current !== generation) return;
    set({ upgradeStarting: false, upgradeRefusal: answer.ok ? null : answer.refusal });
    if (answer.ok) {
      closeUpgrade('');
      const upgrade = readUpgrade(answer.data);
      if (upgrade) setUpgrade(upgrade);
    }
    void loadUpgrade();
  }

  const loadTools = followed(routes.tools.path, readTools, (tools) => set({ tools }), () => set({ tools: null }));
  // Settings has asked for the tools: their state may still be on its way.
  let toolsAsked = false;

  // An event tells the end of a check or an update. A replayed one can be old, so a read follows it.
  function onTools(data: unknown) {
    const tools = readTools(data);
    // Nothing follows the tools before Settings has read them.
    if (!tools || !state.tools) return;
    set({ tools });
    void loadTools();
  }

  const toolsActions: ToolsActions = {
    load: () => {
      toolsAsked = true;
      void loadTools();
    },
    // The answer says that the update runs. A refusal goes to the part that asked, in the server's words.
    async update() {
      const answer = await ask(() => transport.post(routes.startToolsUpdate.path, {}), readTools);
      if (answer.ok) set({ tools: answer.data });
      else void loadTools();
      return answer;
    },
  };

  const loadMove = followed(routes.move.path, readMove, (move) => set({ move }), () => set({ move: null }));

  function onMove(data: unknown) {
    const move = readMove(data);
    if (!move || state.external) return;
    set({ move });
    void loadMove();
  }

  // No line for a server without the route, or one that cannot answer.
  async function loadVersion() {
    if (state.phase !== 'home' || state.external) return;
    const current = generation;
    const request = versionLoad = Symbol();
    const latestRequest = () => current === generation && versionLoad === request;
    try {
      const { current: running, latest } = (await transport.get<{ current?: unknown; latest?: unknown } | null>(routes.version.path)) ?? {};
      if (!latestRequest()) return;
      set({ version: typeof running === 'string' && running
        ? { running, latest: typeof latest === 'string' && latest ? latest : null } : null });
    } catch (error) {
      if (!latestRequest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ version: null });
    }
  }

  async function loadMemory() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = memoryLoad = Symbol();
    try {
      const memory = readMemory(await transport.get(routes.memory.path));
      if (current !== generation || memoryLoad !== request) return;
      set(memory ? { memory, memoryError: null } : { memoryError: 'failed' });
    } catch (error) {
      if (current !== generation || memoryLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ memoryError: error instanceof HttpError && error.status === 404 ? 'unavailable' : 'failed' });
    }
  }

  async function deleteMemory(id: string) {
    const answer = await ask(() => transport.del(memoryPath(routes.deleteMemory.path, id)));
    if (answer.ok) {
      set({ memory: state.memory?.filter((entry) => entry.id !== id) ?? null });
      // A list asked for before the delete must not bring the entry back.
      void loadMemory();
    }
    return answer;
  }

  async function loadAccounts() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = accountsLoad = Symbol();
    try {
      const accounts = readAccounts(await transport.get(routes.accounts.path));
      if (current !== generation || accountsLoad !== request) return;
      set(accounts ? { accounts, accountsError: false } : { accountsError: true });
    } catch (error) {
      if (current !== generation || accountsLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ accountsError: true });
    }
  }

  function navigate(next: View | null) {
    // A history entry can name a screen that is gone.
    const view = next?.screen === 'owner' && !state.ownerScreens.some(({ id }) => id === next.screenId) ? null : next;
    if (state.sheet && splitKey(state.sheet.stream).stream !== view?.stream) closeSheet();
    // A sheet that a refusal opened waits for its room.
    for (const [stream, { choices }] of Object.entries(state.yammy)) {
      if (splitKey(stream).stream !== view?.stream && !choices) closeYammy(stream);
    }
    if (view && !view.screen) {
      markRead(view.stream);
      if (single) opened.add(view.stream);
      if (view.id) {
        void loadRights(view.id);
        void loadPublishes(view.id);
        void loadLetters(view.id);
      }
      // A held room can have an install or update under way, or one that failed.
      if (heldKit(state.rooms.find(({ id }) => id === view.id))) void loadKit(view.id!);
    }
    set({ view, sendError: false });
    updateUnread();
    if (view && !view.screen && !single) {
      enter(view.stream);
      backToTab(view.stream);
      present(view.stream);
    }
    if (view?.stream === lobbyStream) {
      void loadVersion();
    } else void refreshRunStatus();
  }

  return {
    start, pair, enterExternal, logout, statusTab, keepStatusTab, progress: roomReads, setLanguage, chooseTheme, editSheet, saveSheet, closeSheet,
    // A screen names a place or a conversation. A place means the conversation it shows.
    send: (view: View) => send(inConversation(view)),
    choose: (view: View, text: string) => choose(inConversation(view), text),
    postFrame: (view: View, frame: InputFrame) => postFrame(inConversation(view), frame),
    editDraft: (stream: string, text: string) => editDraft(keyOf(stream), text),
    addImages: (stream: string, files: readonly Blob[], imagesOnly?: boolean) => addImages(keyOf(stream), files, imagesOnly),
    removeImage: (stream: string, index: number) => removeImage(keyOf(stream), index),
    removeAttachment: (stream: string, index: number) => removeAttachment(keyOf(stream), index),
    listAttachedFiles: async (stream: string) => state.external ? [] : (await readFiles(transport, stream)).files,
    openSetup: (view: View, suggestion: SettingSuggestion) => openSetup(inConversation(view), suggestion),
    openSetting: (view: View, key: string) => openSetting(inConversation(view), key),
    settingActions,
    omakase,
    inboxActions,
    /** The learned defaults of a room (WEB-56). */
    defaultActions,
    /** Words put into a conversation's input box, after what is typed there or `alone`. Nothing is sent. */
    quoteInDraft: (stream: string, text: string, alone?: boolean) => quoteInDraft(keyOf(stream), text, alone),
    quoteInLinked,
    dismissSuggestion: (stream: string) => dismissSuggestion(keyOf(stream)),
    openYammy: (view: View) => openYammy(inConversation(view)),
    startYammy: (view: View, choices: YammyChoices, inChat: () => boolean) => startYammy(inConversation(view), choices, inChat),
    closeYammy: (stream: string) => closeYammy(keyOf(stream)),
    stopYammyRun,
    showConversation, openConversation, openLinked, closeConversation, loadEarlier, loadPast, workspaceActions, dismissTabError, loadAccounts, accountActions,
    changeKit, installToolKit, dismissKitResult,
    loadRights, endMark, answerRights, withdrawRights, loadPublishes, answerPublish, loadLetters, answerLetter, takeLetters, domainActions, externalActions, sendRequest, loadOwner, loadMemory, deleteMemory,
    startUpgrade, closeUpgrade, toolsActions, dismissConversationError, loadModel, chooseModel, dismissModelError: models.dismiss,
    push: pushControl,
    pairCode: () => ask(() => transport.post(routes.pairCode.path, {}), readPairCode),
    newLobbyConversation: () => newConversation(lobbyStream),
    newRoomConversation: (id: string) => newConversation(roomStream(id)),
    prepareRoomConversation: (id: string, text: string) => newConversationWith(roomStream(id), text),
    stop() {
      generation++;
      omakaseTelling.clear();
      stopUploads();
      release();
      disconnect();
      resetOutbox();
      forgetConversations();
      forgetLive();
      set({ outbox: {}, pressed: {}, places: {}, histories: {}, past: {} });
    },
    readNotice(notice: Notice) {
      if (!noticeMarks) return;
      noticeMarks = markNoticeRead(noticeMarks, notice, state.notices);
      keep(NOTICE_READ_KEY, JSON.stringify(noticeMarks));
      set({ unreadNotices: state.notices.filter((item) => !noticeIsRead(noticeMarks!, item)) });
    },
    readAllNotices() {
      if (!noticeMarks) return;
      noticeMarks = markAllNoticesRead(noticeMarks, state.notices);
      keep(NOTICE_READ_KEY, JSON.stringify(noticeMarks));
      set({ unreadNotices: state.notices.filter((item) => !noticeIsRead(noticeMarks!, item)) });
    },
    getState: () => state,
    subscribe,
    navigate,
  };
}
