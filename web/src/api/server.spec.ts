// @vitest-environment node
// The fixture holds what the real server answered in test/web-e2e.test.mjs, which writes it.
import { expect, it } from 'vitest';
import { createStore } from '../app/store';
import server from './__fixtures__/server.json';
import { HttpError, routes, systemStream, type ServerEvent, type Transport } from './transport';

async function started() {
  let deliver!: (event: ServerEvent) => void;
  let id = 0;
  const answers: Record<string, unknown> = {
    [routes.session.path]: { paired: true, language: 'en' },
    [routes.rooms.path]: [],
    [routes.notices.path]: [],
    [routes.accounts.path]: server.accounts,
  };
  const store = createStore({
    get: (async (path: string) => answers[path]) as Transport['get'],
    post: (async () => ({})) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  });
  await store.start();
  const emit = (kind: 'accounts', data: unknown) => deliver({ id: ++id, stream: systemStream, kind, data });
  return { store, answers, emit };
}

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
