// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { answeredOptions, emptyConversation, firstUnread, questionOpen, reduceConversation, type ChatFrame, type Message } from './reduce';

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

const told = ({ messages }: typeof emptyConversation) =>
  messages.map(({ who, text, ended }) => `${who}: ${text}${ended ? ` [${ended}]` : ''}`);
const streaming: ChatFrame[] = [{ type: 'start', text: 'Request' }, { type: 'progress', text: 'Half an' }];

it.each([
  ['stopped in a room', { text: 'Request stopped.', stopped: true }, 'stopped'],
  ['stopped in the lobby', { text: 'Request stopped.' }, 'stopped'],
  ['stopped in the lobby, in Korean', { text: '요청을 중단했습니다.' }, 'stopped'],
  ['failed', { text: 'The tool failed' }, 'failed'],
  ['cut', { text: 'This turn was cut', cut: true }, 'cut'],
] as const)('keeps the written text of a turn %s as a message, once, with how it ended', (_name, end, ended) => {
  const after = shown([...streaming, { type: 'answer', error: true, written: 'Half an answer', ...end }]);
  expect(told(after)).toEqual(['user: Request', `assistant: Half an answer [${ended}]`]);
  expect(after).toMatchObject({ partial: '', active: false, error: end.text });
  // It stays as it is through the next turn.
  expect(told(shown([{ type: 'start', text: 'Next' }], after))).toEqual([...told(after), 'user: Next']);
});

it.each([
  ['stopped', { text: 'Request stopped.', stopped: true }],
  ['failed', { text: 'The tool failed' }],
  ['cut', { text: 'This turn was cut', cut: true }],
] as const)('marks the message of the owner when its turn %s without kept text, also through the next turn', (ended, end) => {
  const answered: ChatFrame[] = [{ type: 'start', text: 'Earlier' }, { type: 'answer', text: 'Done' }];
  const after = shown([...answered, ...streaming, { type: 'answer', error: true, ...end }]);
  expect(told(after)).toEqual(['user: Earlier', 'assistant: Done', `user: Request [${ended}]`]);
  expect(after).toMatchObject({ partial: '', error: end.text });
  const next = shown([{ type: 'start', text: 'Next' }], after);
  expect(next.error).toBeUndefined();
  expect(told(next)).toEqual([...told(after), 'user: Next']);
});

it('marks the last message the ended turn had read, not one it gave back', () => {
  const after = shown([
    { type: 'start', text: 'Request' },
    { type: 'passed', id: 'a', text: 'Read' }, { type: 'passed', id: 'a', read: true },
    { type: 'notice', text: 'Note' },
    { type: 'passed', id: 'b', text: 'Unread' }, { type: 'passed', id: 'b', returned: true },
    { type: 'answer', error: true, text: 'Request stopped.' },
  ]);
  expect(told(after)).toEqual(['user: Request', 'user: Read [stopped]', 'assistant: Note']);
});

it('marks no message for a failure told outside a turn', () => {
  const before = shown([{ type: 'start', text: 'Request' }, { type: 'answer', text: 'Done' }]);
  expect(told(shown([{ type: 'answer', error: true, text: 'The tool failed' }], before))).toEqual(told(before));
});

/** As drawn: the text being written stands above the messages the turn has not read. */
const drawn = (state: typeof emptyConversation) =>
  lines(state).toSpliced(firstUnread(state.messages), 0, ...(state.partial ? [`writing: ${state.partial}`] : []));
const answering: ChatFrame[] = [
  { type: 'progress', text: 'To the first' },
  { type: 'passed', id: 'a', read: true, written: 'To the first.' },
  { type: 'progress', text: 'To the sec' },
];

it('draws each answer under the message it followed while the turn works', () => {
  expect(drawn(shown(answering.slice(0, 1), passing)))
    .toEqual(['user: First', 'writing: To the first', 'user: Second (passed)', 'user: Third (passed)']);
  expect(drawn(shown(answering.slice(0, 2), passing)))
    .toEqual(['user: First', 'assistant: To the first.', 'user: Second (read)', 'user: Third (passed)']);
  expect(drawn(shown(answering, passing)))
    .toEqual(['user: First', 'assistant: To the first.', 'user: Second (read)', 'writing: To the sec', 'user: Third (passed)']);
  // Read before any new text: the messages stand together, above what is written next.
  const together = shown([{ type: 'passed', id: 'a', read: true }, { type: 'passed', id: 'b', read: true }, { type: 'progress', text: 'To all' }], passing);
  expect(drawn(together)).toEqual(['user: First', 'user: Second (read)', 'user: Third (read)', 'writing: To all']);
});

