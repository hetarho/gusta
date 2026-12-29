import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../App';
import { spokenParts } from '../features/voice/speech';
import { LobbyRecord } from '../screens/Lobby';
import { createStore } from '../app/store';
import { HttpError, type RoomState, type ServerEvent, type Transport } from '../api/transport';
import { emptyConversation, reduceConversation, type ChatFrame } from './reduce';
import { mount, roomView } from '../test/harness';
import { COPIED_MS } from './format';
import { timeOfDay } from './Messages';

const project = { id: 'sample', name: 'Sample project' };

async function renderApp(test: (app: {
  host: HTMLDivElement; store: ReturnType<typeof createStore>;
  emit: (event: ServerEvent) => void; frame: (frame: ChatFrame) => Promise<void>;
  post: ReturnType<typeof vi.fn>;
}) => Promise<void>, roomState: RoomState = 'idle') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let deliver!: (event: ServerEvent) => void;
  let id = 0;
  const post = vi.fn(async () => ({}));
  const storedNotice = {
    id: 12, at: '2026-12-22T14:00:00Z', stream: 'lobby', kind: 'notice',
    data: {
      project, kind: 'done', summary: 'Finished a check', links: {
        room: '/room/sample', report: 'spec/reports/result.md',
        previews: ['https://example.test/preview', 'javascript:alert(1)'],
      },
    },
  } as const;
  const store = createStore({
    get: async <T,>(path: string) => {
      // A server with no progress route.
      if (path === '/api/rooms/sample/progress') throw new HttpError(404, null);
      return (path === '/api/session' ? { paired: true }
        : path === '/api/notices' ? [storedNotice]
          : { rooms: [{ ...project, state: roomState, status: 'Previous progress' }] }) as T;
    },
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  });
  const initialHistory = window.history.state;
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
    window.history.replaceState(initialHistory, '');
    vi.unstubAllGlobals();
  }
}

// The notice panel is rendered outside the app's own element.
const noticeLine = () => [...document.querySelectorAll('button')]
  .find(({ textContent }) => textContent === 'Past notices' || /^\d+ Room notices$/.test(textContent ?? ''));
const noticePanel = () => document.querySelector<HTMLElement>('.notice-backdrop:not([inert]) [role="dialog"][aria-label="Room notices"]');
const panelButton = (name: string) => [...noticePanel()!.querySelectorAll('button')]
  .find(({ textContent, ariaLabel }) => textContent === name || ariaLabel === name)!;
/** Opens the panel's list of every notice, each of them whole. */
async function openNotices() {
  await act(async () => noticeLine()!.click());
  await act(async () => noticePanel()!.querySelector<HTMLElement>('[role="tab"]:last-child')!.click());
  await act(async () => noticePanel()!.querySelectorAll<HTMLElement>('.notice-row').forEach((row) => row.click()));
  return noticePanel()!;
}

const openStatus = (host: HTMLElement) => act(async () => host.querySelector<HTMLButtonElement>('.status-open')!.click());
/** The plan in the sheet of the status. */
const planCard = () => document.body.querySelector('[role="dialog"] [aria-label="Plan"]')!;
const planLines = () => [...planCard().querySelectorAll('.plan-steps > li')].map((li) => li.textContent);
const planFills = () => [...planCard().querySelectorAll<HTMLElement>('[role="progressbar"] > * > *')];
/** Of each part of the plan's bar: its share of the width, and how much of it is filled in percent. */
const planParts = () => planFills().map((fill) => [Number(fill.parentElement!.style.flexGrow), parseFloat(fill.style.width)]);

it('renders history, streamed text, a plan, approval choices and a fatal error', async () => {
  await renderApp(async ({ host, store, frame, post }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'history', messages: [{ who: 'user', text: 'Earlier message' }] });
    await frame({ type: 'start', text: 'Proceed' });
    await frame({ type: 'progress', text: 'Live response' });
    await frame({ type: 'plan', snapshot: { plan: { steps: ['Verify scope'], completed: 0 } } });
    expect(host.textContent).toContain('Earlier message');
    expect(host.textContent).toContain('Live response');
    await openStatus(host);
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Verify scope');
    await frame({ type: 'answer', text: '', approval: { id: 'proposal', preview: 'Reply to question\nOption A' } });
    const preview = host.querySelector('.approval-preview')!;
    expect(preview.textContent).toBe('Reply to question\nOption A');
    const approve = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Approve')!;
    await act(async () => approve.click());
    expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'decision', id: 'proposal', approve: true });
    await frame({ type: 'fatal', text: 'Could not continue' });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not continue');
  });
});

it.each([['Approve', true], ['Decline', false]] as const)('keeps %s pending until confirmation and restores it on refusal', async (label, choice) => {
  await renderApp(async ({ host, store, frame, post }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'answer', text: '', approval: { id: 'proposal', preview: 'Review' } });
    let reject!: (reason: Error) => void;
    post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const selected = [...host.querySelectorAll<HTMLButtonElement>('.chat-card .chat-actions button')].find((button) => button.textContent === label)!;
    const buttons = [...selected.closest('.chat-actions')!.querySelectorAll('button')];
    await act(async () => selected.click());
    expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'decision', id: 'proposal', approve: choice });
    expect(selected.getAttribute('aria-busy')).toBe('true');
    expect(selected.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(selected.querySelector('[role="status"]')?.textContent).toContain('In progress');
    expect(buttons.every((button) => button.disabled)).toBe(true);
    await act(async () => reject(new HttpError(409, { error: 'Please try again.' })));
    expect(selected.getAttribute('aria-busy')).toBeNull();
    expect(buttons.every((button) => !button.disabled)).toBe(true);
    expect(host.textContent).toContain('Please try again.');
  });
});

it.each(['after', 'before'])('takes an answer again when a notice refuses the approval %s the server took it', async (order) => {
  const app = await mount({ rooms: [{ ...project, state: 'locked', status: '' }] });
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'run', state: 'working', status: { step: 'Compare options' } });
    await app.frame({ type: 'answer', text: '', approval: { id: 'proposal', preview: 'Review' } });
    let taken!: (value: unknown) => void;
    app.post.mockImplementationOnce(() => new Promise((resolve) => { taken = resolve; }));
    const buttons = [...app.host.querySelectorAll<HTMLButtonElement>('.chat-card .chat-actions button')]
      .filter(({ textContent }) => textContent === 'Approve' || textContent === 'Decline');
    const [approve, decline] = buttons;
    await act(async () => approve.click());
    const notice = () => app.frame({ type: 'notice', text: 'Approve after the run ends, or cancel the proposal.' });
    if (order === 'before') await notice();
    await act(async () => taken({}));
    if (order === 'after') {
      expect(approve.getAttribute('aria-busy')).toBe('true');
      expect(decline.disabled).toBe(true);
      await notice();
    }
    expect(approve.getAttribute('aria-busy')).toBeNull();
    expect(buttons.map(({ disabled }) => disabled)).toEqual([false, false]);
    expect(app.host.textContent).toContain('or cancel the proposal.');
    await act(async () => decline.click());
    expect(app.frames()).toEqual([
      { type: 'decision', id: 'proposal', approve: true }, { type: 'decision', id: 'proposal', approve: false },
    ]);
  } finally {
    await app.unmount();
  }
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
    await frame({ type: 'run', state: 'ended', summary: {
      saved: [{ title: 'First proposal' }], held: [{ item: 1 }], limit: 'claude 15:45',
    } });
    expect(host.querySelector('.run-summary')?.textContent).toMatch(/Run ended.*Saved 1.*First proposal.*Held 1.*Usage limit until claude 15:45/);
    expect(host.querySelector('textarea')).not.toBeNull();
    await frame({ type: 'start', text: 'Next turn' });
    expect(host.querySelector('.run-summary')).toBeNull();
    expect(store.getState().conversations['room:sample'].report?.saved).toEqual([{ title: 'First proposal' }]);
  });
});

it('displays lobby notice links and opens the notice room', async () => {
  await renderApp(async ({ host, store, emit }) => {
    await act(async () => store.navigate({ stream: 'lobby' }));
    const notices = await openNotices();
    const entries = () => [...notices.querySelectorAll('li')];
    expect(entries()[0].textContent).toContain('Sample projectDone');
    expect(entries()[0].textContent).toContain('Finished a check');
    expect([...notices.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['Open']);
    expect(notices.querySelector('a')?.target).toBe('_blank');
    expect(notices.querySelector('a')?.rel).toBe('noopener noreferrer');
    expect([...notices.querySelectorAll('.notice-links button')].map((button) => button.textContent)).toEqual(['Open room']);
    expect(store.getState().notices[0].id).toBe(12);
    await act(async () => {
      emit({ id: 12, stream: 'lobby', kind: 'notice',
        data: { project, kind: 'done', summary: 'Finished a check', at: '2026-12-22T14:00:00Z' } });
      emit({ id: 20, stream: 'lobby', kind: 'notice',
        data: { project: null, kind: 'sign-in', summary: 'Sign in on the server', at: '2026-12-22T14:01:00Z' } });
    });
    expect(entries().map((entry) => entry.querySelector('strong')?.textContent)).toEqual([undefined, 'Sample project']);
    expect(entries()[0].textContent).toMatch(/Sign-in required.*Sign in on the server$/);
    expect(noticeLine()?.textContent).toBe('1 Room notices');
    const transcript = host.querySelector('.chat-scroll')!;
    expect(transcript.contains(notices)).toBe(false);
    await act(async () => {
      emit({ id: 21, stream: 'lobby', kind: 'frame', data: { type: 'start', text: 'Open a project' } });
      emit({ id: 22, stream: 'lobby', kind: 'frame', data: { type: 'fatal', text: 'Which project?' } });
    });
    expect(transcript.textContent).toContain('Open a project');
    expect(transcript.querySelector('[role="alert"]')?.textContent).toBe('Which project?');
    await act(async () => panelButton('Open room').click());
    expect(store.getState().view?.id).toBe('sample');
    expect(window.history.state.hyperView.id).toBe('sample');
    await act(async () => {
      store.editDraft('room:sample', 'Keep this draft');
      window.history.replaceState(null, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(store.getState().view).toBeNull();
    expect(store.getState().drafts['room:sample']).toBe('Keep this draft');
  });
});

it('leaves a room for home at once, whatever a framed page added to the history', async () => {
  await renderApp(async ({ host, store }) => {
    const stepBack = vi.spyOn(window.history, 'back');
    const press = (name: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click());
    const enter = () => act(async () => [...host.querySelectorAll('button')]
      .find((entry) => entry.textContent?.includes('Sample project'))!.click());
    await enter();
    expect(window.history.state.hyperView.id).toBe('sample');
    await press('Back to rooms');
    expect(store.getState().view).toBeNull();
    expect(stepBack).not.toHaveBeenCalled();
    const { length } = window.history;
    // The next visit takes the place of the one that was left.
    await enter();
    expect(store.getState().view?.id).toBe('sample');
    expect(window.history.length).toBe(length);
    await press('Back to rooms');
    expect(store.getState().view).toBeNull();
    stepBack.mockRestore();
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
    expect(host.querySelector<HTMLButtonElement>('.composer [aria-label="Send"]')?.disabled).toBe(true);
    await act(async () => store.send(view));
    expect(post).toHaveBeenCalledOnce();
  });
});

it('interrupts active room and lobby turns', async () => {
  await renderApp(async ({ host, store, emit, post }) => {
    for (const [index, view] of [{ ...project, stream: 'room:sample' }, { stream: 'lobby' }].entries()) {
      await act(async () => {
        store.navigate(view);
        emit({ id: index + 1, stream: view.stream, kind: 'frame', data: { type: 'start', text: 'Request' } });
      });
      const heading = [...host.querySelectorAll('h1')].find(({ textContent }) =>
        textContent === ('id' in view ? project.name : 'Lobby'))!;
      const stop = heading.closest('.conversation')!.querySelector<HTMLButtonElement>('.status-pill [aria-label="Stop"]')!;
      await act(async () => stop.click());
    }
    expect(post.mock.calls).toEqual([
      ['/api/rooms/sample/frame', { type: 'interrupt' }],
      ['/api/lobby/frame', { type: 'interrupt' }],
    ]);
  });
});

it('follows long transcripts at the bottom without moving a reader who scrolled up', async () => {
  await renderApp(async ({ host, store, frame }) => {
    host.style.width = '390px';
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    const scroll = host.querySelector<HTMLElement>('.chat-scroll')!;
    let height = 1600;
    Object.defineProperties(scroll, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 440 },
    });
    await frame({ type: 'history', messages: Array.from({ length: 30 }, (_, index) => ({
      who: 'assistant', text: `Message ${index + 1}`,
    })) });
    expect(scroll.scrollTop).toBe(1600);
    expect(scroll.querySelector('.composer')).toBeNull();
    expect(host.querySelector('.chat-input .composer')).not.toBeNull();
    height = 1650;
    await frame({ type: 'progress', text: 'Live update' });
    expect(scroll.scrollTop).toBe(1650);
    scroll.scrollTop = 200;
    await act(async () => scroll.dispatchEvent(new Event('scroll')));
    height = 1710;
    await frame({ type: 'progress', text: 'Another update' });
    expect(scroll.scrollTop).toBe(200);
  });
});

it('shows unavailable candidates and identifies the plan with pending questions', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'questions', questions: { count: 2, work: 'sample-plan' } });
    expect(host.textContent).toContain('Needs an answer · 2 · sample-plan');
    await frame({ type: 'run', state: 'ended', summary: { saved: [], unavailable: true } });
    expect(host.querySelector('.run-summary')?.textContent).toContain('Could not list the saved candidates.');
    expect(host.textContent).not.toContain('Saved 0');
  });
});

