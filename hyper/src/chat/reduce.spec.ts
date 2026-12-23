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

it('holds waiting messages until each is withdrawn or delivered', () => {
  const waiting: ChatFrame[] = [
    { type: 'ready', waiting: true },
    { type: 'start', text: 'First' },
    { type: 'waiting', id: 'a', text: 'Second' },
    { type: 'waiting', id: 'b', text: 'Third' },
  ];
  const during = waiting.reduce(reduceConversation, emptyConversation);
  expect(during.waiting).toEqual([{ id: 'a', text: 'Second' }, { id: 'b', text: 'Third' }]);
  expect(during.messages).toEqual([{ who: 'user', text: 'First' }]);
  expect(reduceConversation(during, { type: 'waiting', id: 'a', withdrawn: true }).waiting).toEqual([{ id: 'b', text: 'Third' }]);

  const frames: ChatFrame[] = [
    { type: 'waiting', id: 'a', withdrawn: true },
    { type: 'answer', text: 'Done' },
    { type: 'waiting', id: 'b', delivered: true },
    { type: 'start', text: 'Third' },
  ];
  const after = frames.reduce(reduceConversation, during);
  expect(after.waiting).toEqual([]);
  expect(after.messages.map(({ who, text }) => `${who}: ${text}`)).toEqual(['user: First', 'assistant: Done', 'user: Third']);
});

it('forgets the waiting messages with their engine and reads the capability from each', () => {
  const held = ([{ type: 'ready', waiting: true }, { type: 'waiting', id: 'a', text: 'Second' }] as ChatFrame[])
    .reduce(reduceConversation, emptyConversation);
  expect(reduceConversation(held, { type: 'fatal', text: 'Gone' }).waiting).toBeUndefined();
  expect(reduceConversation(held, { type: 'ready' })).toMatchObject({ canWait: false, waiting: undefined });
});

it('hides the run summary card with an empty history and keeps it over a reopened conversation', () => {
  const ended = reduceConversation(emptyConversation, { type: 'run', state: 'done', summary: { saved: [] } });
  const reopened = ([{ type: 'ready' }, { type: 'history', messages: [{ who: 'user', text: 'Earlier' }] }] as ChatFrame[])
    .reduce(reduceConversation, ended);
  expect(reopened.showRunSummary).toBe(true);
  expect(reduceConversation(reopened, { type: 'history', messages: [] }).showRunSummary).toBe(false);
});
