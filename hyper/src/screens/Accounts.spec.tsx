import { afterEach, expect, it } from 'vitest';
import { mount } from '../test/harness';

let app: Awaited<ReturnType<typeof mount>>;
afterEach(() => app.unmount());

const rows = () => [...app.host.querySelectorAll('.chat-scroll li')].map((row) =>
  [...row.querySelectorAll('p')].map((line) => line.textContent));

it('lists each account by tool and label with its sign-in state and usage, and follows account events', async () => {
  const answers = { '/api/accounts': [
    { tool: 'claude', label: 'default', loggedIn: true, usage: 41.6 },
    { tool: 'claude', label: 'work', loggedIn: false, usage: null },
    { tool: 'agy', label: 'default', loggedIn: null, usage: null },
  ] };
  app = await mount({ answers });
  await app.click('Accounts');
  expect(app.host.querySelector('h1')!.textContent).toBe('Accounts');
  expect(rows()).toEqual([
    ['Claude default', 'Signed in · Usage 42%'],
    ['Claude work', 'Signed out · Usage unknown'],
    ['Antigravity default', 'Sign-in unknown · Usage unknown'],
  ]);
  expect(app.host.querySelectorAll('.chat-scroll progress')).toHaveLength(1);

  answers['/api/accounts'] = [{ tool: 'codex', label: 'second', loggedIn: true, usage: 5 }];
  await app.emit({ stream: 'system', kind: 'accounts', data: { switch: { tool: 'codex', from: 'default', to: 'second', project: null } } });
  expect(rows()).toEqual([['Codex second', 'Signed in · Usage 5%']]);
});

it('says when the accounts cannot be read', async () => {
  app = await mount();
  await app.click('Accounts');
  expect(app.host.querySelector('.chat-scroll [role="alert"]')!.textContent).toBe('Could not load the accounts.');
});
