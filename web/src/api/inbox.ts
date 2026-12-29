// A project's inbox (WEB-45): it is read by level in pages, and the owner's answers are sent. What an answer does is the
// server's to say (ARCH-49).
import contract from '@contract';
import type { Answer } from './accounts';

export type InboxKind = 'waiting' | 'parked' | 'decided' | 'suggest';
const KINDS = contract.inboxKinds as InboxKind[];
/** `none`: the entries saved without a level. The order is the one of the tabs. */
export const INBOX_LEVELS = ['1', '2', '3', '4', 'none'] as const;
export type InboxLevel = typeof INBOX_LEVELS[number];
export const INBOX_PAGE: number = contract.inboxView.pageSize;

export type InboxAnswer = 'approve' | 'reject';
export type InboxOutcome = { outcome: 'leave' | 'request' | 'refused'; reason?: string; built?: string };
/** An entry without a level has its whole `text` alone: the three parts are ''. */
export type InboxEntry = {
  id: string; level: InboxLevel; why: string; result: string; detail: string; kind: InboxKind; refs: string[]; date: string; text: string;
  answers: Record<InboxAnswer, InboxOutcome>;
};
/** Of the whole inbox. `requests`: the answers that wait for a planning. `waiting`: the entries of that kind. */
export type InboxCounts = Record<InboxLevel | 'requests' | 'waiting', number>;
/** `next` is the `before` of the following page. */
export type InboxPage = { counts: InboxCounts; entries: InboxEntry[]; next: string | null };
/** `ids`: what a dry run counted. `skipped`: settled or changed since. A null `answerId`: nothing changed. */
export type InboxLevelAnswer = { stay: number; leave: number; requests: number; skipped: number; answerId: string | null; ids: string[] };
/** `final`: a refused undo that is refused again however often it is asked. */
export type InboxUndo = Answer | { ok: false; refusal: string; status: number; final: boolean };

export type InboxActions = {
  /** Waits for the answers that are on their way, so that it never shows an entry they settle. */
  load: (project: string, level: InboxLevel, before?: string) => Promise<Answer<InboxPage>>;
  /** `already`: the entry was settled or changed since it was read, and nothing was done. */
  answer: (project: string, entry: string, answer: InboxAnswer) => Promise<Answer<{ answerId: string | null; already: boolean }>>;
  /** Approves the entries of a level that `ids` names. Without it nothing changes and the counts come back. */
  approveLevel: (project: string, level: InboxLevel, ids?: string[]) => Promise<Answer<InboxLevelAnswer>>;
  undo: (project: string, answerId: string) => Promise<InboxUndo>;
};

const roomPath = (path: string, project: string) => path.replace(':id', encodeURIComponent(project));

export function inboxPath(project: string, level: InboxLevel, before?: string) {
  return `${roomPath(contract.routes.roomInbox.path, project)}?${new URLSearchParams({ level, ...(before && { before }) })}`;
}
export const inboxAnswerPath = (project: string, entry: string) =>
  roomPath(contract.routes.confirmInboxEntry.path, project).replace(':entry', encodeURIComponent(entry));
export const inboxLevelPath = (project: string, level: InboxLevel) =>
  roomPath(contract.routes.approveInboxLevel.path, project).replace(':level', level);
export const inboxUndoPath = (project: string) => roomPath(contract.routes.undoInboxAnswer.path, project);
/** The reasons of an undo that no later press changes. */
export const UNDO_ENDED = ['gone', 'taken', 'undone'];

type Fields = Record<string, unknown>;
const fields = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Fields;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const count = (value: unknown) => typeof value === 'number' && value > 0 ? value : 0;
const texts = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** What the server does not say takes no answer. */
function readOutcome(data: unknown): InboxOutcome {
  const { outcome, reason, built } = fields(data);
  return {
    outcome: outcome === 'leave' || outcome === 'request' ? outcome : 'refused',
    ...(text(reason) && { reason: text(reason) }), ...(text(built) && { built: text(built) }),
  };
}

function readEntry(data: unknown): InboxEntry | undefined {
  const { id, level, why, result, detail, kind, refs, date, text: words, answers } = fields(data);
  const known = KINDS.find((entry) => entry === kind);
  if (!text(id) || !known) return undefined;
  const { approve, reject } = fields(answers);
  return {
    id: text(id), level: INBOX_LEVELS.find((name) => name === String(level)) ?? 'none', why: text(why), result: text(result), detail: text(detail),
    kind: known, refs: texts(refs), date: text(date), text: text(words),
    answers: { approve: readOutcome(approve), reject: readOutcome(reject) },
  };
}

export function readInboxPage(data: unknown): InboxPage | undefined {
  const { counts, entries, next } = fields(data);
  if (!counts || typeof counts !== 'object' || !Array.isArray(entries)) return undefined;
  return {
    counts: Object.fromEntries([...INBOX_LEVELS, 'requests', 'waiting'].map((name) => [name, count(fields(counts)[name])])) as InboxCounts,
    entries: entries.flatMap((item) => readEntry(item) ?? []),
    next: text(next) || null,
  };
}

export function readInboxAnswer(data: unknown) {
  const { answerId, already } = fields(data);
  return text(answerId) || already === true ? { answerId: text(answerId) || null, already: already === true } : undefined;
}

export function readLevelAnswer(data: unknown): InboxLevelAnswer | undefined {
  const { stay, leave, requests, skipped, answerId, ids } = fields(data);
  if (typeof requests !== 'number') return undefined;
  return { stay: count(stay), leave: count(leave), requests: count(requests), skipped: count(skipped), answerId: text(answerId) || null, ids: texts(ids) };
}
