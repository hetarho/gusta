import { act } from 'react';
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
