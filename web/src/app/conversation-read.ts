// Which results of conversations were read on this device (HYPER-39). Results are named by their event ids.
import type { ConversationRecord } from '../api/conversations';

/** Every result up to `before` is read, and of one conversation those up to `seen`. */
export type ConversationMarks = { before: number; seen: Record<string, number> };
export const CONVERSATION_READ_KEY = 'hyper:conversations-read';
export const MARK_LIMIT = 300;

export function parseConversationMarks(value: string | null | undefined): ConversationMarks | null {
  try {
    const { before, seen } = JSON.parse(value ?? 'null') ?? {};
    if (!Number.isSafeInteger(before) || before < 0 || !seen || typeof seen !== 'object' || Array.isArray(seen)) return null;
    return { before, seen: Object.fromEntries(Object.entries(seen as Record<string, unknown>)
      .filter((entry): entry is [string, number] => Number.isSafeInteger(entry[1]) && (entry[1] as number) > before)) };
  } catch { return null; }
}

/** Without marks nothing is unread: the first page this device reads sets them. */
export const isUnread = (marks: ConversationMarks | null, { id, result }: ConversationRecord) =>
  Boolean(marks) && result !== null && result > Math.max(marks!.before, marks!.seen[id] ?? 0);

export function markConversationRead(marks: ConversationMarks, record: ConversationRecord): ConversationMarks {
  if (record.result === null || !isUnread(marks, record)) return marks;
  const seen = Object.entries({ ...marks.seen, [record.id]: record.result }).sort(([, a], [, b]) => b - a);
  // The oldest marks go. What ended before them counts as read.
  const [dropped] = seen.splice(MARK_LIMIT);
  return { before: Math.max(marks.before, dropped?.[1] ?? 0), seen: Object.fromEntries(seen) };
}
