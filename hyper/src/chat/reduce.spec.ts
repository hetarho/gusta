// @vitest-environment node
import { expect, it } from 'vitest';
import { emptyConversation, reduceConversation, type ChatFrame } from './reduce';

it('uses authoritative history when it arrives before the final answer', () => {
  const messages = [{ who: 'user', text: 'Request' }, { who: 'assistant', text: 'Result' }];
  const frames: ChatFrame[] = [
    { type: 'history', messages: [] },
    { type: 'start', text: 'Request' },
    { type: 'progress', text: 'Res' },
    { type: 'history', updated: true, messages },
    { type: 'answer', text: 'Result', approval: { id: 'sample' } },
  ];
  expect(frames.reduce(reduceConversation, emptyConversation)).toMatchObject({
    active: false, partial: '', messages, approval: { id: 'sample' },
  });
});
