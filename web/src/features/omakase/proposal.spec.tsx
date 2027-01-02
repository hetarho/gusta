import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Transport } from '../../api/transport';
import { readOmakaseRoom } from '../../api/omakase';
import { ProposalActions } from './Proposal';
import { expect, it, vi } from 'vitest';
import fixture from '../../api/__fixtures__/omakase.json';
import { HttpError } from '../../api/transport';
import { roomStatusLabel, t } from '../../i18n/strings';
import { mount, path } from './request.fake';

const { proposing } = fixture.records;
const [first, second] = proposing.proposals;
const initial = { ...proposing, proposals: [first], talk: [], answering: false };
const changed = { ...proposing, answering: false, talk: proposing.talk.slice(0, 2), proposals: [first, {
  ...second, plan: { ...second.plan, instead: 'Photos of <titles>.', without: [] },
  changes: [...second.changes, { part: 'instead', kind: 'changed', text: 'Photos of <titles>. ← Photos of covers.' },
    { part: 'without', kind: 'gone', text: 'No accounts.' }],
}] };
const open = (record: object, external = false) => mount({ ...record }, { step: 'proposing', external });

it('shows all seven parts, puts the consent and answers above the composer and reads the approved plan on demand', async () => {
  const app = await open(initial);
  expect(app.card()!.querySelector('details')).toBeNull();
  expect(app.names()).not.toContain('Try the core');
  const { plan } = first;
  for (const words of [plan.name, plan.purpose, plan.who, plan.instead, plan.better, plan.features[0].want, plan.without[0]]) {
    expect(app.card()!.textContent).toContain(words);
  }
  const input = app.host.querySelector('.chat-input')!;
  expect(input.querySelector('textarea')?.placeholder).toBe(t('en', 'proposalDraft'));
  expect(input.textContent).toContain('3 days of provider quota and one publishing at a public address');
  expect([...input.querySelectorAll('.chat-actions button')].map(button => button.textContent)).toEqual(['Approve', 'Another idea', 'Put away']);
  expect(input.querySelector('.chat-actions')!.compareDocumentPosition(input.querySelector('textarea')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await app.press('Approve');
  expect(app.posts.map(p => [p.path, p.body])).toEqual([[path('approve'), { version: 1 }]]);
  await app.posts[0].answer({ ...initial, state: 'building', step: 'foundation', proposals: [{ ...first, approvedAt: first.at }] });
  expect(app.card()).toBeNull();
  await app.press('Approved proposal · v1 ›');
  expect(app.dialog()!.textContent).toContain(plan.who);
});

it.each([3, 6, 12])('names %s hours in the approval line in both languages', async hours => {
  const app = await open({ ...initial, hours });
  expect(app.host.querySelector('.chat-input')!.textContent).toContain(`${hours} hours of provider quota`);
  await act(async () => app.store.setLanguage('ko'));
  expect(app.host.querySelector('.chat-input')!.textContent).toContain(`${hours}시간`);
});

it('reads the revision from a refused approval, announces it once and lets the owner check the earlier version', async () => {
  const app = await open(initial);
  const live = app.card()!.querySelector('[role="status"]')!;
  const mutations = vi.fn();
  const observer = new MutationObserver(mutations);
  observer.observe(live, { childList: true, characterData: true, subtree: true });
  await app.press('Approve');
  await app.posts[0].fail(new HttpError(409, { reason: 'changed', error: 'Read again', record: changed }));
  expect(live.textContent).toBe('Version 2 · Changes: 3');
  expect(app.host.textContent).toContain('Read again');
  expect(app.card()!.querySelector('ins')!.textContent).toContain('Added Feature 3');
  expect(app.card()!.querySelectorAll('del')[0].textContent).toContain('Removed covers.');
  expect(app.card()!.querySelectorAll('del')[1].textContent).toContain('No accounts.');
  expect(app.card()!.querySelector('titles')).toBeNull();
  expect(app.card()!.textContent).toContain('<titles>');
  await app.tell(changed, 'proposing');
  expect(mutations).toHaveBeenCalledTimes(1);
  observer.disconnect();
  const [whole, history] = app.card()!.querySelectorAll('details');
  expect(whole.open).toBe(false);
  await act(async () => { whole.querySelector('summary')!.click(); history.querySelector('summary')!.click(); });
  expect(whole.open && whole.textContent).toContain(first.plan.who);
  await app.press('Version 1');
  expect(app.dialog()!.textContent).toContain(first.plan.instead);
  await app.press('Close');
  await app.press('Approve v2');
  expect(app.posts[1].body).toEqual({ version: 2 });
});

it('settles a composer message in the proposal talk alone without a conversation frame', async () => {
  const app = await open(initial);
  const [question] = proposing.talk;
  await app.write(question.text);
  await app.press('Send');
  expect(app.posts[0].body).toMatchObject({ type: 'send', text: question.text });
  await app.posts[0].answer({ state: 'question', status: '', proposalTalk: true });
  expect(app.store.getState().outbox).toEqual({});
  await app.tell({ ...initial, talk: [question], answering: true }, 'proposing');
  expect(app.card()!.nextElementSibling!.textContent).toContain(question.text);
  expect(app.host.querySelector('.message-list')!.textContent).not.toContain(question.text);
  expect(app.host.textContent!.split(question.text)).toHaveLength(2);
});

it('keeps the talk below the proposal and blocks approval until the answer arrives, also in Korean', async () => {
  const app = await open(proposing);
  const talk = app.card()!.nextElementSibling!;
  expect(talk.textContent).toContain('YouCan it show a year?ClaudeYes. A third feature shows it.');
  expect(talk.textContent).toContain(t('en', 'proposalAnswering'));
  await app.press('Approve v2');
  expect(app.posts).toHaveLength(0);
  await act(async () => app.store.setLanguage('ko'));
  expect(app.host.textContent).toContain('3일 동안');
  expect(app.card()!.textContent).toContain('바뀐 곳 1개');
  await app.tell(changed, 'proposing');
  await app.press('버전 2 승인');
  expect(app.posts.at(-1)?.body).toEqual({ version: 2 });
});

it('allows an external reader to write or take over, with no other answer', async () => {
  const app = await open({ ...initial, talk: changed.talk, participants: [{ id: 'p1', number: 1 }] }, true);
  const talk = app.card()!.nextElementSibling!;
  expect(talk.textContent).toContain(changed.talk[1].text);
  expect(talk.textContent).not.toContain('Claude');
  expect(app.host.querySelector('#draft')).not.toBeNull();
  expect(app.host.querySelector('.chat-input .chat-actions')).toBeNull();
  expect(app.names()).toEqual(['Take over']);
  await app.press('Take over');
  expect(app.posts).toHaveLength(0);
  await app.press('Take over');
  expect(app.posts[0].path).toBe(path('take'));
});

it.each(['', '  A different direction  '])('asks for another idea with optional text %s', async text => {
  const app = await open(initial);
  await app.press('Another idea');
  await app.write(text);
  await app.press('Another idea');
  expect(app.posts.map(p => [p.path, p.body])).toEqual([[path('another'), text ? { text: text.trim() } : {}]]);
});

it('asks before putting away', async () => {
  const app = await open(initial);
  await app.press('Put away');
  expect(app.posts).toHaveLength(0);
  await app.press('Put away');
  expect(app.posts.map(p => [p.path, p.body])).toEqual([[path('away'), { yes: true }]]);
});

it('opens the changes and pictures only on demand while work waits, including a look from code alone', async () => {
  const decisions = [
    { id: 'd1', about: 'Concept', choice: 'Shorter sessions', reason: 'Less time available' },
    { id: 'd2', about: 'History', choice: 'Dropped from the plan', reason: 'No storage' },
  ];
  const looks = [
    { id: 'l1', state: 'done', feature: 'f1', seen: true, pictures: [{ path: '/', width: 390 }, { path: '/', width: 1280 }],
      changes: decisions.map(({ id, reason }, i) => ({ decision: id, reason, feature: i ? 'f2' : null, kind: i ? 'drop' : 'concept' })) },
    { id: 'l2', state: 'open', feature: 'f3', seen: false, pictures: [], changes: [] },
  ];
  const app = await mount({ ...initial, proposals: [{ ...first, approvedAt: first.at }], state: 'building', step: 'waiting',
    decisions, looks, features: [{ id: 'f1', title: 'List', state: 'landed' }, { id: 'f2', title: 'History', state: 'dropped', reason: 'No storage' },
      { id: 'f3', title: 'Search', state: 'landed' }] }, { step: 'building', external: true });
  expect(app.host.textContent).toMatch(/Approved proposal.*List · Concept · Shorter sessions.*and 1 more.*Search.*did not see.*Review in progress/);
  expect(app.host.textContent).not.toContain('Less time available');
  expect(app.host.querySelector('img')).toBeNull();
  const line = [...app.host.querySelectorAll('button')].find(button => button.textContent.includes('Shorter sessions'))!;
  await act(async () => line.click());
  expect(app.dialog()!.textContent).toMatch(/Shorter sessions.*Less time available.*History.*Dropped from the plan.*No storage/);
  const images = [...app.dialog()!.querySelectorAll('img')];
  expect(images.map(img => img.getAttribute('src'))).toEqual([path('looks/l1/pictures/0'), path('looks/l1/pictures/1')]);
  expect(images.map(img => img.alt)).toEqual(['List · 390px', 'List · 1280px']);
  for (const img of images) expect(app.dialog()!.textContent).toContain(img.alt);
  await act(async () => { images[0].dispatchEvent(new Event('error')); });
  expect(app.dialog()!.textContent).toContain(t('en', 'lookPictureFailed'));
  expect(app.posts).toEqual([]);
});


it('reads other work on appearance and reconnection, including in Another idea, but never for an external session', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const get = vi.fn(async () => ({ ...fixture.sheet, atWork: 3 })) as unknown as Transport['get'];
  const calls = { get, post: vi.fn() as unknown as Transport['post'] };
  const send = vi.fn(async () => ({ ok: true as const, data: {} }));
  const draw = async (online: boolean, external = false) => act(async () => root.render(
    <ProposalActions lang="en" online={online} external={external} send={send} version={1} answering={false} hours={72} calls={calls} />));
  await draw(true);
  expect(get).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Omakase projects at work now: 3.');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Another idea')!.click());
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Omakase projects at work now: 3.');
  expect(get).toHaveBeenCalledTimes(1);
  await draw(false);
  await draw(true);
  expect(get).toHaveBeenCalledTimes(2);
  await draw(true, true);
  await draw(false, true);
  await draw(true, true);
  expect(get).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  host.remove();
});

