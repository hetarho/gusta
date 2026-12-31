// What a project hosts (WEB-48), as `GET /api/rooms/:id/live` answers it. A `live` event only says that there is
// something to read again.
import type { Key } from '../i18n/strings';
import type { Answer } from './accounts';
import { routes } from './transport';

const states = ['running', 'publishing', 'failed', 'stopped', 'not set up'] as const;
const steps = ['prepare', 'build', 'start'] as const;
const toggles = ['stop', 'start'] as const;
const hostStates = ['connected', 'connecting', 'removing', 'unconnected'] as const;

// The release branch moves without an event, so an open view asks again. A count older than `staleMs` is not shown.
export const LIVE_VIEW = { refreshMs: 30_000, staleMs: 45_000 };

export type LiveStep = typeof steps[number];
export const stepNames = { prepare: 'liveStepPrepare', build: 'liveStepBuild', start: 'liveStepStart' } as const satisfies Record<LiveStep, Key>;
export type LiveVersion = { id: string; commit: string; subject: string; publishedAt: string; published: boolean };
/** How the build of one version ended. */
export type LiveResult = { version: string; commit: string; ok: boolean; reason: string; at: string };
export type LiveBuild = LiveResult & { output: string };
/** One environment value: named by the project (`asked`), saved by the owner, or both. The texts are the project's. */
export type LiveValue = {
  name: string; saved: boolean; asked: boolean;
  /** false: the product runs without it. Only of an asked one. */
  needed?: boolean;
  about?: string; form?: string; without?: string;
  open?: boolean; value?: string; change?: { at: string; previous: string | null };
};
/** The owner's host names of the product. */
export type LiveHosts = {
  /** null: no preview domain is connected, so no name can be added. */
  zone: string | null;
  names: { host: string; state: typeof hostStates[number]; reason: string }[];
  /** The last change of a name that did not end well. */
  failed: { host: string; reason: string } | null;
};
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
  /** The kept versions, oldest first. */
  versions: LiveVersion[];
  /** Of the last publishing. */
  lastBuild: LiveResult | null;
  valuesNewer: boolean;
  /** The values the project names as needed that are empty. It refuses no publishing. */
  neededEmpty: number;
  keepsEnding: boolean;
  /** The step of the publishing that runs. */
  step: LiveStep | null;
  /** The stop or start that runs on the server, whoever pressed it. */
  changing: typeof toggles[number] | null;
};

/** `return:<version>` puts a kept version on the address again. */
export type LiveChange = 'publish' | 'stop' | 'start' | `return:${string}`;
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
  /** false in an external session, which reads nothing of the hosted product (WEB-32). */
  offered(): boolean;
  room(id: string): LiveRoom | undefined;
  load(id: string): void;
  change(id: string, change: LiveChange): void;
  // What the sheets ask. Each answer goes to the sheet that asked and is not kept, so no saved value stays here.
  readHosts(id: string): Promise<Answer<LiveHosts>>;
  /** Answers once the connection begins. Its end comes as an event. */
  addHost(id: string, host: string): Promise<Answer<LiveHosts>>;
  removeHost(id: string, host: string): Promise<Answer<LiveHosts>>;
  /** The environment values, with values only for open entries. */
  readValues(id: string): Promise<Answer<LiveValue[]>>;
  setValue(id: string, name: string, value: string, open?: true): Promise<Answer<string[]>>;
  secretValue(id: string, name: string): Promise<Answer<string[]>>;
  undoValue(id: string, name: string, at: string): Promise<Answer<string[]>>;
  removeValue(id: string, name: string): Promise<Answer<string[]>>;
  readBuild(id: string, version: string): Promise<Answer<LiveBuild>>;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null;
