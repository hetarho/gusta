import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../api/transport';
import { EXTERNAL_PAGE } from '../app/store';
import { mount, project } from '../test/harness';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
});

const none = { plane: 'external', state: 'none', language: 'en' };
const waiting = {
  plane: 'external', state: 'waiting', confirm: '482913', minutes: 30, lobby: false, language: 'en',
  projects: [{ id: project.id, name: project.name }],
};

async function openPage(session: object = none) {
  const answers: Record<string, unknown> = { '/api/session': session };
  app = await mount({ answers });
  return { app, answers };
}
const field = () => app!.host.querySelector('input')!;
const submit = () => app!.host.querySelector<HTMLButtonElement>('button')!;
const alert = () => app!.host.querySelector('[role="alert"]')?.textContent;
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const enter = () => act(async () => { field().form!.requestSubmit(); });

it('shows one code field and a button, and nothing else of the server', async () => {
  const { app } = await openPage();
  expect(app.host.querySelectorAll('input')).toHaveLength(1);
  expect(app.host.querySelectorAll('button')).toHaveLength(1);
  expect(app.host.textContent).not.toContain(project.name);
  expect(app.host.textContent).not.toMatch(/pair|room|notice/i);
  expect(app.get.mock.calls.map(([path]) => path)).toEqual(['/api/session']);
  expect(app.post).not.toHaveBeenCalled();

  // Digits only, as many as the contract says.
  await type('12 34-567');
  expect(field().value).toBe('1234567');
  expect(submit().disabled).toBe(true);
  await enter();
  expect(app.post).not.toHaveBeenCalled();
  await type('123456789');
  expect(field().value).toBe('12345678');
  expect(submit().disabled).toBe(false);
});

it('shows the refusal of a wrong code, of too many entries and of a discarded code', async () => {
  const { app } = await openPage();
  const refuse = async (status: number, data: object) => {
    app.post.mockRejectedValueOnce(new HttpError(status, data));
    await type('00000000');
    await enter();
    return alert();
  };
  expect(await refuse(403, { error: 'The code is wrong.', triesLeft: 4 })).toBe('The code is wrong. Tries left: 4');
  expect(await refuse(429, { error: 'Too many entries. Try again in a minute.' }))
    .toBe('Too many entries. Wait a minute, then try again.');
  expect(await refuse(403, { error: 'The code is wrong.', triesLeft: 0 }))
    .toBe('No code can be entered now. Issue a new one on a trusted device.');
});

it('shows the number, the scope and the length while a trusted device decides', async () => {
  const { app, answers } = await openPage();
  vi.useFakeTimers();
  app.post.mockResolvedValueOnce({ confirm: waiting.confirm });
  answers['/api/session'] = waiting;
  await type('12345678');
  await enter();
  expect(app.post).toHaveBeenCalledWith('/api/external/enter', { code: '12345678' });
  const text = app.host.textContent!;
  for (const part of ['482913', 'Scope: Sample project', 'Ends 30 minutes after the last use.', 'The lobby’s conversation is not readable.',
    'Approve on a trusted device only if it shows the same number.']) expect(text).toContain(part);
  expect(app.host.querySelector('input, button')).toBeNull();

  const reads = () => app.get.mock.calls.filter(([path]) => path === '/api/session').length;
  const before = reads();
  await act(() => vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs));
  expect(reads()).toBe(before + 1);

  // Refused or unanswered: back to an empty code field, and no more asking.
  answers['/api/session'] = none;
  await act(() => vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs));
  expect(app.host.textContent).toContain('The request ended without approval.');
  expect(field().value).toBe('');
  await act(() => vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs * 3));
  expect(reads()).toBe(before + 2);
});

it('goes to home when the request is approved', async () => {
  vi.useFakeTimers();
  const { app, answers } = await openPage(waiting);
  answers['/api/session'] = { ...waiting, state: 'active', endsAt: '2026-01-05T00:30:00.000Z' };
  await act(() => vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs));
  expect(app.host.querySelector('#rooms-heading')).not.toBeNull();
});
