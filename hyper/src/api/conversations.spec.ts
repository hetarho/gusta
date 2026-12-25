// @vitest-environment node
import { expect, it } from 'vitest';
import { conversationOfPage, readConversationPage, turnMessages } from './conversations';
import { emptyConversation, reduceConversation } from '../chat/reduce';

const id = '00000000-0000-4000-8000-000000000001';
const read = (turns: unknown[], standing: unknown[] = []) => {
  const page = readConversationPage({ conversation: { id }, turns, next: null, at: 9, standing, frames: [] })!;
  return conversationOfPage(page.turns, page).messages;
};

it('shows a conversation read again with the kept text and how each turn ended, drawn once', () => {
  const turns = [
    { id: 'a', request: 'First', ended: 'failed', written: 'Partly' },
    { id: 'b', request: 'Second', ended: 'stopped', written: 'Half an answer' },
  ];
  // The page tells the end of its last turn once more.
  const end = { id: 8, data: { type: 'answer', error: true, text: 'Request stopped.', stopped: true, written: 'Half an answer' } };
  expect(read(turns, [end])).toEqual([
    { who: 'user', text: 'First' },
    { who: 'assistant', text: 'Partly', ended: 'failed' },
    { who: 'user', text: 'Second' },
    { who: 'assistant', text: 'Half an answer', ended: 'stopped' },
  ]);
});

it('shows an ended turn without kept text as the message and how it ended', () => {
  const end = { id: 8, data: { type: 'answer', error: true, text: 'Request stopped.', stopped: true } };
  expect(read([{ id: 'a', request: 'First', ended: 'stopped' }], [end]))
    .toEqual([{ who: 'user', text: 'First', ended: 'stopped' }]);
});

it('reads the history an engine tells as the pages are read', () => {
  const history = reduceConversation(emptyConversation, { type: 'history', messages: [
    { who: 'user', text: 'First', ended: 'cut', written: 'Partly' },
    { who: 'user', text: 'Second', ended: 'failed' },
  ] });
  expect(history.messages).toEqual(turnMessages([
    { id: 'a', request: 'First', ended: 'cut', written: 'Partly' }, { id: 'b', request: 'Second', ended: 'failed' },
  ]));
  expect(history.messages).toEqual([
    { who: 'user', text: 'First' }, { who: 'assistant', text: 'Partly', ended: 'cut' },
    { who: 'user', text: 'Second', ended: 'failed' },
  ]);
});