const text = (value: unknown) => typeof value === 'string' ? value : '';
/** 0 for an answer that lacks the count. */
export const count = (value: unknown) => Number.isInteger(value) && (value as number) > 0 ? value as number : 0;
const rows = (value: unknown) => Array.isArray(value) ? value.map(fields).filter((row) => row !== null) : [];
const readResult = (result: Fields): LiveResult => ({
  version: text(result.version), commit: text(result.commit), ok: result.ok === true,
  reason: text(result.reason), at: text(result.at),
});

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
    versions: rows(answer.versions).map((version) => ({
      id: text(version.id), commit: text(version.commit), subject: text(version.subject),
      publishedAt: text(version.publishedAt), published: version.published === true,
    })),
    lastBuild: lastBuild && readResult(lastBuild),
    valuesNewer: answer.valuesNewer === true, neededEmpty: count(answer.neededEmpty), keepsEnding: answer.keepsEnding === true,
    step: steps.find((known) => known === publishing?.step) ?? null,
    changing: toggles.find((known) => known === answer.changing) ?? null,
  };
}

/** undefined = not the server's answer. */
export function readHosts(data: unknown): LiveHosts | undefined {
  const answer = fields(data);
  if (!answer || !Array.isArray(answer.names)) return undefined;
  const failed = fields(answer.failed);
  return {
    zone: text(answer.zone) || null,
    names: rows(answer.names).map((name) => ({
      host: text(name.host), state: hostStates.find((known) => known === name.state) ?? 'unconnected', reason: text(name.reason),
    })),
    failed: failed && { host: text(failed.host), reason: text(failed.reason) },
  };
}

export function readValueNames(data: unknown): string[] | undefined {
  const names = fields(data)?.names;
  return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : undefined;
}

/** `values` of the server, or the saved `names` alone of a server that names no value. */
export function readValues(data: unknown): LiveValue[] | undefined {
  const answer = fields(data);
  if (!Array.isArray(answer?.values)) return readValueNames(data)?.map((name) => ({ name, saved: true, asked: false }));
  return rows(answer.values).filter(({ name }) => typeof name === 'string' && name).map((value) => {
    const asked = value.asked === true;
    return {
      name: text(value.name), saved: value.saved === true, asked,
      ...(asked && { needed: value.needed !== false, about: text(value.about), form: text(value.form), without: text(value.without) }),
      ...(value.open === true && { open: true, ...(typeof value.value === 'string' && { value: value.value }),
        ...(fields(value.change) && typeof fields(value.change)?.at === 'string' &&
          (typeof fields(value.change)?.previous === 'string' || fields(value.change)?.previous === null) &&
          { change: { at: text(fields(value.change)?.at), previous: fields(value.change)?.previous as string | null } }) }),
    };
  });
}

export function readBuild(data: unknown): LiveBuild | undefined {
  const answer = fields(data);
  return answer && typeof answer.output === 'string' ? { ...readResult(answer), output: answer.output } : undefined;
}

const roomPath = (path: string, id: string) => path.replace(':id', encodeURIComponent(id));
const namedPath = (path: string, id: string, key: string, name: string) =>
  roomPath(path, id).replace(`:${key}`, encodeURIComponent(name));
export const livePath = (id: string) => roomPath(routes.live.path, id);
export const liveHostsPath = (id: string) => roomPath(routes.liveHosts.path, id);
export const liveHostPath = (id: string, host: string) => namedPath(routes.removeLiveHost.path, id, 'host', host);
export const liveValuesPath = (id: string) => roomPath(routes.liveValues.path, id);
export const liveValuePath = (id: string, name: string) => namedPath(routes.removeLiveValue.path, id, 'name', name);
export const liveBuildPath = (id: string, version: string) => namedPath(routes.liveBuild.path, id, 'version', version);
export const liveChangePath = (id: string, change: LiveChange) => change === 'publish' || change === 'stop' || change === 'start'
  ? roomPath(routes[({ publish: 'publishLive', stop: 'stopLive', start: 'startLive' } as const)[change]].path, id)
  : namedPath(routes.returnLive.path, id, 'version', change.slice('return:'.length));
