import type { LiveHosts, LiveValue } from '../api/live';
import type { PublishAnswer, PublishRequest } from '../api/publish';
import { baseAddress, fallbackProjectId, hostZone, initialState, MOCK_START, neededEmpty, notSetUp, previewLink, routeWords, runReport, script } from './data';
import type { Message, MockMode, MockProduct, MockState, Notice, ProgressStep, Question, Room, RoomStatus, TimelineEntry } from './types';

const DELAY = {
  send: 300,
  sendFails: 700,
  think: 600,
  chunk: 70,
  step: 1_600,
  fixtureStep: 4_000,
  runStep: 6_000,
  stop: 900,
  reconnect: 1_200,
  firstLoad: 2_500,
  previewStart: 5_000,
  publishStep: 1_200,
  hostConnect: 1_500,
};
const KEPT_VERSIONS = 5;
const CHUNK_LENGTH = 6;
const RUN_LENGTH = 60 * 60_000;

/** The line the server tells the end of a request to publish with; the card stands in its place. */
const liveRequestEnd = ({ id, commit, state, reason }: PublishRequest) =>
  `Publish request ${id} (${commit.slice(0, 12)}): ${state.replace('-', ' ')}${reason ? ` — ${reason}` : ''}`;

export const openQuestion = (room: Room): Question | null => {
  for (const entry of room.timeline) if (entry.type === 'question' && !entry.question.answer) return entry.question;
  return null;
};

export function roomStatus(room: Room): RoomStatus {
  if (room.run) return 'running';
  if (openQuestion(room)) return 'question';
  if (room.plan?.active) return 'working';
  const reported = room.timeline.findLastIndex((entry) => entry.type === 'report');
  const asked = room.timeline.findLastIndex((entry) => entry.type === 'message' && entry.message.author === 'owner');
  return reported > asked ? 'ended' : 'idle';
}

export type MockEngine = ReturnType<typeof createEngine>;