it('names the run whose coordinator answers, without a count, beside a question to the owner', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    const cards = () => [...host.querySelectorAll('p.chat-card')].map((card) => card.textContent);
    await frame({ type: 'questions', questions: { count: 0, handled: ['sample-plan'] } } as never);
    expect(cards()).toEqual(['The coordinator is handling it · sample-plan']);
    await frame({ type: 'questions', questions: { count: 1, work: 'other-plan', handled: ['sample-plan'] } } as never);
    expect(cards()).toEqual(['Needs an answer · 1 · other-plan', 'The coordinator is handling it · sample-plan']);
    await frame({ type: 'questions', questions: { count: 1, work: 'sample-plan' } });
    expect(cards()).toEqual(['Needs an answer · 1 · sample-plan']);
  });
});

it.each(['question', 'stopped'] as const)('allows a send in a %s room', async (roomState) => {
  await renderApp(async ({ host, store, post }) => {
    const view = { ...project, stream: 'room:sample' };
    const status = roomState === 'question' ? 'Needs an answer' : 'Stopped';
    expect(host.querySelector('.room-list li:last-child small')?.textContent).toBe(status);
    const text = roomState === 'question' ? '/monitor sample-plan' : 'Try again';
    await act(async () => {
      store.navigate(view);
      store.editDraft(view.stream, text);
    });
    expect(host.querySelector('.composer .model-control')?.getAttribute('aria-label')).toBe(`Model · ${status}`);
    const send = host.querySelector<HTMLButtonElement>('.composer [aria-label="Send"]')!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'send', text });
  }, roomState);
});

it('appends a slash command to the draft without sending it', async () => {
  await renderApp(async ({ host, store, frame, post }) => {
    const view = { ...project, stream: 'room:sample' };
    await act(async () => {
      store.navigate(view);
      store.editDraft(view.stream, 'Unfinished draft');
    });
    await frame({ type: 'answer', text: 'Open `/monitor sample-plan`.' });
    await act(async () => host.querySelector<HTMLButtonElement>('.code-chip')!.click());
    expect(host.querySelector('textarea')?.value).toBe('Unfinished draft\n/monitor sample-plan');
    expect(post).not.toHaveBeenCalled();
  });
});

it('copies a whole code block and says so for a moment, only after the copy succeeded (ARCH-11)', async () => {
  await renderApp(async ({ host, store, frame }) => {
    const writeText = vi.fn(async (_text: string) => {});
    const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      clipboard({ writeText });
      await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
      await frame({ type: 'answer', text: 'Run `gusta check`:\n\n```js\nif (a) {\n\n\tb(" c ");\n}\n```\n\n```\nsecond\n```' });
      const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('.code-frame > button')];
      const said = () => [...host.querySelectorAll('.code-frame > [role="status"]')].map(({ textContent }) => textContent);
      const press = (at: number) => act(async () => buttons()[at].click());
      const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
      expect(buttons().map(({ ariaLabel }) => ariaLabel)).toEqual(['Copy code', 'Copy code']);
      expect(said()).toEqual(['', '']);

      await press(0);
      expect(writeText.mock.calls).toEqual([['if (a) {\n\n\tb(" c ");\n}']]);
      expect(said()).toEqual(['Copied', '']);
      // A second press starts the time again.
      await pass(COPIED_MS - 1);
      await press(0);
      await pass(COPIED_MS - 1);
      expect(said()).toEqual(['Copied', '']);
      await pass(1);
      expect(said()).toEqual(['', '']);

      await act(async () => host.querySelector<HTMLButtonElement>('button.code-chip')!.click());
      expect(writeText).toHaveBeenLastCalledWith('gusta check');

      // A refused copy takes back the word of the one before it.
      await press(1);
      expect(said()).toEqual(['', 'Copied']);
      writeText.mockRejectedValue(new Error('refused'));
      await press(1);
      expect(said()).toEqual(['', '']);
      clipboard(undefined);
      await press(0);
      await act(async () => host.querySelector<HTMLButtonElement>('button.code-chip')!.click());
      expect(said()).toEqual(['', '']);

      // A copy that ends after its block went away sets nothing and starts no time.
      let end!: () => void;
      clipboard({ writeText: () => new Promise<void>((resolve) => { end = resolve; }) });
      await press(0);
      await act(async () => store.navigate({ stream: 'lobby' }));
      expect(buttons()).toEqual([]);
      const timers = vi.getTimerCount();
      await act(async () => end());
      expect(vi.getTimerCount()).toBe(timers);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      process.off('unhandledRejection', unhandled);
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

it('keeps what a copy said, and the time left of it, when the text being written becomes a message (ARCH-11)', async () => {
  const code = (text: string) => 'Run this:\n\n```sh\n' + text;
  const whole = code('npm test\n```\n\nThen wait.');
  const ends: [string, ChatFrame[], ChatFrame][] = [
    ['the answer', [], { type: 'answer', text: whole }],
    ['an answer without the paragraph above the code', [], { type: 'answer', text: '```sh\nnpm test\n```' }],
    ['an answer above an unread message', [{ type: 'passed', id: 'p', text: 'And this' }], { type: 'answered', text: whole }],
    ['the last part of a turn', [
      { type: 'progress', text: 'First.' }, { type: 'answered', text: 'First.' }, { type: 'passed', id: 'p', text: 'And this' }, { type: 'passed', id: 'p', read: true },
    ], { type: 'answer', text: `First.\n\n${whole}`, parts: [{ messages: ['Go'], text: 'First.' }, { messages: ['And this'], text: whole }] }],
    ['a stopped turn', [], { type: 'answer', text: 'Stopped', error: true, stopped: true, written: whole }],
  ];
  // What the block shows when it is pressed: a part of its last line, or already a part of its closing fence.
  const shown = ['npm te', 'npm test\n``'];
  for (const [name, before, end, part] of ends.flatMap((one) => shown.map((part) => [...one, part] as const))) {
    await renderApp(async ({ host, store, frame }) => {
      let written!: () => void;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => new Promise<void>((resolve) => { written = resolve; }) } });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
        const said = () => [...host.querySelectorAll('.code-frame > [role="status"]')].map(({ textContent }) => textContent);
        const press = () => act(async () => host.querySelector<HTMLButtonElement>('.code-copy')!.click());
        const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
        const write = async () => {
          await frame({ type: 'start', text: 'Go' });
          for (const one of before) await frame(one);
          await frame({ type: 'progress', text: code(part) });
          expect(host.querySelector('.written-message .code-frame'), name).not.toBeNull();
        };
        // The answer ends while the word shows: only the time left of it goes on.
        await write();
        await press();
        await act(async () => written());
        await pass(COPIED_MS - 1);
        await frame(end);
        expect(host.querySelector('.written-message'), name).toBeNull();
        expect(said(), name).toEqual(['Copied']);
        await pass(1);
        expect(said(), name).toEqual(['']);

        // The answer ends before the clipboard does.
        await frame({ type: 'ready' });
        await frame({ type: 'history', messages: [] });
        await write();
        await press();
        await frame(end);
        expect(said(), name).toEqual(['']);
        await act(async () => written());
        expect(said(), name).toEqual(['Copied']);
        await pass(COPIED_MS);
        expect(said(), name).toEqual(['']);
      } finally {
        vi.useRealTimers();
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });
  }
});

