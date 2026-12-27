import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../api/transport';
import { mountAccounts } from '../features/accounts/fixture';
import { clockLabel, resetLabel, tables, usageLabel } from '../i18n/strings';
import { mount } from '../test/harness';

let app: { unmount: () => Promise<void> } & Pick<Awaited<ReturnType<typeof mount>>, 'host'>;
afterEach(() => app.unmount());

const rows = () => [...app.host.querySelectorAll('.chat-scroll li')].map((row) =>
  [...row.querySelectorAll('p')].map((line) => line.textContent));

it('lists each account with its identifier, sign-in state and usage, and follows account events', async () => {
  const answers: Record<string, unknown> = { '/api/accounts': [
    { tool: 'claude', label: 'default', identifier: 'owner@example.test', loggedIn: true, usage: 41.6, usageAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    { tool: 'claude', label: 'work', identifier: null, loggedIn: false, usage: null, usageReason: 'no-report-yet' },
    { tool: 'agy', label: 'default', loggedIn: null, usage: null, usageReason: 'tool-reports-none' },
  ] };
  const view = await mount({ answers });
  app = view;
  await view.click('Accounts');
  expect(app.host.querySelector('h1')!.textContent).toBe('Accounts');
  expect(rows()).toEqual([
    ['Claude default', 'owner@example.test', 'Signed in · Usage 42% · 58% left (5 minutes ago)'],
    ['Claude work', 'Signed out · No session has reported usage since sign-in.'],
    ['Antigravity default', 'Sign-in unknown · This tool does not report usage.'],
  ]);
  expect(app.host.querySelectorAll('.chat-scroll [role="progressbar"]')).toHaveLength(1);
  expect(app.host.textContent).not.toContain('Usage unknown');

  answers['/api/accounts'] = [{ tool: 'codex', label: 'second', identifier: null, loggedIn: true, usage: 5 }];
  await view.emit({ stream: 'system', kind: 'accounts', data: { switch: { tool: 'codex', from: 'default', to: 'second', project: null } } });
  expect(rows()).toEqual([['Codex second', 'Signed in · Usage 5% · 95% left']]);
});

it('shows the used share, the share left and the reset time of a figure, in both languages', async () => {
  const usageAt = new Date(Date.now() - 5 * 60_000).toISOString(), usageResetAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const accounts = [
    { tool: 'codex', label: 'default', loggedIn: true, usage: 63.6, usageAt, usageResetAt },
    { tool: 'codex', label: 'spare', loggedIn: true, usage: 5, usageAt },
    { tool: 'codex', label: 'never', loggedIn: true, usage: null, usageReason: 'tool-reports-none' as const, usageAt: undefined, usageResetAt: undefined },
  ];
  const reset = (lang: 'en' | 'ko') => clockLabel(lang, new Date(usageResetAt), { month: 'numeric', day: 'numeric' });
  const view = await mountAccounts({ accounts });
  app = view;
  expect(rows()).toEqual([
    ['Codex default', 'Signed in · Usage 64% · 36% left (5 minutes ago)', `resets ${reset('en')} · in 3 days`],
    ['Codex spare', 'Signed in · Usage 5% · 95% left (5 minutes ago)'],
    ['Codex never', 'Signed in · This tool does not report usage.'],
  ]);
  // The bar stays the used share.
  expect([...app.host.querySelectorAll('.chat-scroll [role="progressbar"]')].map((bar) => bar.getAttribute('aria-valuenow'))).toEqual(['63.6', '5']);
  const now = Date.now();
  expect(resetLabel('ko', usageResetAt, now)).toBe(`${reset('ko')} 초기화 · 3일 후`);
  expect(resetLabel('ko', new Date(now + 5 * 3_600_000 + 1000).toISOString(), now)).toMatch(/초기화 · 5시간 후$/);
  expect(resetLabel('ko', new Date(now - 1000).toISOString(), now)).toMatch(/초기화$/);
  expect(resetLabel('ko', undefined, now)).toBe('');
  expect(accounts.map(({ usage, usageAt: at, usageReason: reason }) =>
    usageLabel('ko', { percent: usage, at, reason, left: true }, now))).toEqual([
    '사용량 64% · 36% 남음 (5분 전)',
    '사용량 5% · 95% 남음 (5분 전)',
    '이 도구는 사용량을 알려 주지 않습니다.',
  ]);
});

it('marks each sign-in state by its word and state, and emphasizes sign-in on a signed-out account only', async () => {
  const view = await mountAccounts({ accounts: [
    { tool: 'claude', label: 'default', loggedIn: true, usage: null },
    { tool: 'claude', label: 'work', loggedIn: false, usage: null },
    { tool: 'agy', label: 'default', loggedIn: null, usage: null },
  ] });
  app = view;
  const found = [...app.host.querySelectorAll('.chat-scroll li')];
  expect(found.map((row) => {
    const mark = row.querySelector('.sign-in-state')!;
    return [mark.getAttribute('data-state'), mark.textContent];
  })).toEqual([['in', 'Signed in'], ['out', 'Signed out'], ['unknown', 'Sign-in unknown']]);
  expect(found.map((row) => [...row.querySelectorAll('.chat-actions button')]
    .map((button) => [button.textContent, button.classList.contains('primary')]))).toEqual([
    [['Sign in', false], ['Remove', false]],
    [['Sign in', true], ['Remove', false]],
    [['Sign in', false], ['Remove', false]],
  ]);
});

it('says when the accounts cannot be read', async () => {
  const view = await mount();
  app = view;
  await view.click('Accounts');
  expect(app.host.querySelector('.chat-scroll [role="alert"]')!.textContent).toBe('Could not load the accounts.');
});

const listed = [
  { tool: 'claude', label: 'default', identifier: 'owner@example.test', loggedIn: true, usage: null },
  { tool: 'codex', label: 'default', identifier: null, loggedIn: true, usage: null },
];

it('adds an account of a listed tool and shows the refusal of the server', async () => {
  const view = await mountAccounts({ accounts: listed });
  app = view;
  const form = app.host.querySelector('form')!;
  expect([...form.querySelectorAll('[aria-pressed]')].map((tool) => tool.textContent)).toEqual(['Claude', 'Codex']);
  expect(view.button('Add')!.disabled).toBe(true);

  await view.click('Codex');
  await view.type('form input', 'work');
  view.post.mockRejectedValueOnce(new HttpError(400, { error: 'Codex holds one account.' }));
  await view.click('Add');
  expect(view.post).toHaveBeenLastCalledWith('/api/accounts', { tool: 'codex', label: 'work' });
  expect(form.querySelector('[role="alert"]')!.textContent).toBe('Codex holds one account.');
  expect(view.field().value).toBe('work');

  view.server.accounts = [...listed, { tool: 'codex', label: 'work', loggedIn: false, usage: null }];
  await view.click('Add');
  expect(form.querySelector('[role="alert"]')).toBeNull();
  expect(view.field().value).toBe('');
  expect(rows()).toHaveLength(3);
});

it('asks inside the page before it removes an account', async () => {
  const view = await mountAccounts({ accounts: listed });
  app = view;
  const native = vi.fn();
  vi.stubGlobal('confirm', native);

  await view.click('Remove Claude default');
  expect(view.dialog()!.textContent).toContain('Remove this account?');
  await view.answer('Cancel');
  expect(view.dialog()).toBeNull();
  await view.click('Remove Claude default');
  await act(async () => view.dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(view.dialog()).toBeNull();
  expect(view.del).not.toHaveBeenCalled();

  await view.click('Remove Claude default');
  view.del.mockRejectedValueOnce(new HttpError(400, { error: 'The default account stays.' }));
  await view.answer('Remove');
  expect(view.del).toHaveBeenLastCalledWith('/api/accounts/claude/default');
  expect(view.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The default account stays.');

  view.server.accounts = listed.slice(1);
  await view.answer('Remove');
  expect(view.dialog()).toBeNull();
  expect(rows()).toHaveLength(1);
  expect(native).not.toHaveBeenCalled();
});

it('refreshes every account with one request, shows that it runs and marks a failed read', async () => {
  const before = [
    { tool: 'claude', label: 'default', loggedIn: true, usage: 20 },
    { tool: 'codex', label: 'default', loggedIn: true, usage: 63 },
  ];
  const view = await mountAccounts({ accounts: before });
  app = view;
  const button = view.button('Refresh usage')!;
  // The theme gives a button of `.chat-actions` its 44 px target (theme.spec.ts).
  expect(button.parentElement!.classList.contains('chat-actions')).toBe(true);
  expect(Object.values(tables).map((table) => [table.refreshUsage, table.usageReadFailed, table.refreshUsageFailed].every(Boolean))).toEqual([true, true]);

  let answer!: (rows: unknown) => void;
  view.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await view.click('Refresh usage');
  await act(async () => button.click());
  expect(view.post.mock.calls).toEqual([['/api/accounts/refresh', {}]]);
  expect([button.disabled, button.getAttribute('aria-busy')]).toEqual([true, 'true']);

  await act(async () => answer([{ ...before[0], usage: 35 }, { ...before[1], usageReadFailed: true }]));
  expect([button.disabled, button.getAttribute('aria-busy')]).toEqual([false, null]);
  expect(rows()).toEqual([
    ['Claude default', 'Signed in · Usage 35% · 65% left'],
    ['Codex default', 'Signed in · Usage 63% · 37% left', 'Could not read the usage. What is shown is from before.'],
  ]);

  view.post.mockRejectedValueOnce(new HttpError(500, null));
  await view.click('Refresh usage');
  expect(button.parentElement!.querySelector('[role="alert"]')!.textContent).toBe('Could not refresh the usage. Try again.');
  expect(rows()).toHaveLength(2);
  expect(rows()[1]).toContain('Signed in · Usage 63% · 37% left');
});
