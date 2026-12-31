// When the running work of a room is read, and how long an answer is shown (WEB-71).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkRead, WorkRow } from '../../api/progress';
import { useOtherWork, WORK_VIEW } from './useOtherWork';

const row = (conversation: string | null, title: string): WorkRow =>
  ({ conversation, title, finished: null, total: null, phase: null, startedAt: null });

let visibility: DocumentVisibilityState;
let end: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(async () => {
  await end?.();
  end = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function mount(read: WorkRead) {
  let titles: (string | null)[] = [];
  let props = { read, roomId: 'room', shown: 'b' as string | null, states: [{ id: 'a', state: 'idle' }], online: true };
  function Probe(now: typeof props) {
    titles = useOtherWork(now).map(({ title }) => title);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const show = (next: Partial<typeof props> = {}) => act(async () => {
    props = { ...props, ...next };
    root.render(<Probe {...props} />);
  });
  end = () => act(async () => root.unmount());
  await show();
  return {
    show, titles: () => titles,
    pass: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }),
    see: (state: DocumentVisibilityState) => act(async () => {
      visibility = state;
      document.dispatchEvent(new Event('visibilitychange'));
    }),
  };
}

it('reads on entering, at each interval and when the state of a conversation changes', async () => {
  const read = vi.fn<WorkRead>(async () => ({ work: [] }));
  const view = await mount(read);
  expect(read).toHaveBeenCalledTimes(1);
  await view.pass(WORK_VIEW.refreshMs - 1);
  expect(read).toHaveBeenCalledTimes(1);
  await view.pass(1);
  expect(read).toHaveBeenCalledTimes(2);
  await view.show({ states: [{ id: 'a', state: 'idle' }] });
  expect(read).toHaveBeenCalledTimes(2);
  await view.show({ states: [{ id: 'a', state: 'working' }] });
  expect(read).toHaveBeenCalledTimes(3);
});

it('reads nothing while the page is hidden or offline, and once when it is seen again', async () => {
  const read = vi.fn<WorkRead>(async () => ({ work: [] }));
  const view = await mount(read);
  await view.see('hidden');
  await view.pass(2 * WORK_VIEW.refreshMs);
  expect(read).toHaveBeenCalledTimes(1);
  await view.see('visible');
  expect(read).toHaveBeenCalledTimes(2);
  await view.show({ online: false });
  await view.pass(2 * WORK_VIEW.refreshMs);
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps the last good answer through failed reads for two minutes and no longer', async () => {
  const read = vi.fn<WorkRead>().mockResolvedValueOnce({ work: [row('a', 'First')] }).mockResolvedValue({ failure: { timeout: false, detail: '' } });
  const view = await mount(read);
  await view.pass(WORK_VIEW.staleMs - 1);
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(view.titles()).toEqual(['First']);
  await view.pass(1);
  expect(view.titles()).toEqual([]);
});

it('leaves out the shown conversation, also right after a change of the tab without a new read', async () => {
  const read = vi.fn<WorkRead>(async () => ({ work: [row('a', 'First'), row('b', 'Second'), row(null, 'Terminal')] }));
  const view = await mount(read);
  expect(view.titles()).toEqual(['First', 'Terminal']);
  await view.show({ shown: 'a' });
  expect(view.titles()).toEqual(['Second', 'Terminal']);
  expect(read).toHaveBeenCalledTimes(1);
});