it('keeps what a copy said at the same code block when others around it change (ARCH-11)', async () => {
  const text = (...codes: string[]) => codes.map((code) => `Next:\n\n\`\`\`\n${code}\n\`\`\``).join('\n\n');
  // The blocks being written, the pressed one, the blocks of the answer and the one of them that says it.
  const cases: [string[], number, string[], number][] = [
    [['ls', 'npm test'], 1, ['npm test'], 0],
    [['ls', 'npm test'], 0, ['npm test'], -1],
    [['ls', 'npm test'], 0, ['ls'], 0],
    [['ls', 'ls -a'], 1, ['ls'], -1],
    [['ls'], 0, ['ls', 'ls -a', 'ls'], 0],
    [['ls', 'npm test', 'ls'], 2, ['ls'], 0],
    [['ls', 'npm te'], 1, ['npm test', 'npm test -w web'], 0],
    [['ls', 'npm test'], 1, ['pwd', 'ls', 'npm test'], 2],
  ];
  for (const [before, pressed, after, says] of cases) {
    const name = `${before} > ${after}`;
    await renderApp(async ({ host, store, frame }) => {
      let written!: () => void;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => new Promise<void>((resolve) => { written = resolve; }) } });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
        const said = () => [...host.querySelectorAll('.code-copied')].map(({ textContent }) => textContent);
        const press = () => act(async () => host.querySelectorAll<HTMLButtonElement>('.code-copy')[pressed].click());
        const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
        const silent = after.map(() => ''), told = after.map((_, at) => (at === says ? 'Copied' : ''));
        for (const clipboardFirst of [true, false]) {
          await frame({ type: 'ready' });
          await frame({ type: 'history', messages: [] });
          await frame({ type: 'start', text: 'Go' });
          await frame({ type: 'progress', text: text(...before) });
          await press();
          if (clipboardFirst) {
            await act(async () => written());
            await pass(COPIED_MS - 1);
          }
          await frame({ type: 'answer', text: text(...after) });
          if (!clipboardFirst) {
            expect(said(), name).toEqual(silent);
            await act(async () => written());
          }
          expect(said(), name).toEqual(told);
          await pass(clipboardFirst ? 1 : COPIED_MS);
          expect(said(), name).toEqual(silent);
        }
      } finally {
        vi.useRealTimers();
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });
  }
});

it('says nothing at another code block that is drawn in the place of a copied one (ARCH-11)', async () => {
  await renderApp(async ({ host, store, frame }) => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    try {
      await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
      await frame({ type: 'start', text: 'Go' });
      await frame({ type: 'progress', text: '```\none\n```' });
      await act(async () => host.querySelector<HTMLButtonElement>('.code-copy')!.click());
      expect(host.querySelector('.code-copied')!.textContent).toBe('Copied');
      await frame({ type: 'answer', text: '```\ntwo\n```' });
      expect(host.querySelector('.code-copied')!.textContent).toBe('');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

it('shows the share of the plan that is done at a named bar and marks finished, current and later steps', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'start', text: 'Proceed' });
    const steps = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];
    await frame({ type: 'plan', snapshot: { plan: { steps, completed: 3 } } });
    await openStatus(host);
    // The steps are in the sheet, outside the scrolling conversation.
    expect(host.querySelector('.chat-scroll [aria-label="Plan"]')).toBeNull();
    const bar = () => planCard().querySelector('[role="progressbar"]');
    const values = () => ['aria-label', 'aria-valuenow', 'aria-valuemax'].map((name) => bar()?.getAttribute(name));
    // Without their tasks the steps are of one amount: 3 of 7, rounded down.
    expect(planCard().querySelector('.plan-heading')!.textContent).toBe('Plan42%');
    expect(values()).toEqual(['Plan', '42', '100']);
    expect(planParts()).toEqual([100, 100, 100, 0, 0, 0, 0].map((filled) => [1, filled]));
    expect(planLines().slice(2, 5)).toEqual(['✓Three', '●Four', '○Five']);
    expect(planCard().querySelector('[aria-current="step"]')!.textContent).toBe('●Four');
    const drawn = [bar(), ...planFills()];
    await frame({ type: 'plan', snapshot: { plan: { steps, completed: 4 } } });
    // The same elements grow from their old length.
    [bar(), ...planFills()].forEach((element, at) => expect(element).toBe(drawn[at]));
    expect(planParts().map(([, filled]) => filled)).toEqual([100, 100, 100, 100, 0, 0, 0]);
    expect(values()).toEqual(['Plan', '57', '100']);

    await frame({ type: 'plan', snapshot: { work: { completed: 2, total: 5 } } });
    expect(planCard().querySelector('.plan-heading')!.textContent).toBe('Plan2/5');
    expect(host.querySelector('.plan-count')!.textContent).toBe('2/5');
    expect(values()).toEqual(['Plan', '2', '5']);
    expect(planParts()).toEqual([[5, 40]]);

    await frame({ type: 'plan', snapshot: { check: { index: 1, total: 2, elapsed: 252_000, quiet: 8000 } } });
    expect(bar()).toBeNull();
    expect(planCard().querySelector('.plan-heading')!.textContent).toBe('Plan');
    expect(planCard().textContent).toContain('Verification · 1/2 · 4m 12s · Time since last output 8s');
  });
});

it('shows delegated tasks under the current step and first in the status', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'start', text: 'Proceed' });
    const plan = { steps: ['One', 'Two', 'Three'], completed: 1 };
    await frame({ type: 'plan', snapshot: { plan, delegated: [] } });
    const pill = () => ['.status-label', '.status-step', '.plan-count'].map((name) => host.querySelector(name)?.textContent);
    expect(pill()).toEqual(['Working', 'Two', '33%']);
    await openStatus(host);
    const lines = () => [...planCard().querySelectorAll('.plan-delegated li')].map((li) => li.textContent);
    expect(lines()).toEqual([]);
    expect(planLines()).toEqual(['✓One', '●Two', '○Three']);

    const delegated = [
      { task: 'T12', phase: 'review', completed: 2, total: 4 },
      { task: 'T13', phase: 'paused', completed: 2, total: 4 },
      { task: 'T14', phase: 'implementation', completed: 2, total: 4 },
    ];
    await frame({ type: 'plan', snapshot: { plan, delegated, work: { completed: 2, total: 4 } } });
    // A phase the client does not know is left out.
    expect(lines()).toEqual(['T12 review · 2/4', 'T14 implementation · 2/4']);
    expect(planCard().querySelector('[aria-current="step"] .plan-delegated')).not.toBeNull();
    expect(planCard().textContent).toContain('Tasks integrated 2/4');
    // The step element that only a wide window shows: the words and the share stay as they were.
    expect(pill()).toEqual(['Working', 'T12 review · 2/4', '33%']);
    expect(host.querySelector('.chat-scroll .plan-delegated')).toBeNull();

    await frame({ type: 'plan', snapshot: { plan, delegated: [delegated[2]], check: { task: 'T14', index: 1, total: 2, elapsed: 5000, quiet: 1000 } } });
    expect(lines()).toEqual(['T14 implementation · 2/4']);
    expect(planCard().textContent).toContain('T14 · Verification · 1/2 · 5s');

    // They stand under the title, after the count of the step.
    await frame({ type: 'plan', snapshot: { plan: { ...plan, tasks: [2, 4, 3], done: 2 }, delegated } });
    expect(planLines()).toEqual(['✓One2/2', '●Two2/4T12 review · 2/4T14 implementation · 2/4', '○Three0/3']);

    // Without a plan of its own the lines stand alone.
    await frame({ type: 'plan', snapshot: { delegated: [delegated[0]] } });
    expect(lines()).toEqual(['T12 review · 2/4']);
    expect(pill()).toEqual(['Working', 'T12 review · 2/4', undefined]);

    await frame({ type: 'plan', snapshot: { plan } });
    expect(lines()).toEqual([]);
    expect(planLines()).toEqual(['✓One', '●Two', '○Three']);
    expect(pill()).toEqual(['Working', 'Two', '33%']);
  });
});

it('gives each step a part of the bar as wide as its tasks and shows the share of them that is done (WEB-36)', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'start', text: 'Proceed' });
    await frame({ type: 'plan', snapshot: { plan: { steps: ['One', 'Two', 'Three'], completed: 1, tasks: [2, 1, 0], done: 0 } } });
    await openStatus(host);
    const shares = () => ['.plan-count', '.sheet .plan-heading > .tabular-nums'].map((name) => document.body.querySelector(name)!.textContent);
    expect(shares()).toEqual(['50%', '50%']);
    expect(planParts()).toEqual([[2, 100], [1, 0], [1, 0]]);
    // A step without tasks has no count.
    expect(planLines()).toEqual(['✓One2/2', '●Two0/1', '○Three']);
    // One bar for a screen reader, whose value is the share that is shown.
    const bars = planCard().querySelectorAll('[role="progressbar"]');
    expect([...bars].map((bar) => ['aria-label', 'aria-valuenow', 'aria-valuemax'].map((name) => bar.getAttribute(name)))).toEqual([['Plan', '50', '100']]);

    await frame({ type: 'plan', snapshot: { plan: { steps: ['One', 'Two'], completed: 1, tasks: [1, 3], done: 2 } } });
    expect(shares()).toEqual(['75%', '75%']);
    expect(planParts()).toEqual([[1, 100], [3, expect.closeTo(200 / 3, 2)]]);
    expect(planLines()).toEqual(['✓One1/1', '●Two2/3']);
  });
});

it('gives every step the amount one without valid tasks, and keeps a wrong number of done tasks inside its step', async () => {
  const { planShare } = await import('./Plan');
  const share = (plan: object) => {
    const { label, parts } = planShare({ plan: { steps: ['One', 'Two', 'Three'], completed: 1, ...plan } })!;
    return [label, ...parts!.map(({ done, amount, tasks }) => `${done} of ${amount}, ${tasks} tasks`)];
  };
  for (const tasks of [undefined, null, 'abc', [4, 1], [4, 1, 1, 1], [4, -1, 1], [4, 1.5, 1], [4, '1', 1]]) {
    expect(share({ tasks, done: 1 }), JSON.stringify(tasks)).toEqual(['33%', '1 of 1, 0 tasks', '0 of 1, 0 tasks', '0 of 1, 0 tasks']);
  }
  const tasks = [1, 3, 0];
  for (const [done, label, held] of [[undefined, '20%', 0], [-1, '20%', 0], [1.5, '20%', 0], ['2', '20%', 0], [2, '60%', 2], [9, '80%', 3]]) {
    expect(share({ tasks, done }), String(done)).toEqual([label, '1 of 1, 1 tasks', `${held} of 3, 3 tasks`, '0 of 1, 0 tasks']);
  }
  // A step without tasks has nothing done until it is finished.
  expect(share({ tasks, completed: 2, done: 1 })[0]).toBe('80%');
});

it('rounds the share of the plan down, so that only a finished plan is whole', async () => {
  const { planShare } = await import('./Plan');
  const label = (plan: { completed: number; tasks: number[]; done?: number }) => planShare({ plan: { steps: ['One', 'Two', 'Three'], ...plan } })!.label;
  expect(label({ completed: 2, tasks: [100, 99, 1] })).toBe('99%');
  expect(label({ completed: 3, tasks: [100, 99, 1] })).toBe('100%');
  expect(label({ completed: 0, tasks: [1, 1, 1] })).toBe('0%');
  // The share itself is no fraction below 29.
  expect(label({ completed: 1, tasks: [29, 70, 1] })).toBe('29%');
});

it('writes the phase of a delegated task in Korean', async () => {
  const { delegatedLines } = await import('./Plan');
  const delegated = ['implementation', 'review', 'integration', 'verification'].map((phase) => ({ task: 'T1', phase, completed: 0, total: 1 }));
  expect(delegatedLines('ko', { delegated })).toEqual(['T1 구현 · 0/1', 'T1 리뷰 · 0/1', 'T1 통합 · 0/1', 'T1 검증 · 0/1']);
});

