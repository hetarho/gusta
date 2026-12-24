import {
  externalRoutes, HttpError, lobbyStream, roomStream, routes,
  type Connection, type HyperEvent, type Notice, type PairResult, type Room, type Session, type Transport,
} from '../api/transport';
import {
  accountPath, readAccounts, readSignInChunk, signInPath,
  type Account, type AccountActions, type AccountRef, type Answer,
} from '../api/accounts';
import {
  applyDomainEvent, readDomain, type Domain, type DomainActions, type DomainProgress,
} from '../api/domain';
import {
  applyHostStep, readExternal, readExternalCode, readExternalHost, readHostEvent,
  type External, type ExternalActions, type ExternalHost,
} from '../api/external';
import { applyPreviewChange, mergePreviews, readPreviewChange, readPreviews, type Preview } from '../api/previews';
import { memoryPath, readMemory, type MemoryEntry } from '../api/memory';
import { reportPath, type ReportFile, type ReportResult } from '../api/reports';
import {
  applyRightsChange, readRights, readRightsMark, readRightsRequest, rightsPath, type RightsAnswer, type RoomRights,
} from '../api/rights';
import {
  emptyConversation, reduceConversation, type ChatFrame, type Conversation, type InputFrame, type SettingSuggestion,
} from '../chat/reduce';
import {
  DEFAULT_IMAGE_LIMIT, prepareImage, type Attachment, type ImageIssue, type ImagePreparer,
} from '../features/attach/image';
import { createModelChoices, type ModelChoice } from '../features/model/choice';
import { createPushControl, readPushState, type PushPort } from '../features/push/push';
import { canSave, changedModels, changes, followUp, MESSAGE_LENGTH, openSheet, receiveSetup, type Sheet } from '../features/setup/sheet';
import {
  EXTERNAL_YAMMY, readYammySetup, SETUP_WAIT_MS, yammyMessage, type YammyChoices, type YammySetup,
} from '../features/yammy/message';
import { language, t, type Language } from '../i18n/strings';
import { OUTBOX, frameText, matches, reconcile, returnDraft, type Outgoing } from './outbox';
import { NOTICE_READ_KEY, markNoticeRead, noticeIsRead, parseNoticeMarks, type NoticeMarks } from './notice-read';

export type View = {
  stream: string; id?: string; title?: string; report?: string;
  screen?: 'accounts' | 'settings' | 'additions' | 'memory' | 'owner';
  /** Of an owner's screen. `id` is a room's. */
  screenId?: string;
};
/** The Yammy sheet of a room. `pending` is the id of the `setup` frame that waits for its reply. */
export type YammySheet = {
  pending?: number; info?: YammySetup; error?: 'setupError' | 'sendError' | { text: string };
  /** What the owner had chosen for a run that was refused. */
  choices?: YammyChoices;
};
export type OwnerScreen = { id: string; title: string; definition: unknown };
/** `interrupt`, `stopRun`, `dismissRun` or `withdraw:<id of the waiting message>`. */
export type PressKey = string;
export type Addition = { name: string; purpose: string; off: boolean };

export const ownerView = ({ id }: OwnerScreen): View => ({ stream: `screen:${id}`, screen: 'owner', screenId: id });
export type State = {
  /** 'external': the code and waiting screens of the external page. */
  phase: 'loading' | 'unavailable' | 'pair' | 'external' | 'home';
  /** The page is under the external host name (HYPER-31). null on a trusted device. */
  external: ExternalMode | null;
  lang: Language;
  connection: Connection;
  rooms: Room[];
  view: View | null;
  latestNotice: string;
  drafts: Record<string, string>;
  unread: Record<string, boolean>;
  pairError: PairResult | null;
  pairing: boolean;
  sending: boolean;
  sendError: boolean | string;
  messageErrors: Record<string, boolean | string>;
  outbox: Record<string, Outgoing[]>;
  /** By stream, the presses that wait for their frame. They show their effect at once (HYPER-35). */
  pressed: Record<string, PressKey[]>;
  /** By stream, why a press was taken back. `true` when the server gave no reason. */
  pressErrors: Record<string, Record<PressKey, true | string>>;
  conversations: Record<string, Conversation>;
  /** By stream, the queue id of a new conversation that shows as empty before the server's frames empty it. */
  fresh: Record<string, number>;
  /** By stream, why a new conversation was taken back. `true` when the server gave no reason. */
  conversationErrors: Record<string, true | string>;
  notices: Notice[];
  unreadNotices: Notice[];
  attachments: Record<string, Attachment[]>;
  /** Images of a stream that are still being fitted. */
  preparing: Record<string, number>;
  imageIssues: Record<string, ImageIssue | undefined>;
  sheet: Sheet | null;
  /** By stream. Only the shown room's is on the screen; a refused run's waits for its room. */
  yammy: Record<string, YammySheet>;
  /** The orchestrator's model by stream, of the lobby and the rooms this page opened. */
  modelChoices: Record<string, ModelChoice>;
  previews: Record<string, Preview[]>;
  previewErrors: Record<string, boolean>;
  accounts: Account[] | null;
  accountsError: boolean;
  /** By project id, for the rooms this page opened. */
  rights: Record<string, RoomRights>;
  rightsErrors: Record<string, boolean>;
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
  upgradeStarting: boolean;
  /** Why the last start was refused. '' when the server gave no reason. */
  upgradeRefusal: string | null;
  /** The version whose upgrade notice the owner closed on this device. */
  upgradeClosed: string;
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
  projects: NonNullable<Session['projects']>;
  lobby: boolean;
  /** The chosen length. 0 until the session answer tells it. */
  minutes: number;
  /** Why the code screen is shown again. */
  notice: 'ended' | 'unapproved' | null;
  /** Why the last code was not taken. `status` is 0 when the server did not answer. */
  error: { status: number; refusal: string; triesLeft?: number } | null;
  entering: boolean;
};
const externalMode = (patch: Partial<ExternalMode> = {}): ExternalMode => ({
  state: 'none', confirm: '', projects: [], lobby: false, minutes: 0,
  notice: null, error: null, entering: false, ...patch,
});
const readMode = ({ state, confirm, projects, lobby, minutes }: Session) => externalMode({
  state: state === 'waiting' || state === 'active' ? state : 'none',
  confirm: confirm ?? '', projects: projects ?? [], lobby: lobby === true, minutes: minutes ?? 0,
});

