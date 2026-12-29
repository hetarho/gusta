import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../api/transport';
import { EXTERNAL_PAGE } from '../app/store';
import { mount, pressTab, roomView } from '../test/harness';
import { clockLabel, durationLabel, fill, lengthLabel, t, tables } from './strings';

it('has the same keys and placeholders in both tables', () => {
  expect(Object.keys(tables.ko).sort()).toEqual(Object.keys(tables.en).sort());
  const placeholders = (text: string) => text.match(/\{\w+\}/g)?.sort() ?? [];
  for (const [key, english] of Object.entries(tables.en)) {
    expect(placeholders(tables.ko[key as keyof typeof tables.ko]), key).toEqual(placeholders(english));
  }
});

it('names the product GUSTA in both languages', () => {
  expect([t('en', 'product'), t('ko', 'product')]).toEqual(['GUSTA', 'GUSTA']);
});

it('names the half of the day in the language whatever the runtime calls it', () => {
  const morning = new Date(2026, 0, 5, 0, 30);
  const evening = new Date(2026, 0, 5, 14, 30);
  expect(clockLabel('ko', morning)).toMatch(/^오전 12:30$/);
  expect(clockLabel('ko', evening, { month: 'numeric', day: 'numeric' })).toMatch(/오후 2:30$/);
  expect(clockLabel('en', evening)).toMatch(/^2:30\sPM$/);
  expect(clockLabel('ko', new Date(NaN))).toBe('');
});

it('names the longest idle time of external access as 24 hours in the session line', () => {
  expect(fill(t('en', 'externalIdleLine'), { time: lengthLabel('en', 1440) })).toBe('Ends 24 hours after the last use.');
  expect(fill(t('ko', 'externalIdleLine'), { time: lengthLabel('ko', 1440) })).toBe('마지막 사용 후 24시간이 지나면 끝납니다.');
});

it('writes a length of time from the first unit that counts', () => {
  const lengths = [8000, 252_000, 3_725_000, 3_605_000];
  expect(lengths.map((ms) => durationLabel('ko', ms))).toEqual(['8초', '4분 12초', '1시간 2분 5초', '1시간 0분 5초']);
  expect(lengths.map((ms) => durationLabel('en', ms))).toEqual(['8s', '4m 12s', '1h 2m 5s', '1h 0m 5s']);
  expect([-1000, NaN, Infinity, 999].map((ms) => durationLabel('en', ms))).toEqual(['0s', '0s', '0s', '0s']);
});

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
});

function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

/** English words left on screen. Names of products, tools, the other language and PC are the same in both. */
function english(host: HTMLElement) {
  const found: string[] = [];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node.textContent ?? '');
  for (const element of host.querySelectorAll('[aria-label], [alt], [title], [placeholder]')) {
    for (const name of ['aria-label', 'alt', 'title', 'placeholder']) found.push(element.getAttribute(name) ?? '');
  }
  return found.join(' ').replace(/GUSTA|English|Claude|Codex|DNS|HTTPS|Yammy now|Yammy|PC/g, '').match(/[A-Za-z]{2,}/g) ?? [];
}

const room = { id: 'sample', name: '샘플', state: 'idle', status: '' };
const answers = {
  '/api/previews?project=sample': [{ id: 'a', project: 'sample', name: '가', kind: 'branch', url: 'https://example.test/' }],
  '/api/accounts': [{ tool: 'claude', label: '업무', loggedIn: true, usage: 10 }],
  '/api/external/host': {
    host: '바깥.한국', state: 'failed',
    steps: ['token', 'address', 'record', 'proxy', 'certificate', 'host', 'listener', 'sessions']
      .map((step, index) => ({ action: 'connect', step, state: index ? 'done' : 'started' }))
      .concat({ action: 'connect', step: 'token', state: 'failed' }),
  },
  '/api/external': {
    host: '바깥.한국', code: null,
    request: { id: 'r', confirm: '123456', device: '휴대폰', projects: 'all', lobby: true, minutes: 30 },
    sessions: [{ id: 's', device: '노트북', projects: ['sample'], lobby: false, minutes: 240,
      startedAt: '2026-01-05T00:00:00.000Z' }],
  },
};
const view = { ...roomView, name: room.name, title: room.name };