const evidence = {
  questions: [
    { question: 'Fast enough?', state: 'passed', value: '1 s', mark: 'under 2 s', judges: ['p1', 'p2'], how: 'Timed', limits: 'Offline only' },
    { question: 'Easy to repeat?', state: 'changed', value: '9 of 10', mark: '8 of 10', judges: ['p2'],
      missed: 'Only six repeats', change: 'Removed a step' },
  ],
  objection: { text: 'Too much typing', answer: 'Reuse the last entry' },
  departure: { what: 'Shorter form', why: 'Less time', better: 'One tap' },
  canOpen: true,
};
const tried = { ...initial, proposals: [{ ...first, ...evidence, plan: { ...first.plan, without: ['After v1: sharing'] } }] };

it('pairs each question and verdict in one heading before the folded plan, with approval independent of both', async () => {
  const app = await open(tried);
  const card = app.card()!;
  expect([...card.querySelectorAll('h4')].slice(0, 2).map(h => h.textContent)).toEqual([
    'Fast enough? ✓ Passed', 'Easy to repeat? ↻ Passed after a change',
  ]);
  expect(card.textContent).toMatch(/Reading log.*Keep the books.*Fast enough.*Measured: 1 s · Mark: under 2 s · Judged by Claude, Codex.*Timed · Offline only/);
  expect(card.textContent).toMatch(/9 of 10.*8 of 10.*Only six repeats.*Removed a step.*Too much typing.*Reuse the last entry.*Shorter form.*Less time.*One tap.*no visual design or sound.*Try the core.*Rest of the plan/);
  const fold = card.querySelector('details')!;
  expect(fold.open).toBe(false);
  expect(fold.textContent).toContain('After v1: sharing');
  expect(app.host.textContent).toContain('Only the trial was built before approval.');
  await app.press('Approve');
  expect(app.posts).toMatchObject([{ path: path('approve'), body: { version: 1 } }]);
});