it('shows turn activity and timing during a quiet tool call', async () => {
  await renderApp(async ({ host, store, emit, frame }) => {
    const now = Date.parse('2026-01-01T00:00:12Z');
    const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await act(async () => {
        store.navigate({ ...project, stream: 'room:sample' });
        emit({ id: 1, at: at(12), stream: 'room:sample', kind: 'frame', data: { type: 'start', text: 'Review' } });
        emit({ id: 2, at: at(4), stream: 'room:sample', kind: 'frame', data: { type: 'progress', text: '', activity: 'reading' } });
      });
    } finally {
      clock.mockRestore();
    }
    expect(host.querySelector('.chat-scroll [role="status"]')).toBeNull();
    const activity = host.querySelector('.status-pill [role="status"]');
    expect(activity?.textContent).toBe('Reading files');
    expect(activity?.parentElement?.textContent).toMatch(/Elapsed 12s.*Time since last output 4s/);
    await frame({ type: 'answer', text: 'Finished' });
    expect(host.querySelector('.status-pill')).toBeNull();
  });
});

it('says that the turn waits for delegated work and for how long', async () => {
  await renderApp(async ({ host, store, emit }) => {
    const now = Date.parse('2026-01-01T00:00:12Z');
    const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const send = (id: number, secondsAgo: number, data: ChatFrame) => act(async () => {
      emit({ id, at: at(secondsAgo), stream: 'room:sample', kind: 'frame', data });
    });
    const pill = () => host.querySelector('.status-pill [role="status"]');
    try {
      await act(async () => { store.navigate({ ...project, stream: 'room:sample' }); });
      await send(1, 12, { type: 'start', text: 'Review' });
      await send(2, 9, { type: 'progress', text: 'Started', activity: 'waiting' });
      await send(3, 2, { type: 'plan', snapshot: { plan: { steps: ['Work'], completed: 0 } } });
      expect(pill()?.textContent).toBe('Waiting for delegated work');
      expect(pill()?.parentElement?.textContent).toMatch(/Elapsed 12s.*Waited 9s/);
      expect(pill()?.parentElement?.textContent).not.toContain('Time since last output');
      expect(host.querySelector('.status-pill .status-spinner')).not.toBeNull();
      await send(4, 1, { type: 'progress', text: 'Started', activity: 'answering' });
      expect(pill()?.textContent).toBe('Answering');
      expect(pill()?.parentElement?.textContent).toMatch(/Elapsed 12s.*Time since last output 1s/);
    } finally {
      clock.mockRestore();
    }
  });
});

it('shows the version and labels the new lobby notices with where each leads', async () => {
  await renderApp(async ({ store, emit }) => {
    await act(async () => store.navigate({ stream: 'lobby' }));
    const notice = (id: number, kind: string, data: object = {}) => ({ id, stream: 'lobby', kind: 'notice' as const,
      data: { project: null, kind, summary: kind, at: `2026-12-23T10:00:0${id % 10}Z`, ...data } });
    await act(async () => {
      emit(notice(31, 'rights', { project }));
      emit(notice(32, 'sign-in', { links: { accounts: true } }));
      emit(notice(33, 'screen-skipped'));
      emit(notice(34, 'owner-returned'));
    });
    const cards = [...(await openNotices()).querySelectorAll('li')].slice(0, 4);
    expect(cards.map((card) => card.querySelector('.notice-status')!.textContent))
      .toEqual(['Returned to the previous state', 'Screen left out', 'Sign-in required', 'Rights request']);
    await act(async () => cards[3]!.querySelector<HTMLElement>('.notice-links button')!.click());
    expect(store.getState().view?.id).toBe('sample');
    await act(async () => store.navigate({ stream: 'lobby' }));
    await openNotices();
    await act(async () => panelButton('Accounts').click());
    expect(store.getState().view?.screen).toBe('accounts');
  });
});

it('keeps the room notices behind one line that only the owner opens', async () => {
  const notice = (id: number, summary: string) => ({ id, at: `2026-12-23T10:00:0${id}Z`, project, kind: 'done', summary,
    links: { report: 'spec/reports/result.md', previews: ['https://example.test/preview'], accounts: true } });
  const app = await mount();
  try {
    await app.open({ stream: 'lobby' });
    expect(noticeLine()).toBeUndefined();

    await app.emit({ stream: 'lobby', kind: 'notice', data: notice(1, 'First result') });
    await app.emit({ stream: 'lobby', kind: 'notice', data: notice(2, 'Second result') });
    await app.open(null);
    await app.open({ stream: 'lobby' });
    expect(noticeLine()?.textContent).toBe('2 Room notices');
    expect(noticePanel()).toBeNull();
    expect(document.body.querySelector('.notice-summary')).toBeNull();

    const requests = () => [app.get.mock.calls.length, app.post.mock.calls.length];
    const before = requests();
    const panel = await openNotices();
    expect([...panel.querySelectorAll('.notice-summary')].map(({ textContent }) => textContent))
      .toEqual(['Second result', 'First result']);
    expect(requests()).toEqual(before);

    const closers = [
      () => panelButton('Close').click(),
      () => document.querySelector<HTMLElement>('.notice-backdrop:not([inert]) .notice-scrim')!.click(),
      () => noticePanel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    ];
    for (const close of closers) {
      if (!noticePanel()) await openNotices();
      await act(async () => noticePanel()!.querySelector<HTMLElement>('.notice-summary')!.click());
      expect(noticePanel()).not.toBeNull();
      await act(async () => { close(); });
      expect(noticePanel()).toBeNull();
      expect(noticeLine()).toBeDefined();
    }

    await openNotices();
    const preview = noticePanel()!.querySelector('a')!;
    expect([preview.target, preview.rel]).toEqual(['_blank', 'noopener noreferrer']);
    preview.addEventListener('click', (event) => event.preventDefault());
    await act(async () => preview.click());
    expect(noticePanel()).not.toBeNull();
    await act(async () => panelButton('Close').click());

    for (const name of ['Open room', 'Accounts']) {
      await openNotices();
      await act(async () => panelButton(name).click());
      expect(noticePanel()).toBeNull();
      expect(app.store.getState().view?.stream).toBe(name === 'Accounts' ? 'accounts' : 'room:sample');
      await app.open({ stream: 'lobby' });
      expect(noticePanel()).toBeNull();
    }
  } finally {
    await app.unmount();
  }
});

it('says that a dev page is view only and disables every control that reaches a session', async () => {
  const view = await mount({ answers: {
    '/api/session': { paired: true, instance: 'dev' },
    '/api/version': { current: '1.2.0', latest: '1.3.0' },
    '/api/notices': [{ id: 1, project, kind: 'done', summary: 'Finished' }],
    '/api/owner/screens': { screens: [{ id: 'status', title: 'Status', definition: {
      format: 1, catalog: 1, id: 'status', title: 'Status', actions: { check: { request: 'Check' } },
      parts: [{ id: 'root', part: 'button', label: 'Check', action: 'check' }],
    } }] },
  } });
  const disabled = (selector: string) => [...view.host.querySelectorAll(selector)].map((element) => element.matches(':disabled'));
  try {
    expect(view.host.querySelector('.banner')!.textContent).toContain('keep or drop');
    await view.open({ stream: 'room:sample', id: 'sample' });
    await view.frame({ type: 'answer', text: 'Choose', approval: { id: 'a1', action: 'Deploy' } });
    await view.frame({ type: 'questions', questions: [{ text: 'Which?', options: [{ label: 'One' }] }] });
    const controls = disabled('.chat-card button, .composer button, .composer textarea');
    expect(controls.length).toBeGreaterThanOrEqual(6);
    expect(controls).not.toContain(false);
    await view.click('One');
    expect(view.store.getState().drafts['room:sample']).toBeUndefined();
    await view.frame({ type: 'run', state: 'working' });
    expect(disabled('.run-band button')).toEqual([true]);

    await view.open({ stream: 'lobby' });
    await view.frame({ type: 'start', text: 'Request' }, 'lobby');
    const lobby = [...view.host.querySelectorAll('h1')].find(({ textContent }) => textContent === 'Lobby')!.closest('.conversation')!;
    expect(lobby.querySelector('.composer .model-control')!.getAttribute('aria-label')).toContain('GUSTA 1.2.0');
    expect(lobby.querySelector('.status-pill [aria-label="Stop"]')!.matches(':disabled')).toBe(true);
    expect(noticeLine()!.matches(':disabled')).toBe(false);
    await openNotices();
    expect(panelButton('Open room').matches(':disabled')).toBe(false);
    await act(async () => panelButton('Close').click());

    await view.open({ stream: 'screen:status', screen: 'owner', screenId: 'status' });
    expect(view.button('Check')!.disabled).toBe(true);
    expect(view.post).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

const tools = (host: HTMLElement) => [...host.querySelectorAll('.composer .tool-row button')].map((element) => element.getAttribute('aria-label'));

it('keeps the photo icon and the send button of the one input box in place in every state', async () => {
  const app = await mount({ speech: { recognizer: { listen: () => () => {} }, speaker: { speak: () => () => {} } } });
  try {
    await app.open();
    const box = app.host.querySelector('.composer')!;
    expect([...box.children].map(({ tagName, className }) => className || tagName)).toEqual(['tool-status sr-only', 'tool-row']);
    const field = box.querySelector('textarea')!;
    expect(box.querySelector('label')).toBeNull();
    expect([field.rows, field.placeholder, field.getAttribute('aria-label')]).toEqual([1, 'Message', 'Message']);
    expect(box.querySelectorAll('.tool-row button svg[aria-hidden="true"]')).toHaveLength(4);
    // One line: the photo, the text, the model, the microphone and Send.
    expect([...box.querySelectorAll('.tool-row > :not(input)')].map(({ tagName }) => tagName))
      .toEqual(['BUTTON', 'TEXTAREA', 'BUTTON', 'BUTTON', 'BUTTON']);
    expect(app.host.querySelector('.voice-bar')).toBeNull();

    const row = ['Attach photos', expect.stringContaining('Model'), 'Voice mode', 'Send'];
    const send = app.button('Send')!;
    expect(tools(app.host)).toEqual(row);
    expect(send.disabled).toBe(true);
    // Stop is where the work is told, for as long as there is work.
    expect(app.button('Stop')).toBeUndefined();
    await app.type('#draft', 'Hello');
    expect(tools(app.host)).toEqual(row);
    expect(send.disabled).toBe(false);
    await app.frame({ type: 'start', text: 'Hello' });
    expect(tools(app.host)).toEqual(row);
    expect(app.button('Send')).toBe(send);
    // This server does not keep a message waiting, so send waits for the answer.
    expect([app.button('Stop')!.disabled, send.disabled]).toEqual([false, true]);
    expect(app.button('Stop')!.closest('.status-pill')).not.toBeNull();
    await app.frame({ type: 'answer', text: 'Done' });
    expect(app.button('Stop')).toBeUndefined();
  } finally {
    await app.unmount();
  }
});

it('makes the text field as high as its text and one line again after a send', async () => {
  const app = await mount();
  // One line is 36 px and each further line adds 21 px. theme.spec.ts checks the cap in the stylesheet.
  const height = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get')
    .mockImplementation(function (this: HTMLTextAreaElement) { return 36 + 21 * (this.value.split('\n').length - 1); });
  try {
    await app.open();
    const field = app.host.querySelector('textarea')!;
    expect(field.style.height).toBe('36px');
    await app.type('#draft', 'One\ntwo\nthree');
    expect(field.style.height).toBe('78px');
    await app.type('#draft', 'One\ntwo');
    expect(field.style.height).toBe('57px');
    await app.click('Send');
    expect(field.value).toBe('');
    expect(field.style.height).toBe('36px');
  } finally {
    height.mockRestore();
    await app.unmount();
  }
});

it.each([
  ['a keyboard', false, {}, true],
  ['a keyboard with Shift', false, { shiftKey: true }, false],
  ['a composition', false, { isComposing: true }, false],
  ['a composition that Safari just ended', false, { keyCode: 229 }, false],
  ['a touch device', true, {}, false],
])('handles Enter from %s', async (_name, coarse, init, sends) => {
  const app = await mount();
  try {
    await app.open();
    await app.type('#draft', 'Hello');
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    await act(async () => app.host.querySelector('textarea')!.dispatchEvent(enter));
    // An Enter the client leaves alone breaks the line in the browser.
    expect(enter.defaultPrevented).toBe(sends);
    expect(app.frames()).toEqual(sends ? [{ type: 'send', text: 'Hello' }] : []);
    if (!sends) {
      await app.click('Send');
      expect(app.frames()).toEqual([{ type: 'send', text: 'Hello' }]);
    }
  } finally {
    await app.unmount();
  }
});

it('keeps the newest message in view when the height of the conversation changes', async () => {
  const observed = new Map<Element, () => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private changed: () => void) {}
    observe(element: Element) { observed.set(element, this.changed); }
    unobserve(element: Element) { observed.delete(element); }
    disconnect() { for (const [element, changed] of observed) if (changed === this.changed) observed.delete(element); }
  });
  const app = await mount();
  try {
    await app.open(roomView);
    const scroll = app.host.querySelector<HTMLElement>('.chat-scroll')!;
    let shown = 600;
    Object.defineProperties(scroll, { scrollHeight: { value: 1600 }, clientHeight: { get: () => shown } });
    const scrollTo = (top: number) => act(async () => {
      scroll.scrollTop = top;
      scroll.dispatchEvent(new Event('scroll'));
    });
    await scrollTo(1000);
    shown = 300;
    await act(async () => observed.get(scroll)!());
    expect(scroll.scrollTop).toBe(1600);
    await scrollTo(200);
    shown = 250;
    await act(async () => observed.get(scroll)!());
    expect(scroll.scrollTop).toBe(200);
    await app.open({ stream: 'lobby' });
  } finally {
    await app.unmount();
  }
  expect(observed.size).toBe(0);
});