it('switches every visible string and keeps the choice on this device', async () => {
  const storage = memory();
  app = await mount({ storage, rooms: [room], answers });
  await app.click('Settings');
  expect(app.host.querySelector('h1')!.textContent).toBe('Settings');
  expect(english(app.host)).toContain('Add');
  await app.click('한국어');
  expect([...app.host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(['화면', 'GUSTA', '연결']);
  expect(document.documentElement.lang).toBe('ko');
  expect(app.host.querySelector('h1')!.textContent).toBe('설정');
  for (const tab of ['화면', 'GUSTA', '연결']) {
    await pressTab(app.host, tab);
    expect(english(app.host), tab).toEqual([]);
  }
  // The sheet of external access lies outside the view: the scope, then a waiting approval.
  const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const close = () => act(async () => sheet().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await app.click('외부 접속 허용');
  expect(sheet().textContent).toContain('어떤 프로젝트를 열어 줄까요?');
  expect(sheet().textContent).toContain('사용하지 않으면 끝나는 시간');
  expect(english(sheet())).toEqual([]);
  await close();
  await act(async () => app!.host.querySelector<HTMLElement>('[aria-label="외부 접속"] .menu-row')!.click());
  expect(sheet().textContent).toContain('마지막 사용 후 30분이 지나면 끝납니다.');
  expect(english(sheet())).toEqual([]);
  await close();
  expect(app.host.textContent).toContain('미사용 4시간 후 종료');
  expect(app.host.textContent).toMatch(/시작: 1\. 5\./);
  await app.open(null);
  await app.click('계정');
  expect(app.host.querySelector('h1')!.textContent).toBe('계정');
  expect(english(app.host)).toEqual([]);
  await app.open(null);
  expect(english(app.host)).toEqual([]);
  await app.open(view);
  for (const tab of ['대화', '스케치', '쇼케이스', '상태']) {
    await app.click(tab);
    expect(english(app.host), tab).toEqual([]);
  }
  await app.open({ stream: 'lobby' });
  expect(english(app.host)).toEqual([]);
  await app.unmount();

  // The session still says English: the choice made here wins.
  app = await mount({ storage, rooms: [room] });
  expect(app.host.querySelector('#rooms-heading')!.textContent).toBe('작업방');
  await app.click('설정');
  expect(app.host.querySelector('[aria-pressed="true"]')!.textContent).toBe('한국어');
});

it('has no English left on the external page', async () => {
  const page = { plane: 'external', state: 'none', language: 'ko' };
  app = await mount({ answers: { '/api/session': page } });
  vi.useFakeTimers();
  expect(english(app.host)).toEqual([]);
  for (const error of [{ status: 429 }, { status: 403, triesLeft: 0 }, { status: 0 }]) {
    app.post.mockRejectedValueOnce(error.status ? new HttpError(error.status, error) : new TypeError('offline'));
    await act(async () => app!.store.enterExternal('00000000'));
    expect(app.host.querySelector('[role="alert"]')).not.toBeNull();
    expect(english(app.host)).toEqual([]);
  }
  Object.assign(page, { state: 'waiting', confirm: '482913', minutes: 240, lobby: true, projects: 'all' });
  await act(async () => app!.store.start());
  expect(app.host.textContent).toContain('482913');
  expect(app.host.textContent).toContain('마지막 사용 후 4시간이 지나면 끝납니다.');
  expect(english(app.host)).toEqual([]);
  // The request ends, and then a session that was open.
  Object.assign(page, { state: 'none' });
  await act(() => vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs));
  expect(app.host.querySelector('[role="status"]')).not.toBeNull();
  expect(english(app.host)).toEqual([]);
  Object.assign(page, { state: 'active' });
  await act(async () => app!.store.start());
  await app.connect('unpaired' as never);
  expect(app.host.querySelector('[role="status"]')).not.toBeNull();
  expect(english(app.host)).toEqual([]);
});

it('has no English left in an external session', async () => {
  const page = { plane: 'external', state: 'active', language: 'ko', lobby: false, minutes: 30 };
  const waiting = { id: 'r1', project: 'sample', kind: 'system-package', reason: '필요', state: 'waiting',
    at: '2026-01-05T00:00:00.000Z' };
  app = await mount({ rooms: [room], answers: { '/api/session': page, '/api/rooms/sample/rights': { requests: [waiting] } } });
  expect(english(app.host)).toEqual([]);
  expect(app.host.textContent).toContain('마지막 사용 후 30분이 지나면 끝납니다.');
  app.post.mockRejectedValueOnce(new TypeError('offline'));
  await app.click('로그아웃');
  expect(app.host.querySelector('[role="alert"]')).not.toBeNull();
  expect(english(app.host)).toEqual([]);
  await app.open({ stream: 'lobby' });
  expect(english(app.host)).toEqual([]);
  await app.open(view);
  expect(app.host.querySelector('.rights-card')).not.toBeNull();
  // The kind of a request is a code name in both languages.
  app.host.querySelector('.code-chip')!.remove();
  expect(english(app.host)).toEqual([]);
});

it('starts in the CLI language and tells each engine the chosen one', async () => {
  app = await mount({ language: 'ko', rooms: [room] });
  expect(app.host.querySelector('#rooms-heading')!.textContent).toBe('작업방');
  await app.open(view);
  // Nothing tells a room that has no engine yet: that would open one.
  await app.open(null);
  await app.click('설정');
  await app.click('English');
  expect(app.post).not.toHaveBeenCalled();

  // The first message to it says which language to use.
  await app.open(view);
  await act(async () => {
    app!.store.editDraft(view.stream, 'Check the build');
    await app!.store.send(view);
  });
  expect(app.frames()).toEqual([{ type: 'language', language: 'en' }, { type: 'send', text: 'Check the build' }]);

  // A room that is open hears a switch at once, and a new engine hears it again.
  app.post.mockClear();
  await app.frame({ type: 'history', messages: [] });
  await act(async () => app!.store.setLanguage('ko'));
  expect(app.post.mock.calls).toEqual([['/api/rooms/sample/frame', { type: 'language', language: 'ko' }]]);
  app.post.mockClear();
  await act(async () => app!.store.setLanguage('en'));
  await app.frame({ type: 'ready' });
  app.post.mockClear();
  await act(async () => {
    app!.store.editDraft(view.stream, 'Again');
    await app!.store.send(view);
  });
  expect(app.frames()).toEqual([{ type: 'language', language: 'en' }, { type: 'send', text: 'Again' }]);
});
