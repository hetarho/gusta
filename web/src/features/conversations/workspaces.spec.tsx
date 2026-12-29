import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type ServerEvent, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { t, type Key } from '../../i18n/strings';

const words = (lang: 'en' | 'ko') => new Proxy({}, { get: (_all, key) => t(lang, key as Key) }) as Record<Key, string>;
const en = words('en'), ko = words('ko');

const ROOM = { stream: 'room:sample', id: 'sample' };
const LIST = '/api/rooms/sample/workspaces';
const GIGA = 1024 ** 3, DAY = 24 * 60 * 60 * 1000;

/** A room with three conversations. `kept`: what the server says of its workspaces. `refuse`: the removal fails with it. */
async function mount({ language = 'en', refuse }: { language?: string; refuse?: HttpError } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream], { pageSize: 10 });
  const ids = ['First', 'Both', 'Files'].map((name) => server.add(ROOM.stream, [[name, 'Done']], name === 'First'));
  let kept = [
    { conversation: ids[1], bytes: 2.5 * GIGA, age: 3 * DAY, commits: 2, dirty: 1 },
    { conversation: ids[2], bytes: 12 * 1024 ** 2, age: 2 * 60 * 60 * 1000, commits: 0, dirty: 4 },
  ];
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language };
    if (path === '/api/rooms') return [{ id: 'sample', name: 'Sample project', state: 'idle', status: '' }];
    if (path === '/api/notices') return [];
    if (path === LIST) return kept;
    const found = server.get(path);
    if (found === undefined) throw new HttpError(404, null);
    return found;
  });
  const del = vi.fn(async (path: string): Promise<unknown> => {
    if (refuse) throw refuse;
    kept = kept.filter(({ conversation }) => !path.endsWith(`/${conversation}`));
    return { removed: true };
  });
  const values = new Map<string, string>();
  const store = createStore({
    get: get as Transport['get'], post: (async () => null) as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent: (event: ServerEvent) => void, onState) => {
      server.listen(onEvent, onState);
      return () => {};
    },
  }, { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await act(async () => store.navigate(ROOM));
  const press = (target: HTMLElement) => act(async () => target.click());
  const sheet = () => document.querySelector<HTMLElement>('.sheet-backdrop:not([inert]) [role="dialog"]')!;
  await press(host.querySelector<HTMLButtonElement>('.tab-strip [aria-haspopup="dialog"]')!);
  const row = (title: string) => [...sheet().querySelectorAll<HTMLElement>('li')]
    .find((item) => item.querySelector('.past-title')!.textContent === title)!;
  return {
    ids, get, del, press, sheet, row,
    mark: (title: string) => row(title).querySelector('.past-workspace p')?.textContent ?? null,
    button: (title: string, name: string) => [...row(title).querySelectorAll<HTMLButtonElement>('.past-workspace button')]
      .find((entry) => entry.textContent === name)!,
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      document.querySelectorAll('.sheet-backdrop').forEach((node) => node.remove());
      window.history.replaceState(initialHistory, '');
    },
  };
}

let app: Awaited<ReturnType<typeof mount>>;
afterEach(async () => {
  await app.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('marks each conversation whose workspace holds work not landed with its size, its age and what has not landed', async () => {
  app = await mount();
  expect(app.get.mock.calls.filter(([path]) => path === LIST)).toHaveLength(1);
  expect(app.mark('First')).toBeNull();
  expect(app.mark('Both')).toBe(`${en.workspaceKept}2.5 GB3 days agocommits not landed: 2, changed files: 1`);
  expect(app.mark('Files')).toBe(`${en.workspaceKept}12 MB2 hours agochanged files: 4`);
});

it('names the conversation and what is lost, and removes only after the yes', async () => {
  app = await mount();
  await app.press(app.button('Both', en.workspaceRemove));
  const question = app.row('Both').querySelector('[role="group"] p')!.textContent!;
  expect(question).toContain('“Both”');
  expect(question).toContain('commits not landed: 2, changed files: 1');
  // A no changes nothing.
  await app.press(app.button('Both', en.cancel));
  expect(app.del).not.toHaveBeenCalled();
  expect(app.mark('Both')).not.toBeNull();
  await app.press(app.button('Both', en.workspaceRemove));
  await app.press(app.button('Both', en.workspaceRemoveYes));
  expect(app.del.mock.calls).toEqual([[`${LIST}/${app.ids[1]}`]]);
  expect(app.mark('Both')).toBeNull();
  expect(app.mark('Files')).not.toBeNull();
  // The conversation itself stays in the list.
  expect(app.row('Both')).toBeTruthy();
});

it('keeps the mark and shows the server\'s reason when the removal is refused', async () => {
  const reason = '이 대화가 작업 폴더에서 작업 중이거나 답을 기다리고 있습니다. 작업이 끝난 뒤 지우세요.';
  app = await mount({ language: 'ko', refuse: new HttpError(409, { error: reason }) });
  expect(app.mark('Both')).toContain(ko.workspaceKept);
  expect(app.mark('Both')).toContain('커밋 2개');
  await app.press(app.button('Both', ko.workspaceRemove));
  await app.press(app.button('Both', ko.workspaceRemoveYes));
  expect(app.row('Both').querySelector('[role="alert"]')!.textContent).toBe(reason);
  expect(app.mark('Both')).not.toBeNull();
});