it('keeps the input box usable during a turn and shows a waiting message that can be withdrawn', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'First request' });
    await app.type('#draft', 'Second request');
    expect([app.button('Stop')!.disabled, app.button('Send')!.disabled]).toEqual([false, false]);
    await app.click('Send');
    expect(app.frames()).toEqual([{ type: 'send', text: 'Second request' }]);
    expect(app.host.querySelector('textarea')!.value).toBe('');

    await app.frame({ type: 'waiting', id: 'w1', text: 'Second request' });
    const waiting = app.host.querySelector('.chat-scroll .waiting-message')!;
    expect(waiting.textContent).toBe('Second requestWaitingWithdraw');
    await app.click('Withdraw');
    expect(app.frames().at(-1)).toEqual({ type: 'withdraw', id: 'w1' });
    await app.frame({ type: 'waiting', id: 'w1', withdrawn: true });
    expect(app.host.querySelector('.waiting-message')).toBeNull();
    expect(app.host.querySelector('.chat-scroll')!.textContent).not.toContain('Second request');
  } finally {
    await app.unmount();
  }
});

const shownMessages = (host: HTMLElement) => [...host.querySelectorAll('.chat-scroll .message')].map((line) => line.textContent);

it('shows a passed message at once with its mark and no withdraw button, and hands a returned one to the waiting list', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'First request' });
    await app.frame({ type: 'passed', id: 'p1', text: 'Second request' });
    await app.frame({ type: 'passed', id: 'p2', text: 'Third request' });
    expect(shownMessages(app.host)).toEqual(['First request', 'Second requestPassed on', 'Third requestPassed on']);
    expect(app.button('Withdraw')).toBeUndefined();
    await app.frame({ type: 'passed', id: 'p1', read: true });
    expect(shownMessages(app.host)[1]).toBe('Second requestRead');

    await app.frame({ type: 'passed', id: 'p2', returned: true });
    expect(shownMessages(app.host)).toHaveLength(2);
    await app.frame({ type: 'waiting', id: 'p2', text: 'Third request' });
    expect(app.host.querySelector('.waiting-message')!.textContent).toBe('Third requestWaitingWithdraw');
    await app.frame({ type: 'answer', text: 'Done' });
    expect(shownMessages(app.host)).toEqual(['First request', 'Second request', 'Done', 'Third requestWaitingWithdraw']);
  } finally {
    await app.unmount();
  }
});

it('draws the text being written above an unread message, and the buttons under the answer of the last part', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'First request' });
    await app.frame({ type: 'passed', id: 'p1', text: 'Second request' });
    await app.frame({ type: 'progress', text: 'To the first' });
    expect(shownMessages(app.host)).toEqual(['First request', 'To the first', 'Second requestPassed on']);
    await app.frame({ type: 'passed', id: 'p1', read: true, written: 'To the first.' });
    await app.frame({ type: 'progress', text: 'Which' });
    expect(shownMessages(app.host)).toEqual(['First request', 'To the first.', 'Second requestRead', 'Which']);
    await app.frame({ type: 'answer', text: 'To the first.\n\nWhich one?', choices: options, parts: [
      { messages: ['First request'], text: 'To the first.' }, { messages: ['Second request'], text: 'Which one?' },
    ] });
    expect(shownMessages(app.host)).toEqual(['First request', 'To the first.', 'Second request', 'Which one?Keep the draftStart over']);
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    await app.click('Start over');
    expect(app.frames()).toEqual([{ type: 'send', text: 'Start over' }]);
  } finally {
    await app.unmount();
  }
});

it('shows each answer of a turn with its time of day, in order, while the turn works and when read again (ARCH-13)', async () => {
  const app = await mount();
  const [first, second] = ['2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z'];
  const times = [first, second].map((at) => timeOfDay(at, 'en'));
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'First request' });
    await app.frame({ type: 'progress', text: 'Started' });
    await app.frame({ type: 'answered', text: 'Started.', at: first });
    await app.frame({ type: 'progress', text: 'It is', activity: 'answering' });
    expect(times.every((time) => /\d/.test(time)) && times[0] !== times[1]).toBe(true);
    expect(shownMessages(app.host)).toEqual(['First request', `Started.${times[0]}`, 'It is']);
    await app.frame({ type: 'answer', text: 'Started.\n\nWhich one?', choices: options, parts: [
      { messages: ['First request'], text: 'Started.', at: first }, { messages: [], text: 'Which one?', at: second },
    ] });
    expect(shownMessages(app.host)).toEqual(['First request', `Started.${times[0]}`, `Which one?${times[1]}Keep the draftStart over`]);
    // Only the last answer has buttons.
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    await app.frame({ type: 'history', messages: [{ who: 'user', text: 'First request' }, { who: 'claude', text: 'Started.', at: first },
      { who: 'claude', text: 'It is done.', at: second }] });
    expect(shownMessages(app.host)).toEqual(['First request', `Started.${times[0]}`, `It is done.${times[1]}`]);
  } finally {
    await app.unmount();
  }
});

it('closes a question once a passed message follows it', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(question);
    await app.frame({ type: 'passed', id: 'p1', text: 'Start over' });
    expect(shownOptions(app.host)).toEqual([['off', 'Keep the draft'], ['off', 'Start over(chosen)']]);
  } finally {
    await app.unmount();
  }
});

it.each([
  ['a command', '/monitor sample-plan', 'Commands cannot wait. Send this after the response ends.'],
  ['a message past the total limit', 'x'.repeat(23_999), 'Waiting messages can contain up to 24,000 characters in total.'],
])('keeps %s in the box during a turn instead of posting it', async (_name, text, reason) => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'Request' });
    await app.frame({ type: 'waiting', id: 'w1', text: 'Earlier' });
    await app.type('#draft', text);
    await app.click('Send');
    expect(app.post).not.toHaveBeenCalled();
    expect(app.host.querySelector('textarea')!.value).toBe(text);
    expect(app.host.querySelector('.composer [role="alert"]')!.textContent).toBe(reason);
  } finally {
    await app.unmount();
  }
});

it('shows the photos of a message that waits for the end of a turn', async () => {
  const app = await mount({ prepare: async () => ({ image: { mediaType: 'image/png', data: 'AAAA' } }) });
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await act(async () => app.store.addImages(roomView.stream, [new Blob(['x'])]));
    await app.frame({ type: 'start', text: 'Request' });
    await app.click('Send');
    await app.frame({ type: 'waiting', id: 'w', text: '[Image 1]' });
    expect(app.host.querySelector('.composer [role="alert"]')).toBeNull();
    expect(app.host.querySelectorAll('.composer .attachments li')).toHaveLength(0);
    const waiting = app.host.querySelector('.waiting-message')!;
    expect(waiting.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(waiting.textContent).toBe('WaitingWithdraw');
  } finally {
    await app.unmount();
  }
});

it('draws the run band above an input box that stays usable while the run works', async () => {
  const app = await mount({ rooms: [{ ...project, state: 'locked', status: '' }] });
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'run', state: 'working', status: { step: 'Compare options' } });
    const input = app.host.querySelector('.chat-input')!;
    expect([...input.children].map(({ className }) => className)).toEqual(['foot-line', 'composer']);
    const band = input.querySelector('.run-band')!;
    expect([...band.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Stop']);
    expect(app.host.querySelector('textarea')!.disabled).toBe(false);
    await app.type('#draft', 'How far is it?');
    expect(app.button('Send')!.disabled).toBe(false);
    await app.click('Send');
    expect(app.frames()).toEqual([{ type: 'send', text: 'How far is it?' }]);
    // A proposal can still be cancelled: an open one refuses every message.
    await app.frame({ type: 'answer', text: '', approval: { id: 'a1', action: 'Deploy' } });
    expect([...app.host.querySelectorAll<HTMLButtonElement>('.chat-scroll .chat-card button')].map((b) => b.disabled))
      .not.toContain(true);
  } finally {
    await app.unmount();
  }
});

it.each([
  ['cannot be read', { unreadable: { reason: 'ENOENT: no run record' } }, 'ENOENT: no run record'],
  ['could not be stopped', { status: { step: 'Compare options' }, stopFailed: true }, 'Compare options'],
])('offers to close the band of a run that %s', async (_name, run, shown) => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'run', state: 'working', ...run });
    const band = app.host.querySelector('.run-band')!;
    expect(band.querySelector('[role="status"] p')!.textContent).toBe(shown);
    await app.click('Close');
    expect(app.frames()).toEqual([{ type: 'dismissRun' }]);
    await app.frame({ type: 'run', state: 'dismissed' });
    expect(app.host.querySelector('.run-band')).toBeNull();
    expect(app.host.querySelector('.run-summary')).toBeNull();
  } finally {
    await app.unmount();
  }
});

const stopButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('.status-pill [aria-label="Stop"]')!;
const workingLine = (host: HTMLElement) => host.querySelector('.status-pill [role="status"]')?.textContent;

it.each([['en', 'Stop', 'Working', 'Stopping'], ['ko', '중지', '작업 중', '중지하는 중']])(
  'shows a pressed Stop in the working line until the turn ends (%s)', async (language, stop, working, stopping) => {
    const app = await mount({ language });
    const button = () => app.host.querySelector<HTMLButtonElement>(`.status-pill [aria-label="${stop}"]`)!;
    try {
      await app.open();
      await app.frame({ type: 'ready', waiting: true });
      await app.frame({ type: 'start', text: 'Request' });
      expect(workingLine(app.host)).toBe(working);
      // The server has not answered yet.
      app.post.mockImplementationOnce(() => new Promise(() => {}));
      await act(async () => button().click());
      expect([workingLine(app.host), button().disabled]).toEqual([stopping, true]);
      await app.frame({ type: 'progress', text: 'Still going' });
      expect(workingLine(app.host)).toBe(stopping);
      await app.frame({ type: 'answer', text: 'Stopped', error: true });
      await app.frame({ type: 'start', text: 'Next request' });
      expect([workingLine(app.host), button().disabled]).toEqual([working, false]);
    } finally {
      await app.unmount();
    }
  });

it.each([
  ['refused', new HttpError(409, { error: 'The room was closed.' }), 'The room was closed.'],
  ['not sent', new Error('offline'), 'Could not stop. Try again.'],
])('takes a %s Stop back and says why beside the button', async (_name, error, reason) => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'start', text: 'Request' });
    app.post.mockRejectedValueOnce(error);
    await app.click('Stop');
    expect([workingLine(app.host), stopButton(app.host).disabled]).toEqual(['Working', false]);
    expect(app.host.querySelector('.composer [role="alert"]')!.textContent).toBe(reason);
    await app.click('Stop');
    expect(app.host.querySelector('.composer [role="alert"]')).toBeNull();
    expect(workingLine(app.host)).toBe('Stopping');
  } finally {
    await app.unmount();
  }
});

const band = (host: HTMLElement) => {
  const element = host.querySelector('.run-band');
  return element && {
    title: element.querySelector('strong')!.textContent,
    disabled: element.querySelector<HTMLButtonElement>('.stop-button')!.disabled,
    reason: element.querySelector('[role="alert"]')?.textContent,
  };
};

it('shows a pressed Stop in the run band until the run ends or could not be stopped', async () => {
  const app = await mount();
  const status = { step: 'Compare options' };
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'run', state: 'working', status });
    await app.click('Stop');
    const stopping = { title: 'Stopping', disabled: true, reason: undefined };
    expect(band(app.host)).toEqual(stopping);
    // Neither a status of the run nor the answer of a turn beside it ends the Stop.
    await app.frame({ type: 'run', state: 'working', status: { step: 'Still comparing' } });
    await app.frame({ type: 'answer', text: 'It still works.' });
    expect(band(app.host)).toEqual(stopping);
    await app.frame({ type: 'run', state: 'working', status, stopFailed: true });
    expect(band(app.host)).toEqual({ title: 'Run in progress', disabled: false, reason: 'Could not stop. Try again.' });
    await app.click('Stop');
    expect(band(app.host)).toEqual(stopping);
    await app.frame({ type: 'run', state: 'working', status, stopFailed: true, stopReason: 'fatal: cannot lock ref' });
    expect(band(app.host)).toEqual({ title: 'Run in progress', disabled: false, reason: 'Could not stop: fatal: cannot lock ref' });
    await app.click('Stop');
    expect(band(app.host)).toEqual(stopping);
    await app.frame({ type: 'run', state: 'ended' });
    expect(band(app.host)).toBeNull();
  } finally {
    await app.unmount();
  }
});

it('takes a refused Stop of a run back and gives the reason in the band', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'run', state: 'working', status: {} });
    app.post.mockRejectedValueOnce(new HttpError(409, { error: 'The room was closed.' }));
    await app.click('Stop');
    expect(band(app.host)).toEqual({ title: 'Run in progress', disabled: false, reason: 'The room was closed.' });
  } finally {
    await app.unmount();
  }
});

it('hides the band of an unreadable run when it is closed, and brings it back when that fails', async () => {
  const app = await mount();
  const run: ChatFrame = { type: 'run', state: 'working', unreadable: { reason: 'No record' } };
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(run);
    app.post.mockRejectedValueOnce(new Error('offline'));
    await app.click('Close');
    expect(band(app.host)!.reason).toBe('Could not close. Try again.');
    await app.click('Close');
    expect(band(app.host)).toBeNull();
    // The run reads again: the server does not close it.
    await app.frame({ type: 'run', state: 'working', status: {} });
    expect(band(app.host)).toEqual({ title: 'Run in progress', disabled: false, reason: undefined });
  } finally {
    await app.unmount();
  }
});

async function waitingMessages(app: Awaited<ReturnType<typeof mount>>) {
  await app.open();
  await app.frame({ type: 'ready', waiting: true });
  await app.frame({ type: 'start', text: 'First request' });
  await app.frame({ type: 'waiting', id: 'w1', text: 'Second request' });
  await app.frame({ type: 'waiting', id: 'w2', text: 'Third request' });
}
const withdrawButtons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.waiting-mark button')];

it('hides a message taken back at once, and shows it as a normal one when it was delivered meanwhile', async () => {
  const app = await mount();
  try {
    await waitingMessages(app);
    app.post.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => withdrawButtons(app.host)[0].click());
    expect(shownMessages(app.host)).toEqual(['First request', 'Third requestWaitingWithdraw']);
    // A second one does not wait for the first.
    await act(async () => withdrawButtons(app.host)[0].click());
    expect(shownMessages(app.host)).toEqual(['First request']);
    expect(app.frames()).toEqual([{ type: 'withdraw', id: 'w1' }, { type: 'withdraw', id: 'w2' }]);
    await app.frame({ type: 'waiting', id: 'w2', withdrawn: true });
    await app.frame({ type: 'answer', text: 'Done' });
    await app.frame({ type: 'waiting', id: 'w1', delivered: true });
    await app.frame({ type: 'start', text: 'Second request' });
    expect(shownMessages(app.host)).toEqual(['First request', 'Done', 'Second request']);
  } finally {
    await app.unmount();
  }
});

it('brings a message back with the reason when taking it back fails', async () => {
  const app = await mount();
  try {
    await waitingMessages(app);
    app.post.mockRejectedValueOnce(new Error('offline'));
    await act(async () => withdrawButtons(app.host)[1].click());
    const [first, second] = app.host.querySelectorAll('.waiting-message');
    expect(first.querySelector('[role="alert"]')).toBeNull();
    expect(second.querySelector('[role="alert"]')!.textContent).toBe('Could not take the message back. Try again.');
  } finally {
    await app.unmount();
  }
});

it('leaves no press in progress after a lost connection', async () => {
  const app = await mount();
  try {
    await waitingMessages(app);
    await app.frame({ type: 'run', state: 'working', status: {} });
    await act(async () => stopButton(app.host).click());
    await act(async () => app.host.querySelector<HTMLButtonElement>('.run-band .stop-button')!.click());
    await act(async () => withdrawButtons(app.host)[0].click());
    await app.connect('lost');
    await app.connect('online');
    expect([workingLine(app.host), stopButton(app.host).disabled]).toEqual(['Working', false]);
    expect(band(app.host)).toEqual({ title: 'Run in progress', disabled: false, reason: undefined });
    expect(withdrawButtons(app.host)).toHaveLength(2);
  } finally {
    await app.unmount();
  }
});

const options = ['Keep the draft', 'Start over'];
const question: ChatFrame = { type: 'answer', text: 'Which one?', choices: options };
const optionButtons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.choices button')];
/** Per option: whether it can be pressed, and the name it is read by (its text without what is hidden from readers). */
const shownOptions = (host: HTMLElement) => optionButtons(host).map((button) => {
  const read = button.cloneNode(true) as HTMLElement;
  read.querySelectorAll('[aria-hidden]').forEach((hidden) => hidden.remove());
  return [button.disabled ? 'off' : 'on', read.textContent];
});

it('shows a button per option and sends the pressed one beside the draft and photos', async () => {
  const app = await mount({ prepare: async () => ({ image: { mediaType: 'image/png', data: 'AAAA' } }) });
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(question);
    expect(app.host.querySelector('.message')!.textContent).toBe('Which one?Keep the draftStart over');
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    await app.type('#draft', 'Half a sentence');
    await act(async () => app.store.addImages(roomView.stream, [new Blob(['x'])]));
    await app.click('Start over');
    expect(app.frames()).toEqual([{ type: 'send', text: 'Start over' }]);
    expect(app.host.querySelector('textarea')!.value).toBe('Half a sentence');
    expect(app.host.querySelectorAll('.attachments li')).toHaveLength(1);

    await app.frame({ type: 'start', text: 'Start over' });
    expect(shownOptions(app.host)).toEqual([['off', 'Keep the draft'], ['off', 'Start over(chosen)']]);
    expect(app.host.querySelector('.choices .chosen')!.textContent).toBe('✓Start over(chosen)');
  } finally {
    await app.unmount();
  }
});

it('disables the options during a turn, offline and during a send, and leaves the input box usable', async () => {
  const answers: Record<string, unknown> = {};
  const app = await mount({ answers });
  const roomTurns = async (state: RoomState) => {
    answers['/api/rooms'] = [{ ...project, state, status: '' }];
    await app.emit({ stream: 'system', kind: 'rooms', data: null });
  };
  const pressable = () => optionButtons(app.host).map((button) => !button.disabled);
  const usable = () => !app.host.querySelector('textarea')!.disabled;
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(question);
    await roomTurns('working');
    expect([pressable(), usable()]).toEqual([[false, false], true]);
    await roomTurns('idle');
    expect(pressable()).toEqual([true, true]);

    await app.connect('lost');
    expect(pressable()).toEqual([false, false]);
    await app.connect('online');
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(question);

    let answer!: (value: unknown) => void;
    app.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await app.type('#draft', 'On its way');
    await app.click('Send');
    expect(pressable().at(-1)).toBe(false);
    expect(usable()).toBe(true);
    await act(async () => answer({}));
    expect(pressable().at(-1)).toBe(false);
    // The turn of this page: the question is the last message no more, and the one before stays off.
    await app.frame({ type: 'start', text: 'On its way' });
    expect([pressable().includes(true), usable()]).toEqual([false, true]);
  } finally {
    await app.unmount();
  }
});

