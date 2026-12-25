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

const parts = [{ messages: ['First', 'Second'], text: 'To both.' }, { messages: ['Third'], text: 'Which one?' }];
const asked = [
  { who: 'user', text: 'First' }, { who: 'user', text: 'Second' }, { who: 'assistant', text: 'To both.' }, { who: 'user', text: 'Third' },
];

it('shows a turn read again in the order of its saved parts', () => {
  const answered = { id: 'a', request: 'First\n\nSecond\n\nThird', provider: 'claude', answer: 'To both.\n\nWhich one?', parts };
  expect(turnMessages([answered])).toEqual([...asked, { who: 'claude', text: 'Which one?' }]
    .map((message) => message.who === 'assistant' ? { ...message, who: 'claude' } : message));
  const { answer: _answer, provider: _provider, ...ended } = answered;
  expect(read([{ ...ended, ended: 'stopped', written: answered.answer }],
    [{ id: 8, data: { type: 'answer', error: true, text: 'Request stopped.', stopped: true, written: answered.answer, parts } }]))
    .toEqual([...asked, { who: 'assistant', text: 'Which one?', ended: 'stopped' }]);
  expect(read([{ ...ended, ended: 'cut', parts: [parts[0], { messages: ['Third'] }] }]))
    .toEqual([...asked.slice(0, -1), { who: 'user', text: 'Third', ended: 'cut' }]);
});

it('puts the buttons of the last answer under its last part and adds no second copy', () => {
  const block = '\n\n```choices\nYes\nNo\n```';
  const saved = { id: 'a', request: 'First\n\nSecond\n\nThird', answer: `To both.\n\nWhich one?${block}`,
    parts: [parts[0], { messages: ['Third'], text: `Which one?${block}` }] };
  const end = { id: 8, data: { type: 'answer', text: 'To both.\n\nWhich one?', choices: ['Yes', 'No'], parts } };
  const earlier = { id: 'z', request: 'Before', answer: 'Done' };
  expect(read([earlier, saved], [end])).toEqual([
    { who: 'user', text: 'Before' }, { who: 'assistant', text: 'Done' },
    ...asked, { who: 'assistant', text: 'Which one?', choices: ['Yes', 'No'] },
  ]);
});

it('shows a turn without parts, or with parts it cannot read, as its messages and one answer', () => {
  const turn = { id: 'a', request: 'First\n\nSecond', answer: 'To both.' };
  for (const broken of [undefined, [], [{ messages: [] }], [parts[0], { messages: 'Third' }]]) {
    expect(read([{ ...turn, parts: broken }], [{ id: 8, data: { type: 'answer', text: 'To both.' } }]))
      .toEqual([{ who: 'user', text: 'First\n\nSecond' }, { who: 'assistant', text: 'To both.' }]);
  }
});

it('shows the lines the server told where they were told, the last ones after the answer', () => {
  const page = readConversationPage({
    conversation: { id }, next: null, at: 9, told: ['Second end', 7],
    turns: [{ id: 'a', request: 'First', provider: 'claude', answer: 'One' }, { id: 'b', request: 'Second', provider: 'claude', answer: 'Go on?', told: ['First end'] }],
    standing: [{ id: 6, data: { type: 'answer', text: 'Go on?', choices: ['Yes', 'No'] } }],
    frames: [{ id: 8, data: { type: 'notice', text: 'Third end' } }],
  })!;
  expect(conversationOfPage(page.turns, page).messages.map(({ text }) => text))
    .toEqual(['First', 'One', 'First end', 'Second', 'Go on?', 'Second end', 'Third end']);
});

it('shows a line told while a turn worked between its messages and the text after them, as while it worked', () => {
  const turn = { id: 'a', request: 'First', provider: 'claude', answer: 'Go on?', parts: [{ messages: ['First'], text: 'Go on?', told: ['Published', 7] }] };
  const texts = (turns: unknown[], standing?: unknown[]) => read(turns, standing).map(({ text, ended }) => [text, ended].filter(Boolean).join(' '));
  expect(texts([turn])).toEqual(['First', 'Published', 'Go on?']);
  expect(texts([turn], [{ id: 6, data: { type: 'answer', text: 'Go on?', choices: ['Yes', 'No'] } }])).toEqual(['First', 'Published', 'Go on?']);
  const ended = { id: 'b', request: 'First\n\nSecond', ended: 'cut' };
  expect(texts([{ ...ended, parts: [{ messages: ['First'], text: 'Half', told: ['Published'] }, { messages: ['Second'], text: 'Rest', told: ['Stopped'] }] }]))
    .toEqual(['First', 'Published', 'Half', 'Second', 'Stopped', 'Rest cut']);
  expect(texts([{ ...ended, request: 'First', parts: [{ messages: ['First'], told: ['Published'] }] }])).toEqual(['First cut', 'Published']);
});
