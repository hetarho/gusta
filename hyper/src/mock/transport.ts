import { HttpError, lobbyStream, roomStream, routes, systemStream, type HyperEvent, type Room, type Transport } from '../api/transport';
import { roomStatus, type MockEngine } from './engine';
import type { MockState, RoomStatus } from './types';

const statuses = {
  idle: 'idle', working: 'working', question: 'question', running: 'locked', ended: 'idle',
} satisfies Record<RoomStatus, Room['state']>;

function rooms({ projects, rooms }: MockState): Room[] {
  return projects.flatMap(({ id, name }) => {
    const room = rooms[id];
    return room ? [{ id, name, state: statuses[roomStatus(room)], status: '' }] : [];
  });
}

const accounts = ({ accounts, usage }: MockState) => accounts.map(({ id, tool, label }) => {
  const percent = usage.find((entry) => entry.accountId === id)?.percent;
  return { tool, label, loggedIn: true, usage: typeof percent === 'number' ? percent : null };
});

const previews = ({ rooms }: MockState, project: string) => (rooms[project]?.previews ?? [])
  .filter(({ state }) => state === 'live')
  .map(({ id, name, kind, url }) => ({ id, project, name, kind, url }));

export function createMockTransport(engine: MockEngine): Required<Transport> {
  let cursor = 0;
  const published = new Set<string>();
  return {
    async get<T>(path: string) {
      if (path === routes.session.path) return { paired: true, language: 'en' } as T;
      if (path === routes.rooms.path) return { rooms: rooms(engine.getState()) } as T;
      if (path === routes.notices.path) return [] as T;
      if (path === routes.accounts.path) return accounts(engine.getState()) as T;
      if (path.startsWith(`${routes.previews.path}?`)) {
        const id = new URL(path, 'http://mock').searchParams.get('project') ?? '';
        return previews(engine.getState(), id) as T;
      }
      throw new HttpError(404, null);
    },
    async post<T>(path: string, body: unknown) {
      if (engine.getState().connection.state !== 'online') throw new HttpError(503, null);
      const { type, text } = body as { type: string; text: string };
      const roomId = /^\/api\/rooms\/([^/]+)\/frame$/.exec(path)?.[1];
      if (path === routes.lobbyFrame.path && type === 'send') engine.sendLobby(text);
      else if (roomId && type === 'send') engine.sendRoom(decodeURIComponent(roomId), text);
      else if (roomId && type === 'stopRun') engine.stopRun(decodeURIComponent(roomId));
      // The mock has no engine to tell.
      else if (type !== 'language') throw new HttpError(404, null);
      return {} as T;
    },
    // The mock keeps nothing that a route deletes.
    async del() {
      throw new HttpError(engine.getState().connection.state === 'online' ? 404 : 503, null);
    },
    events(streams, afterId, onEvent, onState) {
      let previousRooms = '';
      const histories = new Map<string, string>();
      let previousConnection = '';
      cursor = Math.max(cursor, afterId);
      const publish = (event: Omit<Extract<HyperEvent, { kind: 'rooms' }>, 'id'> |
        Omit<Extract<HyperEvent, { kind: 'notice' }>, 'id'> |
        Omit<Extract<HyperEvent, { kind: 'frame' }>, 'id'>) => {
        if (!streams.length || streams.includes(event.stream)) onEvent({ ...event, id: ++cursor });
      };
      const update = () => {
        const state = engine.getState();
        const connection = state.connection.state;
        if (connection !== previousConnection) {
          previousConnection = connection;
          onState(connection === 'reconnecting' ? 'lost' : connection);
        }
        const list = rooms(state);
        const serialized = JSON.stringify(list);
        if (serialized !== previousRooms) {
          previousRooms = serialized;
          publish({ stream: systemStream, kind: 'rooms', data: list });
        }
        const history = (stream: string, messages: MockState['lobby']['messages']) => {
          if (streams.length && !streams.includes(stream)) return;
          const serialized = JSON.stringify(messages);
          if (histories.get(stream) === serialized) return;
          histories.set(stream, serialized);
          publish({ stream, kind: 'frame', data: { type: 'history', messages: messages.map((message) => ({
            who: message.author === 'owner' ? 'user' : 'assistant', text: message.text,
          })) } });
        };
        history(lobbyStream, state.lobby.messages);
        for (const room of Object.values(state.rooms)) {
          if (!room) continue;
          history(roomStream(room.projectId), room.timeline.flatMap((entry) => entry.type === 'message' ? [entry.message] : []));
        }
        for (const notice of [...state.lobby.notices].reverse()) {
          const project = state.projects.find(({ id }) => id === notice.projectId);
          if (!project || published.has(notice.id)) continue;
          published.add(notice.id);
          publish({ stream: lobbyStream, kind: 'notice', data: { project, summary: notice.summary, kind: notice.kind, at: new Date(notice.at).toISOString(),
            links: { report: notice.links.find(({ kind }) => kind === 'report')?.url,
              previews: notice.links.filter(({ kind }) => kind === 'preview').map(({ url, label }) => ({ url, name: label })) } } });
        }
      };
      const unsubscribe = engine.subscribe(update);
      update();
      return unsubscribe;
    },
  };
}