it('builds the same answered and open options from the history and the replayed frames', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'history', messages: [
      { who: 'assistant', text: 'First?', choices: options }, { who: 'user', text: 'Keep the draft' },
      { who: 'assistant', text: 'Second?', choices: ['Yes', 'No'] }, { who: 'user', text: 'Neither of them' },
    ] });
    expect(shownOptions(app.host)).toEqual([
      ['off', 'Keep the draft(chosen)'], ['off', 'Start over'], ['off', 'Yes'], ['off', 'No'],
    ]);
    await app.frame({ type: 'history', messages: [] });
    await app.frame({ type: 'start', text: 'Ask me' });
    await app.frame(question);
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    // A line of the server closes no question (ARCH-23).
    await app.frame({ type: 'notice', text: 'A run ended' });
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
  } finally {
    await app.unmount();
  }
});

it('takes a press after a line of the server, once, and none after a message of the owner or a newer answer', async () => {
  const answers: Record<string, unknown> = {};
  const app = await mount({ answers });
  const roomTurns = async (state: RoomState) => {
    answers['/api/rooms'] = [{ ...project, state, status: '' }];
    await app.emit({ stream: 'system', kind: 'rooms', data: null });
  };
  const note: ChatFrame = { type: 'notice', text: 'A run ended' };
  const off = [['off', 'Keep the draft'], ['off', 'Start over']];
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(question);
    await app.frame(note);
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    // While a turn works they stay locked, with the line of the server too.
    await roomTurns('working');
    expect(shownOptions(app.host)).toEqual(off);
    expect(await app.store.choose(roomView, 'Start over')).toBe(false);
    await roomTurns('idle');
    await app.click('Start over');
    expect(app.frames()).toEqual([{ type: 'send', text: 'Start over' }]);
    // Still to be sent or sent: no second press.
    expect(await app.store.choose(roomView, 'Keep the draft')).toBe(false);
    await app.frame({ type: 'start', text: 'Start over' });
    await app.frame(note);
    expect(shownOptions(app.host)).toEqual([['off', 'Keep the draft'], ['off', 'Start over(chosen)']]);
    expect(app.frames()).toEqual([{ type: 'send', text: 'Start over' }]);

    // A newer answer of the coordinator closes it, with a line of the server in between or after it.
    await app.frame({ type: 'history', messages: [] });
    await app.frame(question);
    await app.frame(note);
    await app.frame({ type: 'answer', text: 'Never mind.' });
    await app.frame(note);
    expect(shownOptions(app.host)).toEqual(off);
    expect(await app.store.choose(roomView, 'Start over')).toBe(false);

    // A waiting message locks them as before.
    await app.frame({ type: 'history', messages: [] });
    await app.frame(question);
    await app.frame(note);
    await app.frame({ type: 'waiting', id: 'w1', text: 'Start over' });
    expect(shownOptions(app.host)).toEqual([['off', 'Keep the draft'], ['off', 'Start over(chosen)']]);
    expect(await app.store.choose(roomView, 'Keep the draft')).toBe(false);
    expect(app.frames()).toEqual([{ type: 'send', text: 'Start over' }]);
  } finally {
    await app.unmount();
  }
});

const kinds = ['Tea', 'Milk', 'Sugar'];
const severalQuestion: ChatFrame = { type: 'answer', text: 'Which ones?', choices: kinds, several: true };
const sendTicked = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('.choices-send button');
const pressed = (host: HTMLElement) => optionButtons(host).map((button) => button.getAttribute('aria-pressed'));

it('ticks the options of a question that takes several and sends them with one Send, in the order of the question', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame(severalQuestion);
    expect(pressed(app.host)).toEqual(['false', 'false', 'false']);
    expect(sendTicked(app.host)!.disabled).toBe(true);
    expect(sendTicked(app.host)!.className).toBe('primary');
    await app.click('Sugar');
    await app.click('Milk');
    await app.click('Tea');
    // A second press clears it. A ticked option carries a mark before its name.
    expect(optionButtons(app.host)[1].textContent).toBe('✓Milk');
    await act(async () => optionButtons(app.host)[1].click());
    expect(app.frames()).toEqual([]);
    expect(pressed(app.host)).toEqual(['true', 'false', 'true']);
    expect(shownOptions(app.host)).toEqual([['on', 'Tea'], ['on', 'Milk'], ['on', 'Sugar']]);
    expect(sendTicked(app.host)!.disabled).toBe(false);
    await act(async () => sendTicked(app.host)!.click());
    expect(app.frames()).toEqual([{ type: 'send', text: 'Tea\nSugar' }]);
    // Shown at once, before the server tells the turn (WEB-35): the answer stands, the options are marked and Send is gone.
    expect(app.host.querySelector('.owner-message')!.textContent).toMatch(/^Tea\s*Sugar$/);
    expect(sendTicked(app.host)).toBeNull();
    expect(shownOptions(app.host)).toEqual([['off', 'Tea(chosen)'], ['off', 'Milk'], ['off', 'Sugar(chosen)']]);
    await app.frame({ type: 'start', text: 'Tea\nSugar' });
    expect(shownOptions(app.host)).toEqual([['off', 'Tea(chosen)'], ['off', 'Milk'], ['off', 'Sugar(chosen)']]);
    expect(pressed(app.host)).toEqual([null, null, null]);
    expect(sendTicked(app.host)).toBeNull();
  } finally {
    await app.unmount();
  }
});

it('holds Send of a question that takes several while a turn works, and shows a question read again with none ticked', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    await app.frame({ type: 'history', messages: [
      { who: 'assistant', text: 'First?', choices: kinds, several: true }, { who: 'user', text: 'Milk\n Tea \nSomething else' },
      { who: 'assistant', text: 'Second?', choices: kinds, several: true }, { who: 'user', text: 'None of them' },
      { who: 'assistant', text: 'Third?', choices: kinds, several: true },
    ] });
    const lists = [...app.host.querySelectorAll<HTMLElement>('.choices')];
    expect(lists.map((list) => [...list.querySelectorAll('.chosen')].map((option) => option.textContent))).toEqual([
      ['✓Tea(chosen)', '✓Milk(chosen)'], [], [],
    ]);
    expect(app.host.querySelectorAll('.choices-send')).toHaveLength(1);
    expect(pressed(app.host).slice(-3)).toEqual(['false', 'false', 'false']);
    expect(sendTicked(app.host)!.disabled).toBe(true);
    await act(async () => optionButtons(app.host).at(-1)!.click());
    expect(sendTicked(app.host)!.disabled).toBe(false);
    // A typed message starts a turn: the question is answered by it, so Send leaves with nothing sent by it.
    await app.frame({ type: 'start', text: 'Wait' });
    expect(sendTicked(app.host)).toBeNull();
    expect(optionButtons(app.host).every((button) => button.disabled)).toBe(true);
    expect(app.frames()).toEqual([]);
  } finally {
    await app.unmount();
  }
});

it('shows the options without buttons in the lobby an external session reads', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    const conversation = reduceConversation(emptyConversation, { type: 'history', messages: [
      { who: 'assistant', text: 'First?', choices: options }, { who: 'user', text: 'Start over' },
      { who: 'assistant', text: 'Second?', choices: ['Yes', 'No'] },
    ] });
    await act(async () => root.render(<LobbyRecord lang="en" readable conversation={conversation} />));
    expect(host.querySelector('button')).toBeNull();
    expect([...host.querySelectorAll('.choices')].map((list) => list.textContent))
      .toEqual(['Keep the draft✓Start over(chosen)', 'YesNo']);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('reads the options aloud after the text of the question', () => {
  const { reply, messages } = reduceConversation(emptyConversation, question);
  expect(spokenParts(reply!.text, 'en')).toEqual(['Which one?', ...options]);
  expect(messages).toEqual([{ who: 'assistant', text: 'Which one?', choices: options }]);
});

it.each([
  ['en', 'Send', 'Sending', 'Waiting'],
  ['ko', '보내기', '보내는 중', '대기 중'],
])('shows a sent draft and photo and reconciles them with the server in %s', async (language, send, sending, waiting) => {
  const app = await mount({ language, prepare: async () => ({ image: { mediaType: 'image/png', data: 'AAAA' } }) });
  try {
    await app.open();
    await app.frame({ type: 'ready', waiting: true });
    let resolveSend!: (value: unknown) => void;
    app.post.mockResolvedValueOnce({}).mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    await app.type('#draft', 'First message');
    await act(async () => app.store.addImages(roomView.stream, [new Blob(['image'])]));
    await app.click(send);
    const transcript = app.host.querySelector('.message-list')!;
    expect(transcript.querySelector('.owner-message')?.textContent).toBe(`First message${sending}`);
    expect(transcript.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(app.host.querySelector('textarea')?.value).toBe('');
    expect(app.host.querySelector('.composer .attachments')).toBeNull();
    await app.type('#draft', 'Next message');
    await app.click(send);
    expect(transcript.querySelectorAll('.owner-message')).toHaveLength(2);
    expect(app.frames()).toHaveLength(2);

    await app.frame({ type: 'start', text: 'First message\n[Image 1]' });
    expect(transcript.querySelectorAll('.owner-message')).toHaveLength(2);
    expect(transcript.querySelector('.owner-message')?.textContent).not.toContain(sending);
    await act(async () => resolveSend({}));
    expect(app.frames().at(-1)).toEqual({ type: 'send', text: 'Next message' });
    expect(transcript.querySelectorAll('.owner-message')).toHaveLength(2);
    await app.frame({ type: 'waiting', id: 'next', text: 'Next message' });
    expect(transcript.querySelectorAll('.owner-message')).toHaveLength(2);
    expect(transcript.querySelector('.waiting-message')?.textContent).toContain(`Next message${waiting}`);
  } finally {
    await app.unmount();
  }
});

it('marks an option immediately and makes the same options available after a refusal', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame(question);
    await app.type('#draft', 'Unsent draft');
    let reject!: (error: unknown) => void;
    app.post.mockImplementationOnce(() => new Promise((_resolve, refuse) => { reject = refuse; }));
    await app.click('Start over');
    expect(shownOptions(app.host)).toEqual([['off', 'Keep the draft'], ['off', 'Start over(chosen)']]);
    await app.click('Keep the draft');
    expect(app.post).toHaveBeenCalledOnce();
    await act(async () => reject(new HttpError(409, { status: 'Try another answer' })));
    expect(shownOptions(app.host)).toEqual([['on', 'Keep the draft'], ['on', 'Start over']]);
    expect(app.host.querySelector('textarea')?.value).toBe('Unsent draft');
    expect(app.host.querySelector('[role="alert"]')?.textContent).toBe('Try another answer');
  } finally {
    await app.unmount();
  }
});

