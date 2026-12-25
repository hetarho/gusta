// A project's inbox (HYPER-45): it is read in pages, and one entry at a time is taken out of it.
import contract from '@contract';
import type { Answer } from './accounts';

export type InboxKind = 'waiting' | 'parked' | 'decided' | 'suggest';
/** The words of the contract's inboxKinds, in the order of the filter. */
export const INBOX_KINDS = contract.inboxKinds as InboxKind[];
export type InboxEntry = { id: string; kind: InboxKind; refs: string[]; date: string; text: string };
export type InboxCounts = Record<InboxKind, number>;
/** `counts` are of the whole inbox, whatever kind was asked. `next` is the `before` of the following page. */
export type InboxPage = { counts: InboxCounts; entries: InboxEntry[]; next: string | null };

/** By entry id, why its confirmation was not saved. '' when the server gave no reason. */
export type UnsavedEntries = Record<string, string>;

export type InboxActions = {
  load: (project: string, kind?: InboxKind, before?: string) => Promise<Answer<InboxPage>>;
  /** Sends the confirmations. A read asked for meanwhile waits for them. A refused one is told in the state until it is saved. */
  confirm: (project: string, entries: string[]) => void;
  /** The owner puts away what is told of a project's refused confirmations. */
  dismissFailures: (project: string) => void;
};

const roomPath = (path: string, project: string) => path.replace(':id', encodeURIComponent(project));

export function inboxPath(project: string, kind?: InboxKind, before?: string) {
  const query = new URLSearchParams({ ...(kind && { kind }), ...(before && { before }) }).toString();
  return roomPath(contract.routes.roomInbox.path, project) + (query && `?${query}`);
}

export const confirmPath = (project: string, entry: string) =>
  roomPath(contract.routes.confirmInboxEntry.path, project).replace(':entry', encodeURIComponent(entry));

const text = (value: unknown) => typeof value === 'string' ? value : '';

function readEntry(data: unknown): InboxEntry | undefined {
  const { id, kind, refs, date, text: words } = (data ?? {}) as Record<string, unknown>;
  const known = INBOX_KINDS.find((entry) => entry === kind);
  if (typeof id !== 'string' || !id || !known) return undefined;
  return {
    id, kind: known, date: text(date), text: text(words),
    refs: Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === 'string') : [],
  };
}

export function readInboxPage(data: unknown): InboxPage | undefined {
  const { counts, entries, next } = (data ?? {}) as Record<string, unknown>;
  if (!counts || typeof counts !== 'object' || !Array.isArray(entries)) return undefined;
  const count = (kind: InboxKind) => {
    const value = (counts as Record<string, unknown>)[kind];
    return typeof value === 'number' && value > 0 ? value : 0;
  };
  return {
    counts: Object.fromEntries(INBOX_KINDS.map((kind) => [kind, count(kind)])) as InboxCounts,
    entries: entries.flatMap((item) => readEntry(item) ?? []),
    next: text(next) || null,
  };
}
