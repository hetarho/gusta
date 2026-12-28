import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HttpError } from '../api/transport';
import { mount } from '../test/harness';

const MOVE = '/api/move';
const lobbyTalk = { project: null, conversation: { id: 'a', title: 'Add a clock' } };
const roomTalk = { project: { id: 'sample', name: 'Sample project' }, conversation: { id: 'b', title: '' } };
const moveOf = (state: string, conversations: object[] = [lobbyTalk, roomTalk]) =>
  ({ state, from: '1.2.0', to: '1.3.0', undo: false, conversations });
const names = 'Lobby “Add a clock”, Sample project';
const line = `The move to 1.3.0 waits. Prod moves when these answers end: ${names}.`;

let answers: Record<string, unknown>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { answers = { [MOVE]: moveOf('waiting') }; });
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
/** The server changes its record and tells it on the system stream. */
async function report(data: object) {
  answers[MOVE] = data;
  await app!.emit({ stream: 'system', kind: 'move' as 'owner', data });
}

it.each(['starting', 'idle'])('shows which conversations a move waits for, until it is %s', async (state) => {
  await open();
  expect(card()!.textContent).toContain(line);
  // A move back has no upgrade: there is nothing else to close.
  expect([...card()!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Move now']);
  await report(state === 'idle' ? { state } : moveOf(state));
  expect(card()).toBeNull();
});

it('says it in the place of the upgrade’s progress, once', async () => {
  answers['/api/upgrade'] = { state: 'moving', from: '1.2.0', to: '1.3.0', waits: 'answer' };
  await open();
  expect(card()!.textContent!.split(line)).toHaveLength(2);
  expect(card()!.textContent).not.toContain('open answers');
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe(line);
  await report(moveOf('starting'));
  expect(card()!.textContent).toContain('Moving to prod. The server is restarting.');
  expect(card()!.textContent).not.toContain('Move now');
});

it('asks once more before it sends, and keeps the move waiting on cancel', async () => {
  await open();
  await app!.click('Move now');
  expect(card()!.textContent).toContain(`Moving now cuts the answers of ${names}.`);
  expect(app!.post).not.toHaveBeenCalled();
  await app!.click('Cancel');
  expect(app!.post).not.toHaveBeenCalled();
  expect(card()!.textContent).toContain(line);

  await app!.click('Move now');
  app!.post.mockImplementationOnce(async () => (answers[MOVE] = moveOf('starting')));
  await app!.click('Cut and move now');
  expect(app!.post.mock.calls).toEqual([[MOVE, {}]]);
  expect(card()).toBeNull();
});

it('shows the press at once and takes it back with the reason', async () => {
  await open();
  let refuse!: (error: unknown) => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
  await app!.click('Move now');
  await app!.click('Cut and move now');
  const button = () => card()!.querySelector<HTMLButtonElement>('button')!;
  expect(button().disabled).toBe(true);
  expect(button().textContent).toContain('In progress');
  await act(async () => refuse(new HttpError(500, { error: 'The disk is full.' })));
  expect(button().disabled).toBe(false);
  expect(button().textContent).toBe('Move now');
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('Could not move now.The disk is full.');
});

it('speaks Korean', async () => {
  await open({ language: 'ko' });
  expect(card()!.textContent).toContain('1.3.0 버전으로 넘기기를 기다립니다.');
  expect(card()!.textContent).toContain('로비 “Add a clock”, Sample project');
  await app!.click('지금 넘기기');
  expect(card()!.textContent).toContain('답이 끊깁니다');
  expect(app!.button('끊고 지금 넘기기')).toBeDefined();
});

it('shows an external session nothing of a move and asks nothing of one', async () => {
  answers['/api/session'] = { plane: 'external', state: 'active', lobby: true, minutes: 240, projects: [] };
  await open();
  await report(moveOf('waiting'));
  expect(app!.host.textContent).not.toContain('waits');
  expect(app!.button('Move now')).toBeUndefined();
  expect(app!.get.mock.calls.map(([path]) => path)).not.toContain(MOVE);
  expect(app!.store.getState().move).toBeNull();
});