it.each([['en', 'This conversation may be behind. Trying again…'], ['ko', '이 대화는 최신이 아닐 수 있습니다. 다시 시도하는 중…']])(
  'says in one quiet line that the conversation may be behind until it is read again: %s', async (language, line) => {
    const id = '00000000-0000-4000-8000-000000000001';
    const record = { id, title: 'Q1', state: 'idle', status: '', open: true, at: '2026-12-22T14:00:00Z', result: null };
    const path = `/api/lobby/conversations/${id}`;
    const answers: Record<string, unknown> = {
      '/api/lobby/conversations?open=1': { conversations: [record], next: null, last: id },
      [path]: { conversation: record, turns: [{ id: 't1', request: 'Q1', answer: 'A1' }], next: null, at: 1, standing: [], frames: [] },
    };
    const app = await mount({ answers, language });
    const lines = () => [...app.host.querySelectorAll('.toasts [role="status"]')].filter(({ textContent }) => textContent === line);
    try {
      await app.open({ stream: 'lobby' });
      expect(app.host.querySelector('.chat-scroll')!.textContent).toContain('A1');
      expect(lines()).toHaveLength(0);
      const page = answers[path];
      delete answers[path];
      await app.connect('lost');
      await app.connect('online');
      expect(lines()).toHaveLength(1);
      expect(app.host.querySelector('.chat-scroll')!.textContent).toContain('A1');
      expect(app.host.querySelector('.chat-scroll [role="alert"]')).toBeNull();
      answers[path] = page;
      await app.connect('lost');
      await app.connect('online');
      expect(lines()).toHaveLength(0);
    } finally {
      await app.unmount();
    }
  });

it('keeps a waiting publish card at the end and moves it to where its end is told', async () => {
  const request = { id: 'p1', project: project.id, conversation: null, commit: '8b10c2e4d5f6', subject: 'Add a search', ahead: 1,
    commands: null, at: '2026-01-06T00:00:00.000Z', state: 'waiting', reason: null };
  const path = '/api/rooms/sample/live/requests', answers: Record<string, unknown> = { [path]: { requests: [request] } };
  const app = await mount({ answers });
  try {
    await app.open(roomView);
    const list = () => [...app.host.querySelectorAll('.message-list > *')]
      .map((line) => line.matches('.publish-card') ? 'card' : line.textContent);
    // A conversation where a card waits is not an empty one.
    expect(app.host.querySelector('.empty-talk')).toBeNull();
    const end = 'Publish request p1 (8b10c2e4d5f6): not now';
    await app.frame({ type: 'history', messages: [{ who: 'user', text: 'Before' }] });
    // A line in the form of an end leaves a request that waits where it is.
    await app.frame({ type: 'notice', text: end });
    expect(list()).toEqual(['Before', end]);
    const card = app.host.querySelector('.publish-card')!;
    expect(app.host.querySelector('.message-list')!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    answers[path] = { requests: [{ ...request, state: 'not-now' }] };
    await app.emit({ stream: roomView.stream, kind: 'publish' as never, data: {} });
    await app.frame({ type: 'start', text: 'After' });
    // The coordinator quotes the line in an answer of its own.
    await app.frame({ type: 'answer', text: `${end}\nIt can wait.` });
    expect(list().slice(0, 3)).toEqual(['Before', 'card', 'After']);
    expect(app.host.querySelectorAll('.publish-card')).toHaveLength(1);
  } finally {
    await app.unmount();
  }
});

it('invites into an empty conversation until something is said', async () => {
  const app = await mount();
  try {
    await app.open(roomView);
    const invitation = () => app.host.querySelector('.empty-talk')?.textContent;
    expect(invitation()).toContain('Start with one sentence');
    await app.frame({ type: 'start', text: 'Proceed' }, roomView.stream);
    expect(invitation()).toBeUndefined();
  } finally {
    await app.unmount();
  }
});

it('names the current step in the status and takes the status away with the turn', async () => {
  await renderApp(async ({ host, store, frame }) => {
    await act(async () => store.navigate({ ...project, stream: 'room:sample' }));
    await frame({ type: 'start', text: 'Proceed' });
    expect(host.querySelector('.status-step')).toBeNull();
    await frame({ type: 'plan', snapshot: { plan: { steps: ['One', 'Two'], completed: 1 } } });
    expect(host.querySelector('.status-step')!.textContent).toBe('Two');
    expect(host.querySelector('.plan-count')!.textContent).toBe('50%');
    // It stands outside the list, with a spinner of its own.
    expect(host.querySelector('.chat-scroll .status-spinner')).toBeNull();
    expect(host.querySelector('.status-pill .status-spinner')).not.toBeNull();
    await frame({ type: 'answer', text: 'Done' });
    expect(host.querySelector('.status-pill')).toBeNull();
  });
});

/** A list of `height` CSS px in a screen of 600, whose last answer begins at `from` and is `tall` high. */
function lay(host: HTMLElement, height: number, answer?: { from: number; tall: number }) {
  const list = host.querySelector<HTMLElement>('.chat-scroll')!;
  let top = 0;
  Object.defineProperties(list, {
    scrollHeight: { configurable: true, value: height }, clientHeight: { configurable: true, value: 600 },
    // As a browser: no further than the end.
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 600)); } },
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return answer && this.matches('.message') ? answer.tall : 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: this.matches('.message') && answer ? answer.from - top : 0 } as DOMRect;
  });
  const scroll = (to: number) => act(async () => {
    list.scrollTop = to;
    list.dispatchEvent(new Event('scroll'));
  });
  return { list, scroll };
}

it('shows a last answer longer than the screen from its first line, and its end on a press', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'history', messages: [{ who: 'user', text: 'Why?' }] });
    const { list, scroll } = lay(app.host, 2000, { from: 500, tall: 1400 });
    await app.frame({ type: 'answer', text: 'A long answer' });
    expect(list.scrollTop).toBe(500);
    // What the client scrolled to by itself is no way of the finger.
    await scroll(500);
    await app.frame({ type: 'notice', text: 'Later' });
    expect(app.button('Go to the end')).toBeDefined();
    await app.click('Go to the end');
    expect(list.scrollTop).toBe(1400);
    expect(app.button('Go to the end')).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('follows an answer at its end while it is written past the screen, and stays there when it is finished', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'start', text: 'Why?' });
    const { scroll } = lay(app.host, 900, { from: 500, tall: 400 });
    const list = () => app.host.querySelector<HTMLElement>('.chat-scroll')!;
    /** The answer is `tall` now. The list keeps its place. */
    const grow = (tall: number) => {
      const top = list().scrollTop;
      vi.restoreAllMocks();
      lay(app.host, 500 + tall, { from: 500, tall });
      list().scrollTop = top;
    };
    await app.frame({ type: 'progress', text: 'It begins' });
    expect(list().scrollTop).toBe(300);
    for (const tall of [800, 1400]) {
      grow(tall);
      await app.frame({ type: 'progress', text: `It goes on to ${tall}` });
      expect(list().scrollTop).toBe(tall - 100);
    }
    // Further up nothing is followed. Back at the end it is again.
    await scroll(700);
    grow(1500);
    await app.frame({ type: 'progress', text: 'It goes on below' });
    expect(list().scrollTop).toBe(700);
    await scroll(1400);
    grow(1600);
    await app.frame({ type: 'answer', text: 'The whole answer' });
    expect(list().scrollTop).toBe(1500);
    // The next answer that comes at once is read from its first line.
    await app.frame({ type: 'start', text: 'And then?' });
    await app.frame({ type: 'answer', text: 'Another long answer' });
    expect(list().scrollTop).toBe(500);
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('shows an answer that is already longer than the screen on entry from its first line while it goes on', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'start', text: 'Why?' });
    const { list } = lay(app.host, 2000, { from: 500, tall: 1400 });
    await app.frame({ type: 'progress', text: 'Long already' });
    expect(list.scrollTop).toBe(500);
    await app.frame({ type: 'progress', text: 'Long already, and longer' });
    expect(list.scrollTop).toBe(500);
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('keeps the end of an answer in view when the keyboard opens and while the owner types', async () => {
  const app = await mount();
  try {
    await app.open();
    const list = app.host.querySelector<HTMLElement>('.chat-scroll')!;
    let top = 0, screen = 600;
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, get: () => screen },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, 1000 - screen)); } },
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.message') ? 500 : 0; });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: this.matches('.message') ? 500 - top : 0 } as DOMRect;
    });
    await app.frame({ type: 'history', messages: [{ who: 'user', text: 'Why?' }, { who: 'assistant', text: 'It fits the screen' }] });
    expect(top).toBe(400);
    screen = 300;
    await app.type('#draft', 'Because');
    expect(top).toBe(700);
    // New words choose the place again.
    await app.frame({ type: 'history', messages: [{ who: 'assistant', text: 'Longer than what the keyboard leaves' }] });
    expect(top).toBe(500);
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('says on the way to the end that a choice waits there', async () => {
  const app = await mount();
  try {
    await app.open();
    await app.frame({ type: 'history', messages: [{ who: 'user', text: 'Which?' }] });
    lay(app.host, 2000, { from: 500, tall: 1400 });
    await app.frame({ type: 'answer', text: 'One of these', choices: ['A', 'B'] });
    const way = app.button('Go to what waits for your answer')!;
    expect(way.hasAttribute('data-asks')).toBe(true);
    await act(async () => way.click());
    expect(app.host.querySelector('.newest-button')).toBeNull();
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('says on the way to the end that a publish card waits there', async () => {
  const request = { id: 'p1', project: project.id, conversation: null, commit: '8b10c2e4d5f6', subject: 'Add a search', ahead: 1,
    commands: null, at: '2026-01-06T00:00:00.000Z', state: 'waiting', reason: null };
  const app = await mount({ answers: { '/api/rooms/sample/live/requests': { requests: [request] } } });
  try {
    await app.open(roomView);
    const { scroll } = lay(app.host, 2000);
    await scroll(400);
    expect(app.button('Go to what waits for your answer')).toBeDefined();
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});

it('keeps the header and the tab line in place while the owner reads either way and types (WEB-50)', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const record = { id, title: 'Q1', state: 'idle', status: '', open: true, at: '2026-12-22T14:00:00Z', result: null };
  const app = await mount({ answers: {
    '/api/lobby/conversations?open=1': { conversations: [record], next: null, last: id },
    [`/api/lobby/conversations/${id}`]: { conversation: record, turns: [{ id: 't1', request: 'Q1', answer: 'A1' }], next: null, at: 1, standing: [], frames: [] },
  } });
  try {
    await app.open({ stream: 'lobby' });
    const { scroll } = lay(app.host, 3000);
    // What could move the header or the tab line: the marks on the view, the header and the strip, and their order.
    const places = () => {
      const view = app.host.querySelector('.conversation')!;
      const header = view.querySelector('.conversation-heading')!;
      return [view, header, view.querySelector('.tab-strip')!]
        .map((element) => [...element.attributes].map(({ name, value }) => `${name}=${value}`).join(' '));
    };
    const before = places();
    // The tab line stands under the header.
    expect(app.host.querySelector('.conversation-heading ~ * .tab-strip, .conversation-heading ~ .tab-strip')).not.toBeNull();
    for (const to of [400, 900, 500, 40, 2000]) {
      await scroll(to);
      expect(places(), `at ${to}`).toEqual(before);
    }
    await act(async () => app.host.querySelector<HTMLTextAreaElement>('#draft')!.focus());
    expect(places()).toEqual(before);
  } finally {
    vi.restoreAllMocks();
    await app.unmount();
  }
});