/** In-memory store. State is immutable: every change replaces the objects on its path. */
export function createEngine(mode: MockMode) {
  const loadedAt = Date.now();
  const now = () => MOCK_START + (Date.now() - loadedAt);

  let state: MockState = initialState(mode);
  let lastId = 0;
  const listeners = new Set<() => void>();
  const timers = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  const present = new Map<string, number>();
  const played = new Set<string>();
  // The mock retains open values only; secret values are never kept.
  const openValues = new Map<string, Map<string, Pick<LiveValue, 'open' | 'value' | 'change'>>>([['shop', new Map([
    ['PAGE_SIZE', { open: true, value: '50', change: { at: new Date(MOCK_START).toISOString(), previous: '20' } }],
    ['SITE_TITLE', { open: true, value: 'Welcome' }],
    ['WELCOME_TEXT', { open: true }],
  ])]]);
  const runs = new Map<string, string[]>([['api', script.apiRunSteps]]);

  const nextId = (prefix: string) => `${prefix}-n${++lastId}`;

  function set(patch: Partial<MockState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  /** `scope` groups timers so that Stop can cancel exactly one script. */
  function later(scope: string, ms: number, action: () => void) {
    const group = timers.get(scope) ?? new Set();
    timers.set(scope, group);
    const timer = setTimeout(() => {
      group.delete(timer);
      action();
    }, ms);
    group.add(timer);
  }
  function cancel(scope: string) {
    for (const timer of timers.get(scope) ?? []) clearTimeout(timer);
    timers.delete(scope);
  }

  // --- state helpers

  function patchRoom(id: string, change: (room: Room) => Partial<Room>) {
    const room = state.rooms[id];
    if (room) set({ rooms: { ...state.rooms, [id]: { ...room, ...change(room) } } });
  }

  /** Adds an entry; anything the owner did not write counts as unread unless the room is on screen. */
  function append(id: string, entry: TimelineEntry) {
    const own = entry.type === 'message' && entry.message.author === 'owner';
    patchRoom(id, (room) => ({
      timeline: [...room.timeline, entry],
      unread: own || present.has(id) ? room.unread : room.unread + 1,
    }));
  }

  function patchMessage(where: string | null, id: string, patch: Partial<Message>) {
    if (where === null) {
      const messages = state.lobby.messages.map((item) => (item.id === id ? { ...item, ...patch } : item));
      set({ lobby: { ...state.lobby, messages } });
      return;
    }
    patchRoom(where, (room) => ({
      timeline: room.timeline.map((entry) =>
        entry.type === 'message' && entry.id === id ? { ...entry, message: { ...entry.message, ...patch } } : entry,
      ),
    }));
  }

  /** `where` is a project id, or null for the lobby. */
  function addMessage(where: string | null, author: Message['author'], text: string, patch: Partial<Message>): Message {
    const message: Message = { id: nextId('m'), author, text, at: now(), state: 'sent', ...patch };
    if (where === null) set({ lobby: { ...state.lobby, messages: [...state.lobby.messages, message] } });
    else append(where, { type: 'message', id: message.id, message });
    return message;
  }

  function stream(where: string | null, author: 'coordinator' | 'lobby', text: string, patch: Partial<Message>, done: () => void) {
    const { id } = addMessage(where, author, '', { ...patch, state: 'streaming' });
    const letters = Array.from(text);
    const scope = `stream:${id}`;
    const push = (length: number) => {
      const finished = length >= letters.length;
      patchMessage(where, id, { text: letters.slice(0, length).join(''), state: finished ? 'sent' : 'streaming' });
      if (finished) done();
      else later(scope, DELAY.chunk, () => push(length + CHUNK_LENGTH));
    };
    later(scope, DELAY.chunk, () => push(CHUNK_LENGTH));
  }

  function notify(notice: Omit<Notice, 'id' | 'at' | 'read'>) {
    const read = present.has(notice.projectId);
    set({ lobby: { ...state.lobby, notices: [{ ...notice, id: nextId('notice'), at: now(), read }, ...state.lobby.notices] } });
  }

  // --- scripts

  function playSteps(id: string, delay: number, done: () => void) {
    later(`turn:${id}`, delay, () => {
      const steps = state.rooms[id]?.plan?.steps ?? [];
      const active = steps.findIndex((step) => step.state === 'active');
      const next: ProgressStep[] = steps.map((step, index) =>
        index === active ? { ...step, state: 'done' } : index === active + 1 ? { ...step, state: 'active' } : step,
      );
      patchRoom(id, () => ({ plan: { steps: next, active: true } }));
      if (active + 1 < steps.length) playSteps(id, delay, done);
      else done();
    });
  }

  function startPlan(id: string, labels: string[]) {
    const steps = labels.map((label, index): ProgressStep => ({ id: nextId('step'), label, state: index === 0 ? 'active' : 'pending' }));
    patchRoom(id, () => ({ plan: { steps, active: true } }));
  }

  const endTurn = (id: string) => patchRoom(id, (room) => ({ plan: room.plan && { ...room.plan, active: false } }));

  function startTurn(id: string, message: Message) {
    startPlan(id, script.turnSteps);
    playSteps(id, DELAY.step, () => {
      const background = /맡길|맡겨|백그라운드/.test(message.text);
      stream(id, 'coordinator', background ? script.runReply : script.turnReply(message.text), {}, () => {
        endTurn(id);
        if (background) return startRun(id);
        if (message.viaLobby) {
          const links = (state.rooms[id]?.previews ?? []).filter((item) => item.state === 'live').slice(0, 1).map(previewLink);
          notify({ kind: 'done', projectId: id, summary: script.turnNotice, links });
        }
        playQueued(id);
      });
    });
  }

  function playQueued(id: string) {
    const room = state.rooms[id];
    const entry = room?.timeline.find((item) => item.type === 'message' && item.message.state === 'queued');
    if (entry?.type !== 'message') return;
    patchMessage(id, entry.id, { state: 'sent' });
    startTurn(id, entry.message);
  }

  function startRun(id: string) {
    const steps = script.runSteps;
    runs.set(id, steps);
    patchRoom(id, () => ({
      run: {
        id: nextId('run'),
        statusLine: script.runStatus,
        startedAt: now(),
        deadline: now() + RUN_LENGTH,
        currentStep: steps[0],
        stepNumber: 1,
        stepCount: steps.length,
        stopping: false,
      },
    }));
    playRun(id, true);
  }

  /** The fixture run holds at its last step so that Stop can always be tried. */
  function playRun(id: string, finishes: boolean) {
    later(`run:${id}`, DELAY.runStep, () => {
      const run = state.rooms[id]?.run;
      const steps = runs.get(id);
      if (!run || !steps) return;
      if (run.stepNumber < steps.length) {
        patchRoom(id, () => ({ run: { ...run, stepNumber: run.stepNumber + 1, currentStep: steps[run.stepNumber] } }));
        playRun(id, finishes);
      } else if (finishes) endRun(id, 'done');
    });
  }

  function endRun(id: string, outcome: 'done' | 'stopped') {
    const room = state.rooms[id];
    if (!room?.run) return;
    const steps = runs.get(id) ?? [];
    const completed = outcome === 'done' ? steps.length : room.run.stepNumber - 1;
    const report = runReport(nextId('report'), now(), room, steps, completed, outcome);
    patchRoom(id, () => ({ run: null }));
    append(id, { type: 'report', id: report.id, report });
    notify({
      kind: outcome,
      projectId: id,
      summary: outcome === 'done' ? script.runDoneNotice : script.runStoppedNotice,
      links: report.links,
    });
    playQueued(id);
  }

  /** Fixture rooms start moving when first opened, so their initial state can always be seen. */
  function playFixture(id: string) {
    const room = state.rooms[id];
    if (!room || state.connection.state !== 'online' || played.has(id)) return;
    played.add(id);
    if (room.previews.some((item) => item.state === 'starting')) {
      later(`preview:${id}`, DELAY.previewStart, () =>
        patchRoom(id, (current) => ({
          previews: current.previews.map((item) => (item.state === 'starting' ? { ...item, state: 'live' } : item)),
        })),
      );
    }
    if (id === 'api' && room.run) playRun(id, false);
    if (id === 'game' && room.plan?.active) {
      playSteps(id, DELAY.fixtureStep, () =>
        stream(id, 'coordinator', script.gameReply, {}, () => {
          endTurn(id);
          playQueued(id);
        }),
      );
    }
  }

  // --- sending

  function deliver(where: string | null, message: Message) {
    if (where === null) deliverLobby(message);
    else deliverRoom(where, message);
  }

  function deliverLobby(message: Message) {
    patchMessage(null, message.id, { state: 'sent' });
    later('lobby', DELAY.think, () => {
      const text = message.text.toLowerCase();
      const id = routeWords.find(([, words]) => words.some((word) => text.includes(word)))?.[0] ?? fallbackProjectId;
      const project = state.projects.find((item) => item.id === id);
      const room = state.rooms[id];
      if (!project || !room) return stream(null, 'lobby', script.noProjects, {}, () => {});
      stream(null, 'lobby', script.routed(project.name, isBusy(room)), { routedTo: id }, () => {
        accept(id, addMessage(id, 'owner', message.text, { viaLobby: true }));
      });
    });
  }

  function deliverRoom(id: string, message: Message) {
    const room = state.rooms[id];
    const question = room && openQuestion(room);
    if (question) {
      patchMessage(id, message.id, { state: 'sent' });
      resolveQuestion(id, question, { text: message.text });
    } else accept(id, message);
  }

  const isBusy = (room: Room) => ['running', 'question', 'working'].includes(roomStatus(room));

  function accept(id: string, message: Message) {
    const room = state.rooms[id];
    if (!room) return;
    const busy = isBusy(room);
    patchMessage(id, message.id, { state: busy ? 'queued' : 'sent' });
    if (!busy) startTurn(id, message);
  }

  function send(where: string | null, text: string) {
    const trimmed = text.trim();
    if (!trimmed || state.connection.state === 'connecting' || (where !== null && !state.rooms[where])) return;
    const message = addMessage(where, 'owner', trimmed, { state: 'sending' });
    if (state.connection.state === 'online') later('send', DELAY.send, () => deliver(where, message));
    else later('send', DELAY.sendFails, () => patchMessage(where, message.id, { state: 'failed' }));
  }

  function connect(then: () => void) {
    if (state.connection.state === 'online') return then();
    if (state.connection.state === 'connecting') return;
    if (state.connection.state === 'lost') set({ connection: { state: 'reconnecting', since: now() } });
    later('connection', DELAY.reconnect, () => {
      if (state.connection.state !== 'online') set({ connection: { state: 'online', since: now() } });
      for (const id of present.keys()) playFixture(id);
      then();
    });
  }

  function resolveQuestion(id: string, question: Question, answer: { optionId?: string; text: string }) {
    patchRoom(id, (room) => ({
      timeline: room.timeline.map((entry) =>
        entry.type === 'question' && entry.id === question.id
          ? { ...entry, question: { ...question, answer: { ...answer, at: now() } } }
          : entry,
      ),
    }));
    startPlan(id, script.answerSteps);
    playSteps(id, DELAY.step, () =>
      stream(id, 'coordinator', script.answerReply(answer.text), {}, () => {
        endTurn(id);
        startRun(id);
      }),
    );
  }

  // --- hosting (WEB-48). A refusal is the reason, and undefined means done.

  const product = (id: string): MockProduct => state.live[id] ?? notSetUp;
  const isOnline = () => state.connection.state === 'online';

  function patchProduct(id: string, change: (current: MockProduct) => Partial<MockProduct>) {
    const current = product(id);
    set({ live: { ...state.live, [id]: { ...current, ...change(current) } } });
  }
  const patchLive = (id: string, patch: Partial<MockProduct['live']>) =>
    patchProduct(id, ({ live }) => ({ live: { ...live, ...patch } }));

  const aheadOf = ({ log }: MockProduct, commit: string) => log.length - 1 - log.findIndex((item) => item.id === commit);

  /** Ends a request and tells the room in one line, as the server does. */
  function endRequest(id: string, request: PublishRequest, ended: PublishRequest['state'], reason = '') {
    const done = { ...request, state: ended, reason };
    patchProduct(id, ({ requests }) => ({ requests: requests.map((item) => (item.id === done.id ? done : item)) }));
    addMessage(id, 'coordinator', liveRequestEnd(done), {});
  }

  function overtake(id: string) {
    for (const request of product(id).requests.filter((item) => item.state === 'waiting')) {
      endRequest(id, request, 'overtaken', 'A publishing started from Live came first.');
    }
  }

  /** prepare -> build -> start, then `done` puts the version on the address. */
  function runPublishing(id: string, done: () => void) {
    patchLive(id, { state: 'publishing', step: 'prepare' });
    const scope = `live:${id}`;
    later(scope, DELAY.publishStep, () => {
      patchLive(id, { step: 'build' });
      later(scope, DELAY.publishStep, () => {
        patchLive(id, { step: 'start' });
        later(scope, DELAY.publishStep, done);
      });
    });
  }

  /** The version becomes the newest one with a new time, whether it was built now or kept, and no failure is left. */
  function takeOver(id: string, { version, commit, subject }: { version: string; commit: string; subject: string }) {
    const publishedAt = new Date(now()).toISOString();
    patchProduct(id, (current) => {
      const versions = [
        ...current.live.versions.filter((item) => item.id !== version).map((item) => ({ ...item, published: false })),
        { id: version, commit, subject, publishedAt, published: true },
      ].slice(-KEPT_VERSIONS);
      return {
        failed: null,
        builds: Object.fromEntries(Object.entries(current.builds).filter(([build]) => versions.some((item) => item.id === build))),
        live: {
          ...current.live,
          state: 'running', step: null, running: true, keepsEnding: false,
          commit: { id: commit, subject, publishedAt },
          ahead: aheadOf(current, commit),
          versions,
        },
      };
    });
  }

  function publishCommit(id: string, commit: string, subject: string, done: () => void) {
    runPublishing(id, () => {
      const version = nextId(`${id}-v`);
      const build = {
        version, commit, ok: true, reason: '', at: new Date(now()).toISOString(), output: 'npm run build\nbuild finished',
      };
      patchProduct(id, ({ base, builds }) => ({ base: base ?? baseAddress(id), builds: { ...builds, [version]: build } }));
      patchLive(id, { valuesNewer: false });
      takeOver(id, { version, commit, subject });
      done();
    });
  }

  function refusePublishing(id: string): string | undefined {
    const { live } = product(id);
    if (!live.commands) return 'The build and the serve command are not kept yet.';
    if (live.state === 'publishing') return 'A publishing runs already.';
  }

  function publishLive(id: string): string | undefined {
    const refusal = refusePublishing(id);
    const tip = product(id).log.at(-1);
    if (refusal || !tip) return refusal ?? 'There is no commit to publish.';
    overtake(id);
    publishCommit(id, tip.id, tip.subject, () => {});
  }

  function returnLive(id: string, versionId: string): string | undefined {
    const version = product(id).live.versions.find((item) => item.id === versionId);
    const refusal = refusePublishing(id);
    if (refusal || !version) return refusal ?? 'That version is not kept.';
    if (version.published) return 'That version is the published one.';
    overtake(id);
    runPublishing(id, () => takeOver(id, { version: version.id, commit: version.commit, subject: version.subject }));
  }

  function toggleLive(id: string, running: boolean): string | undefined {
    const { live } = product(id);
    if (!live.commit || live.state === 'publishing') return 'There is no published version to stop or start.';
    patchLive(id, { running, state: running ? 'running' : 'stopped' });
  }

  function answerPublish(id: string, requestId: string, answer: PublishAnswer): string | undefined {
    const request = product(id).requests.find((item) => item.id === requestId);
    if (request?.state !== 'waiting') return 'This request does not wait for an answer.';
    if (answer === 'not-now') return void endRequest(id, request, 'not-now');
    const refusal = refusePublishing(id);
    if (refusal) return refusal;
    patchProduct(id, ({ requests }) => ({
      requests: requests.map((item) => (item.id === requestId ? { ...item, state: 'publishing' } : item)),
    }));
    publishCommit(id, request.commit, request.subject, () => endRequest(id, request, 'published'));
  }

  const setHosts = (id: string, change: (hosts: LiveHosts['names']) => LiveHosts['names']) =>
    patchProduct(id, ({ hosts }) => ({ hosts: change(hosts) }));

  function addHost(id: string, host: string): string | undefined {
    if (!host.endsWith(`.${hostZone}`)) return `The name must lie inside ${hostZone}.`;
    const held = Object.values(state.live).some((item) => item?.hosts.some((name) => name.host === host));
    if (held) return 'A project holds this name already.';
    setHosts(id, (hosts) => [...hosts, { host, state: 'connecting', reason: '' }]);
    later(`host:${id}:${host}`, DELAY.hostConnect, () =>
      setHosts(id, (hosts) => hosts.map((name) => (name.host === host ? { ...name, state: 'connected' } : name))));
  }

  function removeHost(id: string, host: string) {
    cancel(`host:${id}:${host}`);
    setHosts(id, (hosts) => hosts.filter((name) => name.host !== host));
  }

  function valueDetails(id: string, name: string) { return openValues.get(id)?.get(name); }
  /** Secret text is never retained by the mock. */
  function setValue(id: string, name: string, saved: boolean, value?: string, open?: boolean, undo?: string): string | undefined {
    if (!/^[A-Za-z_]\w*$/.test(name)) return 'A name has letters, digits and _ and does not start with a digit.';
    const items = openValues.get(id) ?? new Map();
    const current = items.get(name);
    if (undo !== undefined && (!current?.change || current.change.at !== undo)) return 'The value has changed since.';
    if (undo !== undefined && current?.change) {
      saved = current.change.previous !== null;
      items.set(name, { open: true, ...(saved && { value: current.change.previous! }) });
    } else if (open === false) {
      saved = state.live[id]?.values.includes(name) ?? false;
      items.set(name, { open: false });
    } else if (!saved) items.set(name, current?.open ? { open: true } : { open: false });
    else if (open === true || current?.open) items.set(name, { open: true, value });
    openValues.set(id, items);
    patchProduct(id, ({ values, live, requests }) => {
      const names = [...values.filter((item) => item !== name), ...(saved ? [name] : [])].sort();
      const empty = neededEmpty(id, names);
      return {
        values: names,
        live: { ...live, valuesNewer: live.commit !== null, neededEmpty: empty },
        // A request tells the count of when it is read.
        requests: requests.some((item) => item.neededEmpty !== empty) ? requests.map((item) => ({ ...item, neededEmpty: empty })) : requests,
      };
    });
  }

  if (mode === 'slow') {
    later('connection', DELAY.firstLoad, () => {
      set({ ...initialState('default'), connection: { state: 'online', since: now() } });
      for (const id of present.keys()) enter(id);
    });
  }

  function enter(id: string) {
    if (state.rooms[id]?.unread) patchRoom(id, () => ({ unread: 0 }));
    if (state.lobby.notices.some((item) => item.projectId === id && !item.read)) {
      const notices = state.lobby.notices.map((item) => (item.projectId === id ? { ...item, read: true } : item));
      set({ lobby: { ...state.lobby, notices } });
    }
    playFixture(id);
  }

  return {
    now,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Routes to a project, plays its turn and posts a lobby notice at the end. */
    sendLobby: (text: string) => send(null, text),
    /** Starts a turn. Queued while the room is busy; answers the question when one is open. */
    sendRoom: (projectId: string, text: string) => send(projectId, text),
    /** Resends a failed message, reconnecting first. `projectId` is null for the lobby. */
    retrySend(projectId: string | null, messageId: string) {
      const list =
        projectId === null
          ? state.lobby.messages
          : (state.rooms[projectId]?.timeline ?? []).flatMap((entry) => (entry.type === 'message' ? [entry.message] : []));
      const message = list.find((item) => item.id === messageId && item.state === 'failed');
      if (!message) return;
      patchMessage(projectId, messageId, { state: 'sending' });
      connect(() => later('send', DELAY.send, () => deliver(projectId, message)));
    },
    /** Returns false, changing nothing, when offline or when there is no such open option. */
    answer(projectId: string, optionId: string): boolean {
      const room = state.rooms[projectId];
      const question = room && openQuestion(room);
      const option = question?.options.find((item) => item.id === optionId);
      if (!question || !option || state.connection.state !== 'online') return false;
      resolveQuestion(projectId, question, { optionId, text: option.label });
      return true;
    },
    /** Returns false, changing nothing, when offline or when no run can be stopped. */
    stopRun(projectId: string): boolean {
      const run = state.rooms[projectId]?.run;
      if (!run || run.stopping || state.connection.state !== 'online') return false;
      cancel(`run:${projectId}`);
      patchRoom(projectId, () => ({ run: { ...run, stopping: true } }));
      later(`run:${projectId}`, DELAY.stop, () => endRun(projectId, 'stopped'));
      return true;
    },
    product,
    isOnline,
    publishLive,
    returnLive,
    toggleLive,
    answerPublish,
    addHost,
    removeHost,
    setValue, valueDetails,
    reconnect: () => connect(() => {}),
    markNoticeRead(noticeId: string) {
      const notices = state.lobby.notices.map((item) => (item.id === noticeId ? { ...item, read: true } : item));
      set({ lobby: { ...state.lobby, notices } });
    },
    /** Call while a room is on screen: clears its unread markers. Returns the matching leave function. */
    enterRoom(projectId: string) {
      present.set(projectId, (present.get(projectId) ?? 0) + 1);
      enter(projectId);
      return () => {
        const left = (present.get(projectId) ?? 1) - 1;
        if (left > 0) present.set(projectId, left);
        else present.delete(projectId);
      };
    },
  };
}
