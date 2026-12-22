// @vitest-environment node
import { expect, it } from 'vitest';
import { emptyConversation, reduceConversation, type ChatFrame } from './reduce';

it('preserves display-only messages when saved history arrives before the final answer', () => {
  const messages = [{ who: 'user', text: 'Request' }, { who: 'assistant', text: 'Result' }];
  const frames: ChatFrame[] = [
    { type: 'history', messages: [] },
    { type: 'notice', text: 'Display only' },
    { type: 'start', text: 'Request' },
    { type: 'progress', text: 'Res' },
    { type: 'history', updated: true, messages },
    { type: 'answer', text: 'Result', approval: { id: 'sample' } },
  ];
  expect(frames.reduce(reduceConversation, emptyConversation)).toMatchObject({
    active: false, partial: '', messages: [{ who: 'assistant', text: 'Display only' }, ...messages], approval: { id: 'sample' },
  });
});

it('clears turn and decision state on engine restart', () => {
  const frames: ChatFrame[] = [
    { type: 'start', text: 'Request' },
    { type: 'progress', text: 'Partial' },
    { type: 'plan', snapshot: { plan: { steps: ['Work'], completed: 0 } } },
    { type: 'ready' },
    { type: 'history', messages: [] },
  ];
  expect(frames.reduce(reduceConversation, emptyConversation)).toMatchObject({
    active: false, partial: '', plan: undefined, approval: null, messages: [],
  });
  const preview = reduceConversation(emptyConversation, { type: 'answer', text: '', approval: { id: 'old' } });
  expect(preview.messages).toEqual([]);
  expect(reduceConversation(preview, { type: 'ready' }).approval).toBeNull();
});
