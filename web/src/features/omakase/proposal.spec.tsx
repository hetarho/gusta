import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Transport } from '../../api/transport';
import { ProposalActions } from './Proposal';
import { expect, it, vi } from 'vitest';
import fixture from '../../api/__fixtures__/omakase.json';
import { HttpError } from '../../api/transport';
import { t } from '../../i18n/strings';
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