const allRead = shown([...answering, { type: 'notice', text: 'Note' }, { type: 'passed', id: 'b', read: true, written: 'To the second.' },
  { type: 'progress', text: 'To the th' }], passing);

it('ends a turn with its answers in the order of the parts, and adds no joined answer', () => {
  const ended = shown([{ type: 'answer', text: 'To the first.\n\nTo the second.\n\nTo the third.', choices: ['Yes', 'No'], parts: [
    { messages: ['First'], text: 'To the first.' }, { messages: ['Second'], text: 'To the second.' }, { messages: ['Third'], text: 'To the third.' },
  ] }], allRead);
  expect(drawn(ended).filter((line) => line !== 'assistant: Note')).toEqual([
    'user: First', 'assistant: To the first.', 'user: Second', 'assistant: To the second.', 'user: Third', 'assistant: To the third.',
  ]);
  expect(lines(ended)).toContain('assistant: Note');
  expect(ended.messages.map(({ choices }) => choices).filter(Boolean)).toEqual([['Yes', 'No']]);
  expect(ended.messages.at(-1)?.choices).toEqual(['Yes', 'No']);
  expect(ended.messages.some((message) => 'interim' in message)).toBe(false);
});

it('drops the text before a tool call when the finished answer has it no more', () => {
  const ended = shown([{ type: 'answer', text: 'To all.', parts: [{ messages: ['First', 'Second', 'Third'], text: 'To all.' }] }], allRead);
  expect(lines(ended).filter((line) => line !== 'assistant: Note')).toEqual(['user: First', 'user: Second', 'user: Third', 'assistant: To all.']);
});

it('adds the joined answer once when the end tells no parts, or parts of messages this page has not seen', () => {
  for (const parts of [undefined, [{ messages: ['First'], text: 'One.' }, { messages: ['Unknown'], text: 'Two.' }]]) {
    expect(lines(shown([{ type: 'answer', text: 'One.\n\nTwo.', parts }], allRead)).filter((line) => line !== 'assistant: Note'))
      .toEqual(['user: First', 'user: Second', 'user: Third', 'assistant: One.\n\nTwo.']);
  }
});

it('ends a stopped turn with each finished answer, then the kept text, then how it ended', () => {
  const read = shown(answering, passing);
  const back: ChatFrame[] = [{ type: 'passed', id: 'b', returned: true }, { type: 'waiting', id: 'b', text: 'Third' }];
  const stop = { type: 'answer', text: 'Request stopped.', error: true, stopped: true } as const;
  const kept = shown([...back, { ...stop, written: 'To the first.\n\nTo the second, ha',
    parts: [{ messages: ['First'], text: 'To the first.' }, { messages: ['Second'], text: 'To the second, ha' }] }], read);
  expect(told(kept)).toEqual(['user: First', 'assistant: To the first.', 'user: Second', 'assistant: To the second, ha [stopped]']);
  expect(kept.waiting?.map(({ text }) => text)).toEqual(['Third']);
  // Nothing was written after the last read.
  const bare = shown([...back, { ...stop, written: 'To the first.',
    parts: [{ messages: ['First'], text: 'To the first.' }, { messages: ['Second'] }] }], read);
  expect(told(bare)).toEqual(['user: First', 'assistant: To the first.', 'user: Second [stopped]']);
});

it('keeps a message that a cut turn had not read below how the turn ended', () => {
  const cut = shown([{ type: 'answer', text: 'This turn was cut', error: true, cut: true, written: 'To the first.\n\nTo the sec',
    parts: [{ messages: ['First'], text: 'To the first.' }, { messages: ['Second'], text: 'To the sec' }] }], shown(answering, passing));
  expect(told(cut)).toEqual(['user: First', 'assistant: To the first.', 'user: Second', 'assistant: To the sec [cut]', 'user: Third']);
});

it('knows the texts the server ends a stopped turn with', () => {
  const server = readFileSync(new URL('../../../src/editor-chat.mjs', import.meta.url), 'utf8');
  expect(server).toContain("t('Request stopped.', '요청을 중단했습니다.')");
});

