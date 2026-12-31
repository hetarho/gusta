// Mounts the whole client on a fake transport for component specs.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { vi } from 'vitest';
import { App } from '../App';
import { HttpError, type Connection, type ServerEvent, type Transport } from '../api/transport';
import type { ClientBuild } from '../app/client-build';
import { createStore } from '../app/store';
import type { ChatFrame } from '../chat/reduce';
import type { FileUploader } from '../features/attach/file';
import type { ImagePreparer } from '../features/attach/image';
import type { Speech } from '../features/voice/speech';

export const project = { id: 'sample', name: 'Sample project' };
export const roomView = { ...project, stream: 'room:sample' };

/** Presses a tab by the name it shows. */
export async function pressTab(host: Element, name: string) {
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === name);
  if (!tab) throw new Error(`There is no tab "${name}".`);
  await act(async () => tab.click());
}

/** Opens the lobby's Settings on the tab with this name, also for a spec that mounts the client on its own transport. */
export async function openSettings({ host, store }: { host: Element; store: Pick<ReturnType<typeof createStore>, 'navigate'> }, tab: string) {
  await act(async () => store.navigate({ stream: 'settings', screen: 'settings' }));
  await pressTab(host, tab);
}

export async function mount({ answers = {}, language = 'en', storage, prepare, upload, speech, client,
  rooms = [{ ...project, state: 'idle', status: '' }] }: {
  /** Replies of GET routes by path, read at request time. */
  answers?: Record<string, unknown>;
  language?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  prepare?: ImagePreparer;
  upload?: FileUploader;
  speech?: Speech;
  client?: ClientBuild;
  rooms?: unknown[];
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let deliver!: (event: ServerEvent) => void;
  let connection!: (state: Connection) => void;
  let id = 0;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (Object.hasOwn(answers, path)) return answers[path];
    if (path === '/api/session') return { paired: true, language };
    if (path === '/api/rooms') return rooms;
    if (path === '/api/notices') return [];
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const del = vi.fn(async (_path: string): Promise<unknown> => { throw new HttpError(404, null); });
  const store = createStore({
    get: get as Transport['get'],
    post: post as Transport['post'],
    del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; connection = onState; onState('online'); return () => {}; },
  }, storage, { prepare, upload, client, clock: () => 1000 });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} speech={speech} />));

  const emit = (event: { stream: string; kind: ServerEvent['kind']; data: unknown }) =>
    act(async () => deliver({ ...event, id: ++id } as ServerEvent));
  const button = (name: string) => [...host.querySelectorAll('button')]
    .find((element) => element.getAttribute('aria-label') === name || element.textContent === name);
  /** Presses a row of the room's menu. */
  async function fromMenu(name: string) {
    await act(async () => button('Room menu')!.click());
    const row = [...document.querySelectorAll('.menu-name')].find((element) => element.textContent === name);
    if (!row) throw new Error(`The room menu has no row "${name}".`);
    await act(async () => row.closest('button')!.click());
  }
  return {
    host, store, get, post, del, emit, button, fromMenu,
    connect: (state: Connection) => act(async () => connection(state)),
    frame: (data: ChatFrame, stream = roomView.stream) => emit({ stream, kind: 'frame', data }),
    open: (view = roomView as Parameters<typeof store.navigate>[0]) => act(async () => store.navigate(view)),
    async click(name: string) {
      const target = button(name);
      if (!target) throw new Error(`There is no button "${name}".`);
      await act(async () => target.click());
    },
    async type(selector: string, value: string) {
      const field = host.querySelector<HTMLTextAreaElement>(selector)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    /** The frames posted so far, in order. */
    frames: () => post.mock.calls.map(([, body]) => body),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      window.history.replaceState(initialHistory, '');
      vi.unstubAllGlobals();
    },
  };
}
