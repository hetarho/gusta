// @vitest-environment node
import { expect, it } from 'vitest';
import { conversationOfPage, readConversationPage, turnMessages } from './conversations';
import { emptyConversation, questionOpen, reduceConversation, type ChatFrame, type Message } from '../chat/reduce';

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
  expect(turnMessages([answered])).toEqual([...asked, { who: 'assistant', text: 'Which one?' }]
    .map((message) => message.who === 'assistant' ? { ...message, who: 'claude', answerDetails: { tool: 'claude' } } : message));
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

it('keeps the mark of a question that takes several on the answer read again (ARCH-23)', () => {
  const saved = { id: 'a', request: 'Ask', answer: 'Which ones?\n\n```choices several\nYes\nNo\n```' };
  const end = { id: 8, data: { type: 'answer', text: 'Which ones?', choices: ['Yes', 'No'], several: true } };
  expect(read([saved], [end])).toEqual([{ who: 'user', text: 'Ask' }, { who: 'assistant', text: 'Which ones?', choices: ['Yes', 'No'], several: true }]);
});

// T488
it('shows each answer of a turn read again by itself with its time, also one that no message brought (ARCH-13)', () => {
  const [first, second] = ['2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z'];
  const split = [{ messages: ['First'], text: 'Started.', at: first }, { messages: [], text: 'It is done.', at: second }];
  const saved = { id: 'a', request: 'First', provider: 'claude', answer: 'Started.\n\nIt is done.', parts: split };
  const answerDetails = { tool: 'claude' };
  const shown = [{ who: 'user', text: 'First' }, { who: 'claude', text: 'Started.', at: first, answerDetails }];
  // The turn's record alone, as a room reads an earlier turn.
  expect(read([saved])).toEqual([...shown, { who: 'claude', text: 'It is done.', at: second, answerDetails }]);
  // The last turn comes with its answer once more: its buttons stand under the last answer alone.
  expect(read([saved], [{ id: 8, data: { type: 'answer', text: saved.answer, choices: ['Yes', 'No'], parts: split } }]))
    .toEqual([...shown, { who: 'assistant', text: 'It is done.', choices: ['Yes', 'No'], at: second, answerDetails }]);
  // A turn cut after its background work keeps the earlier answer, and what it was writing has the mark.
  const { answer: _answer, provider: _provider, ...ended } = saved;
  expect(read([{ ...ended, ended: 'cut', written: 'Started.\n\nIt is', parts: [split[0], { messages: [], text: 'It is' }] }]))
    .toEqual([{ who: 'user', text: 'First' }, { who: 'assistant', text: 'Started.', at: first }, { who: 'assistant', text: 'It is', ended: 'cut' }]);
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
  // Opened again, a question followed only by lines of the server still takes a press (ARCH-23).
  const { messages } = conversationOfPage(page.turns, page);
  expect(messages.filter(({ server }) => server).map(({ text }) => text)).toEqual(['First end', 'Second end', 'Third end']);
  expect(messages[4].choices).toEqual(['Yes', 'No']);
  expect(questionOpen(messages, 4)).toBe(true);
  const answered = conversationOfPage([...page.turns, { id: 'c', request: 'Yes', provider: 'claude', answer: 'Fine.', told: ['Second end'] }], { standing: [], frames: [] });
  expect(questionOpen(answered.messages, 4)).toBe(false);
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

it('names the planning agent of a Yammy run the same live, replayed and read from the saved pages (ARCH-51)', () => {
  const live: ChatFrame[] = [
    { type: 'start', text: 'Look at the list', author: 'planner', speaker: 'claude' },
    { type: 'answer', text: 'Which one?', choices: ['A', 'B'], parts: [{ messages: ['Look at the list'], authors: ['planner'], text: 'Which one?' }] },
    { type: 'start', text: 'A', author: 'planner', speaker: 'claude' },
    { type: 'passed', id: 'w', text: 'Stop there' },
    { type: 'passed', id: 'w', read: true, written: 'Drawing' },
    { type: 'answer', text: 'Drawing\n\nStopped', parts: [
      { messages: ['A'], authors: ['planner'], text: 'Drawing' }, { messages: ['Stop there'], text: 'Stopped' }] },
  ];
  const shown = live.reduce(reduceConversation, emptyConversation).messages;
  expect(shown.map(({ who, author, text }) => [who, author, text])).toEqual([
    ['user', 'planner', 'Look at the list'], ['assistant', undefined, 'Which one?'],
    ['user', 'planner', 'A'], ['assistant', undefined, 'Drawing'], ['user', undefined, 'Stop there'], ['assistant', undefined, 'Stopped'],
  ]);
  const marks = (messages: Message[]) => messages.filter(({ who }) => who === 'user').map(({ text, author }) => [text, author]);
  const turns = [
    { id: 'a', request: 'Look at the list', provider: 'claude', answer: 'Which one?',
      parts: [{ messages: ['Look at the list'], authors: ['planner'], text: 'Which one?' }] },
    { id: 'b', request: 'A\n\nStop there', provider: 'claude', answer: 'Drawing\n\nStopped',
      parts: [{ messages: ['A'], authors: ['planner'], text: 'Drawing' }, { messages: ['Stop there'], text: 'Stopped' }] },
  ];
  expect(marks(read(turns))).toEqual(marks(shown));
  expect(marks(read([{ id: 'c', request: 'Ask', provider: 'claude', answer: 'Look.', parts: [{ messages: ['Ask'], authors: ['server'], text: 'Look.' }] }]))).toEqual([['Ask', 'server']]);
  // The answer of the last turn once more, whether or not its frame names the authors.
  expect(marks(read(turns, [{ id: 8, data: live[5] }]))).toEqual(marks(shown));
  expect(marks(read(turns.slice(0, 1), [{ id: 8, data: { type: 'answer', text: 'Which one?', choices: ['A', 'B'] } }])))
    .toEqual([['Look at the list', 'planner']]);
  expect(marks(reduceConversation(emptyConversation, { type: 'history', messages: shown }).messages)).toEqual(marks(shown));
  const page = readConversationPage({ conversation: { id }, turns: [], next: null, at: 9, standing: [],
    frames: live.map((data, index) => ({ id: index + 1, data })) })!;
  expect(conversationOfPage(page.turns, page).messages).toEqual(shown);
});

it('takes nothing of the planning agent as the owner\'s word (ARCH-51)', () => {
  const setting = { key: 'agents' as const, value: 'claude', why: '', current: '' };
  const ask = (author?: string) => [
    { type: 'start', text: 'Go on', speaker: 'claude', ...(author ? { author } : {}) },
    { type: 'answer', text: 'Which?', choices: ['A', 'B'], setting },
  ].reduce((state, frame) => reduceConversation(state, frame as ChatFrame), emptyConversation);
  // Saving a proposed setting sends the request again as the owner's.
  expect(ask().suggestion?.request).toBe('Go on');
  expect(ask('planner').suggestion).toBeUndefined();
  const read = readConversationPage({ conversation: { id }, next: null, at: 9, frames: [],
    turns: [{ id: 'a', request: 'Go on', answer: 'Which?', parts: [{ messages: ['Go on'], authors: ['planner'], text: 'Which?' }] }],
    standing: [{ id: 8, data: { type: 'answer', text: 'Which?', setting } }] })!;
  expect(conversationOfPage(read.turns, read).suggestion).toBeUndefined();
  const asked = ask('planner').messages;
  expect(questionOpen([...asked, { who: 'user', text: 'A', author: 'planner' }], 1)).toBe(true);
  expect(questionOpen([...asked, { who: 'user', text: 'A' }], 1)).toBe(false);
});

it('restores only the facts of each answer, preferring the saved turn to the standing answer and legacy tool', () => {
  const saved = { id: 'a', request: 'Ask', answer: 'Choose', provider: 'openrouter' };
  const frame = { id: 8, data: { type: 'answer', text: 'Choose', choices: ['A'], answerDetails: { tool: 'codex' } } };
  expect(read([saved]).at(-1)?.answerDetails).toEqual({ tool: 'openrouter' });
  expect(read([saved], [frame]).at(-1)?.answerDetails).toEqual({ tool: 'codex' });
  const messages = read([{ ...saved, provider: 'assistant' }, { ...saved, id: 'b', told: ['Notice'],
    answerDetails: { tool: ' ', model: ' opus 5.6 [1m] ', effort: 7 } }], [frame]);
  expect(messages.map(message => message.answerDetails)).toEqual([undefined, undefined, undefined, undefined, { model: 'opus 5.6 [1m]' }]);
  expect(messages.at(-1)?.choices).toEqual(['A']);
});

it('counts only retained texts when a turn ends, including a final completed answer with no tail', () => {
  const answerDetails = { tool: 'agy' };
  const turn = { id: 'a', request: 'Ask', ended: 'cut', completedAnswers: 1, answerDetails,
    parts: [{ messages: ['Ask'] }, { messages: ['Next'], text: 'Done' }, { messages: [], text: 'Partial' }] };
  expect(read([turn]).map(message => message.answerDetails)).toEqual([undefined, undefined, answerDetails, undefined]);
  expect(read([{ ...turn, parts: undefined, written: 'Done' }]).at(-1)).toMatchObject({ text: 'Done', ended: 'cut', answerDetails });
});
