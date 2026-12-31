import { authorOf, type ChatFrame } from '../chat/reduce';
import { isUploaded, type Attachment, type ReadyAttachment } from '../features/attach/file';
import type { Attachment as Photo } from '../features/attach/image';

export const OUTBOX = { settleMs: 10_000 };

export type Outgoing = {
  id: number;
  text: string;
  photos: Photo[];
  attachments?: ReadyAttachment[];
  origin: 'draft' | 'option' | 'screen';
  state: 'queued' | 'posting' | 'taken' | 'unsure';
  draft?: string;
};

/** Text of an accepted message. Only the owner's text can confirm a local send (ARCH-51). */
export function frameText(frame: ChatFrame, includeOtherAuthors = false) {
  if (!includeOtherAuthors && 'author' in frame && authorOf(frame.author).author) return undefined;
  if (frame.type === 'start') return frame.text.trim();
  if (frame.type === 'waiting' && !frame.withdrawn && !frame.delivered && !frame.refused) return frame.text?.trim();
  if (frame.type === 'passed' && !frame.returned && !frame.read) return frame.text?.trim();
}

export function withFileLabels(text: string, attachments: ReadyAttachment[]) {
  return [text, ...attachments.filter(isUploaded).map(({ label }) => label)].filter(Boolean).join('\n');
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
    photos: [...drafts.flatMap((entry) => entry.attachments ?? entry.photos), ...photos],
  };
}
