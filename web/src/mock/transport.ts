import { HttpError, lobbyStream, roomStream, routes, systemStream, type Room, type ServerEvent, type Transport } from '../api/transport';
import { hostZone, inboxMock, liveValues, notSetUp, progressRecord, releaseRecord } from './data';
import { roomStatus, type MockEngine } from './engine';
import type { MockProduct, MockState, RoomStatus } from './types';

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

const progressPath = /^\/api\/rooms\/([^/?]+)\/progress$/;
const inboxRoute = /^\/api\/rooms\/([^/?]+)\/inbox(?:\/([^?]+))?(?:\?(.*))?$/;
const releasesPath = /^\/api\/rooms\/([^/?]+)\/releases(?:\?(.*))?$/;
const livePath = /^\/api\/rooms\/([^/]+)\/live(?:\/(.*))?$/;

function lastBuild({ live, builds, failed }: MockProduct) {
  const newest = live.versions.at(-1);
  const build = failed ?? (newest && builds[newest.id]);
  if (!build) return null;
  const { output: _, ...result } = build;
  return result;
}

const liveState = (product: MockProduct) => {
  const { live: { step, ...live }, base, hosts } = product;
  return {
    ...live,
    lastBuild: lastBuild(product),
    publishing: step && { step },
    addresses: [...(base ? [base] : []), ...hosts.filter(({ state }) => state === 'connected').map(({ host }) => `https://${host}/`)],
  };
};

/** The answer of a Live route (WEB-48). `name` and `rest` are the parts of the path after `live`. */
function liveRoute(engine: MockEngine, method: 'GET' | 'POST' | 'DELETE', project: string, parts: string[], body: unknown) {
  if (method !== 'GET' && !engine.isOnline()) throw new HttpError(503, null);
  if (!engine.getState().rooms[project]) throw new HttpError(404, null);
  const [name = '', rest] = parts;
  const route = `${method} ${name}${rest === undefined ? '' : '/*'}`;
  const sent = (body ?? {}) as { name?: string; host?: string; value?: string; open?: boolean; undo?: string; answer?: 'publish' | 'not-now' };
  const done = <T>(refusal: string | undefined, answer: () => T) => {
    if (refusal) throw new HttpError(409, { error: refusal });
    return answer();
  };
  const state = () => liveState(engine.product(project));
  const hosts = () => ({ zone: hostZone, names: engine.product(project).hosts, failed: null });
  const values = () => {
    const answer = liveValues(project, engine.product(project).values);
    return { ...answer, values: answer.values.map((item) => ({ ...item, ...engine.valueDetails(project, item.name) })) };
  };

  switch (route) {
    case 'GET ': return state();
    case 'POST publish': return done(engine.publishLive(project), state);
    case 'POST versions/*': return done(engine.returnLive(project, rest), state);
    case 'POST stop': return done(engine.toggleLive(project, false), state);
    case 'POST start': return done(engine.toggleLive(project, true), state);
    case 'GET values': return values();
    case 'POST values': return done(engine.setValue(project, sent.name ?? '', true, sent.value, sent.open, sent.undo), values);
    case 'DELETE values/*': return done(engine.setValue(project, rest, false), values);
    case 'GET hosts': return hosts();
    case 'POST hosts': return done(engine.addHost(project, sent.host ?? ''), hosts);
    case 'DELETE hosts/*':
      engine.removeHost(project, rest);
      return hosts();
    case 'GET builds/*': {
      const { builds, failed } = engine.product(project);
      const build = failed?.version === rest ? failed : builds[rest];
      if (!build) throw new HttpError(404, null);
      return build;
    }
    case 'GET requests': return { requests: engine.product(project).requests };
    case 'POST requests/*': return done(engine.answerPublish(project, rest, sent.answer ?? 'not-now'), () => ({}));
    default: throw new HttpError(404, null);
  }
}

function liveAnswer(engine: MockEngine, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
  const found = livePath.exec(path);
  if (!found) return undefined;
  const parts = found[2]?.split('/').map(decodeURIComponent) ?? [];
  return { data: liveRoute(engine, method, decodeURIComponent(found[1]), parts, body) };
}

