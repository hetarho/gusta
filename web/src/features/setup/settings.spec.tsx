import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { mount, roomView } from '../../test/harness';

const info = {
  policy: { text: 'Use claude, then codex', tools: ['claude', 'codex'], switchAt: 90, source: 'route', warning: null },
  yammyLevel: 'performance',
  tools: [
    { tool: 'claude', available: true, usage: { percent: 42.4, at: new Date(Date.now() - 2 * 3_600_000).toISOString() } },
    { tool: 'codex', available: false, usage: null, usageReason: 'tool-reports-none' },
    { tool: 'agy', available: true, usage: null, usageReason: 'no-report-yet' },
  ],
  levels: ['performance', 'quality', 'design', 'ux', 'product'],
};
const yammy = { key: 'yammy-level', value: 'product', why: 'The request asks what to build next.', current: 'performance' } as const;
const agents = { key: 'agents', value: 'claude only', why: 'Codex is not signed in.', current: 'claude,codex' } as const;

let app: Awaited<ReturnType<typeof mount>>;
afterEach(() => app.unmount());

async function suggest(setting: typeof yammy | typeof agents, view = roomView as { stream: string; id?: string }) {
  app = await mount();
  await app.open(view);
  await app.frame({ type: 'start', text: 'Plan the next step', speaker: 'claude' }, view.stream);
  await app.frame({ type: 'answer', text: 'This needs a different setting.', setting }, view.stream);
}
const reply = (request: number, fields: { result?: unknown; error?: string; saved?: boolean }, stream = roomView.stream) =>
  app.frame({ type: 'setup', request, ...fields }, stream);
const sheet = () => app.host.querySelector<HTMLElement>('[role="dialog"]');
const pressed = () => [...sheet()!.querySelectorAll('[aria-pressed="true"]')].map((button) => button.textContent);

it('shows the suggestion under the answer with the current and suggested values', async () => {
  await suggest(yammy);
  const card = app.host.querySelector('[aria-label="Suggested setting"]')!;
  expect(card.textContent).toContain('Yammy scope Performance → Product');
  expect(card.textContent).toContain('The request asks what to build next.');
  await app.click('Keep');
  expect(app.host.querySelector('[aria-label="Suggested setting"]')).toBeNull();
  expect(app.post).not.toHaveBeenCalled();
});

it('opens the sheet with the suggestion filled in, saves it and shows the saved interpretation', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  expect(app.frames()).toEqual([{ type: 'setup', request: 1000 }]);
  expect(sheet()!.textContent).toContain('Checking tools…');
  await reply(1000, { result: info });
  expect(sheet()!.querySelector('textarea')!.value).toBe('Use claude, then codex');
  expect(pressed()).toEqual(['Product suggested', 'This project']);
  expect(sheet()!.textContent).toContain('Claude Signed in · Usage 42% (2 hours ago)');
  expect(sheet()!.textContent).toContain('Codex Check sign-in or installation · This tool does not report usage.');
  expect(sheet()!.textContent).toContain('Antigravity Signed in · No session has reported usage since sign-in.');
  expect(sheet()!.textContent).toContain('Plan the next step');
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'product', global: false });
  expect(app.frames()).toHaveLength(2);
  await reply(1001, { saved: true, result: { ...info, yammyLevel: 'product' } });
  expect(sheet()!.textContent).toContain('Setting saved');
  expect(sheet()!.textContent).toContain('Tools in order: Claude → Codex');
  expect(sheet()!.textContent).toContain('Switches at 90% usage');
  expect(sheet()!.textContent).toContain('Source: saved interpretation');
  expect(app.frames()[2]).toEqual({ type: 'send', text: 'Plan the next step' });
  expect(app.host.querySelector('[aria-label="Suggested setting"]')).toBeNull();
  await app.click('Done');
  expect(sheet()).toBeNull();
  expect(app.store.getState().drafts[roomView.stream]).toBeUndefined();
});

it('sends a changed policy, its scope and the request to the coordinator as one message', async () => {
  await suggest(agents);
  await app.click('Change and run again');
  await reply(1000, { result: info });
  expect(sheet()!.querySelector('textarea')!.value).toBe('claude only');
  await app.click('All projects');
  await app.click('Save');
  expect(app.frames()).toEqual([
    { type: 'setup', request: 1000 },
    { type: 'send', text: 'Change the agents policy for all projects to: "claude only". Save it with its interpretation, state the interpretation, then continue: Plan the next step' },
  ]);
  expect(sheet()).toBeNull();
});

