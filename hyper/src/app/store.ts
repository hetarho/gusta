import {
  HttpError, lobbyStream, roomStream, routes, systemStream,
  type Connection, type HyperEvent, type PairResult, type Room, type Session, type Transport,
} from '../api/transport';
import { language, type Language } from '../i18n/strings';

type View = { stream: string; id?: string; title?: string };
type State = {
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
  sendError: boolean;
};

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
  };
  const listeners = new Set<() => void>();
  const results = new Map<string, number>();
  const seen = new Map<string, number>();
  let generation = 0;
  let cursor = 0;
  let stopEvents: (() => void) | undefined;
  let streamKey = '';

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
    streamKey = '';
  }

  function unpair() {
    generation++;
    disconnect();
    cursor = 0;
    results.clear();
    set({ phase: 'pair', connection: 'lost', rooms: [], latestNotice: '', view: null, unread: {},
      drafts: {}, pairError: null, pairing: false, sending: false, sendError: false });
  }

  function onEvent(event: HyperEvent) {
    cursor = event.id;
    if (event.kind === 'rooms' && event.data) {
      const data = event.data;
      const rooms = Array.isArray(data) || 'rooms' in data
        ? roomList(data)
        : [...state.rooms.filter(({ id }) => id !== data.id), data];
      set({ rooms });
      updateUnread();
      // Reopen outside the stream callback, including for synchronous test/mock transports.
      queueMicrotask(() => { if (state.phase === 'home') subscribeEvents(); });
    }
    if (event.kind === 'notice' && event.stream === lobbyStream && event.data) {
      set({ latestNotice: event.data.summary });
      const stream = roomStream(event.data.project.id);
      results.set(stream, event.id);
      if (state.view?.stream === stream) markRead(stream);
      updateUnread();
    }
  }

  function subscribeEvents() {
    const streams = [lobbyStream, systemStream, ...state.rooms.map(({ id }) => roomStream(id)).sort()];
    const key = streams.join(',');
    if (key === streamKey) return;
    disconnect();
    streamKey = key;
    const current = generation;
    stopEvents = transport.events(streams, cursor, onEvent, (connection) => {
      if (current !== generation) return;
      if (connection === 'unpaired') unpair();
      else set({ connection: connection === 'connecting' && state.connection === 'lost' ? 'lost' : connection });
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

  async function send(view: View) {
    const draft = state.drafts[view.stream] ?? '';
    if (state.phase !== 'home' || state.connection !== 'online' || state.sending || !draft.trim()) return;
    if (view.id && state.rooms.find(({ id }) => id === view.id)?.state !== 'idle') return;
    const current = generation;
    const path = view.id ? routes.roomFrame.path.replace(':id', encodeURIComponent(view.id)) : routes.lobbyFrame.path;
    set({ sending: true, sendError: false });
    try {
      await transport.post(path, { type: 'send', text: draft.trim() });
      if (current === generation && state.drafts[view.stream] === draft) editDraft(view.stream, '');
    } catch (error) {
      if (current !== generation) return;
      if (error instanceof HttpError && error.status === 401) unpair();
      else set({ sendError: true });
    } finally {
      if (current === generation) set({ sending: false });
    }
  }

  function editDraft(stream: string, text: string) {
    set({ drafts: { ...state.drafts, [stream]: text } });
  }

  return {
    start, pair, send, editDraft,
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
    },
  };
}