export function createMockTransport(engine: MockEngine): Transport {
  let cursor = 0;
  const published = new Set<string>();
  const inboxes = new Map<string, ReturnType<typeof inboxMock>>();
  function inboxOf(id: string) {
    const project = decodeURIComponent(id);
    if (!engine.getState().rooms[project]) throw new HttpError(404, null);
    if (!inboxes.has(project)) inboxes.set(project, inboxMock());
    return inboxes.get(project)!;
  }
  return {
    async get<T>(path: string) {
      const live = liveAnswer(engine, 'GET', path);
      if (live) return live.data as T;
      if (path === routes.session.path) return { paired: true, language: 'en' } as T;
      if (path === routes.rooms.path) return { rooms: rooms(engine.getState()) } as T;
      if (path === routes.notices.path) return [] as T;
      if (path === routes.accounts.path) return accounts(engine.getState()) as T;
      const progressed = progressPath.exec(path);
      if (progressed) {
        if (!engine.getState().rooms[decodeURIComponent(progressed[1])]) throw new HttpError(404, null);
        return progressRecord as T;
      }
      const inbox = inboxRoute.exec(path);
      if (inbox && !inbox[2]) {
        const query = new URLSearchParams(inbox[3]);
        return inboxOf(inbox[1]).read(query.get('level') ?? undefined, query.get('before') ?? undefined) as T;
      }
      const asked = releasesPath.exec(path);
      if (asked) {
        const project = decodeURIComponent(asked[1]);
        if (!engine.getState().rooms[project]) throw new HttpError(404, null);
        return releaseRecord(engine.getState().live[project]?.live.commit?.publishedAt ?? null, new URLSearchParams(asked[2]).get('before') ?? undefined) as T;
      }
      if (path.startsWith(`${routes.previews.path}?`)) {
        const id = new URL(path, 'http://mock').searchParams.get('project') ?? '';
        return previews(engine.getState(), id) as T;
      }
      throw new HttpError(404, null);
    },
    async post<T>(path: string, body: unknown) {
      const live = liveAnswer(engine, 'POST', path, body);
      if (live) return live.data as T;
      if (engine.getState().connection.state !== 'online') throw new HttpError(503, null);
      const inbox = inboxRoute.exec(path);
      if (inbox?.[2]) {
        const { read: _, ...change } = inboxOf(inbox[1]);
        const [to, level] = inbox[2].split('/');
        const sent = body as { answer: 'approve' | 'reject'; answerId: string; ids?: string[] };
        const answer = level ? change.approveLevel(level, sent.ids) : to === 'undo' ? change.undo(sent.answerId) : change.answer(to, sent.answer);
        if (!answer) throw new HttpError(409, { error: 'There is no such answer.', reason: 'gone' });
        return answer as T;
      }
      const { type, text } = body as { type: string; text: string };
      const roomId = /^\/api\/rooms\/([^/]+)\/frame$/.exec(path)?.[1];
      if (path === routes.lobbyFrame.path && type === 'send') engine.sendLobby(text);
      else if (roomId && type === 'send') engine.sendRoom(decodeURIComponent(roomId), text);
      else if (roomId && type === 'stopRun') engine.stopRun(decodeURIComponent(roomId));
      // The mock has no engine to tell.
      else if (type !== 'language') throw new HttpError(404, null);
      return {} as T;
    },
    async del<T>(path: string) {
      const live = liveAnswer(engine, 'DELETE', path);
      if (live) return live.data as T;
      // The mock keeps nothing else that a route deletes.
      throw new HttpError(engine.getState().connection.state === 'online' ? 404 : 503, null);
    },
    events(streams, afterId, onEvent, onState) {
      let previousRooms = '';
      const histories = new Map<string, string>();
      let previousConnection = '';
      let previousLive: MockState['live'] | undefined;
      cursor = Math.max(cursor, afterId);
      const publish = (event: Omit<Extract<ServerEvent, { kind: 'rooms' }>, 'id'> |
        Omit<Extract<ServerEvent, { kind: 'notice' }>, 'id'> |
        Omit<Extract<ServerEvent, { kind: 'frame' }>, 'id'>) => {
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
        // The client reads again after these events, so they carry no more than the kind of the change.
        for (const [project, product] of Object.entries(state.live)) {
          const before = previousLive && (previousLive[project] ?? notSetUp);
          if (!product || !before || before === product) continue;
          const tell = (kind: 'live' | 'publish', data: unknown) =>
            publish({ stream: roomStream(project), kind, data } as unknown as Parameters<typeof publish>[0]);
          const { state: was } = before.live, { state: is } = product.live;
          const change = is === 'publishing' ? 'publishing' : was === 'publishing' ? 'published'
            : is === 'stopped' ? 'stopped' : was === 'stopped' ? 'started' : 'values';
          tell('live', { change });
          if (before.requests !== product.requests) tell('publish', {});
        }
        previousLive = state.live;
        for (const notice of [...state.lobby.notices].reverse()) {
          const project = state.projects.find(({ id }) => id === notice.projectId);
          if (!project || published.has(notice.id)) continue;
          published.add(notice.id);
          publish({ stream: lobbyStream, kind: 'notice', data: { project, summary: notice.summary, kind: notice.kind, at: new Date(notice.at).toISOString(),
            links: { previews: notice.links.filter(({ kind }) => kind === 'preview').map(({ url, label }) => ({ url, name: label })) } } });
        }
      };
      const unsubscribe = engine.subscribe(update);
      update();
      return unsubscribe;
    },
  };
}
