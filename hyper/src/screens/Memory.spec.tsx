import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { HttpError } from '../api/transport';
import { mountAccounts } from '../features/accounts/fixture';

let app: Awaited<ReturnType<typeof mountAccounts>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

const fact = { id: 'f1', kind: 'memory', title: 'Server name', text: '<b>Called</b> home.', at: '2026-03-05T12:00:00Z', from: 3 };
const steps = { id: 'p1', kind: 'procedure', title: 'Renew a certificate', text: '1. Ask\n2. Check', at: '2026-04-06T12:00:00Z', from: 4 };

/** Opens the view. `memory` answers its route at read time; without it the route is missing. */
async function open(memory?: { entries: unknown[] }) {
  const view = app = await mountAccounts();
  const served = view.get.getMockImplementation()!;
  view.get.mockImplementation(async (path) => path === '/api/memory' && memory ? memory : served(path));
  await view.home();
  await view.click('Settings');
  await view.click('Memory and procedures');
  return view;
}
const group = (name: string) => app!.host.querySelector(`section[aria-label="${name}"]`)!;
const titles = (name: string) => [...group(name).querySelectorAll('summary strong')].map(({ textContent }) => textContent);

it('lists both groups with title and date, and shows an opened text as text', async () => {
  await open({ entries: [fact, steps] });
  expect(titles('Memory')).toEqual(['Server name']);
  expect(titles('Procedures')).toEqual(['Renew a certificate']);
  expect(group('Memory').querySelector('summary span')!.textContent).toBe('Mar 5, 2026');
  const details = group('Memory').querySelector('details')!;
  expect(details.open).toBe(false);
  await act(async () => details.querySelector('summary')!.click());
  expect(details.open).toBe(true);
  expect(details.querySelector('p')!.textContent).toBe(fact.text);
  expect(details.querySelector('b')).toBeNull();
});

it('asks before deleting, keeps a refused entry and removes a confirmed one', async () => {
  const memory = { entries: [fact] };
  const view = await open(memory);
  await view.click('Delete');
  expect(view.dialog()!.textContent).toContain('Delete this entry for good?');
  expect(view.del).not.toHaveBeenCalled();

  view.del.mockRejectedValueOnce(new HttpError(500, { error: 'The entry is locked.' }));
  await view.answer('Delete');
  expect(view.del).toHaveBeenCalledExactlyOnceWith('/api/memory/f1');
  expect(view.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The entry is locked.');
  expect(titles('Memory')).toEqual(['Server name']);

  view.del.mockImplementationOnce(async () => { memory.entries = []; return {}; });
  await view.answer('Delete');
  expect(view.dialog()).toBeNull();
  expect(titles('Memory')).toEqual([]);
});

it('says that nothing is saved yet', async () => {
  await open({ entries: [] });
  expect(group('Memory').textContent).toContain('Nothing is saved yet.');
  expect(group('Procedures').textContent).toContain('Nothing is saved yet.');
});

it('shows a missing route as unavailable, not as empty', async () => {
  const view = await open();
  expect(view.host.textContent).toContain('This server has no memory view.');
  expect(view.host.textContent).not.toContain('Nothing is saved yet.');
});

it('disables delete while the connection is lost, also in the open question', async () => {
  const view = await open({ entries: [fact] });
  await view.click('Delete');
  await view.connect('lost');
  expect(view.button('Delete')!.disabled).toBe(true);
  expect([...view.dialog()!.querySelectorAll('button')].map(({ disabled }) => disabled)).toEqual([false, true]);
});

it('dims the entry and keeps it until deletion is confirmed or refused', async () => {
  const view = await open({ entries: [fact] });
  let reject!: (error: Error) => void;
  view.del.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await view.click('Delete');
  await view.answer('Delete');
  const row = group('Memory').querySelector('li')!;
  expect(row.classList.contains('text-muted')).toBe(true);
  expect(titles('Memory')).toEqual(['Server name']);
  const pending = view.dialog()!.querySelector<HTMLButtonElement>('[aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  await act(async () => reject(new HttpError(500, { error: 'Entry is locked.' })));
  expect(row.classList.contains('text-muted')).toBe(false);
  expect(view.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Entry is locked.');
});
