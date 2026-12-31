// The request to the owner at the end of an omakase project's work, and the list of its decisions (WEB-70).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import fixture from '../../api/__fixtures__/omakase.json';
import { conversationServer } from '../../api/conversations.fake';
import { roomOmakasePath } from '../../api/omakase';
import { HttpError, lobbyStream, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { t } from '../../i18n/strings';

const ROOM = { stream: 'room:sample', id: 'sample' };
const path = (answer: string) => `/api/rooms/sample/omakase/${answer}`;
const { asking, taken, away } = fixture.records;
const UNDEPLOYED = { ...away, state: 'asking' };
const report = {
  what: { line: '한 줄', detail: 'A <detail>.' },
  why: { line: 'Why', detail: 'Because.' },
  value: { line: 'Value', detail: 'Useful.' },
  appeal: { line: 'Appeal', detail: 'Simple.' },
  audience: { line: 'Audience', detail: 'Readers.' },
};
const presented = { ...asking, ask: { ...asking.ask, report } };
const DECISIONS = [...asking.decisions, { id: 'd2', at: '2030-01-02T00:00:00.000Z', about: 'Order', choice: 'Newest first', reason: 'It is read daily.' }];
type Fields = Record<string, unknown>;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

async function mount(first: Fields | null, { external = false, step = 'asking' as string | null } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const discussion = server.add(ROOM.stream, [['Asked', 'Answered']]);
  const other = server.add(ROOM.stream, [['Another question', 'Another answer']]);
  const room = { id: 'sample', name: 'Sample', state: 'working', status: '', omakase: step ? { ...fixture.rooms.asking, conversation: discussion, step } as Fields | null : null };
  const now = { record: first };
  const posts: { path: string; body: unknown; answer: () => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  const get = (async (asked: string) => {
    if (asked === '/api/session') return external
      ? { plane: 'external', state: 'active', language: 'en', projects: 'all', lobby: true, minutes: 60 } : { paired: true, language: 'en' };
    if (asked === '/api/rooms') return [{ ...room }];
    if (asked === '/api/notices') return [];
    if (asked === roomOmakasePath('sample')) {
      if (now.record) return now.record;
      throw new HttpError(step ? 500 : 404, null);
    }
    const answer = server.get(asked);
    if (answer === undefined) throw new HttpError(404, null);
    return answer;
  }) as Transport['get'];
  const post = ((asked: string, body: Fields) => !asked.includes('/omakase/')
    ? Promise.resolve(server.post(asked, body) ?? null)
    : new Promise<unknown>((done, reject) => {
      posts.push({ path: asked, body, answer: () => act(async () => done({})), fail: (error) => act(async () => reject(error)) });
    })) as Transport['post'];
  const store = createStore({
    get, post, del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { server.listen(onEvent, onState); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} calls={{ get, post }} />));
  await act(async () => store.navigate(ROOM));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const card = () => host.querySelector<HTMLElement>('.omakase-request');
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const label = (button: Element) => button.getAttribute('aria-label') ?? (button.querySelector('.pending-button-label') ?? button).textContent;
  const buttons = (within: ParentNode | null) => [...within?.querySelectorAll('button') ?? []];
  return {
    host, store, posts, card, dialog, now, discussion, other,
    stage: () => host.querySelector<HTMLElement>('.handover'),
    live: () => host.querySelector<HTMLElement>('.handover [aria-live="polite"]')!,
    names: () => buttons(card()).map(label),
    parts: () => Object.fromEntries([...card()!.querySelectorAll('section')].map((part) =>
      [part.getAttribute('aria-label'), [...part.querySelectorAll('li, p + p')].map((one) => one.textContent)])),
    decided: () => host.querySelector<HTMLButtonElement>('.omakase-line .omakase-decided'),
    rows: () => [...dialog()!.querySelectorAll('.omakase-decisions > li')].map((row) => [...row.children].map((part) => part.textContent)),
    press: (name: string) => act(async () => buttons(dialog() ?? host).find((button) => label(button) === name)!.click()),
    write: (text: string) => act(async () => {
      const area = dialog()!.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }),
    tell: (record: Fields, next: string | null) => act(async () => {
      now.record = record;
      room.omakase = next ? { ...fixture.rooms.asking, conversation: discussion, step: next } : null;
      server.tell(ROOM.stream, 'omakase', record);
      server.tell('lobby', 'rooms', { id: 'sample' });
    }),
  };
}

it('shows the purpose, the address, what landed, what was left out with its reason and what does not work', async () => {
  const app = await mount(asking);
  expect(app.card()!.firstElementChild!.textContent).toBe('The product is published');
  expect(app.card()!.textContent).toContain('Keep the books you read.');
  const address = app.card()!.querySelector('a')!;
  expect([address.getAttribute('href'), address.target, address.rel]).toEqual(['https://reading.example', '_blank', 'noopener noreferrer']);
  expect(address.textContent).toContain('https://reading.example');
  expect(app.parts()).toEqual({
    'What it can do': ['Feature 1'], 'Left out': ['Feature 2 · No way was found.'], 'Does not work yet': ['The list is not sorted.'],
  });
  expect(app.names()).toEqual(['Take over', 'Give advice and leave more', 'Put away']);
});

it('says first that it ended without a deployment, with the reason, no address and none for an empty part', async () => {
  const app = await mount({ ...UNDEPLOYED, ask: { ...away.ask, missing: [] } });
  expect([...app.card()!.children].slice(0, 2).map((part) => part.textContent)).toEqual(['It ended without a deployment', 'No feature landed.']);
  expect(app.card()!.querySelector('a')).toBeNull();
  expect(app.parts()).toMatchObject({ 'What it can do': ['None'], 'Does not work yet': ['None'] });
});

it('opens no address that is not of the web', async () => {
  const app = await mount({ ...asking, ask: { ...asking.ask, address: 'javascript:alert(1)' } });
  expect(app.card()).not.toBeNull();
  expect(app.card()!.querySelector('a')).toBeNull();
});

it('shows no card while the agents work, and lets a failed read be tried again', async () => {
  const app = await mount({ ...asking, state: 'building', step: 'building', ask: null }, { step: 'building' });
  expect(app.card()).toBeNull();
  await close!();
  const failed = await mount(null);
  expect(failed.host.textContent).toContain('Could not load what the agents ask.');
  failed.now.record = asking;
  await failed.press('Try again');
  expect(failed.card()).not.toBeNull();
});

it('takes over with one answer, shows a refusal in place and leaves a closed line in the room', async () => {
  const app = await mount(asking);
  await app.press('Take over');
  await act(async () => app.card()!.querySelector<HTMLButtonElement>('button.primary')!.click());
  expect(app.posts.map(({ path, body }) => [path, body])).toEqual([[path('take'), {}]]);
  await app.posts[0]!.fail(new HttpError(409, { error: 'Another answer was first.' }));
  expect(app.card()!.querySelector('[role="alert"]')!.textContent).toBe('Another answer was first.');
  await app.press('Take over');
  expect(app.posts).toHaveLength(2);
  await app.posts[1]!.answer();
  expect(app.card()!.textContent).toBe('You took the project over.');
  await app.tell(taken, null);
  expect(app.card()!.textContent).toBe('You took the project over.');
  expect(app.names()).toEqual([]);
});

it('sends the advice with its period once, says what the press allows and keeps the text over a refusal', async () => {
  const app = await mount(asking);
  await app.press('Give advice and leave more');
  expect(app.dialog()!.textContent).toContain('the provider quota of the new period and one more publishing of this product');
  await app.press('Leave it to them');
  expect(app.posts).toEqual([]);
  await app.write('  Sort the list.  ');
  await app.press('1 day');
  await app.press('Leave it to them');
  await act(async () => app.dialog()!.querySelector('form')!.requestSubmit());
  expect(app.posts.map(({ path, body }) => [path, body])).toEqual([[path('more'), { hours: 24, text: 'Sort the list.', language: 'en' }]]);
  await app.posts[0]!.fail(new HttpError(409, { error: 'It is not asking.' }));
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('It is not asking.');
  expect(app.dialog()!.querySelector('textarea')!.value).toBe('  Sort the list.  ');
  await app.press('Leave it to them');
  await app.posts[1]!.answer();
  expect(app.dialog()).toBeNull();
  expect(app.card()!.textContent).toBe('You left it to the agents for 1 day more at most.');
  // The next cycle asks anew.
  await app.tell({ ...asking, cycle: 2 }, 'asking');
  expect(app.names()).toContain('Take over');
});

it('sends the Korean chosen in this browser alone with the advice', async () => {
  const app = await mount(asking);
  await act(async () => app.store.setLanguage('ko'));
  await app.press(t('ko', 'omakaseMore'));
  await app.write('목록을 정렬해 주세요.');
  await app.press(t('ko', 'omakaseStart'));
  expect(app.posts.map(({ path, body }) => [path, body])).toEqual([[path('more'), { hours: 72, text: '목록을 정렬해 주세요.', language: 'ko' }]]);
});

it('puts away only after a yes, shows a refusal there and goes home', async () => {
  const app = await mount(presented);
  await app.press('Put away');
  expect(app.dialog()!.textContent).toContain('Its folder and its conversations are not deleted.');
  await app.press('Cancel');
  expect(app.posts).toEqual([]);
  await app.press('Put away');
  await app.press('Put away');
  expect(app.posts.map(({ path, body }) => [path, body])).toEqual([[path('away'), { yes: true }]]);
  await app.posts[0]!.fail(new HttpError(424, { error: 'The product could not be stopped.' }));
  expect(app.dialog()!.textContent).toContain('The product could not be stopped.');
  await app.press('Put away');
  await app.posts[1]!.answer();
  expect(app.posts).toHaveLength(2);
  expect(app.dialog()).toBeNull();
  expect(app.host.querySelector('.chat-input .omakase-line')).toBeNull();
  expect(app.card()).toBeNull();
});

it('gives an external session Take over and the decisions, and names the other two without a button', async () => {
  const app = await mount(asking, { external: true });
  expect(app.names()).toEqual(['Take over']);
  expect(app.card()!.textContent).toContain('Giving advice for more work and putting the project away are done on a trusted device.');
  await act(async () => app.decided()!.click());
  expect(app.rows()).toHaveLength(1);
});

it('opens the decisions from the first one on, newest first, each with its reason', async () => {
  const work = { ...asking, state: 'building', step: 'building', ask: null };
  const app = await mount({ ...work, decisions: [] }, { step: 'building' });
  expect(app.decided()).toBeNull();
  await app.tell({ ...work, decisions: DECISIONS.slice(0, 1) }, 'building');
  expect(app.decided()!.textContent).toBe('Decided in your place: 1');
  await app.tell({ ...work, decisions: DECISIONS }, 'building');
  await act(async () => app.decided()!.click());
  expect(app.rows().map(([, ...row]) => row)).toEqual([
    ['Order', 'Newest first', 'Why: It is read daily.'], ['Wireframe', 'List first', 'Why: One screen is enough.'],
  ]);
  expect(app.rows().every(([who]) => who!.startsWith('The orchestrator decided'))).toBe(true);
});

it('lists the decisions in the menu of the room after a take-over, and no row for an ordinary project', async () => {
  const menu = async (app: Awaited<ReturnType<typeof mount>>) => {
    await act(async () => app.host.querySelector<HTMLButtonElement>('button[aria-label="Room menu"]')!.click());
    return [...app.dialog()!.querySelectorAll('button')].find((button) => button.textContent === 'What the orchestrator decided');
  };
  const ordinary = await mount(null, { step: null });
  expect(await menu(ordinary)).toBeUndefined();
  await close!();
  const app = await mount({ ...taken, decisions: DECISIONS }, { step: null });
  expect(app.decided()).toBeNull();
  expect(app.card()).toBeNull();
  const row = await menu(app);
  await act(async () => row!.click());
  expect(app.rows().map((one) => one[1])).toEqual(['Order', 'Wireframe']);
});

it('steps through five answers and the facts, with one announcement per page and the actions always below', async () => {
  const app = await mount(presented);
  expect(app.stage()!.nextElementSibling).toBe(app.card());
  expect(app.stage()!.querySelector('a')!.getAttribute('href')).toBe(asking.ask.address);
  await app.press('Previous');
  const live = app.live();
  expect(live.getAttribute('aria-atomic')).toBe('true');
  const changes = vi.fn();
  const observer = new MutationObserver(changes);
  observer.observe(live, { childList: true, characterData: true, subtree: true });
  await app.tell({ ...presented, decisions: DECISIONS }, 'asking');
  expect(changes).not.toHaveBeenCalled();
  for (const [index, { line, detail }] of Object.values(report).entries()) {
    const stage = app.stage()!;
    const heading = stage.querySelector('.stage-round')!.textContent;
    expect(live.textContent).toBe(`Claude · ${heading} · Answer ${index + 1} of 5 · ${line} · ${detail}`);
    expect(stage.querySelector('.stage-line strong')!.textContent).toBe(line);
    expect(stage.querySelector('.stage-line p')!.textContent).toBe(detail);
    expect([...stage.querySelectorAll('i')].map((mark) => mark.hasAttribute('data-active')))
      .toEqual(Object.keys(report).map((_, i) => i === index));
    expect(app.names()).toEqual(['Read the full report', 'Take over', 'Give advice and leave more', 'Put away']);
    await app.press('Next');
    expect(app.stage()!.querySelector('a')).toBeNull();
  }
  await app.press('Next');
  expect(changes).toHaveBeenCalledTimes(5);
  observer.disconnect();
  expect(live.textContent).toContain('What it can do · 1');
  expect(app.stage()!.querySelector('[data-active]')).toBeNull();
  expect([...app.stage()!.querySelectorAll('li')].map((one) => one.textContent))
    .toEqual(['Feature 1', 'Feature 2 · No way was found.', 'The list is not sorted.']);
  await app.press('Previous');
  await app.press('Read the full report');
  expect(app.dialog()!.querySelector('a')).toBeNull();
  expect(app.dialog()!.textContent).toMatch(/published.*https:\/\/reading.example.*한 줄.*Because.*Useful.*Simple.*Readers.*Feature 1.*No way was found.*not sorted/);
  await app.press('Close');
  expect(app.live().textContent).toContain('Answer 5 of 5');
  await act(async () => app.store.showConversation(ROOM.stream, app.discussion));
  expect(app.host.querySelector('.stage-open')).not.toBeNull();
  expect(app.host.textContent).toContain('Answered');
  await act(async () => app.store.showConversation(ROOM.stream, app.other));
  expect(app.host.textContent).toContain('Another answer');
  expect(app.host.querySelectorAll('.handover')).toHaveLength(1);
  expect(app.live().textContent).toContain('Answer 5 of 5');
  await app.tell({ ...presented, cycle: 2 }, 'asking');
  expect(app.live().textContent).toContain('Answer 1 of 5');
  await app.press('Take over');
  await app.posts[0]!.answer();
  expect(app.stage()).toBeNull();
});

it('starts with the reason before all five answers without a deployment, also for external readers', async () => {
  const app = await mount({ ...UNDEPLOYED, orchestrator: null, ask: { ...away.ask, address: asking.ask.address, report } }, { external: true });
  expect(app.names()).toEqual(['Read the full report', 'Take over']);
  expect(app.live().textContent).toContain('No feature landed.');
  expect(app.stage()!.querySelector('[data-active]')).toBeNull();
  await app.press('Next');
  expect(app.live().textContent).toContain('Orchestrator · What did we build? · Answer 1 of 5');
  expect(app.stage()!.querySelector('a')).toBeNull();
  await app.press('Read the full report');
  expect(app.dialog()!.textContent).toMatch(/No feature landed.*한 줄.*Readers.*No way was found/);
  expect(app.dialog()!.textContent).not.toContain(asking.ask.address);
});

it('keeps the advice sheet and controls when the report arrives, and translates only interface text', async () => {
  const app = await mount({ ...asking, ask: { ...asking.ask, report: { what: report.what } } });
  expect(app.stage()).toBeNull();
  expect(app.card()!.textContent).toContain(asking.ask.purpose);
  await app.press('Give advice and leave more');
  await app.write('Keep this.');
  const area = app.dialog()!.querySelector('textarea')!;
  const take = app.card()!.querySelector('button.primary');
  await app.tell(presented, 'asking');
  expect(app.dialog()!.querySelector('textarea')).toBe(area);
  expect(area.value).toBe('Keep this.');
  expect(app.card()!.querySelector('button.primary')).toBe(take);
  await app.press('Cancel');
  await act(async () => app.store.setLanguage('ko'));
  expect(app.live().textContent).toContain('무엇을 만들었나요? · 답변 5개 중 1번째 · 한 줄 · A <detail>.');
});

it('before settlement gives only the reason and nonempty facts, even with a draft and a report', async () => {
  const app = await mount({ ...UNDEPLOYED, product: { name: '', purpose: 'Draft' }, ask: { ...away.ask, report, missing: [] } });
  expect(app.stage()).toBeNull();
  expect(app.card()!.textContent).toContain('No feature landed.');
  expect(app.card()!.textContent).not.toContain(away.ask.purpose);
  expect(app.parts()).toEqual({ 'Left out': ['Feature 2 · No way was found.'] });
  expect(app.names()).toHaveLength(3);
});
