import {
  HttpError, lobbyStream, roomStream, routes,
  type Connection, type HyperEvent, type Notice, type PairResult, type Room, type Session, type Transport,
} from '../api/transport';
import { reportPath, type ReportFile, type ReportResult } from '../api/reports';
import { emptyConversation, reduceConversation, type Conversation, type InputFrame } from '../chat/reduce';
import { language, type Language } from '../i18n/strings';

export type View = { stream: string; id?: string; title?: string; report?: string };
export type State = {
  phase: 'loading' | 'unavailable' | 'pair' | 'home';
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
  conversations: Record<string, Conversation>;
  notices: Notice[];
};

type NoticeEvent = Extract<HyperEvent, { kind: 'notice' }>;
type NoticeItem = Notice | NoticeEvent;

export function isSendBlocked(conversation?: Conversation, room?: Room) {
  return Boolean(conversation?.active || conversation?.run || room?.state === 'working' || room?.state === 'locked');
}

const roomList = (data: Room[] | { rooms: Room[] }) => Array.isArray(data) ? data : data.rooms;

export function orderRooms(rooms: Room[], unread: State['unread']) {
  const rank = ({ id, state }: Room) => {
    if (state === 'question') return 0;
    if (state === 'working' || state === 'locked') return 1;
    return unread[id] ? 2 : 3;
  };
  return [...rooms].sort((a, b) => rank(a) - rank(b));
}

export function createStore(transport: Transport, storage?: Pick<Storage, 'getItem' | 'setItem'>) {
  let state: State = {
    phase: 'loading', lang: 'en', connection: 'connecting', rooms: [], view: null,
    latestNotice: '', drafts: {}, unread: {}, pairError: null, pairing: false, sending: false, sendError: false,
    conversations: {}, notices: [],
  };
  const listeners = new Set<() => void>();
  const results = new Map<string, number>();
  const seen = new Map<string, number>();
  let generation = 0;
  let cursor = 0;
  let stopEvents: (() => void) | undefined;
  const statusRequests = new Map<string, symbol>();
  let roomRefresh: { generation: number; pending: boolean; reconnected: boolean } | undefined;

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
    try { storage?.setItem(`hyper:seen:${stream}`, String(id)); } catch { /* Keep the in-memory mark. */ }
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

  function unpair() {
    generation++;
    disconnect();
    cursor = 0;
    results.clear();
    set({ phase: 'pair', connection: 'lost', rooms: [], latestNotice: '', view: null, unread: {},
      drafts: {}, pairError: null, pairing: false, sending: false, sendError: false, conversations: {}, notices: [] });
  }

  function onEvent(event: HyperEvent) {
    cursor = event.id;
    if (event.kind === 'rooms') void refreshRooms();
    if (event.kind === 'frame' && event.data) {
      const { stream, data } = event;
      const conversation = reduceConversation(state.conversations[stream] ?? emptyConversation, data, Date.parse(event.at ?? '') || Date.now());
      set({ conversations: { ...state.conversations, [stream]: conversation } });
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
    set({ notices, latestNotice: notices[0]?.summary ?? state.latestNotice });
  }

  async function loadNotices() {
    const current = generation;
    try {
      const data = await transport.get<NoticeItem[] | { notices: NoticeItem[] }>(routes.notices.path);
      if (current === generation) {
        const notices = Array.isArray(data) ? data : data?.notices;
        if (Array.isArray(notices)) addNotices(notices);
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
        else {
          const message = (error.data as { error?: unknown } | null)?.error;
          if (typeof message === 'string' && message.trim()) return { error: message };
        }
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

  function subscribeEvents() {
    const current = generation;
    stopEvents = transport.events([], cursor, onEvent, (connection) => {
      if (current !== generation) return;
      if (connection === 'unpaired') unpair();
      else {
        if (connection === 'lost') statusRequests.clear();
        const reconnected = connection === 'online' && state.connection === 'lost';
        set({ connection: connection === 'connecting' && state.connection === 'lost' ? 'lost' : connection });
        if (reconnected) void refreshRooms(true);
      }
    });
    if (current !== generation) disconnect();
  }

  async function loadHome(current: number) {
    try {
      const response = await transport.get<Room[] | { rooms: Room[] }>(routes.rooms.path);
      if (current !== generation) return;
      set({ phase: 'home', rooms: roomList(response), connection: 'connecting' });
      subscribeEvents();
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ phase: 'unavailable' });
    }
  }

  async function start() {
    const current = ++generation;
    disconnect();
    set({ phase: 'loading' });
    try {
      const session = await transport.get<Session>(routes.session.path);
      if (current !== generation) return;
      set({ lang: language(session.language) });
      if (session.paired) await loadHome(current);
      else unpair();
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ phase: 'unavailable' });
    }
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

  const framePath = (view: View) => view.id
    ? routes.roomFrame.path.replace(':id', encodeURIComponent(view.id)) : routes.lobbyFrame.path;

  async function refreshRunStatus() {
    const view = state.view;
    if (!view?.id || state.connection !== 'online' || statusRequests.has(view.stream)) return;
    const room = state.rooms.find(({ id }) => id === view.id);
    const conversation = state.conversations[view.stream];
    if (!room || (!conversation?.run && !(conversation?.active && room.state === 'idle'))) return;
    const current = generation;
    const request = Symbol();
    statusRequests.set(view.stream, request);
    try {
      await transport.post(framePath(view), { type: 'runStatus' });
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else if (statusRequests.get(view.stream) === request && state.view === view) set({ sendError: true });
    } finally {
      if (statusRequests.get(view.stream) === request) statusRequests.delete(view.stream);
    }
  }

  async function postFrame(view: View, frame: InputFrame) {
    if (state.phase !== 'home' || state.connection !== 'online' || state.sending) return false;
    const current = generation;
    set({ sending: true, sendError: false });
    try {
      await transport.post(framePath(view), frame);
      return current === generation;
    } catch (error) {
      if (current !== generation) return false;
      if (error instanceof HttpError && error.status === 401) unpair();
      else if (error instanceof HttpError && error.status === 409) {
        const conflict = error.data as { state?: Room['state']; status?: string } | null;
        const currentRoom = state.rooms.find(({ id }) => id === view.id);
        if (currentRoom && conflict?.state) {
          set({ rooms: state.rooms.map((room) => room === currentRoom
            ? { ...room, state: conflict.state!, status: conflict.status ?? '' } : room) });
        }
        set({ sendError: conflict?.status || true });
      } else set({ sendError: true });
      return false;
    } finally {
      if (current === generation) set({ sending: false });
    }
  }

  async function send(view: View) {
    const draft = state.drafts[view.stream] ?? '';
    const conversation = state.conversations[view.stream];
    const room = view.id ? state.rooms.find(({ id }) => id === view.id) : undefined;
    if (!draft.trim() || (view.id && !room) || isSendBlocked(conversation, room)) return;
    if (await postFrame(view, { type: 'send', text: draft.trim() }) && state.drafts[view.stream] === draft) {
      editDraft(view.stream, '');
    }
  }

  function editDraft(stream: string, text: string) {
    set({ drafts: { ...state.drafts, [stream]: text } });
  }

  return {
    start, pair, send, editDraft, postFrame, loadReport,
    stop() { generation++; disconnect(); },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    navigate(view: View | null) {
      if (view) markRead(view.stream);
      set({ view, sendError: false });
      updateUnread();
      if (view?.stream === lobbyStream) void loadNotices();
      else void refreshRunStatus();
    },
  };
}
