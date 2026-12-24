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

const shown = (frames: ChatFrame[], from = emptyConversation) => frames.reduce(reduceConversation, from);
const lines = ({ messages }: typeof emptyConversation) =>
  messages.map(({ who, text, passed }) => `${who}: ${text}${passed ? passed.read ? ' (read)' : ' (passed)' : ''}`);
const passing = shown([
  { type: 'ready', waiting: true },
  { type: 'start', text: 'First' },
  { type: 'passed', id: 'a', text: 'Second' },
  { type: 'passed', id: 'b', text: 'Third' },
]);

it('shows passed messages at once, then as read, and keeps the read ones before the answer', () => {
  expect(lines(passing)).toEqual(['user: First', 'user: Second (passed)', 'user: Third (passed)']);
  expect(passing.waiting).toBeUndefined();
  const read = shown([{ type: 'passed', id: 'a', read: true }], passing);
  expect(lines(read)).toEqual(['user: First', 'user: Second (read)', 'user: Third (passed)']);
  const ended = shown([{ type: 'passed', id: 'b', read: true }, { type: 'answer', text: 'Done' }], read);
  expect(lines(ended)).toEqual(['user: First', 'user: Second', 'user: Third', 'assistant: Done']);
});

it('lets returned messages wait in the order sent, ahead of the ones that already wait', () => {
  const ended = shown([
    { type: 'waiting', id: 'w', text: 'Fourth' },
    { type: 'passed', id: 'a', returned: true },
    { type: 'waiting', id: 'a', text: 'Second' },
    { type: 'passed', id: 'b', returned: true },
    { type: 'waiting', id: 'b', text: 'Third' },
    { type: 'answer', text: 'Request stopped.', error: true },
  ], passing);
  expect(lines(ended)).toEqual(['user: First']);
  expect(ended.waiting?.map(({ id }) => id)).toEqual(['a', 'b', 'w']);
  expect(shown([{ type: 'waiting', id: 'c', text: 'Fifth' }], ended).waiting?.at(-1)?.id).toBe('c');
});

it('clears the passed messages that were not read with their engine', () => {
  const read = shown([{ type: 'passed', id: 'a', read: true }], passing);
  for (const frame of [{ type: 'ready' }, { type: 'fatal', text: 'Gone' }] as ChatFrame[]) {
    expect(lines(shown([frame], read))).toEqual(['user: First', 'user: Second']);
  }
});

it('hides the run summary card with an empty history and keeps it over a reopened conversation', () => {
  const ended = reduceConversation(emptyConversation, { type: 'run', state: 'done', summary: { saved: [] } });
  const reopened = ([{ type: 'ready' }, { type: 'history', messages: [{ who: 'user', text: 'Earlier' }] }] as ChatFrame[])
    .reduce(reduceConversation, ended);
  expect(reopened.showRunSummary).toBe(true);
  expect(reduceConversation(reopened, { type: 'history', messages: [] }).showRunSummary).toBe(false);
});
