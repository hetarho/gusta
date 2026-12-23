// @vitest-environment node
// The fixture holds what the real server answered in test/hyper-e2e.test.mjs, which writes it.
import { expect, it } from 'vitest';
import { createStore } from '../app/store';
import server from './__fixtures__/server.json';
import { HttpError, routes, systemStream, type HyperEvent, type Transport } from './transport';

const { project } = server;

async function started() {
  let deliver!: (event: HyperEvent) => void;
  let id = 0;
  const answers: Record<string, unknown> = {
    [routes.session.path]: { paired: true, language: 'en' },
    [routes.rooms.path]: [],
    [routes.notices.path]: [],
    [`${routes.previews.path}?project=${project}`]: server.previews,
    [routes.accounts.path]: server.accounts,
  };
  const store = createStore({
    get: (async (path: string) => answers[path]) as Transport['get'],
    post: (async () => ({})) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  });
  await store.start();
  const emit = (kind: 'previews' | 'accounts', data: unknown) => deliver({ id: ++id, stream: systemStream, kind, data });
  return { store, answers, emit };
}

it('takes the server\'s previews and every change it reports', async () => {
  const { store, answers, emit } = await started();
  const [{ id, name, url }] = server.previews;
  const open = { id, name, url, kind: 'variant', state: 'open' };
  await store.loadPreviews(project);
  expect(store.getState().previews[project]).toEqual([open]);
  expect(store.getState().previewErrors[project]).toBe(false);

  answers[`${routes.previews.path}?project=${project}`] = [];
  expect(server.previewEvents.map((change) => Object.keys(change)[0])).toEqual(['opened', 'failed', 'closed']);
  for (const change of server.previewEvents) emit('previews', change);
  expect(store.getState().previews[project]).toEqual([
    { id, name, kind: 'variant', state: 'closed', reason: 'closed' },
    { name: 'cart-b', state: 'failed', reason: 'The server exited.' },
  ]);
});

it('takes the server\'s accounts and reads them again after an account event', async () => {
  const { store, answers, emit } = await started();
  await store.loadAccounts();
  expect(store.getState()).toMatchObject({ accounts: server.accounts, accountsError: false });

  const changed = server.accounts.slice(0, 1);
  answers[routes.accounts.path] = changed;
  expect(server.accountEvents).toHaveLength(1);
  emit('accounts', server.accountEvents[0]);
  await expect.poll(() => store.getState().accounts).toEqual(changed);
});
