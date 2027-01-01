import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Answer } from '../../api/accounts';
import type { Transport } from '../../api/transport';
import type { DefaultActions, LearnedList } from '../../api/defaults';
import { serverLine, type Message } from '../../chat/reduce';
import type { Language } from '../../i18n/strings';
import { mount, roomView } from '../../test/harness';
import { ConversationDefault } from './DefaultCard';
import { DefaultsSheet } from './DefaultsSheet';
import { createDefaultActions, readLearnedList } from '../../api/defaults';

const learned = { id: 'c1', line: 'Run the design work on the strongest model', days: ['2026-12-20', '2026-12-24', '2026-12-27'] };
const path = '/api/rooms/sample/defaults';
const question = 'Make this a default?';
const list = (fields: Partial<LearnedList> = {}): LearnedList => ({ defaults: [], candidates: [], conversations: 3, ...fields });
const closed = 'Now a default of this project: "Run the design work on the strongest model". The menu\'s learned defaults remove it.';

let app: Awaited<ReturnType<typeof mount>> | undefined;
let alone: { root: Root; host: HTMLElement } | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  if (alone) {
    await act(async () => alone!.root.unmount());
    alone.host.remove();
    alone = undefined;
  }
});

async function ask() {
  app = await mount();
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'From now on use the strongest model for design', speaker: 'claude' });
  await app.frame({ type: 'answer', text: 'Noted.', learned });
  return app;
}
const cardOf = (host: HTMLElement) => host.querySelector(`[aria-label="${question}"]`);

