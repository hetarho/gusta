import contract from '@contract';
import type { ChatFrame } from '../chat/reduce';
import type { OmakaseRoom } from './omakase';

export const { routes, externalRoutes } = contract;
const [lobby, room, system] = contract.streams;
export const lobbyStream = lobby;
export const systemStream = system;
export const roomStream = (id: string) => room.replace('<projectId>', id);

export const roomStates = ['idle', 'working', 'question', 'locked', 'stopped'] as const;
export type RoomState = typeof roomStates[number];
export type Room = {
  id: string; name: string; state: RoomState; status: string;
  /** ISO time of the newest message, null without one. Absent from a server that does not tell it. */
  lastChat?: string | null;
  /** Event id of the newest ended turn or run, null without one. Absent from a server that does not tell it. */
  result?: number | null;
  /** The Yammy run that works in the room (WEB-64), null without one. */
  yammy?: YammyNow | null;
  /** The Yammy Omakase project of the room (WEB-68), as sent: `readOmakaseRoom` reads it. null for an ordinary room. */
  omakase?: OmakaseRoom | null;
};
/** One of the contract's `yammyProposalStates`. */
export type YammyProposalState = 'working' | 'waiting' | 'taken' | 'stopped';
/** A proposal of a run, in a conversation of its own. `title`: null until it has one. */
export type YammyProposal = { conversation: string; number: number; title: string | null; state: YammyProposalState };
/**
 * `conversation`: that of the newest proposal. `step`: one of the contract's `yammySteps`. `focus`: the text the run was started
 * with, null without one. `proposals`: in the order made, absent from a server that does not tell them.
 */
export type YammyNow = { conversation: string; deadline: string; step: string; focus?: string | null; proposals?: YammyProposal[] };
export type Notice = {
  project: { id: string; name: string } | null;
  summary: string;
  id?: number;
  at?: string;
  kind?: string;
  /** A notice of the work of an omakase project: it is no result of its room. */
  omakase?: boolean;
  links?: { room?: string | null; report?: string; previews?: (string | { url: string; name?: string })[] };
};
export type Connection = 'connecting' | 'online' | 'lost';
export type Session = {
  /** Absent in an answer of the external listener. */
  paired?: boolean;
  language?: string;
  instance?: string;
  /** The name of the client the server serves, for a paired device or an open external session. */
  build?: string;
  /** The chosen theme, for a device that is not paired. */
  theme?: string;
  /** 'external' under the external host name (ARCH-22). The fields below are of that answer only. */
  plane?: 'control' | 'external';
  state?: 'none' | 'waiting' | 'active';
  confirm?: string;
  /** The label of this device, as the trusted devices show it. */
  device?: string;
  projects?: 'all' | { id: string; name: string }[];
  lobby?: boolean;
  minutes?: number;
};
export type PairResult = { paired?: boolean; error?: string; triesLeft?: number; remaining?: number };
type Payloads = { rooms: Room | Room[] | { rooms: Room[] } | null; notice: Notice; frame: ChatFrame };
export type ServerEvent = {
  /** `conversation` is the id of the one it belongs to. A server with one conversation per stream names none. */
  [Kind in keyof Payloads]: { id: number; at?: string; stream: string; kind: Kind; data: Payloads[Kind]; conversation?: string }
}[keyof Payloads] | {
  id: number; stream: string; data: unknown; conversation?: string;
  kind: 'previews' | 'accounts' | 'connection' | 'rights' | 'domain' | 'owner' | 'conversations' | 'omakase';
};

export interface Transport {
  events(streams: string[], afterId: number, onEvent: (event: ServerEvent) => void,
    onState: (state: Connection | 'unpaired') => void): () => void;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  del<T>(path: string): Promise<T>;
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly data: unknown) {
    super(`HTTP ${status}`);
  }
}

/** A read ends after `limitMs` without an answer. One that is tried again waits `firstMs`, then longer up to `mostMs`. */
export const READ = { limitMs: 20_000, firstMs: 2000, mostMs: 30_000 };

export function createTransport({
  request = globalThis.fetch.bind(globalThis),
  EventStream = globalThis.EventSource,
  retryMs = 1500,
  readMs = READ.limitMs,
} = {}): Transport {
  // The session answer says which listener this is.
  let external = false;
  // Ends each open event stream.
  const live = new Set<() => void>();

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    // A refusal ends only the streams of the session that sent the request.
    const sending = [...live];
    const response = await request(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json().catch(() => undefined);
    if (!response.ok) {
      // An external session that was refused has ended: nothing reconnects its stream (WEB-31).
      if (external && response.status === 401) sending.forEach((end) => end());
      throw new HttpError(response.status, data);
    }
    if (path === routes.session.path) external = (data as Session | undefined)?.plane === 'external';
    return data;
  }

  // Only a read: a request that changes something may have been taken, however late its answer is.
  function read<T>(path: string): Promise<T> {
    const control = new AbortController();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`No answer within ${readMs} ms`));
        control.abort();
      }, readMs);
      json<T>(path, { signal: control.signal }).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  return {
    get: read,
    post: (path, body) => json(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
    del: (path) => json(path, { method: 'DELETE' }),
    events(streams, afterId, onEvent, onState) {
      let cursor = afterId;
      let disposed = false;
      let timer: ReturnType<typeof setTimeout>;
      let source: EventSource;

      async function retry() {
        try {
          const session = await read<Session>(routes.session.path);
          if (disposed) return;
          if (session.plane === 'external' ? session.state !== 'active' : !session.paired) {
            onState('unpaired');
            return;
          }
        } catch {
          if (disposed) return;
        }
        open();
      }

      function open() {
        const query = new URLSearchParams({ after: String(cursor) });
        if (streams.length) query.set('streams', streams.join(','));
        const current = new EventStream(`${routes.events.path}?${query}`);
        source = current;
        const active = () => !disposed && source === current;
        current.onopen = () => { if (active()) onState('online'); };
        current.onmessage = ({ data }) => {
          if (!active()) return;
          let event: ServerEvent;
          try { event = JSON.parse(data); } catch { return; }
          if (!event || !Number.isSafeInteger(event.id) || event.id <= cursor ||
              !contract.eventKinds.includes(event.kind)) return;
          cursor = event.id;
          onEvent(event);
        };
        current.onerror = () => {
          if (!active()) return;
          current.close();
          current.onopen = current.onmessage = current.onerror = null;
          onState('lost');
          if (!disposed) timer = setTimeout(retry, retryMs);
        };
      }

      function dispose() {
        disposed = true;
        clearTimeout(timer);
        source.close();
        live.delete(end);
      }

      function end() {
        dispose();
        onState('unpaired');
      }

      onState('connecting');
      open();
      live.add(end);
      return dispose;
    },
  };
}
