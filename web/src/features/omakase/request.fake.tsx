import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, vi } from 'vitest';
import { App } from '../../App';
import fixture from '../../api/__fixtures__/omakase.json';
import { conversationServer } from '../../api/conversations.fake';
import { roomOmakasePath } from '../../api/omakase';
import { HttpError, lobbyStream, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';

export const ROOM = { stream: 'room:sample', id: 'sample' };
export const path = (answer: string) => `/api/rooms/sample/omakase/${answer}`;
type Fields = Record<string, unknown>;

export let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

export async function mount(first: Fields | null, { external = false, step = 'asking' as string | null } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const discussion = server.add(ROOM.stream, [['Asked', 'Answered']]);
  const other = server.add(ROOM.stream, [['Another question', 'Another answer']]);
  const room = { id: 'sample', name: 'Sample', state: 'working', status: '', omakase: step ? { ...fixture.rooms.asking, conversation: discussion, step, state: step } as Fields | null : null };
  const now = { record: first };
  const posts: { path: string; body: unknown; answer: (record?: Fields) => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  const get = (async (asked: string) => {
    if (asked === '/api/session') return external
      ? { plane: 'external', state: 'active', language: 'en', projects: 'all', lobby: true, minutes: 60 } : { paired: true, language: 'en' };
    if (asked === '/api/rooms') return [{ ...room }];
    if (asked === '/api/notices') return [];
    if (asked === roomOmakasePath('sample')) {
      if (now.record) return now.record;
      throw new HttpError(step ? 500 : 404, null);
    }
    const answer = server.get(asked);
    if (answer === undefined) throw new HttpError(404, null);
    return answer;
  }) as Transport['get'];
  const post = ((asked: string, body: Fields) => !asked.includes('/omakase/') && body.type !== 'send'
    ? Promise.resolve(server.post(asked, body) ?? null)
    : new Promise<unknown>((done, reject) => {
      posts.push({ path: asked, body, answer: (record = {}) => act(async () => done(record)), fail: (error) => act(async () => reject(error)) });
    })) as Transport['post'];
  const store = createStore({
    get, post, del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { server.listen(onEvent, onState); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} calls={{ get, post }} />));
  await act(async () => store.navigate(ROOM));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const card = () => host.querySelector<HTMLElement>('.omakase-request');
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const label = (button: Element) => button.getAttribute('aria-label') ?? (button.querySelector('.pending-button-label') ?? button).textContent;
  const buttons = (within: ParentNode | null) => [...within?.querySelectorAll('button') ?? []];
  return {
    host, store, posts, card, dialog, now, discussion, other,
    stage: () => host.querySelector<HTMLElement>('.handover'),
    live: () => host.querySelector<HTMLElement>('.handover [aria-live="polite"]')!,
    names: () => buttons(card()).map(label),
    parts: () => Object.fromEntries([...card()!.querySelectorAll('section')].map((part) =>
      [part.getAttribute('aria-label'), [...part.querySelectorAll('li, p + p')].map((one) => one.textContent)])),
    decided: () => host.querySelector<HTMLButtonElement>('.omakase-line .omakase-decided'),
    rows: () => [...dialog()!.querySelectorAll('.omakase-decisions > li')].map((row) => [...row.children].map((part) => part.textContent)),
    press: (name: string) => act(async () => buttons(dialog() ?? host).find((button) => label(button) === name)!.click()),
    write: (text: string) => act(async () => {
      const area = (dialog() ?? host).querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }),
    tell: (record: Fields, next: string | null) => act(async () => {
      now.record = record;
      room.omakase = next ? { ...fixture.rooms.asking, conversation: discussion, step: next, state: next } : null;
      server.tell(ROOM.stream, 'omakase', record);
      server.tell('lobby', 'rooms', { id: 'sample' });
    }),
  };
}
