// @vitest-environment node
import { expect, it } from 'vitest';
import type { ChatFrame } from '../chat/reduce';
import { reconcile, returnDraft, type Outgoing } from './outbox';

const first: Outgoing = { id: 1, state: 'posting', origin: 'draft', text: 'Hello', photos: [] };

it.each<ChatFrame>([
  { type: 'start', text: ' Hello ' },
  { type: 'waiting', id: 'w', text: ' Hello ' },
  { type: 'passed', id: 'p', text: ' Hello ' },
])('settles the first eligible matching entry for a $type frame', (frame) => {
  const queued = { ...first, id: 0, state: 'queued' as const };
  const taken = { ...first, id: 2, state: 'taken' as const };
  expect(reconcile([queued, first, taken], frame)).toBe(first);
  expect(reconcile([queued, taken], frame)).toBe(taken);
  expect(reconcile([queued], frame)).toBeUndefined();
});

it.each<ChatFrame>([
  { type: 'start', text: 'Hello', author: 'planner' },
  { type: 'waiting', id: 'w', text: 'Hello', author: 'planner' },
  { type: 'passed', id: 'p', text: 'Hello', author: 'planner' },
])('confirms no message of the owner by a $type frame of the planning agent (ARCH-51)', (frame) => {
  expect(reconcile([first, { ...first, id: 2, state: 'taken' }], frame)).toBeUndefined();
  expect(reconcile([first], { ...frame, author: 'owner' } as ChatFrame)).toBe(first);
});

it('matches the actual transcript text of photo messages, including photo-only messages', () => {
  const photos = [{ mediaType: 'image/jpeg', data: 'abcd' }];
  const attached = { ...first, photos };
  expect(reconcile([attached], { type: 'start', text: 'Hello\n[Image 1]' })).toBe(attached);
  const photoOnly = { ...attached, text: '' };
  expect(reconcile([photoOnly], { type: 'start', text: '[Image 1]' })).toBe(photoOnly);
});

it('does not settle an uncertain delivery with a control or lifecycle frame', () => {
  const unsure = { ...first, state: 'unsure' as const };
  const taken = { ...first, id: 2, state: 'taken' as const };
  expect(reconcile([unsure, taken], { type: 'waiting', id: 'w', delivered: true })).toBeUndefined();
  expect(reconcile([unsure, taken], { type: 'passed', id: 'p', read: true })).toBeUndefined();
  expect(reconcile([unsure, taken], { type: 'ready' })).toBe(taken);
  expect(reconcile([unsure], { type: 'notice', text: 'The engine is ready' })).toBeUndefined();
});

it('puts failed drafts and their photos ahead of newer edits without inserting an option', () => {
  const photos = ['first', 'second', 'latest'].map((data) => ({ mediaType: 'image/png', data }));
  const entries: Outgoing[] = [
    { ...first, draft: ' Hello ', photos: [photos[0]] },
    { ...first, text: 'One option', origin: 'option' },
    { ...first, text: 'Next', photos: [photos[1]] },
  ];
  expect(returnDraft(entries, 'Now typing', [photos[2]])).toEqual({ text: ' Hello \nNext\nNow typing', photos });
});
