import { afterEach, beforeEach, expect, it } from 'vitest';
import { mount } from '../test/harness';

const MOVE = '/api/move';
const UPGRADE = '/api/upgrade';
const starting = { state: 'starting', from: '1.2.0', to: '1.3.0', undo: false };

let answers: Record<string, unknown>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { answers = { [MOVE]: { state: 'idle' } }; });
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers, ...options });
  await app.open({ stream: 'lobby' });
  return app;
}

const card = () => app!.host.querySelector('[aria-label="GUSTA"]');
const step = () => card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label');
/** The server changes its record of the move and tells it on the system stream. */
async function report(data: object) {
  answers[MOVE] = data;
  await app!.emit({ stream: 'system', kind: 'move' as 'owner', data });
}

it.each([
  ['en', 'Migrating your additions', 'Moving to prod. The server is restarting.'],
  ['ko', '추가한 것을 이관하는 중', 'prod로 넘기는 중입니다. 서버를 다시 시작합니다.'],
] as const)('shows the steps of an upgrade and then the restart, without a button, in %s', async (language, migrate, restart) => {
  answers[UPGRADE] = { state: 'running', step: 'migrate', from: '1.2.0', to: '1.3.0' };
  await open({ language });
  expect(step()).toBe(migrate);
  // The record of the upgrade can come after the one of the move.
  await report(starting);
  expect(step()).toBe(restart);
  expect(card()!.querySelectorAll('button')).toHaveLength(0);
});

it('shows no card for a move without an upgrade', async () => {
  await open();
  await report(starting);
  expect(card()).toBeNull();
});

it('asks nothing of a move in an external session', async () => {
  answers['/api/session'] = { plane: 'external', state: 'active', lobby: true, minutes: 240, projects: [] };
  await open();
  await report(starting);
  expect(app!.get.mock.calls.map(([path]) => path)).not.toContain(MOVE);
  expect(app!.store.getState().move).toBeNull();
});