it('marks the sign-in state of each tool in the agents sheet', async () => {
  await suggest(agents);
  await app.click('Change and run again');
  await reply(1000, { result: info });
  expect([...sheet()!.querySelectorAll('.setup-tools .sign-in-state')]
    .map((mark) => [mark.getAttribute('data-state'), mark.textContent]))
    .toEqual([['in', 'Signed in'], ['out', 'Check sign-in or installation'], ['in', 'Signed in']]);
});

it('returns the request to the composer on Cancel and saves nothing', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: info });
  await app.click('Cancel');
  expect(sheet()).toBeNull();
  expect(app.host.querySelector('textarea')!.value).toBe('Plan the next step');
  expect(app.frames()).toHaveLength(1);
});

it('keeps the sheet open when the CLI refuses or the project has its own value', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(999, { result: info });
  expect(sheet()!.textContent).toContain('Checking tools…');
  await reply(1000, { result: info });
  await app.click('All projects');
  await app.click('Save');
  await reply(1001, { error: 'Stop the current response first.' });
  expect(sheet()!.querySelector('[role="alert"]')!.textContent).toBe('Stop the current response first.');
  await app.click('Save');
  await reply(1002, { saved: true, result: info });
  expect(sheet()!.querySelector('[role="alert"]')!.textContent).toContain('this project has its own value');
  expect(app.frames().filter((frame) => (frame as { type: string }).type === 'send')).toEqual([]);
});

it('saves for all projects only from the lobby', async () => {
  await suggest(yammy, { stream: 'lobby' });
  await app.click('Change and run again');
  await reply(1000, { result: info }, 'lobby');
  expect(app.button('This project')).toBeUndefined();
  await app.click('Save');
  expect(app.post.mock.calls.at(-1)).toEqual(['/api/lobby/frame', { type: 'saveSetup', request: 1001, yammyLevel: 'product', global: true }]);
});

it('closes the sheet and keeps the request when another turn starts', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: info });
  await app.frame({ type: 'start', text: 'From another device', speaker: 'claude' });
  expect(sheet()).toBeNull();
  expect(app.store.getState().drafts[roomView.stream]).toBe('Plan the next step');
});

it('closes on Escape and returns the request when the owner goes back', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await act(async () => sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(sheet()).toBeNull();
  await app.click('Change and run again');
  await act(async () => app.store.navigate(null));
  expect(app.store.getState().sheet).toBeNull();
  expect(app.store.getState().drafts[roomView.stream]).toBe('Plan the next step');
});

const listed = {
  ...info,
  tools: [
    { ...info.tools[0], models: ['opus', 'sonnet'], model: 'opus', names: { opus: 'opus 5.6', sonnet: 'sonnet' },
      own: { model: 'claude-opus-5-6', name: 'opus 5.6' } },
    { ...info.tools[1], models: ['gpt'], model: null },
    { ...info.tools[2], models: [], model: 'difficulty' },
  ],
};
const control = (tool: string) => sheet()!.querySelector<HTMLSelectElement>(`select[aria-label="Model for ${tool}"]`)!;
const offered = (tool: string) => [...control(tool).options].map((option) => [option.value, option.text]);
const choose = (tool: string, value: string) => act(async () => {
  control(tool).value = value;
  control(tool).dispatchEvent(new Event('change', { bubbles: true }));
});

it('shows the saved model choice and disables a tool that cannot take one, with the reason', async () => {
  await suggest(agents);
  await app.click('Change and run again');
  await reply(1000, { result: listed });
  expect(control('Claude').value).toBe('opus');
  expect(offered('Claude')).toEqual([['', "Tool's setting (opus 5.6)"], ['difficulty', 'By difficulty'], ['opus', 'opus 5.6'], ['sonnet', 'sonnet']]);
  expect(control('Claude').disabled).toBe(false);
  expect(control('Codex').disabled).toBe(true);
  expect(control('Codex').parentElement!.textContent).toContain('Sign in to choose a model.');
  expect(control('Antigravity').disabled).toBe(true);
  expect(control('Antigravity').parentElement!.textContent).toContain('This tool lists no model.');
  // By difficulty without a list, GUSTA has no model to pick.
  expect(control('Antigravity').parentElement!.textContent).not.toContain('GUSTA picks the model by the work.');
});

