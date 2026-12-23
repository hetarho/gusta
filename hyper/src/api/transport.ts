import contract from '@contract';
import type { ChatFrame } from '../chat/reduce';

export const { routes } = contract;
const [lobby, room, system] = contract.streams;
export const lobbyStream = lobby;
export const systemStream = system;
export const roomStream = (id: string) => room.replace('<projectId>', id);

const roomStates = ['idle', 'working', 'question', 'locked', 'stopped'] as const;
export type RoomState = typeof roomStates[number];
export type Room = { id: string; name: string; state: RoomState; status: string };
export type Notice = {
  project: { id: string; name: string } | null;
  summary: string;
  id?: number;
  at?: string;
  kind?: string;
  links?: { room?: string | null; report?: string; previews?: (string | { url: string; name?: string })[] };
};
export type Connection = 'connecting' | 'online' | 'lost';
export type Session = { paired: boolean; language?: string };
export type PairResult = { paired?: boolean; error?: string; triesLeft?: number; remaining?: number };
type Payloads = { rooms: Room | Room[] | { rooms: Room[] } | null; notice: Notice; frame: ChatFrame };
export type HyperEvent = {
  [Kind in keyof Payloads]: { id: number; at?: string; stream: string; kind: Kind; data: Payloads[Kind] }
}[keyof Payloads] | {
  id: number; stream: string; kind: 'previews' | 'accounts' | 'connection' | 'rights' | 'domain' | 'owner'; data: unknown;
};

export interface Transport {
  events(streams: string[], afterId: number, onEvent: (event: HyperEvent) => void,
    onState: (state: Connection | 'unpaired') => void): () => void;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  /** createTransport and the mock always have it. A test's fake may leave it out. */
  del?<T>(path: string): Promise<T>;
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly data: unknown) {
    super(`HTTP ${status}`);
  }
}

export function createTransport({
  request = globalThis.fetch.bind(globalThis),
  EventStream = globalThis.EventSource,
  retryMs = 1500,
} = {}): Required<Transport> {
  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await request(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json().catch(() => undefined);
    if (!response.ok) throw new HttpError(response.status, data);
    return data;
  }

  return {
    get: json,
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
          const session = await json<Session>(routes.session.path);
          if (disposed) return;
          if (!session.paired) {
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
          let event: HyperEvent;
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

      onState('connecting');
      open();
      return () => {
        disposed = true;
        clearTimeout(timer);
        source.close();
      };
    },
  };
}