it('keeps the marks below the earlier core results and hides an unavailable trial', async () => {
  const app = await open({ ...changed, proposals: [first, { ...second, ...evidence, beforeCore: true, canOpen: false }] });
  expect(app.card()!.textContent).toMatch(/core before the changes.*Fast enough.*Added Feature 3/);
  expect(app.card()!.querySelector('ins')!.closest('details')).toBeNull();
  expect(app.names()).not.toContain('Try the core');
  await act(async () => app.store.setLanguage('ko'));
  expect(app.card()!.textContent).toMatch(/바꾸기 전.*수정 후 통과/);
  expect(app.host.textContent).toContain('시험용으로 핵심만 만들었습니다');
});

it('lets external readers see supplied evidence with numbered judges but never open it', async () => {
  const app = await open({ ...tried, participants: [{ id: 'p1', number: 1 }, { id: 'p2', number: 2 }] }, true);
  expect(app.card()!.textContent).toContain('Judged by Participant 1, Participant 2');
  expect(app.names()).toEqual(['Take over']);
});

function stubTab() {
  const tab = { document: { body: { textContent: '' } }, opener: window, location: { replace: vi.fn() }, close: vi.fn() };
  vi.stubGlobal('open', vi.fn(() => tab));
  return tab;
}

it('reserves one tab during the press, shows progress and navigates it only when ready', async () => {
  const app = await open(tried);
  const tab = stubTab();
  await app.press('Try the core');
  expect(tab.opener).toBeNull();
  expect(tab.document.body.textContent).toBe('Preparing the trial…');
  expect(tab.location.replace).not.toHaveBeenCalled();
  await app.press('Preparing the trial…');
  expect(app.posts).toMatchObject([{ path: path('trial'), body: { version: 1 } }]);
  await app.posts[0].answer({ address: 'https://trial.example/' });
  expect(tab.location.replace).toHaveBeenCalledWith('https://trial.example/');
  expect(app.names()).toContain('Try the core');
});