it('counts the time waited from the frame that began the wait', () => {
  const frames: [ChatFrame, number][] = [
    [{ type: 'start', text: 'Request' }, 1000],
    [{ type: 'progress', text: 'Started', activity: 'waiting' }, 4000],
    [{ type: 'plan', snapshot: { plan: { steps: ['Work'], completed: 0 } } }, 6000],
    [{ type: 'progress', text: 'Started', activity: 'waiting' }, 7000],
  ];
  const waiting = frames.reduce((state, [frame, at]) => reduceConversation(state, frame, at), emptyConversation);
  expect(waiting.turn).toEqual({ started: 1000, updated: 7000, activity: 'waiting', waited: 4000 });
  const answering = reduceConversation(waiting, { type: 'progress', text: 'Started. Done', activity: 'answering' }, 9000);
  expect(answering.turn).toEqual({ started: 1000, updated: 9000, activity: 'answering', waited: undefined });
  expect(reduceConversation(answering, { type: 'progress', text: 'Started. Done', activity: 'waiting' }, 11000).turn?.waited).toBe(11000);
});

it('keeps each answer of a turn by itself with its time, while the turn works and at its end (ARCH-13)', () => {
  const [first, second] = ['2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z'];
  const working = ([
    { type: 'ready', waiting: true },
    { type: 'start', text: 'Request' },
    { type: 'progress', text: 'Started' },
    { type: 'answered', text: 'Started.', at: first },
    { type: 'progress', text: '', activity: 'waiting' },
    { type: 'passed', id: 'p1', text: 'Meanwhile' },
    { type: 'progress', text: 'It is' },
  ] satisfies ChatFrame[]).reduce(reduceConversation, emptyConversation);
  // The answer that ended stands above the message not read yet, and the text being written is the next one alone.
  expect(working.messages).toEqual([{ who: 'user', text: 'Request' }, { who: 'assistant', text: 'Started.', interim: true, at: first },
    { who: 'user', text: 'Meanwhile', passed: { id: 'p1' } }]);
  expect(working.partial).toBe('It is');
  const ended = ([
    { type: 'passed', id: 'p1', read: true, written: 'It is done.' },
    { type: 'answer', text: 'Started.\n\nIt is done.\n\nNoted.', choices: ['Yes', 'No'], parts: [
      { messages: ['Request'], text: 'Started.', at: first }, { messages: [], text: 'It is done.', at: second },
      { messages: ['Meanwhile'], text: 'Noted.', at: second }] },
  ] satisfies ChatFrame[]).reduce(reduceConversation, working);
  expect(ended.messages).toEqual([{ who: 'user', text: 'Request' }, { who: 'assistant', text: 'Started.', at: first },
    { who: 'assistant', text: 'It is done.', at: second }, { who: 'user', text: 'Meanwhile' },
    { who: 'assistant', text: 'Noted.', choices: ['Yes', 'No'], at: second }]);
  // An answer that no message brought and that ends the turn stands after the earlier one.
  const alone = ([
    { type: 'start', text: 'Request' },
    { type: 'answered', text: 'Started.', at: first },
    { type: 'answer', text: 'Started.\n\nIt is done.', parts: [{ messages: ['Request'], text: 'Started.', at: first }, { messages: [], text: 'It is done.', at: second }] },
  ] satisfies ChatFrame[]).reduce(reduceConversation, emptyConversation);
  expect(alone.messages).toEqual([{ who: 'user', text: 'Request' }, { who: 'assistant', text: 'Started.', at: first },
    { who: 'assistant', text: 'It is done.', choices: undefined, at: second }]);
  // Read again, the saved turn has the same answers with their times.
  const reloaded = reduceConversation(emptyConversation, { type: 'history', messages: alone.messages });
  expect(reloaded.messages.map(({ text, at }) => [text, at])).toEqual([['Request', undefined], ['Started.', first], ['It is done.', second]]);
});

it('keeps a question open after lines of the server, and closes it at a message of the owner or an answer (ARCH-23)', () => {
  const asked = reduceConversation(emptyConversation, { type: 'answer', text: 'Which one?', choices: ['Yes', 'No'] });
  const told = reduceConversation(reduceConversation(asked, { type: 'notice', text: 'A run ended' }), { type: 'notice', text: 'Refused' });
  // The cause of the lock: a notice becomes a message after the question. It is marked as a line of the server.
  expect(told.messages.slice(1)).toEqual([
    { who: 'assistant', text: 'A run ended', server: true }, { who: 'assistant', text: 'Refused', server: true },
  ]);
  expect([questionOpen(asked.messages, 0), questionOpen(told.messages, 0)]).toEqual([true, true]);
  const owner: Message = { who: 'user', text: 'Yes' }, answer: Message = { who: 'assistant', text: 'Done.' };
  for (const later of [owner, answer]) {
    expect(questionOpen([...told.messages, later], 0)).toBe(false);
    expect(questionOpen([asked.messages[0], later, ...told.messages.slice(1)], 0)).toBe(false);
  }
  const started = reduceConversation(told, { type: 'start', text: 'Yes' });
  expect(questionOpen(started.messages, 0)).toBe(false);
});

