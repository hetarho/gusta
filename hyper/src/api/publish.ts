// What a project session asked to publish (HYPER-48), as `GET /api/rooms/:id/live/requests` answers it. A `publish` event
// only says that there is something to read again.
import { routes } from './transport';

const states = ['waiting', 'publishing', 'published', 'failed', 'not-now', 'overtaken', 'interrupted'] as const;

export type PublishState = typeof states[number];
export type PublishAnswer = 'publish' | 'not-now';
export type PublishRequest = {
  id: string;
  /** Where its card stands and its end is told. */
  conversation: string | null;
  commit: string;
  subject: string;
  /** Commits that the published one lacks. null: nothing is published yet, or the server could not tell. */
  ahead: number | null;
  /** Written by the project: shown as text only. null when the request changes none, and in an external session. */
  commands: { build: string; serve: string } | null;
  state: PublishState;
  /** Why it failed or was overtaken. */
  reason: string;
};
/** A press on a card. `taken`: the server took it. `unsure`: no answer came, so only a read of the requests tells what became
 * of it. `refused`: nothing was done, with the server's reason or ''. */
export type PublishPress = { key: symbol; answer: PublishAnswer } & ({ state: 'sent' | 'taken' | 'unsure' } | { state: 'refused'; reason: string });
/** By request id. */
export type PublishPresses = Record<string, PublishPress>;
/** What this page knows of the requests of one room, oldest first. `failed`: the last read. */
export type RoomPublishes = { requests: PublishRequest[]; failed: boolean; presses: PublishPresses };

type Fields = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value : '';

function readRequest(data: unknown): PublishRequest | undefined {
  const { id, conversation, commit, subject, ahead, commands, state, reason } = (data ?? {}) as Fields;
  const known = states.find((name) => name === state);
  if (!text(id) || !text(commit) || !known) return undefined;
  const { build, serve } = (commands ?? {}) as Fields;
  return {
    id: text(id), conversation: text(conversation) || null, commit: text(commit), subject: text(subject),
    ahead: Number.isInteger(ahead) ? ahead as number : null,
    commands: commands ? { build: text(build), serve: text(serve) } : null, state: known, reason: text(reason),
  };
}

/** undefined = not the server's answer. */
export function readPublishes(data: unknown): PublishRequest[] | undefined {
  const { requests } = (data ?? {}) as Fields;
  return Array.isArray(requests) ? requests.flatMap((item) => readRequest(item) ?? []) : undefined;
}

/** The presses that `requests` leaves open. Only a press that was `taken` or `unsure` when the read began (`before`) is settled
 * by a request that still waits: the server can get a sent one after it told that. */
export function settlePresses(presses: PublishPresses, before: PublishPresses, requests: PublishRequest[]): PublishPresses {
  const waiting = new Set(requests.filter(({ state }) => state === 'waiting').map(({ id }) => id));
  return Object.fromEntries(Object.entries(presses).flatMap(([id, press]) => {
    if (!waiting.has(id)) return [];
    if (press !== before[id]) return [[id, press]];
    if (press.state === 'taken') return [];
    return [[id, press.state === 'unsure' ? { ...press, state: 'refused', reason: '' } : press]];
  }));
}

export const publishesPath = (project: string) => routes.liveRequests.path.replace(':id', encodeURIComponent(project));
export const answerPublishPath = (project: string, request: string) =>
  routes.answerLiveRequest.path.replace(':id', encodeURIComponent(project)).replace(':request', encodeURIComponent(request));
