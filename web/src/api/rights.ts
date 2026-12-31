// A project's requests for administrator rights, as the server keeps them (WEB-18).
const states = ['waiting', 'allowed', 'refused', 'done', 'failed', 'interrupted'] as const;
export type RightsState = typeof states[number];
export type RightsAnswer = 'once' | 'always' | 'refuse';
export type RightsRequest = {
  id: string;
  project: string;
  /** Where its card stands (WEB-18). null of a server that names none. */
  conversation: string | null;
  kind: string;
  /** Written by the project: shown as text and never read as anything else. */
  reason: string;
  at: string;
  state: RightsState;
  /** What the owner answered: null while the request waits and on an automatic approval. */
  answer: RightsAnswer | null;
  /** What the owner said with a refusal. */
  words: string;
  /** What the administrator reported, or what the server knows of an interrupted request. */
  result: string;
};
/** `external`: an external session commanded the room, so nothing is always allowed there (WEB-33). */
export type RoomRights = {
  requests: RightsRequest[]; always: string[]; external: boolean;
  /** The conversations an external session commanded. */
  commanded: string[];
  /** Who keeps the mark from ending now, in the order they were commanded. Undefined of a server that does not tell (WEB-33). */
  holding?: MarkHolder[];
};
export type MarkHolder = { id: string; title: string; state: string };

/** Whether the room shows its external mark: something is always allowed that the mark pauses (WEB-33). */
export const marksRoom = (rights: Pick<RoomRights, 'external' | 'always'> | undefined) => Boolean(rights?.external && rights.always.length);

/** The longest refusal message the server keeps. */
export const WORDS_LENGTH = 500;

const text = (value: unknown) => typeof value === 'string' ? value : '';
const readAnswer = (value: unknown) => (['once', 'always', 'refuse'] as const).find((answer) => answer === value) ?? null;

export function readRightsRequest(data: unknown): RightsRequest | undefined {
  const { id, project, conversation, kind, reason, at, state, answer, words, result } = (data ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !id || typeof project !== 'string' || typeof kind !== 'string' || typeof reason !== 'string'
    || !states.includes(state as RightsState)) return undefined;
  return { id, project, conversation: text(conversation) || null, kind, reason, at: text(at), state: state as RightsState, answer: readAnswer(answer), words: text(words), result: text(result) };
}

const oldestFirst = (requests: RightsRequest[]) => requests.sort((a, b) => a.at.localeCompare(b.at));

export function readRights(data: unknown): RoomRights | undefined {
  const { requests, always, external, commanded, holding } = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(requests) || !Array.isArray(always)) return undefined;
  return {
    requests: oldestFirst(requests.flatMap((item) => readRightsRequest(item) ?? [])),
    always: always.filter((kind) => typeof kind === 'string'),
    external: external === true,
    commanded: Array.isArray(commanded) ? commanded.filter((id) => typeof id === 'string') : [],
    ...(Array.isArray(holding) && { holding: holding.flatMap((entry) => {
      const { id, title, state } = (entry ?? {}) as Record<string, unknown>;
      return typeof id === 'string' && id ? [{ id, title: text(title), state: text(state) }] : [];
    }) }),
  };
}

/** The room of an event that only says its external mark changed. */
export function readRightsMark(data: unknown): string | undefined {
  const { project, external } = (data ?? {}) as Record<string, unknown>;
  return typeof project === 'string' && typeof external === 'boolean' ? project : undefined;
}

const progress: Record<RightsState, number> = { waiting: 0, allowed: 1, refused: 2, done: 2, failed: 2, interrupted: 2 };

/** Applies one event. A replayed older state of a request never replaces a later one. */
export function applyRightsChange(requests: RightsRequest[], change: RightsRequest): RightsRequest[] {
  const known = requests.find(({ id }) => id === change.id);
  if (known && progress[change.state] < progress[known.state]) return requests;
  return oldestFirst([...requests.filter(({ id }) => id !== change.id), change]);
}

/** A request the server allowed by itself, which gets no card (WEB-18): it never had an answer of the owner. */
export const automatic = ({ state, answer }: RightsRequest) => state !== 'waiting' && answer === null;

export const rightsPath = (template: string, values: Record<string, string>) =>
  template.replace(/:(\w+)/g, (match, name) => name in values ? encodeURIComponent(values[name]) : match);
