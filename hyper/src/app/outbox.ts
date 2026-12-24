import type { ChatFrame } from '../chat/reduce';
import type { Attachment } from '../features/attach/image';

export const OUTBOX = { settleMs: 10_000 };

export type Outgoing = {
  id: number;
  text: string;
  photos: Attachment[];
  /** 'conversation' is no message: the request of a new conversation, in the queue for its order. */
  origin: 'draft' | 'option' | 'screen' | 'yammy' | 'conversation';
  state: 'queued' | 'posting' | 'taken' | 'unsure';
  draft?: string;
};

export function frameText(frame: ChatFrame) {
  if (frame.type === 'start') return frame.text.trim();
  if (frame.type === 'waiting' && !frame.withdrawn && !frame.delivered) return frame.text?.trim();
  if (frame.type === 'passed' && !frame.returned && !frame.read) return frame.text?.trim();
}

export function transcriptText(entry: Outgoing) {
  // The engine appends these placeholders to the transcript, even when there is no typed text.
  const photos = entry.photos.map((_, index) => `[Image ${index + 1}]`).join(' ');
  return [entry.text.trim(), photos].filter(Boolean).join('\n');
}

export function matches(entry: Outgoing, text: string | undefined) {
  return entry.text.trim() === text || transcriptText(entry) === text;
}

export function reconcile(entries: Outgoing[], frame: ChatFrame) {
  const text = frameText(frame);
  const matched = entries.find((entry) => entry.state !== 'queued' && matches(entry, text));
  const fallback = ['notice', 'answer', 'history', 'ready', 'fatal'].includes(frame.type);
  const settled = matched ?? (fallback ? entries.find(({ state }) => state === 'taken') : undefined);
  return settled;
}

export function returnDraft(entries: Outgoing[], text: string, photos: Attachment[]) {
  const drafts = entries.filter(({ origin }) => origin === 'draft' || origin === 'screen');
  return {
    text: [...drafts.map((entry) => entry.draft ?? entry.text), text].filter(Boolean).join('\n'),
    photos: [...drafts.flatMap((entry) => entry.photos), ...photos],
  };
}