it('keeps the mark of a question that takes several, live and read again, and reads its options aloud (ARCH-23)', () => {
  const options = ['Tea', 'Milk', 'Sugar'];
  const asked = reduceConversation(emptyConversation, { type: 'answer', text: 'Which ones?', choices: options, several: true });
  expect(asked.messages).toEqual([{ who: 'assistant', text: 'Which ones?', choices: options, several: true }]);
  expect(asked.reply?.text).toBe('Which ones?\n\n- Tea\n- Milk\n- Sugar');
  const reloaded = reduceConversation(emptyConversation, { type: 'history', messages: asked.messages });
  expect(reloaded.messages).toEqual(asked.messages);
  // Without options there is nothing to tick, and without the mark the question takes one.
  expect(reduceConversation(emptyConversation, { type: 'answer', text: 'Done', several: true }).messages).toEqual([{ who: 'assistant', text: 'Done', choices: undefined }]);
  expect(reduceConversation(emptyConversation, { type: 'answer', text: 'Which one?', choices: options }).messages[0].several).toBeUndefined();
});

it('tells which options an answer by buttons names, in the order of the question (ARCH-23)', () => {
  const several = { who: 'assistant', text: '', choices: ['Tea', 'Milk', 'Sugar'], several: true };
  const one = { ...several, several: undefined };
  expect(answeredOptions(several, 'Sugar\nTea')).toEqual(['Tea', 'Sugar']);
  expect(answeredOptions(several, 'Tea\nCoffee')).toEqual([]);
  expect(answeredOptions(several, '')).toEqual([]);
  expect(answeredOptions(one, 'Milk')).toEqual(['Milk']);
  expect(answeredOptions(one, 'Tea\nMilk')).toEqual([]);
});

it('keeps the candidate an answer asked about through later turns, until the engine is a new one (WEB-56)', () => {
  const learned = { id: 'c1', line: 'Report in one line', days: ['2026-12-27'] };
  let state = reduceConversation(emptyConversation, { type: 'answer', text: 'Noted.', learned });
  expect(state.learned).toEqual(learned);
  state = reduceConversation(state, { type: 'start', text: 'Next' });
  state = reduceConversation(state, { type: 'answer', text: 'Done.' });
  expect(state.learned).toEqual(learned);
  expect(reduceConversation(state, { type: 'ready' }).learned).toBeUndefined();
  expect(reduceConversation(emptyConversation, { type: 'answer', text: 'Noted.', learned: { id: 'c1', line: 7 } }).learned).toBeUndefined();
});

it('keeps completed answer facts through reconstruction, ignoring speaker, cache and later turns', () => {
  const answerDetails = { tool: 'codex', model: 'gpt-5.4', effort: 'high' };
  const live = shown([{ type: 'start', text: 'Ask', speaker: 'agy' }, { type: 'answered', text: 'Done', answerDetails },
    { type: 'progress', text: 'Next' }]);
  expect(live.messages.at(-1)?.answerDetails).toEqual(answerDetails);
  const parts = [{ messages: ['Ask'], text: 'Done' }, { messages: [], text: 'Next' }];
  const final = { type: 'answer' as const, text: 'Done\n\nNext', parts };
  const details = (frames: ChatFrame[]) => shown(frames, live).messages.map(message => message.answerDetails);
  expect(details([final])).toEqual([undefined, answerDetails, undefined]);
  const snapshot = { tool: 'claude' };
  expect(details([{ ...final, answerDetails: snapshot }, { type: 'start', text: '/local' },
    { type: 'answer', text: 'Local', model: 'other', tool: 'agy' }])).toEqual([undefined, snapshot, snapshot, undefined, undefined]);
  expect(details([{ ...final, error: true, stopped: true, completedAnswers: 1, answerDetails }]))
    .toEqual([undefined, answerDetails, undefined]);
});