it('closes a failed tab, explains why and keeps the open plan and the answers', async () => {
  const app = await open(tried);
  const fold = app.card()!.querySelector('details')!;
  await act(async () => fold.querySelector('summary')!.click());
  const tab = stubTab();
  await app.press('Try the core');
  await app.posts[0].fail(new HttpError(409, { reason: 'moved' }));
  expect(tab.close).toHaveBeenCalledOnce();
  expect(app.card()!.querySelector('[role="alert"]')!.textContent).toContain('branch has changed');
  expect(fold.open).toBe(true);
  await app.press('Try the core');
  await app.posts[1].answer({ address: 'javascript:alert(1)' });
  expect(tab.location.replace).not.toHaveBeenCalled();
  expect(app.card()!.textContent).toContain('Could not open the trial');
  await app.press('Another idea');
  expect(app.dialog()).not.toBeNull();
});

it('names the trial step and the end after missed trials in both languages', async () => {
  const room = { id: 'sample', name: 'Sample', state: 'working' as const, status: '', omakase: readOmakaseRoom({ ...fixture.rooms.planning, step: 'trying' }) };
  expect(roomStatusLabel('en', room)).toContain('Trying the core');
  expect(roomStatusLabel('ko', room)).toContain('핵심 시험 중');
  const { asking } = fixture.records;
  const app = await mount({ ...asking, ask: { ...asking.ask, deployed: false, reason: 'trials', address: null } });
  expect(app.host.textContent).toContain('None of the ideas met all the trial marks.');
  await act(async () => app.store.setLanguage('ko'));
  expect(app.host.textContent).toContain('모든 시험 기준을 충족한 아이디어가 없습니다.');
});