const upgradeStates = ['idle', 'running', 'waiting', 'moving', 'done', 'failed'] as const;
const additionResults = ['kept', 'changed', 'not-possible'] as const;
export type AdditionReport = { name: string; result: typeof additionResults[number]; lines: string[] };
/** The server's upgrade state. A field the server leaves out is ''. */
export type UpgradeState = {
  state: typeof upgradeStates[number]; from: string; to: string; step: string; reason: string; address: string;
  additions: AdditionReport[];
  /** 'answer' while a move to prod waits for the lobby's answer to end. */
  waits: string;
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
  const { state, from, to, step, reason, address, report, waits } = (data ?? {}) as Record<string, unknown>;
  const known = upgradeStates.find((entry) => entry === state);
  return known ? {
    state: known, from: textOf(from), to: textOf(to), step: textOf(step), reason: textOf(reason), address: textOf(address),
    additions: readList(report, 'additions', readReport) ?? [], waits: textOf(waits),
  } : undefined;
}

export const upgrading = (upgrade: UpgradeState | null) => upgrade?.state === 'running' || upgrade?.state === 'moving';

type NoticeEvent = Extract<HyperEvent, { kind: 'notice' }>;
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

/** A new conversation on its way shows as an empty one, while the frames go on into the real one (HYPER-35). */
export function shownConversation({ conversations, fresh }: Pick<State, 'conversations' | 'fresh'>, stream: string) {
  const real = conversations[stream];
  if (fresh[stream] === undefined) return real;
  // Voice mode reads the answer of a turn it has not seen: the count stays.
  const { images, canWait, finished, reply } = real ?? {};
  return { ...emptyConversation, images, canWait, finished, reply };
}

const without = <T,>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

export function isSendBlocked(conversation?: Conversation, room?: Room) {
  // A server that keeps messages waiting takes them during a turn and a run (ARCH-13).
  return !conversation?.canWait && isWorking(conversation, room);
}

