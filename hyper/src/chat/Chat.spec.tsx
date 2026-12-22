import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../App';
import { createStore } from '../app/store';
import { HttpError, type HyperEvent, type Transport } from '../api/transport';
import type { ChatFrame } from './reduce';

const project = { id: 'sample', name: 'Sample project' };

async function renderApp(test: (app: {
  host: HTMLDivElement; store: ReturnType<typeof createStore>;
  emit: (event: HyperEvent) => void; frame: (frame: ChatFrame) => Promise<void>;
  post: ReturnType<typeof vi.fn>;
}) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let deliver!: (event: HyperEvent) => void;
  let id = 0;
  const post = vi.fn(async () => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true }
      : path === '/api/notices' ? { notices: [{
        project, kind: 'done', summary: 'Finished a check', links: {
          room: '/room/sample', report: '/report/file', previews: ['https://example.test/preview', 'javascript:alert(1)'],
        },
      }] } : { rooms: [{ ...project, state: 'idle', status: '' }] }) as T,
    post: post as Transport['post'],
    events: (_streams, _id, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<App store={store} />));
    await test({ host, store, emit: (event) => deliver(event),
      frame: async (data) => act(async () => deliver({ id: ++id, stream: 'room:sample', kind: 'frame', data })),
      post });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

it('renders history, streamed text, a plan, approval choices and a fatal error', async () => {
  await renderApp(async ({ host, store, frame, post }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'history', messages: [{ who: 'user', text: 'Earlier message' }] });
    await frame({ type: 'start', text: 'Proceed' });
    await frame({ type: 'progress', text: 'Live response' });
    await frame({ type: 'plan', snapshot: { plan: { steps: ['Verify scope'], completed: 0 } } });
    expect(host.textContent).toContain('Earlier message');
    expect(host.textContent).toContain('Live response');
    expect(host.textContent).toContain('Verify scope');
    await frame({ type: 'answer', text: 'Review the plan', approval: { id: 'proposal' } });
    const approve = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Approve')!;
    await act(async () => approve.click());
    expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'decision', id: 'proposal', approve: true });
    await frame({ type: 'fatal', text: 'Could not continue' });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not continue');
  });
});

it('replaces the composer with the allowed run status fields and posts Stop', async () => {
  await renderApp(async ({ host, store, frame, post }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    const status = { deadline: '2026-12-22T14:20:00Z', step: 'Compare options', saved: 2, held: 1, command: 'private argument' };
    await frame({ type: 'run', state: 'working', status });
    expect(host.querySelector('textarea')).toBeNull();
    const band = host.querySelector('.run-band')!;
    expect(band.textContent).toMatch(/Run in progress.*Until.*Compare options.*Saved 2.*Held 1/);
    expect(band.textContent).not.toContain('private argument');
    await act(async () => band.querySelector('button')!.click());
    expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'stopRun' });
  });
});

it('displays lobby notice links and opens the notice room', async () => {
  await renderApp(async ({ host, store, emit }) => {
    await act(async () => store.navigate({ stream: 'lobby' }));
    const notices = host.querySelector('.notice-list')!;
    expect(notices.textContent).toContain('Sample projectDoneFinished a check');
    expect([...notices.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['Report', 'Preview']);
    await act(async () => emit({ id: 20, stream: 'lobby', kind: 'notice',
      data: { project: null, kind: 'sign-in', summary: 'Sign in on the server' } }));
    expect(notices.textContent).toContain('Sign in on the server');
    await act(async () => notices.querySelector('button')!.click());
    expect(store.getState().view?.id).toBe('sample');
  });
});

it('keeps the draft, shows the 409 status and prevents another send in a busy room', async () => {
  await renderApp(async ({ host, store, post }) => {
    const view = { ...project, stream: 'room:sample' };
    post.mockRejectedValueOnce(new HttpError(409, { state: 'working', status: 'Review in progress' }));
    await act(async () => {
      store.navigate(view);
      store.editDraft(view.stream, 'Keep this');
      await store.send(view);
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Review in progress');
    expect(host.querySelector('textarea')?.value).toBe('Keep this');
    expect(host.querySelector<HTMLButtonElement>('.composer button')?.disabled).toBe(true);
    await act(async () => store.send(view));
    expect(post).toHaveBeenCalledOnce();
  });
});
