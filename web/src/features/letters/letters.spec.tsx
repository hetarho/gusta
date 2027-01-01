import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, type ServerEvent, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import type { Message } from '../../chat/reduce';
import { cameAt, letterEnd } from './LetterCard';
import type { Letter } from '../../api/letters';

const streams = ['lobby', 'room:here', 'room:there'];
const path = '/api/rooms/here/letters';
const end = (project: string, conversation: string | null = null) => ({ project, name: project === 'here' ? 'Here' : 'There', conversation });
const received = {
  id: 'l1', state: 'waiting', from: end('there'), to: { ...end('here'), work: null as string | null },
  what: 'Add <b>search</b>\nsoon', why: 'Users ask', done: 'The list filters', parent: null, text: null as string | null, commit: null as string | null, at: '2026-01-01T00:00:00.000Z',
};
const sent = { ...received, id: 'l2', from: end('here'), to: { ...end('there'), work: null as string | null } };
const commit = '0123456789abcdef0123456789abcdef01234567';

// As endMessage and openingMessage of src/web-letters.mjs begin.
const endMessage = ({ id, state }: { id: string; state: string }) => `Letter ${id} (There): ${state}\nThe letter has ended. Go on with the work that waited for it.`;
const openingMessage = ({ id }: { id: string }) => `Letter ${id} from Here\nWritten by that project`;

let server: { letters: object[]; stopped: object[] };
let app: Awaited<ReturnType<typeof open>>;

async function open({ session = { paired: true, language: 'en' } as object } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const talks = conversationServer(streams);
  const first = talks.add('room:here', [['Hello', 'Hi']]);
  const work = talks.add('room:there', [['Work', 'Started']]);
  let deliver!: (event: ServerEvent) => void;
  const get = vi.fn(async (asked: string): Promise<unknown> => {
    if (asked === '/api/session') return session;
    if (asked === '/api/rooms') return ['here', 'there'].map((id) => ({ id, name: end(id).name, state: 'idle', status: '' }));
    if (asked === path) return server;
    const found = talks.get(asked);
    if (found !== undefined) return found;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (asked: string, body: unknown): Promise<unknown> => talks.post(asked, body as Record<string, unknown>) ?? {});
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await act(async () => store.navigate({ id: 'here', stream: 'room:here' }));
  const label = (element: Element) => element.querySelector('.pending-button-label')?.textContent ?? element.textContent;
  const button = (name: string) => [...host.querySelectorAll('button')].find((element) => label(element) === name)!;
  let id = 1000;
  return {
    host, store, get, del, work, first, button,
    letterPosts: () => post.mock.calls.filter(([asked]) => asked.startsWith(path)),
    refuse: (reason: string) => post.mockRejectedValueOnce(new HttpError(409, { error: reason })),
    click: (name: string) => act(async () => button(name).click()),
    card: () => host.querySelector<HTMLElement>('.letter-card')!,
    cards: () => [...host.querySelectorAll('.letter-card')],
    buttons: () => [...host.querySelectorAll('.letter-card button')].map(label),
    steps: () => [...host.querySelectorAll('.letter-steps li')].map((item) => item.textContent + (item.matches('.text-accent') ? ' *' : '')),
    change: (letters: object[]) => act(async () => {
      server = { ...server, letters };
      deliver({ id: ++id, stream: 'room:here', kind: 'letter', data: { project: 'here', id: 'l1' } } as never);
    }),
    say: (data: object) => act(async () => deliver({ id: ++id, stream: 'room:here', kind: 'frame', data, conversation: first } as never)),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => { server = { letters: [received], stopped: [] }; });
afterEach(async () => {
  await app?.unmount();
  vi.unstubAllGlobals();
});

it('shows a received letter as text and sends Allow once', async () => {
  app = await open();
  const card = app.card();
  expect(card.querySelector('strong')!.textContent).toBe('Letter from There');
  expect([...card.querySelectorAll('dt, dd')].map((part) => part.textContent)).toEqual(['What', received.what, 'Why', 'Users ask', 'Done', 'The list filters']);
  expect(card.querySelector('b, a')).toBeNull();
  expect(card.textContent).toContain('The work starts in a new conversation.');
  expect(app.buttons()).toEqual(['Allow', 'Refuse']);
  expect(app.button('Allow').matches('.primary')).toBe(true);
  expect(card.matches('.border-accent')).toBe(true);

  await app.click('Allow');
  expect(app.letterPosts()).toEqual([[`${path}/l1`, { answer: 'allow' }]]);
  await app.change([{ ...received, state: 'working', to: { ...received.to, work: app.first } }]);
  expect(app.card().querySelector('[role=status]')!.textContent).toBe('Allowed');
  expect(app.buttons()).toEqual(['Open the conversation']);
  expect(app.card().matches('.border-accent')).toBe(false);
});

it('opens the reason and the stop below the buttons and sends them with a refusal', async () => {
  app = await open();
  const details = app.card().querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.previousElementSibling!.matches('.chat-actions')).toBe(true);
  const field = details.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, ' Not now ');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => details.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  app.refuse('The letter is withdrawn.');
  await app.click('Refuse');
  expect(app.letterPosts()).toEqual([[`${path}/l1`, { answer: 'refuse', words: 'Not now', stop: true }]]);
  expect(app.card().querySelector('[role=alert]')!.textContent).toBe('The letter is withdrawn.');
  expect(app.button('Refuse').disabled).toBe(false);
});