// What the engine would refuse with a notice instead of keeping it waiting. Unposted, the draft and photos stay.
function refusedToWait(conversation: Conversation | undefined, room: Room | undefined, text: string, images = 0) {
  if (!conversation?.canWait) return undefined;
  const turn = conversation.active || room?.state === 'working';
  const waiting = conversation.waiting ?? [];
  if (!turn && !waiting.length) return undefined;
  if (images) return 'waitImages';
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

export function orderRooms(rooms: Room[], unread: State['unread']) {
  const rank = ({ id, state }: Room) => {
    if (state === 'question') return 0;
    if (state === 'working' || state === 'locked') return 1;
    return unread[id] ? 2 : 3;
  };
  return [...rooms].sort((a, b) => rank(a) - rank(b));
}

export function createStore(transport: Transport, storage?: Pick<Storage, 'getItem' | 'setItem'>,
  { prepare = prepareImage, clock = Date.now, page = globalThis.document, push }: {
    prepare?: ImagePreparer; clock?: () => number;
    /** Absent in a browser that cannot show pushed notifications. */
    push?: PushPort;
    /** Where the owner's pointer and key events arrive. */
    page?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  } = {}) {
  // The language the owner chose on this device wins over the CLI's display language.
  let chosen = readLanguage();
  let cliLanguage: Language = 'en';
  let state: State = {
    phase: 'loading', external: null, lang: chosen ?? 'en', connection: 'connecting', rooms: [], view: null,
    latestNotice: '', drafts: {}, unread: {}, pairError: null, pairing: false, sending: false, sendError: false, messageErrors: {}, outbox: {},
    pressed: {}, pressErrors: {}, conversations: {}, fresh: {}, conversationErrors: {}, notices: [], unreadNotices: [], attachments: {}, preparing: {}, imageIssues: {}, sheet: null, yammy: {},
    modelChoices: {}, previews: {}, previewErrors: {}, accounts: null, accountsError: false, rights: {}, rightsErrors: {},
    domain: null, domainError: false, domainProgress: null, externalAccess: null, externalAccessError: false,
    externalHost: null, externalHostError: false,
    ownerScreens: [], additions: null, additionsError: false,
    memory: null, memoryError: null, dev: false, version: null,
    upgrade: null, upgradeStarting: false, upgradeRefusal: null, upgradeClosed: readUpgradeClosed(),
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
  // Streams this page opened, and the language each engine was last told (undefined = not sure).
  const opened = new Set<string>();
  const told = new Map<string, Language | undefined>();
  // Streams whose engine may still hold the images of an unfinished send.
  const staged = new Set<string>();
  let nextMessage = 0;
  type Delivery = { resolve: (posted: boolean) => void; view: View };
  const deliveries = new Map<number, Delivery>();
  const posting = new Map<string, number>();
  const settlement = new Map<string, ReturnType<typeof setTimeout>>();
  // By stream, the last message the server took before a frame told what became of it.
  const unheard = new Map<string, Outgoing>();
  // Commands a notice came for while they were on their way.
  const noticed = new Set<number>();
  type Draft = ReturnType<typeof returnDraft>;
  const returned = new Map<string, { entry: Outgoing; restored: Draft; remaining: Draft }>();
  const imageQueues = new Map<string, Promise<void>>();
  const previewLoads = new Map<string, symbol>();
  const rightsLoads = new Map<string, symbol>();
  let accountsLoad: symbol | undefined;
  let domainLoad: symbol | undefined;
  let externalLoad: symbol | undefined;
  let hostLoad: symbol | undefined;
  let memoryLoad: symbol | undefined;
  let versionLoad: symbol | undefined;
  let upgradeRefresh: { generation: number; pending: boolean } | undefined;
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

  // An external session has no model control and asks for none of its routes (HYPER-32).
  function loadModel(stream: string) {
    if (state.phase === 'home' && !state.external) void models.load(stream);
  }

  function chooseModel(stream: string, tool: string, model: string | null) {
    if (state.phase !== 'home' || state.external || state.dev || state.connection !== 'online') return;
    void models.choose(stream, tool, model);
  }

  // An external session writes nothing on the device (HYPER-31). Before the session answer nothing writes.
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

  function readUpgradeClosed() {
    try { return storage?.getItem(UPGRADE_CLOSED_KEY) ?? ''; } catch { return ''; }
  }

  function set(patch: Partial<State>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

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
    clear({ phase: 'external', external: externalMode({ notice }) });
  }

  // Everything read or typed in a pairing or a session leaves the store with it.
  function clear(next: Pick<State, 'phase' | 'external'>) {
    generation++;
    release();
    disconnect();
    cursor = 0;
    resetOutbox();
    results.clear();
    noticeMarks = null;
    for (const collection of [opened, told, staged, imageQueues, previewLoads, rightsLoads]) collection.clear();
    accountsLoad = domainLoad = externalLoad = hostLoad = undefined;
    models.clear();
    set({ ...next, connection: 'lost', rooms: [], latestNotice: '', view: null, unread: {},
      drafts: {}, pairError: null, pairing: false, sending: false, sendError: false, messageErrors: {}, outbox: {}, pressed: {}, pressErrors: {}, conversations: {}, fresh: {}, conversationErrors: {}, notices: [], unreadNotices: [],
      attachments: {}, preparing: {}, imageIssues: {}, sheet: null, yammy: {}, modelChoices: {}, previews: {}, previewErrors: {},
      accounts: null, accountsError: false, rights: {}, rightsErrors: {},
      domain: null, domainError: false, domainProgress: null, externalAccess: null, externalAccessError: false,
      externalHost: null, externalHostError: false,
      ownerScreens: [], additions: null, additionsError: false, memory: null, memoryError: null, version: null,
      upgrade: null, upgradeStarting: false, upgradeRefusal: null });
  }

  function onEvent(event: HyperEvent) {
    cursor = event.id;
    if (event.kind === 'rooms') void refreshRooms();
    if (event.kind === 'previews') onPreviews(event.data);
    if (event.kind === 'accounts' && accountsLoad) void loadAccounts();
    if (event.kind === 'rights') onRights(event.data);
    if (event.kind === 'domain') onDomain(event.data);
    // The transport's event type does not name this kind either.
    if ((event.kind as string) === 'external') onExternal((event as { data?: unknown }).data);
    if (event.kind === 'owner') void loadOwner();
    // Nor this one.
    if ((event.kind as string) === 'model') models.changed(event.stream);
    // The transport's event type does not name this kind of the contract.
    if ((event.kind as string) === 'upgrade') onUpgrade(event.data);
    if (event.kind === 'frame' && event.data) {
      const { stream, data } = event;
      const conversation = reduceConversation(state.conversations[stream] ?? emptyConversation, data, Date.parse(event.at ?? '') || Date.now());
      receiveMessage(stream, data, conversation);
      forgetPresses(stream, (key) => answersPress(data, key));
      // A new engine speaks the CLI's language again.
      if (data.type === 'ready') told.delete(stream);
      if (state.sheet?.stream === stream) onSheetFrame(data, conversation);
      onYammyFrame(stream, data);
    }
    if (event.kind === 'notice' && event.stream === lobbyStream && event.data) {
      addNotices([event]);
      if (!event.data.project) return;
      const stream = roomStream(event.data.project.id);
      results.set(stream, event.id);
      if (state.view?.stream === stream) markRead(stream);
      updateUnread();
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
    set({ notices, unreadNotices: noticeMarks ? notices.filter((notice) => !noticeIsRead(noticeMarks!, notice)) : [], latestNotice: notices[0]?.summary ?? state.latestNotice });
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
      if (current === generation && error instanceof HttpError && error.status === 401) unpair();
    }
  }

  async function loadReport(roomId: string, name: string): Promise<ReportResult> {
    const path = reportPath(roomId, name);
    if (!path || state.phase !== 'home') return {};
    const current = generation;
    try {
      const file = await transport.get<ReportFile>(path);
      if (current === generation && file?.name === name && typeof file.text === 'string') return { file };
    } catch (error) {
      if (current !== generation) return {};
      if (error instanceof HttpError) {
        if (error.status === 401) unpair();
        else if (refusalText(error)) return { error: refusalText(error) };
      }
    }
    return {};
  }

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
          set({ rooms: roomList(response) });
          updateUnread();
          if (refresh.reconnected) void refreshRunStatus();
        }
      } while (refresh.pending && refresh.generation === generation);
    } catch (error) {
      if (refresh.generation === generation && error instanceof HttpError && error.status === 401) unpair();
    } finally {
      if (roomRefresh === refresh) roomRefresh = undefined;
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
          // No press stays in progress: the conversation the server sends after reconnecting decides.
          set({ pressed: {} });
          for (const [stream, id] of posting) {
            cancelSettlement(stream);
            const entry = state.outbox[stream]?.find((message) => message.id === id);
            // Its frame came before the answer, which may never come now.
            if (!entry) confirmMessage(stream, id);
            else if (entry.origin === 'conversation' && state.fresh[stream] !== id) confirmConversation(stream, id);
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
          void loadOwner();
          // The server can have restarted as another version, and an upgrade can have ended meanwhile.
          void loadVersion();
          void loadUpgrade();
          if (state.view?.id) void loadRights(state.view.id);
          if (state.view && !state.view.screen) loadModel(state.view.stream);
        }
      }
    });
    if (current !== generation) disconnect();
  }

  async function loadHome(current: number) {
    try {
      const response = await transport.get<Room[] | { rooms: Room[] }>(routes.rooms.path);
      if (current !== generation) return;
      set({ phase: 'home', rooms: roomList(response), connection: 'connecting' });
      void loadNotices();
      subscribeEvents();
      if (state.external) {
        touchedAt = -Infinity;
        watch(true);
      }
      void loadOwner();
      void loadVersion();
      void loadUpgrade();
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ phase: 'unavailable' });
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
      if (session.plane === 'external') await applyMode(current, readMode(session));
      else if (session.paired) await loadHome(current);
      else unpair();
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
    const unapproved = next.state === 'none' && state.external?.state === 'waiting';
    set({ phase: 'external', external: unapproved ? externalMode({ notice: 'unapproved' }) : next });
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
    if (current === generation) await applyMode(current, readMode(session));
  }

  async function enterExternal(code: string) {
    const mode = state.external;
    if (state.phase !== 'external' || mode?.state !== 'none' || mode.entering) return;
    const current = generation;
    set({ external: externalMode({ entering: true }) });
    let answer: { confirm?: string } | undefined;
    try {
      answer = await transport.post(externalRoutes.enter.path, { code });
    } catch (error) {
      if (current !== generation) return;
      const refused = error instanceof HttpError ? error : undefined;
      set({ external: externalMode({ error: {
        status: refused?.status ?? 0, refusal: refused ? refusalText(refused) : '',
        triesLeft: (refused?.data as { triesLeft?: number } | null | undefined)?.triesLeft,
      } }) });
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
    if (state.dev || !view?.id || state.connection !== 'online' || statusRequests.has(view.stream)) return;
    const room = state.rooms.find(({ id }) => id === view.id);
    const conversation = state.conversations[view.stream];
    if (!room || (!conversation?.run && !(conversation?.active && room.state === 'idle'))) return;
    const current = generation;
    const request = Symbol();
    statusRequests.set(view.stream, request);
    try {
      await transport.post(framePath(view.stream), { type: 'runStatus' });
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else if (statusRequests.get(view.stream) === request && state.view === view) set({ sendError: true });
    } finally {
      if (statusRequests.get(view.stream) === request) statusRequests.delete(view.stream);
    }
  }

  // Posts one frame outside the composer: no send lock and no composer error.
  async function deliver(stream: string, frame: InputFrame) {
    if (state.phase !== 'home' || state.dev) return false;
    const current = generation;
    try {
      await transport.post(framePath(stream), frame);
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

  const canPost = () => state.phase === 'home' && !state.dev && state.connection === 'online';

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
    set({ pressed: { ...state.pressed, [stream]: [...state.pressed[stream] ?? [], key] }, sendError: false });
    try {
      await transport.post(framePath(stream), frame);
      return current === generation;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      // Its frame, or a lost connection, can have taken the press back already.
      else if (state.pressed[stream]?.includes(key)) {
        const reason = error instanceof HttpError ? postRefusal(view, error) : true;
        forgetPresses(stream, (other) => other === key);
        set({ pressErrors: { ...state.pressErrors, [stream]: { ...state.pressErrors[stream], [key]: reason } } });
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
      await transport.post(framePath(view.stream), frame);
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
    if (currentRoom && conflict?.state) {
      set({ rooms: state.rooms.map((room) => room === currentRoom
        ? { ...room, state: conflict.state!, status: conflict.status ?? '' } : room) });
    }
    return conflict?.status || refusalText(error) || true;
  }

  function messageRefusal(view: View, entry: Pick<Outgoing, 'text' | 'photos' | 'origin'> & { id?: number }) {
    // A message sent before a new conversation goes into the earlier one.
    const earlier = entry.id !== undefined && entry.id < (state.fresh[view.stream] ?? 0);
    const conversation = earlier ? state.conversations[view.stream] : shownConversation(state, view.stream);
    const room = view.id ? state.rooms.find(({ id }) => id === view.id) : undefined;
    if (!canPost() || (view.id && !room) || isSendBlocked(conversation, room)) return true;
    if (entry.origin === 'yammy' && isWorking(conversation, room)) return t(state.lang, 'yammyBusy');
    if (entry.photos.length > imageLimit(view.stream).count) return t(state.lang, 'sendImageCount');
    if (entry.text.length > MESSAGE_LENGTH) return t(state.lang, 'messageTooLong');
    const refusal = refusedToWait(conversation, room, entry.text, entry.photos.length);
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
    noticed.clear();
  }

  function acceptMessage(stream: string, id: number) {
    cancelSettlement(stream);
    posting.delete(stream);
    deliveries.get(id)?.resolve(true);
    deliveries.delete(id);
    void postNextMessage(stream);
  }

  // Its frame says that the server took the message, with the photos staged for it.
  function confirmMessage(stream: string, id: number) {
    staged.delete(stream);
    acceptMessage(stream, id);
  }

  // The server started the new conversation.
  function confirmConversation(stream: string, id: number) {
    unheard.delete(stream);
    set({ outbox: box(stream, state.outbox[stream].filter((entry) => entry.id !== id)) });
    acceptMessage(stream, id);
  }

  const draftOf = (stream: string): Draft => ({
    text: state.drafts[stream] ?? '', photos: state.attachments[stream] ?? [],
  });

  function draftPatch(stream: string, { text, photos }: Draft) {
    return { drafts: { ...state.drafts, [stream]: text }, attachments: { ...state.attachments, [stream]: photos } };
  }

  function failMessages(stream: string, first: Outgoing, reason: string | boolean, late = false) {
    const entries = state.outbox[stream] ?? [];
    const failed = entries.filter(({ id }) => id >= first.id);
    const { text, photos } = draftOf(stream);
    const restored = returnDraft(failed, text, photos);
    if (late && first.origin !== 'conversation') returned.set(stream, { entry: first, restored, remaining: returnDraft(failed.slice(1), text, photos) });
    for (const { id } of failed) {
      deliveries.get(id)?.resolve(false);
      deliveries.delete(id);
    }
    cancelSettlement(stream);
    posting.delete(stream);
    // A new conversation that is not sent is taken back too. Its sheet covers the input box and gives the reason.
    const request = failed.find(({ origin }) => origin === 'conversation');
    set({ outbox: box(stream, entries.filter(({ id }) => id < first.id)),
      messageErrors: { ...state.messageErrors, [stream]: request === first ? false : reason }, ...draftPatch(stream, restored),
      ...(request ? { fresh: without(state.fresh, stream),
        conversationErrors: { ...state.conversationErrors, [stream]: reason || true } } : {}) });
  }

  function receiveMessage(stream: string, frame: ChatFrame, conversation: Conversation) {
    // A passed message the turn gave back waits under its id. It left the outbox when it was passed.
    if (frame.type === 'waiting' && conversation.returned?.includes(frame.id)) {
      return set({ conversations: { ...state.conversations, [stream]: conversation } });
    }
    const entries = state.outbox[stream] ?? [];
    const previous = returned.get(stream);
    const fresh = state.fresh[stream];
    // Until the new conversation shows, no frame is about a message sent into it.
    const settled = reconcile(fresh === undefined ? entries : entries.filter(({ id }) => id < fresh), frame);
    const patch: Partial<State> = { conversations: { ...state.conversations, [stream]: conversation } };
    // The same text can have been sent again since it was returned. The frame then settles both.
    if (settled) patch.outbox = box(stream, entries.filter(({ id }) => id !== settled.id));
    if (previous && (!settled || previous.entry.id < settled.id) && matches(previous.entry, frameText(frame))) {
      returned.delete(stream);
      const { text, photos } = draftOf(stream);
      if (text === previous.restored.text && photos === previous.restored.photos) {
        Object.assign(patch, draftPatch(stream, previous.remaining));
      }
      // The run was taken after all.
      if (previous.entry.origin === 'yammy' && state.yammy[stream]?.choices) patch.yammy = without(state.yammy, stream);
    }
    const emptied = frame.type === 'history' && !frame.updated && !frame.messages.length;
    // The empty history ends the wait, unless the request has not left the queue yet.
    if (fresh !== undefined && emptied && (posting.get(stream) === fresh || !entries.some(({ id }) => id === fresh))) {
      patch.fresh = without(state.fresh, stream);
    }
    // One that was taken back unconfirmed started after all.
    if (emptied && state.conversationErrors[stream]) patch.conversationErrors = without(state.conversationErrors, stream);
    const command = frame.type === 'notice' && entries.find((entry) => entry.state === 'posting' && entry.text.startsWith('/'));
    if (command) noticed.add(command.id);
    set(patch);
    const started = emptied && entries.find((entry) => entry.origin === 'conversation' && entry.state === 'unsure');
    if (started) confirmConversation(stream, started.id);
    if (settled?.state === 'unsure') confirmMessage(stream, settled.id);
    const before = unheard.get(stream);
    if (before && (matches(before, frameText(frame)) || frame.type === 'notice' || frame.type === 'fatal')) {
      unheard.delete(stream);
      void postNextMessage(stream);
    }
  }

  // During a turn the engine drops a command and photos with a notice alone. The answer for the message before them can
  // come ahead of the frame that starts its turn, so they stay here until that frame, or go back when it does not come.
  function holdBack(stream: string, entry: Outgoing) {
    if (!unheard.has(stream) || !(entry.photos.length || entry.text.startsWith('/'))) return false;
    const reason = entry.origin === 'yammy' ? 'yammyBusy' : entry.photos.length ? 'waitImages' : 'waitCommand';
    settlement.set(stream, setTimeout(() => {
      unheard.delete(stream);
      failMessages(stream, entry, t(state.lang, reason));
    }, OUTBOX.settleMs));
    return true;
  }

  function settleAfterReconnect(stream: string, id: number) {
    cancelSettlement(stream);
    if (state.connection !== 'online') return;
    const deadline = clock() + OUTBOX.settleMs;
    const expire = () => {
      const remaining = deadline - clock();
      if (remaining > 0) {
        settlement.set(stream, setTimeout(expire, remaining));
        return;
      }
      const entry = state.outbox[stream]?.find((message) => message.id === id);
      if (entry?.state !== 'unsure') return;
      failMessages(stream, entry, entry.origin === 'conversation' || t(state.lang, 'sendUnconfirmed'), true);
    };
    settlement.set(stream, setTimeout(expire, OUTBOX.settleMs));
  }

  async function postNextMessage(stream: string) {
    if (posting.has(stream) || !canPost()) return;
    const entry = state.outbox[stream]?.find(({ state }) => state === 'queued');
    if (!entry) return;
    cancelSettlement(stream);
    if (holdBack(stream, entry)) return;
    const { id, text, photos } = entry;
    const { view } = deliveries.get(id)!;
    const current = generation;
    const active = () => generation === current && posting.get(stream) === id;
    posting.set(stream, id);
    if (entry.origin === 'conversation') return postNewConversation(view, entry, active);
    try {
      if (told.has(stream) ? told.get(stream) !== state.lang : state.lang !== cliLanguage) await tell(stream);
      if (!active()) return;
      const refusal = messageRefusal(view, entry);
      if (refusal) return failMessages(stream, entry, refusal);
      if (staged.has(stream)) await transport.post(framePath(stream), DROP_STAGED);
      if (!active()) return;
      if (photos.length) staged.add(stream);
      for (const [index, { mediaType, data }] of photos.entries()) {
        await transport.post(framePath(stream), { type: 'attach', index, mediaType, data });
        if (!active()) return;
      }
      const changed = messageRefusal(view, entry);
      if (changed) return failMessages(stream, entry, changed);
      changeMessage(stream, id, 'posting');
      await transport.post(framePath(stream), { type: 'send', text, ...(photos.length ? { images: photos.length } : {}) });
      if (!active()) return;
      staged.delete(stream);
      // The notice was the engine's whole reply to a command, so no frame follows for it.
      if (noticed.delete(id)) set({ outbox: box(stream, state.outbox[stream]?.filter((message) => message.id !== id) ?? []) });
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
      if (error instanceof HttpError) return failMessages(stream, entry, postRefusal(view, error));
      changeMessage(stream, id, 'unsure');
      settleAfterReconnect(stream, id);
    }
  }

  async function postNewConversation(view: View, entry: Outgoing, active: () => boolean) {
    const { stream } = view;
    const path = view.id ? routes.newRoomConversation.path.replace(':id', encodeURIComponent(view.id))
      : routes.newLobbyConversation.path;
    try {
      await transport.post(path, {});
    } catch (error) {
      if (!active()) return;
      if (error instanceof HttpError && error.status === 401) return unpair();
      if (error instanceof HttpError) return failMessages(stream, entry, refusalText(error) || true);
      // Without an answer, the empty history says that the server started it. It can still come.
      if (state.fresh[stream] === entry.id) {
        changeMessage(stream, entry.id, 'unsure');
        return settleAfterReconnect(stream, entry.id);
      }
    }
    if (active()) confirmConversation(stream, entry.id);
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

  /** Resolves to whether the server started it. The stream empties the conversation, so a second device follows. */
  function newConversation(view: View) {
    const { stream } = view;
    if (!canPost() || state.outbox[stream]?.some(({ origin }) => origin === 'conversation')) return Promise.resolve(false);
    // The entry's id is the next one.
    return addToOutbox(view, { text: '', photos: [], origin: 'conversation' }, {
      fresh: { ...state.fresh, [stream]: nextMessage + 1 }, conversationErrors: without(state.conversationErrors, stream),
    });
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
    return addToOutbox(view, message, message.origin === 'draft' ? {
      ...draftPatch(stream, { text: '', photos: [] }),
      imageIssues: { ...state.imageIssues, [stream]: undefined },
    } : {});
  }

  /** Resolves to whether the message was posted. */
  async function send(view: View) {
    const { stream } = view;
    const { text: draft, photos } = draftOf(stream);
    const trimmed = draft.trim();
    // The first line of a message keeps its indent: it can be code.
    const text = trimmed.startsWith('/') ? trimmed : draft.trimEnd();
    if ((!text && !photos.length) || state.preparing[stream] || !canPost()) return false;
    if (photos.length && text.startsWith('/')) {
      setImageIssue(stream, { kind: 'command', limit: imageLimit(stream) });
      return false;
    }
    return enqueue(view, { text, draft, photos, origin: 'draft' });
  }

  async function choose(view: View, text: string) {
    const conversation = shownConversation(state, view.stream);
    if (!conversation?.messages.at(-1)?.choices?.includes(text) || conversation.waiting?.length
      || state.outbox[view.stream]?.length || isWorking(conversation, state.rooms.find(({ id }) => id === view.id))) return false;
    return enqueue(view, { text, photos: [], origin: 'option' });
  }

  // The request of a button on an owner's screen travels in the lobby.
  async function sendRequest(text: string) {
    if (state.dev || isSendBlocked(shownConversation(state, lobbyStream))) return false;
    const view = { stream: lobbyStream };
    const entry = { text, photos: [], origin: 'screen' as const };
    if (!messageRefusal(view, entry)) return enqueue(view, entry);
    if (state.phase === 'home') restoreDraft(lobbyStream, text);
    return false;
  }

  function editDraft(stream: string, text: string) {
    set({ drafts: { ...state.drafts, [stream]: text } });
  }

  function restoreDraft(stream: string, text: string) {
    const draft = state.drafts[stream] ?? '';
    if (!draft.includes(text)) editDraft(stream, draft.trim() ? `${draft}\n${text}` : text);
  }

  const imageLimit = (stream: string) => state.conversations[stream]?.images ?? DEFAULT_IMAGE_LIMIT;

  function setImageIssue(stream: string, issue?: ImageIssue) {
    set({ imageIssues: { ...state.imageIssues, [stream]: issue } });
  }

  function addImages(stream: string, files: readonly Blob[]) {
    if (!files.length || state.phase !== 'home') return Promise.resolve();
    const current = generation;
    set({ preparing: { ...state.preparing, [stream]: (state.preparing[stream] ?? 0) + files.length } });
    setImageIssue(stream);
    // One file at a time, so successive picks cannot pass the count limit together.
    const run = (imageQueues.get(stream) ?? Promise.resolve()).then(async () => {
      for (const file of files) {
        const limit = imageLimit(stream);
        const full = () => (state.attachments[stream]?.length ?? 0) >= limit.count;
        const result = full() ? undefined : await prepare(file, limit).catch(() => ({ refused: 'type' as const }));
        if (current !== generation) return;
        if (result && 'refused' in result) setImageIssue(stream, { kind: result.refused, limit });
        else if (!result || full()) setImageIssue(stream, { kind: 'count', limit });
        else set({ attachments: { ...state.attachments, [stream]: [...state.attachments[stream] ?? [], result.image] } });
        set({ preparing: { ...state.preparing, [stream]: (state.preparing[stream] ?? 1) - 1 } });
      }
    });
    imageQueues.set(stream, run);
    return run;
  }

  function removeImage(stream: string, index: number) {
    set({ attachments: { ...state.attachments, [stream]: (state.attachments[stream] ?? []).filter((_, at) => at !== index) } });
    setImageIssue(stream);
  }

  function setLanguage(lang: Language) {
    if (lang === state.lang) return;
    chosen = lang;
    keep(LANGUAGE_KEY, lang);
    set({ lang });
    if (!state.external && !state.dev) void pushControl?.resend();
    // Only streams that have an engine: telling another room would open one.
    for (const stream of new Set([...told.keys(), ...[...opened].filter((stream) => state.conversations[stream])])) void tell(stream);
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
    set({ sheet: openSheet(view.stream, view.stream === lobbyStream, suggestion, request) });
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
    const view = { stream, ...(stream === lobbyStream ? {} : { id: stream.slice(roomPrefix.length) }) };
    const entry = { text: message, photos: [], origin: 'screen' as const };
    if (!messageRefusal(view, entry)) {
      if (await enqueue(view, entry)) return;
    } else restoreDraft(stream, message);
    if (state.sheet?.stream === stream) set({ sheet: { ...state.sheet, error: 'requestReturned' } });
  }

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
    if (taken && (sheet.phase === 'loading' || sheet.phase === 'editing')) return closeSheet();
    if (frame.type !== 'setup' || !conversation.setup) return;
    const next = receiveSetup(sheet, conversation.setup);
    set({ sheet: next.sheet });
    if (next.saved) void runAgain(next.sheet.stream, next.sheet.message ?? next.sheet.suggestion.request);
  }

  function setYammy(stream: string, sheet: YammySheet) {
    set({ yammy: { ...state.yammy, [stream]: sheet } });
  }

  function failYammy(stream: string, request: number) {
    if (state.yammy[stream]?.pending === request) setYammy(stream, { error: 'setupError' });
  }

  async function openYammy({ stream, id }: View) {
    if (state.yammy[stream] || state.dev || !id) return;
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

  // The owner's message like a typed one, beside the draft: the input box keeps what it holds.
  // The sheet closes at once and opens again when the run is refused (HYPER-35).
  async function startYammy({ stream, id }: View, choices: YammyChoices) {
    const info = state.yammy[stream]?.info;
    const room = state.rooms.find((entry) => entry.id === id);
    if (!info || !room || !canPost() || state.outbox[stream]?.some(({ origin }) => origin === 'yammy')
      || isWorking(shownConversation(state, stream), room)) return;
    const current = generation;
    closeYammy(stream);
    const sent = await enqueue({ stream, id }, { text: yammyMessage(choices), photos: [], origin: 'yammy' });
    if (sent || current !== generation) return;
    const reason = state.messageErrors[stream];
    // The sheet covers the input box, so the reason shows in the sheet only.
    set({ messageErrors: { ...state.messageErrors, [stream]: false }, yammy: { ...state.yammy,
      [stream]: { info, choices, error: typeof reason === 'string' ? { text: reason } : 'sendError' } } });
  }

  function closeYammy(stream: string) {
    set({ yammy: without(state.yammy, stream) });
  }

  async function loadPreviews(project: string) {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = Symbol();
    previewLoads.set(project, request);
    const latest = () => current === generation && previewLoads.get(project) === request;
    try {
      const data = await transport.get(`${routes.previews.path}?project=${encodeURIComponent(project)}`);
      if (!latest()) return;
      const open = readPreviews(data);
      set({
        previewErrors: { ...state.previewErrors, [project]: !open },
        ...(open ? { previews: { ...state.previews, [project]: mergePreviews(state.previews[project] ?? [], open) } } : {}),
      });
    } catch (error) {
      if (!latest()) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ previewErrors: { ...state.previewErrors, [project]: true } });
    }
  }

  function onPreviews(data: unknown) {
    const change = readPreviewChange(data);
    // Only a project whose list was asked for: replayed history would show long-gone previews.
    if (!change || !previewLoads.has(change.project)) return;
    const rows = applyPreviewChange(state.previews[change.project] ?? [], change);
    set({ previews: { ...state.previews, [change.project]: rows } });
    void loadPreviews(change.project);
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
      // An external session's answer has no always-allowed list (HYPER-32).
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
      const { requests = [], always = [], external = false } = state.rights[project] ?? {};
      set({ rights: { ...state.rights, [project]: { always, external, requests: applyRightsChange(requests, change) } } });
    }
    // The event does not say what is always allowed now.
    void loadRights(project);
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

  async function loadDomain() {
    if (state.phase !== 'home') return;
    const current = generation;
    const request = domainLoad = Symbol();
    try {
      const domain = readDomain(await transport.get(routes.domain.path));
      if (current !== generation || domainLoad !== request) return;
      set(domain ? { domain, domainError: false } : { domainError: true });
    } catch (error) {
      if (current !== generation || domainLoad !== request) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ domainError: true });
    }
  }

  function onDomain(data: unknown) {
    // Kept before the settings are opened too: only the events tell the step and the owner's part.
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

  async function changeAccounts(request: () => Promise<unknown>) {
    const answer = await ask(request);
    if (answer.ok) void loadAccounts();
    return answer;
  }

  const accountActions: AccountActions = {
    add: ({ tool, label }) => changeAccounts(() => transport.post(routes.addAccount.path, { tool, label })),
    remove: (account) => changeAccounts(() => transport.del(accountPath(routes.removeAccount.path, account))),
    startSignIn: (account: AccountRef) => ask(() => transport.post(accountPath(routes.signIn.path, account), {}), (data) => {
      const id = (data as { id?: unknown } | null)?.id;
      return typeof id === 'string' && id ? id : undefined;
    }),
    readSignIn: (id, after) =>
      ask(() => transport.get(`${signInPath(routes.signInState.path, id)}?after=${after}`), readSignInChunk),
    sendSignInLine: (id, text) => ask(() => transport.post(signInPath(routes.signInInput.path, id), { text })),
    cancelSignIn: (id) => ask(() => transport.del(signInPath(routes.signInCancel.path, id))),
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

  // Events that arrive during a read, replayed ones too, share one more read: the last word is the server's.
  async function loadUpgrade() {
    if (state.phase !== 'home' || state.external) return;
    if (upgradeRefresh?.generation === generation) {
      upgradeRefresh.pending = true;
      return;
    }
    const refresh = { generation, pending: false };
    upgradeRefresh = refresh;
    try {
      do {
        refresh.pending = false;
        const upgrade = readUpgrade(await transport.get(routes.upgrade.path));
        if (refresh.generation !== generation) return;
        if (refresh.pending || !upgrade) continue;
        // An upgrade that runs now, however it was started, shows its result even for a closed version.
        // Only a read says so: a replayed event can be of an upgrade long over.
        if (upgrading(upgrade) && state.upgradeClosed) closeUpgrade('');
        setUpgrade(upgrade);
      } while (refresh.pending && refresh.generation === generation);
    } catch (error) {
      // A lost connection keeps the last state: the server restarts during a move.
      if (refresh.generation !== generation || !(error instanceof HttpError)) return;
      if (error.status === 401) unpair();
      else if (error.status === 404) setUpgrade(null);
    } finally {
      if (upgradeRefresh === refresh) upgradeRefresh = undefined;
    }
  }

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

  return {
    start, pair, enterExternal, logout, send, choose, editDraft, postFrame, loadReport, addImages, removeImage, setLanguage,
    openSetup, editSheet, saveSheet, closeSheet, openYammy, startYammy, closeYammy, dismissSuggestion, loadPreviews, loadAccounts, accountActions,
    loadRights, answerRights, withdrawRights, domainActions, externalActions, sendRequest, loadOwner, loadMemory, deleteMemory,
    startUpgrade, closeUpgrade, dismissConversationError, loadModel, chooseModel, dismissModelError: models.dismiss,
    push: pushControl,
    pairCode: () => ask(() => transport.post(routes.pairCode.path, {}), readPairCode),
    newLobbyConversation: () => newConversation({ stream: lobbyStream }),
    newRoomConversation: (id: string) => newConversation({ stream: roomStream(id), id }),
    stop() { generation++; release(); disconnect(); resetOutbox(); set({ outbox: {}, fresh: {}, pressed: {} }); },
    readNotice(notice: Notice) {
      if (!noticeMarks) return;
      noticeMarks = markNoticeRead(noticeMarks, notice, state.notices);
      keep(NOTICE_READ_KEY, JSON.stringify(noticeMarks));
      set({ unreadNotices: state.notices.filter((item) => !noticeIsRead(noticeMarks!, item)) });
    },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    navigate(next: View | null) {
      // A history entry can name a screen that is gone.
      const view = next?.screen === 'owner' && !state.ownerScreens.some(({ id }) => id === next.screenId) ? null : next;
      if (state.sheet && state.sheet.stream !== view?.stream) closeSheet();
      // A sheet that a refusal opened waits for its room.
      for (const [stream, { choices }] of Object.entries(state.yammy)) {
        if (stream !== view?.stream && !choices) closeYammy(stream);
      }
      if (view && !view.screen) {
        markRead(view.stream);
        opened.add(view.stream);
        if (view.id) void loadRights(view.id);
        loadModel(view.stream);
      }
      set({ view, sendError: false });
      updateUnread();
      if (view?.stream === lobbyStream) {
        void loadVersion();
      } else void refreshRunStatus();
    },
  };
}
