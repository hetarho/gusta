// What a project hosts (HYPER-48), as `GET /api/rooms/:id/live` answers it. A `live` event only says that there is
// something to read again.
import { routes } from './transport';

const states = ['running', 'publishing', 'failed', 'stopped', 'not set up'] as const;
const steps = ['prepare', 'build', 'start'] as const;
const toggles = ['stop', 'start'] as const;

// The release branch moves without an event, so an open view asks again. A count older than `staleMs` is not shown.
export const LIVE_VIEW = { refreshMs: 30_000, staleMs: 45_000 };

export type LiveStep = typeof steps[number];
export type LiveState = {
  /** false on a server that cannot host, with its `reason`. */
  hosting: boolean;
  reason: string;
  state: typeof states[number];
  /** Whether the published version is up, whatever `state` says. */
  running: boolean;
  /** The first one is the product's main address. */
  addresses: string[];
  /** Whether the build and the serve command are kept. */
  commands: boolean;
  commit: { id: string; subject: string; publishedAt: string } | null;
  /** Commits of the release branch that are not published. null: not known. */
  ahead: number | null;
  lastBuild: { ok: boolean; reason: string } | null;
  valuesNewer: boolean;
  keepsEnding: boolean;
  /** The step of the publishing that runs. */
  step: LiveStep | null;
  /** The stop or start that runs on the server, whoever pressed it. */
  changing: typeof toggles[number] | null;
};

export type LiveChange = 'publish' | 'stop' | 'start';
/** What this page knows of the product of one room. */
export type LiveRoom = {
  shown?: LiveState;
  /** The last read failed. */
  failed?: boolean;
  /** `shown` is too old to tell how far the release branch is ahead. */
  stale?: boolean;
  /** The press that waits for the server. */
  changing?: LiveChange;
  /** Why the last press was not taken. `true` when the server gave no reason. */
  refusal?: { change: LiveChange; reason: true | string };
};
/** The Live part of the store, for the view. */
export type LiveSource = {
  subscribe(listener: () => void): () => void;
  /** false in an external session, which has no Live view (HYPER-32). */
  offered(): boolean;
  room(id: string): LiveRoom | undefined;
  load(id: string): void;
  change(id: string, change: LiveChange): void;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null;
const text = (value: unknown) => typeof value === 'string' ? value : '';

/** undefined = not the server's answer. */
export function readLive(data: unknown): LiveState | undefined {
  const answer = fields(data);
  const state = states.find((known) => known === answer?.state);
  if (!answer || !state) return undefined;
  const { addresses, ahead } = answer;
  const commit = fields(answer.commit), lastBuild = fields(answer.lastBuild), publishing = fields(answer.publishing);
  return {
    state, hosting: answer.hosting === true, reason: text(answer.reason), running: answer.running === true,
    addresses: Array.isArray(addresses) ? addresses.filter((address) => typeof address === 'string') : [],
    commands: answer.commands === true,
    commit: commit && { id: text(commit.id), subject: text(commit.subject), publishedAt: text(commit.publishedAt) },
    ahead: Number.isInteger(ahead) ? ahead as number : null,
    lastBuild: lastBuild && { ok: lastBuild.ok === true, reason: text(lastBuild.reason) },
    valuesNewer: answer.valuesNewer === true, keepsEnding: answer.keepsEnding === true,
    step: steps.find((known) => known === publishing?.step) ?? null,
    changing: toggles.find((known) => known === answer.changing) ?? null,
  };
}

const roomPath = (path: string, id: string) => path.replace(':id', encodeURIComponent(id));
export const livePath = (id: string) => roomPath(routes.live.path, id);
export const liveChangePath = (id: string, change: LiveChange) =>
  roomPath(routes[({ publish: 'publishLive', stop: 'stopLive', start: 'startLive' } as const)[change]].path, id);