it('shows how far a sent letter is, and withdraws, opens or stops waiting', async () => {
  server.letters = [sent];
  app = await open();
  expect(app.card().querySelector('strong')!.textContent).toBe('Letter to There');
  expect(app.steps()).toEqual(['✓Sent *', '○Allowed', '○Working', '○Landed']);
  expect(app.buttons()).toEqual(['Withdraw']);
  await app.click('Withdraw');

  const working = { ...sent, state: 'working', to: { ...sent.to, work: app.work } };
  await app.change([working]);
  expect(app.steps()).toEqual(['✓Sent', '✓Allowed', '●Working *', '○Landed']);
  expect(app.buttons()).toEqual(['Open the conversation', 'Stop waiting']);
  expect(app.card().textContent).toContain('The letter then ends as failed. The work in There goes on.');
  await app.click('Stop waiting');
  expect(app.letterPosts().map(([, body]) => body)).toEqual([{ answer: 'withdraw' }, { answer: 'end' }]);

  await app.click('Open the conversation');
  expect(app.store.getState().view).toMatchObject({ id: 'there', stream: 'room:there' });
  expect(app.store.getState().places['room:there'].shown).toBe(app.work);
});

it('puts a finished card in the place of the message that tells the end', async () => {
  const done = { ...sent, state: 'done', text: 'It filters now.', commit, to: { ...sent.to, work: 'w' } };
  server.letters = [done];
  app = await open();
  await app.say({ type: 'start', text: endMessage(done), author: 'server' });
  await app.say({ type: 'answer', text: 'Going on.' });
  expect(app.cards()).toHaveLength(1);
  expect(app.host.textContent).not.toContain('The letter has ended.');
  expect(app.card().parentElement!.matches('.message-list')).toBe(true);
  expect(app.card().nextElementSibling!.textContent).toContain('Going on.');
  expect(app.steps().at(-1)).toBe('✓Landed *');
  expect(app.card().textContent).toContain('It filters now.0123456');
  expect(app.card().textContent).not.toContain('01234567');
  expect(app.buttons()).toEqual([]);
});

it.each([
  ['refused', null, ['✓Sent', '✕Refused']],
  ['failed', 'w', ['✓Sent', '✓Allowed', '✓Working', '✕Failed']],
  ['failed', null, ['✓Sent', '✕Failed']],
  ['withdrawn', null, ['✓Sent', '✕Withdrawn by the sender']],
])('says %s in words, after the steps it reached (work: %s)', async (state, work, steps) => {
  const over = { state, text: 'No room for it.' };
  server.letters = [{ ...sent, ...over, to: { ...sent.to, work } }, { ...received, ...over, at: '2026-01-02T00:00:00.000Z' }];
  app = await open();
  expect(app.steps()).toEqual(steps);
  expect(app.cards().map((card) => card.textContent!.includes('No room for it.'))).toEqual([true, true]);
  expect(app.cards()[1].querySelector('[role=status]')!.textContent).toBe(steps.at(-1)!.slice(1));
  expect(app.buttons()).toEqual([]);
});

it('lists the stopped projects and takes one back', async () => {
  app = await open();
  expect(app.host.querySelector('.letters-stopped')).toBeNull();
  server.stopped = [{ id: 'there', name: 'There' }];
  await app.change([]);
  expect(app.host.querySelector('.letters-stopped summary')!.textContent).toBe('Letters not taken (1)');
  await app.click('Take letters again');
  expect(app.del.mock.calls).toEqual([[`${path}/stopped/there`]]);
});

it('shows no card in an external session, and the card in Korean', async () => {
  app = await open({ session: { plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 30 } });
  expect(app.cards()).toEqual([]);
  await app.unmount();
  app = await open({ session: { paired: true, language: 'ko' } });
  expect(app.card().querySelector('strong')!.textContent).toBe('There의 부탁');
  expect(app.buttons()).toEqual(['허락', '거절']);
});

it('reads the id of an ended letter from the message of the server alone', () => {
  const message = (text: string, author?: 'server'): Message => ({ who: 'user', text, ...(author ? { author } : {}) });
  const ended = endMessage({ ...sent, state: 'refused' });
  expect(letterEnd(message(ended, 'server'))).toBe('l2');
  expect(letterEnd(message(ended))).toBeUndefined();
  expect(letterEnd(message(openingMessage(sent), 'server'))).toBeUndefined();
});

it('places a card that no message tells by the time the letter came', () => {
  const messages: Message[] = [
    { who: 'user', text: 'One' }, { who: 'assistant', text: 'First', at: '2026-01-01T01:00:00.000Z' },
    { who: 'user', text: 'Two' }, { who: 'assistant', text: 'Second', at: '2026-01-01T03:00:00.000Z' },
  ];
  const at = (hour: number) => ({ ...sent, at: `2026-01-01T0${hour}:00:00.000Z` }) as Letter;
  expect([cameAt(messages, at(2), true, true), cameAt(messages, at(2), false, true)]).toEqual([3, 2]);
  expect(cameAt(messages, at(4), true, true)).toBe(4);
  expect([cameAt(messages, at(0), false, false), cameAt(messages, at(0), false, true)]).toEqual([0, undefined]);
});