it('shows one card under an answer that carries a candidate: question, line, days and the three buttons in order', async () => {
  const { host } = await ask();
  const card = cardOf(host)!;
  expect(card.querySelector('strong')!.textContent).toBe(question);
  expect([...card.querySelectorAll('p')].map((line) => [line.className, line.textContent])).toEqual([
    ['', learned.line], ['type-secondary text-muted', 'Said in the conversations of Dec 20 · Dec 24 · Dec 27'],
  ]);
  expect([...card.querySelectorAll('button')].map((button) => [button.textContent, button.className])).toEqual([
    ['This project', 'primary'], ['Every project', ''], ['No', ''],
  ]);
  expect(host.querySelectorAll(`[aria-label="${question}"]`)).toHaveLength(1);
  const answer = [...host.querySelectorAll('.message')].find((message) => message.textContent?.includes('Noted.'))!;
  expect(answer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('shows no card for an answer without a candidate or with a broken one', async () => {
  app = await mount();
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Go', speaker: 'claude' });
  await app.frame({ type: 'answer', text: 'Done.', learned: { id: 'c1' } });
  expect(cardOf(app.host)).toBeNull();
});

it('shows the result at the press, sends no message and leaves the line to the conversation once the server told it', async () => {
  const { host, post, click, frame } = await ask();
  let answer!: (data: unknown) => void;
  post.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await click('This project');
  expect(cardOf(host)).toBeNull();
  expect(host.querySelector('.chat-card[role="status"]')!.textContent).toBe(closed);
  expect(post.mock.calls).toEqual([[path, { action: 'confirm', id: 'c1', scope: 'project' }]]);
  await frame({ type: 'notice', text: closed });
  await act(async () => answer(list({ told: closed })));
  expect(host.querySelector('.chat-card[role="status"]')).toBeNull();
  expect(cardOf(host)).toBeNull();
  expect(host.textContent!.split(closed)).toHaveLength(2);
});

it('sends the other two answers as every project and as a refusal', async () => {
  const first = await ask();
  first.post.mockResolvedValue(list({ told: 'told' }));
  await first.click('Every project');
  expect(first.post.mock.calls[0]).toEqual([path, { action: 'confirm', id: 'c1', scope: 'global' }]);
  expect(first.host.querySelector('.chat-card[role="status"]')!.textContent).toBe('told');
  await first.unmount();
  const second = await ask();
  second.post.mockImplementation(() => new Promise(() => {}));
  await second.click('No');
  expect(second.post.mock.calls[0]).toEqual([path, { action: 'refuse', id: 'c1' }]);
  expect(second.host.querySelector('.chat-card[role="status"]')!.textContent).toBe(`Not a default: "${learned.line}".`);
});

it('returns to its buttons with the reason when the server refuses', async () => {
  const { host, post, click } = await ask();
  const { HttpError } = await import('../../api/transport');
  post.mockRejectedValue(new HttpError(409, { error: 'This project already holds 12 defaults. Remove one first.', reason: 'full' }));
  await click('This project');
  const card = cardOf(host)!;
  expect(card.querySelector('[role="alert"]')!.textContent).toBe('This project already holds 12 defaults. Remove one first.');
  expect(card.querySelectorAll('button:not(:disabled)')).toHaveLength(3);
  expect(host.querySelector('.chat-card[role="status"]')).toBeNull();
});

it('never takes the input box, and stays pressable while a message is sent and a turn works', async () => {
  const { host, frame, post, click } = await ask();
  const box = () => host.querySelector<HTMLTextAreaElement>('textarea')!;
  expect(box().disabled).toBe(false);
  await frame({ type: 'start', text: 'Another request', speaker: 'claude' });
  expect(box().disabled).toBe(false);
  expect(cardOf(host)!.querySelectorAll('button:not(:disabled)')).toHaveLength(3);
  post.mockResolvedValue(list({ told: closed }));
  await click('No');
  expect(post.mock.calls.at(-1)).toEqual([path, { action: 'refuse', id: 'c1' }]);
});

it('has every string in Korean', async () => {
  app = await mount({ language: 'ko' });
  await app.open(roomView);
  await app.frame({ type: 'start', text: '앞으로 디자인은 가장 강한 모델로', speaker: 'claude' });
  await app.frame({ type: 'answer', text: '알겠습니다.', learned });
  const card = app.host.querySelector('[aria-label="이 지시를 기본값으로 둘까요?"]')!;
  expect([...card.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['이 프로젝트', '모든 프로젝트', '아니요']);
  expect(card.textContent).toContain('의 대화에서 말했습니다');
  app.post.mockImplementation(() => new Promise(() => {}));
  await app.click('모든 프로젝트');
  expect(app.host.querySelector('.chat-card[role="status"]')!.textContent)
    .toBe(`모든 프로젝트의 기본값으로 정했습니다: "${learned.line}". 메뉴의 학습된 기본값에서 지울 수 있습니다.`);
});

// A conversation that is opened again: the card comes from the server's list, the closed line from its messages.
async function reopen({ answer, messages = [] as Message[], conversation = 'talk-1', lang = 'en' as Language }: {
  answer: Answer<LearnedList>; messages?: Message[]; conversation?: string; lang?: Language;
}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const ok = async () => answer;
  const actions: DefaultActions = { list: vi.fn(ok), confirm: vi.fn(ok), refuse: vi.fn(ok), remove: vi.fn(ok), keepStyle: vi.fn(ok), refuseStyle: vi.fn(ok), removeStyle: vi.fn(ok) };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  alone = { root, host };
  await act(async () => root.render(<ConversationDefault lang={lang} project="sample" conversation={conversation} messages={messages}
    online actions={actions} />));
  return { host, actions };
}

it('shows the buttons of an unanswered card again when its conversation is opened', async () => {
  const candidates = [{ ...learned, counted: 3, asked: 'talk-1' }, { ...learned, id: 'c2', line: 'Elsewhere', counted: 3, asked: 'talk-2' },
    { ...learned, id: 'c3', line: 'Not asked yet', counted: 2, asked: null }];
  const { host, actions } = await reopen({ answer: { ok: true, data: list({ candidates }) } });
  expect(actions.list).toHaveBeenCalledWith('sample');
  expect(host.querySelectorAll('section')).toHaveLength(1);
  expect(cardOf(host)!.textContent).toContain(learned.line);
  expect(cardOf(host)!.querySelectorAll('button')).toHaveLength(3);
});

it('shows only the closed line of the conversation for an answered card', async () => {
  const { host } = await reopen({ answer: { ok: true, data: list() }, messages: [serverLine(closed)] });
  expect(host.textContent).toBe('');
});

it('shows a waiting style only in its conversation and closes it immediately, restoring it on refusal', async () => {
  const style = { kept: null, waiting: { line: 'Notes · Plain', asked: 'talk-1' } };
  const { host, actions } = await reopen({ answer: { ok: true, data: list({ style }) } });
  const card = () => host.querySelector('[aria-label="Use this writing style in every project?"]');
  expect(card()?.textContent).toContain('Notes · Plain');
  expect([...card()!.querySelectorAll('button')].map((button) => [button.textContent, button.className])).toEqual([['Every project', 'primary'], ['No', '']]);
  let finish!: (answer: Answer<LearnedList>) => void;
  vi.mocked(actions.keepStyle).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => card()!.querySelector('button')!.click());
  expect(card()).toBeNull();
  expect(host.textContent).toContain('Every project now uses this writing style: Notes · Plain.');
  await act(async () => finish({ ok: false, refusal: 'Try again', status: 409 }));
  expect(card()?.textContent).toContain('Try again');
});

it('does not show another conversation’s style and waits for a candidate press to succeed', async () => {
  const style = { kept: null, waiting: { line: 'Notes · Plain', asked: 'talk-1' } };
  const candidates = [{ ...learned, counted: 3, asked: 'talk-1' }];
  const { host, actions } = await reopen({ answer: { ok: true, data: list({ style, candidates }) } });
  expect(cardOf(host)).not.toBeNull();
  expect(host.textContent).not.toContain('Use this writing style');
  let finish!: (answer: Answer<LearnedList>) => void;
  vi.mocked(actions.confirm).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => cardOf(host)!.querySelector('button')!.click());
  expect(host.textContent).not.toContain('Use this writing style');
  await act(async () => finish({ ok: true, data: list({ style }) }));
  expect(host.textContent).toContain('Use this writing style');
});


it('reads the optional style and sends style actions without a candidate id', async () => {
  expect(readLearnedList(list())?.style).toBeUndefined();
  const data = list({ style: { kept: { line: 'Notes · Plain', at: '2026-12-25' }, waiting: null } });
  expect(readLearnedList(data)?.style).toEqual(data.style);
  const post = vi.fn(async (_path: string, _body: unknown) => data);
  const actions = createDefaultActions({ get: vi.fn(), post } as unknown as Pick<Transport, 'get' | 'post'>, async (request, read) => ({ ok: true, data: read(await request())! }));
  await actions.keepStyle('sample'); await actions.refuseStyle('sample'); await actions.removeStyle('sample');
  expect(post.mock.calls.map((call) => call[1])).toEqual([{ action: 'keepStyle' }, { action: 'refuseStyle' }, { action: 'removeStyle' }]);
});

it('lists the kept style first and restores it when removal is refused', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const style = { kept: { line: 'Notes · Plain', at: '2026-12-25' }, waiting: null };
  const data = list({ style, defaults: [{ id: 'd1', line: 'A default', scope: 'project', at: '2026-12-24' }] });
  let finish!: (answer: Answer<LearnedList>) => void;
  const ok = async () => ({ ok: true as const, data });
  const actions: DefaultActions = { list: ok, confirm: ok, refuse: ok, remove: ok, keepStyle: ok, refuseStyle: ok,
    removeStyle: vi.fn(() => new Promise<Answer<LearnedList>>((resolve) => { finish = resolve; })) };
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host); alone = { root, host };
  await act(async () => root.render(<DefaultsSheet lang="en" project="sample" online list={data} actions={actions} />));
  expect([...host.querySelectorAll('li')].map((row) => row.textContent)).toEqual([
    expect.stringContaining('Writing style · Notes · Plain'), expect.stringContaining('A default'),
  ]);
  expect(host.querySelector('li')?.textContent).toContain('Every project');
  expect(host.querySelector('li')?.textContent).toContain('Dec 25');
  await act(async () => host.querySelector('li button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(host.textContent).not.toContain('Writing style');
  await act(async () => finish({ ok: false, refusal: 'Try again', status: 409 }));
  expect(host.textContent).toContain('Writing style · Notes · Plain');
  expect(host.textContent).toContain('Try again');
});