it('lets the own setting of a tool without a list be changed, and by difficulty there names no model', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: { ...listed, tools: listed.tools.map((entry) => ({ ...entry, model: null })) } });
  expect(control('Antigravity').disabled).toBe(false);
  await choose('Antigravity', 'difficulty');
  expect(control('Antigravity').parentElement!.textContent).not.toContain('GUSTA picks the model by the work.');
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'product', global: false, models: { agy: 'difficulty' } });
});

it('sends only the changed model choices, and only on Save', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: listed });
  await choose('Claude', '');
  expect(control('Claude').value).toBe('');
  expect(app.frames()).toHaveLength(1);
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'product', global: false, models: { claude: null } });
});

it('saves a model choice alone and keeps the sheet open when the project keeps its own', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: listed });
  await app.click('Performance current');
  await choose('Claude', 'sonnet');
  await app.click('All projects');
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'performance', global: true, models: { claude: 'sonnet' } });
  await reply(1001, { saved: true, result: listed });
  expect(sheet()!.querySelector('[role="alert"]')!.textContent).toContain('this project has its own value');
});

it('discards a model choice on Cancel', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: listed });
  await choose('Claude', 'sonnet');
  await app.click('Cancel');
  expect(app.frames()).toHaveLength(1);
  await app.click('Change and run again');
  await reply(app.frames().length && (app.frames()[1] as { request: number }).request, { result: listed });
  expect(control('Claude').value).toBe('opus');
});

it('lists the tool’s own setting first and selected, then by difficulty, then the models', async () => {
  await suggest(agents);
  await app.click('Change and run again');
  await reply(1000, { result: { ...listed, tools: listed.tools.map((entry) => ({ ...entry, model: null })) } });
  expect(control('Claude').value).toBe('');
  expect(control('Claude').options[0].text).toBe("Tool's setting (opus 5.6)");
  // Without a model in the payload the setting and the models stand as they are.
  expect(offered('Codex')).toEqual([['', "Tool's setting"], ['difficulty', 'By difficulty'], ['gpt', 'gpt']]);
  expect(sheet()!.textContent).not.toContain('GUSTA picks the model by the work.');
  await choose('Claude', 'difficulty');
  expect(control('Claude').parentElement!.textContent).toContain('GUSTA picks the model by the work.');
});

it.each([
  ['by difficulty', 'opus', 'difficulty', 'difficulty'],
  ['one model', null, 'sonnet', 'sonnet'],
  ['the tool’s own setting', 'difficulty', '', null],
])('saves %s for a tool', async (_, before, picked, sent) => {
  await suggest(agents);
  await app.click('Change and run again');
  const result = { ...listed, tools: listed.tools.map((entry) => entry.tool === 'claude' ? { ...entry, model: before } : entry) };
  await reply(1000, { result });
  expect(control('Claude').value).toBe(before ?? '');
  await app.type('textarea', 'Use claude, then codex');
  await choose('Claude', picked);
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'performance', global: false, models: { claude: sent } });
  await reply(1001, { saved: true, result: { ...result, tools: result.tools.map((entry) => entry.tool === 'claude' ? { ...entry, model: sent } : entry) } });
  expect(sheet()!.textContent).toContain('Setting saved');
});

it('sends no model choice when the choices did not change', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: listed });
  await choose('Claude', 'difficulty');
  await choose('Claude', 'opus');
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'product', global: false });
});

it('shows a saved model the tool no longer lists and what runs instead, and clears it with the tool’s own setting', async () => {
  await suggest(yammy);
  await app.click('Change and run again');
  await reply(1000, { result: { ...listed, tools: listed.tools.map((entry) =>
    entry.tool === 'claude' ? { ...entry, model: 'old', names: { opus: 'opus 5.6', sonnet: 'sonnet', old: 'old 4.0' } }
      : entry.tool === 'agy' ? { ...entry, model: 'flash' } : entry) } });
  expect(control('Claude').value).toBe('old');
  expect(offered('Claude').at(-1)).toEqual(['old', 'old 4.0 (no longer listed)']);
  const note = 'The tool no longer lists this model, so GUSTA picks one by the work.';
  expect(control('Claude').parentElement!.textContent).toContain(note);
  // Without a list nothing says the model is gone, but the choice can still be cleared.
  expect(offered('Antigravity').at(-1)).toEqual(['flash', 'flash']);
  expect(control('Antigravity').parentElement!.textContent).not.toContain(note);
  await choose('Claude', '');
  await choose('Antigravity', '');
  expect(control('Claude').parentElement!.textContent).not.toContain(note);
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'product', global: false, models: { claude: null, agy: null } });
});
