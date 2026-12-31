import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LIVE_VIEW } from '../../api/live';
import { HttpError } from '../../api/transport';
import { mount, project, roomView } from '../../test/harness';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LIVE = `/api/rooms/${project.id}/live`;
const commit = { id: '3f2a91c0d4e5', subject: 'Tidy the sign-in page', at: '2026-01-04T00:00:00.000Z',
  publishedAt: '2026-01-05T03:00:00.000Z', version: 'v1' };
const running = {
  hosting: true, state: 'running', running: true, addresses: ['https://app.example.test/', 'https://other.example.test/'],
  commands: true, commit, ahead: 4, versions: [], lastBuild: { version: 'v1', commit: commit.id, ok: true, reason: null, at: '' },
  valuesNewer: false, keepsEnding: false, publishing: null,
};
const publishing = { ...running, state: 'publishing', publishing: { step: 'build', commit: '8b10c2e' } };
const failedBuild = { version: 'v2', commit: '8b10c2e', ok: false, reason: 'Two type errors.', at: '' };
const notSetUp = { ...running, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null, lastBuild: null };

const host = () => app!.host;
const view = () => host().querySelector<HTMLElement>('.chat-scroll')!;
const card = () => view().querySelector('section')!.textContent!;
const primary = () => view().querySelector<HTMLButtonElement>('button.primary');
const label = () => primary()!.querySelector('.pending-button-label')!.textContent;
const pressed = (name: string) => [...view().querySelectorAll('button')]
  .find((button) => button.querySelector('.pending-button-label')?.textContent === name);
const press = (name: string) => act(async () => pressed(name)!.click());
const alertText = () => view().querySelector('[role="alert"]')?.textContent;

const ROWS = ['Host names', 'Environment values', 'Earlier versions', 'Build records'];
const rowNames = () => [...view().querySelectorAll('button.menu-row')].map(({ textContent }) => textContent);
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const inSheet = (name: string, within: ParentNode = sheet()) => [...within.querySelectorAll('button')]
  .find((button) => (button.querySelector('.pending-button-label') ?? button).textContent === name);
const pressSheet = (name: string, within?: ParentNode) => act(async () => inSheet(name, within)!.click());
const lines = () => [...sheet().querySelectorAll<HTMLElement>('li')];
const line = (words: string) => lines().find((row) => row.textContent!.includes(words))!;
const sheetAlert = () => sheet().querySelector('[role="alert"]')?.textContent;
const busy = (button: HTMLButtonElement | undefined) => [button!.getAttribute('aria-busy'), button!.disabled];
const field = (name: string) => sheet().querySelector<HTMLInputElement>(`input[name="${name}"]`);
const enter = (name: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(name), value);
  field(name)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const openSheet = (name: string) => act(async () => [...view().querySelectorAll<HTMLButtonElement>('button.menu-row')]
  .find(({ textContent }) => textContent === name)!.click());
/** Holds the answer of the next removal. */
function holdDelete() {
  let resolve!: (value: unknown) => void;
  app!.del.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  return (value: unknown) => act(async () => resolve(value));
}

it('puts four rows under the publish button, each opening a sheet over the view', async () => {
  await openLive(running);
  const [, publish, rows] = view().children;
  expect(publish.contains(primary())).toBe(true);
  expect([...rows.querySelectorAll('button')].map(({ textContent }) => textContent)).toEqual(ROWS);
  for (const name of ROWS) {
    await openSheet(name);
    expect(sheet().getAttribute('aria-label')).toBe(name);
    expect(view().contains(sheet())).toBe(false);
    await pressSheet('Close');
    expect(sheet()).toBeNull();
  }
  expect(app!.post).not.toHaveBeenCalled();
});

const HOSTS = `${LIVE}/hosts`;
const hostNames = {
  zone: 'example.test', failed: null,
  names: [{ host: 'other.example.test', state: 'connected' },
    { host: 'shop.example.test', state: 'unconnected', reason: 'It was not connected yet. Add it again.' }],
};

it('lists the addresses, adds a name, keeps a refused one and removes one', async () => {
  const answers = await openLive(running);
  answers[HOSTS] = hostNames;
  await openSheet('Host names');
  expect(lines().map((row) => row.querySelector('a, strong')!.textContent))
    .toEqual(['other.example.test', 'shop.example.test', 'app.example.test']);
  expect(line('other.example.test').textContent).toContain('Connected');
  expect(line('shop.example.test').textContent).toContain('Not connected');
  expect(line('shop.example.test').textContent).toContain('It was not connected yet.');

  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'Another project holds www.example.test.' }));
  await enter('host', 'www.example.test');
  await pressSheet('Add');
  expect(app!.post).toHaveBeenLastCalledWith(HOSTS, { host: 'www.example.test' });
  // Under the field.
  expect(field('host')!.closest('label')!.nextElementSibling!.textContent).toBe('Another project holds www.example.test.');
  expect(field('host')!.value).toBe('www.example.test');

  const added = holdPost();
  await pressSheet('Add');
  expect(busy(inSheet('Add'))).toEqual(['true', true]);
  expect([sheetAlert(), field('host')!.value, lines().length]).toEqual([undefined, 'www.example.test', 3]);
  const connecting = { ...hostNames, names: [...hostNames.names, { host: 'www.example.test', state: 'connecting' }] };
  answers[HOSTS] = connecting;
  await added.resolve(connecting);
  expect(field('host')!.value).toBe('');
  expect(line('www.example.test').textContent).toContain('Connecting');

  // The end of the connection comes as an event.
  answers[HOSTS] = { ...hostNames, failed: { host: 'www.example.test', reason: 'No certificate was issued.' } };
  await told({ change: 'hosts', host: 'www.example.test' });
  expect(lines()).toHaveLength(3);
  expect(sheetAlert()).toBe('www.example.test: No certificate was issued.');

  const removed = holdDelete();
  await pressSheet('Remove', line('shop.example.test'));
  expect(app!.del).toHaveBeenCalledWith(`${HOSTS}/shop.example.test`);
  expect(busy(inSheet('Remove', line('shop.example.test')))).toEqual(['true', true]);
  const left = { ...hostNames, names: [hostNames.names[0]] };
  answers[HOSTS] = left;
  await removed(left);
  expect(sheet().textContent).not.toContain('shop.example.test');
});

it('says to connect a preview domain first and has no field without one', async () => {
  const answers = await openLive({ ...running, addresses: [] });
  answers[HOSTS] = { zone: null, names: [], failed: null };
  await openSheet('Host names');
  expect(sheet().textContent).toContain('Connect a preview domain in Settings first.');
  expect(sheet().querySelector('input')).toBeNull();
});

const VALUES = `${LIVE}/values`;

const named = [
  { name: 'DB_URL', saved: false, asked: true, needed: true, about: 'Where the orders are kept <b>bold</b>', form: 'postgres://user:pass@host/name', without: 'The product does not start' },
  { name: 'SENTRY_DSN', saved: false, asked: true, needed: false, about: 'Where errors are sent', form: '', without: '' },
  { name: 'API_KEY', saved: true, asked: true, needed: true, about: 'The key of the payment API', form: 'sk_live_…', without: 'A payment fails' },
  { name: 'MAIL_KEY', saved: false, asked: true, needed: true, about: 'The key of the mail service', form: '', without: 'No mail is sent' },
  { name: 'OLD_TITLE', saved: true, asked: false },
];
const valuesOf = (values: object[]) => ({ names: [], values });
const savedNow = (...names: string[]) => valuesOf(named.map((value) => names.includes(value.name) ? { ...value, saved: true } : value));
const alone = () => sheet().querySelector<HTMLElement>('.value-focus');
const valueLines = () => lines().map((row) => row.textContent);
const openLine = (name: string) => act(async () => line(name).querySelector('button')!.click());

it('lists one line per value, the named ones first, and counts the needed ones that are empty', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf(named);
  await openSheet('Environment values');
  expect([...sheet().querySelectorAll('h3')].map(({ textContent }) => textContent))
    .toEqual(['The agent can change these too', 'Only you enter these', 'Add a value of your own']);
  expect(valueLines()).toEqual([
    'DB_URLneeded · empty', 'SENTRY_DSNoptional · empty', 'API_KEYneeded · saved', 'MAIL_KEYneeded · empty', 'OLD_TITLEnot asked for now · saved',
  ]);
  expect(lines().map((row) => row.querySelector('.value-dot')!.getAttribute('data-state')))
    .toEqual(['needed', 'optional', 'saved', 'needed', 'saved']);
  expect(sheet().querySelector('[role="status"]')!.textContent).toBe('Needed values that are empty: 2');
  expect(inSheet('Fill the empty values · 3')).toBeDefined();
  expect(sheet().textContent).toContain('A changed value applies from the next publishing.');
  expect(sheet().textContent).toContain('could read these values, including secret values, from the running product');

  // With none empty neither the count nor the button is there.
  answers[VALUES] = savedNow('DB_URL', 'SENTRY_DSN', 'MAIL_KEY');
  await told({ change: 'values' });
  expect(valueLines()[0]).toBe('DB_URLneeded · saved');
  expect(sheet().querySelector('[role="status"]')).toBeNull();
  expect([...sheet().querySelectorAll('button')].some(({ textContent }) => textContent!.startsWith('Fill the empty values'))).toBe(false);
});

it('shows open cards above secret lines, takes back changes and shows refusals on the card', async () => {
  const answers = await openLive(running);
  const entries = [
    { name: 'COUNT', asked: true, saved: true, needed: true, open: true, value: '50', about: 'Items per page', change: { at: '2026-01-05T03:00:00.000Z', previous: '20' } },
    { name: 'TITLE', asked: true, saved: true, open: true, value: 'Hello', about: 'Title' },
    { name: 'EMPTY', asked: true, saved: false, open: true, about: 'Greeting' },
    ...named,
  ];
  answers[VALUES] = valuesOf(entries);
  await openSheet('Environment values');
  const cards = [...sheet().querySelectorAll<HTMLElement>('.value-card')];
  expect(cards.map((card) => card.querySelector('code')!.textContent)).toEqual(['COUNT', 'TITLE', 'EMPTY']);
  expect(cards[0].textContent).toContain('20 → 50');
  expect(cards[0].getAttribute('data-changed')).toBe('true');
  expect(cards[1].textContent).not.toContain('Take back');
  expect(cards[2].textContent).toContain('empty');
  expect(sheet().querySelector('.value-secret')!.textContent).toContain('API_KEY');
  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'Changed since.' }));
  await pressSheet('Take back', cards[0]);
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'COUNT', undo: '2026-01-05T03:00:00.000Z' });
  expect(cards[0].querySelector('[role="alert"]')!.textContent).toBe('Changed since.');
  app!.post.mockResolvedValueOnce({ names: [] });
  answers[VALUES] = valuesOf([{ ...entries[0], value: '20', change: undefined }, ...entries.slice(1)]);
  await pressSheet('Take back', cards[0]);
  expect(sheet().querySelector('.value-card')!.textContent).not.toContain('Take back');
});

it('edits open values, converts kinds, escapes controls and fills both kinds in order', async () => {
  const answers = await openLive(running);
  const entries = [
    { name: 'COUNT', asked: true, saved: true, open: true, value: '50', about: 'Count' },
    { name: 'ODD', asked: true, saved: true, open: true, value: 'a\\u0001b'.replace('\\u0001', String.fromCharCode(1)), about: 'Odd' },
    { name: 'OPTIONAL', asked: true, saved: false, needed: false, open: true, about: 'Optional' },
    { name: 'REQUIRED', asked: true, saved: false, needed: true, about: 'Required' },
  ];
  answers[VALUES] = valuesOf(entries);
  await openSheet('Environment values');
  expect(line('ODD').textContent).toContain('a\\u0001b');
  await pressSheet('Change', line('ODD'));
  expect([field('value')!.type, field('value')!.value]).toEqual(['text', '']);
  await act(async () => alone()!.querySelector<HTMLButtonElement>('.value-back')!.click());
  await pressSheet('Change', line('COUNT'));
  expect([field('value')!.type, field('value')!.value, sheet().querySelector('.value-rest')!.hasAttribute('inert')]).toEqual(['text', '50', true]);
  app!.post.mockResolvedValueOnce({ names: [] });
  answers[VALUES] = valuesOf([{ ...entries[0], open: false }, ...entries.slice(1)]);
  await pressSheet('Make secret');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'COUNT', open: false });
  await openLine('COUNT');
  expect([field('value')!.type, field('value')!.value]).toEqual(['password', '']);
  await enter('value', 'New count');
  await act(async () => sheet().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  app!.post.mockResolvedValueOnce({ names: [] });
  await pressSheet('Save');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'COUNT', value: 'New count', open: true });
  await pressSheet('Fill the empty values · 2');
  expect(alone()!.getAttribute('aria-label')).toBe('REQUIRED');
  await pressSheet('Skip');
  expect(alone()!.getAttribute('aria-label')).toBe('OPTIONAL');
  expect(field('value')!.type).toBe('text');
});

it('keeps the open part when empty, and adds a name as open only when chosen', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf([]);
  await openSheet('Environment values');
  expect(sheet().textContent).toContain('The agent can change these too');
  expect(sheet().querySelector('.value-secret')).toBeNull();
  await enter('name', 'LABEL');
  await enter('value', 'Hello');
  await act(async () => sheet().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  app!.post.mockResolvedValueOnce({ names: ['LABEL'] });
  await pressSheet('Save');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'LABEL', value: 'Hello', open: true });
});

it('shows an empty previous value in a coordinator change', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf([{ name: 'LABEL', asked: true, saved: true, open: true, value: 'Hi', about: 'Label',
    change: { at: '2026-01-05T03:00:00.000Z', previous: null } }]);
  await openSheet('Environment values');
  expect(line('LABEL').textContent).toContain('empty → Hi');
  expect(inSheet('Take back', line('LABEL'))).toBeDefined();
});

it('shows a pressed value alone above the dimmer list, with what the project wrote as plain text', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf(named);
  await openSheet('Environment values');
  expect(alone()).toBeNull();
  await openLine('DB_URL');
  expect(alone()!.getAttribute('aria-label')).toBe('DB_URL');
  expect(alone()!.querySelector('code')!.textContent).toBe('DB_URL');
  expect(alone()!.querySelector('.value-badge')!.textContent).toBe('needed');
  expect(alone()!.querySelector('b')).toBeNull();
  expect(alone()!.textContent).toContain('Where the orders are kept <b>bold</b>');
  expect([...alone()!.querySelectorAll('dt, dd')].map(({ textContent }) => textContent))
    .toEqual(['Form', 'postgres://user:pass@host/name', 'Without it', 'The product does not start']);
  expect(alone()!.querySelector('.value-back')!.textContent).toBe('← Environment values · empty 3 / 5');
  expect([field('value')!.type, document.activeElement]).toEqual(['password', field('value')]);
  // The list stays below, dimmer and not pressable, and nothing else takes a value.
  const rest = sheet().querySelector('.value-rest')!;
  expect([rest.hasAttribute('inert'), lines().length, line('DB_URL').querySelector('button')!.getAttribute('aria-current')])
    .toEqual([true, 5, 'true']);
  expect(alone()!.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([field('name'), sheet().querySelectorAll('input').length, inSheet('Skip')]).toEqual([null, 2, undefined]);

  await act(async () => alone()!.querySelector<HTMLButtonElement>('.value-back')!.click());
  expect([alone(), rest.hasAttribute('inert')]).toEqual([null, false]);
  // An empty form or without has no row, and an empty pair has no block.
  await openLine('MAIL_KEY');
  expect([...alone()!.querySelectorAll('dt')].map(({ textContent }) => textContent)).toEqual(['Without it']);
  await act(async () => alone()!.querySelector<HTMLButtonElement>('.value-back')!.click());
  await openLine('SENTRY_DSN');
  expect([alone()!.querySelector('dl'), alone()!.querySelector('.value-badge')!.textContent]).toEqual([null, 'optional']);
});

it('goes through the empty values in turn, the needed ones first, and returns to the list after the last', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf(named);
  await openSheet('Environment values');
  await pressSheet('Fill the empty values · 3');
  expect(alone()!.getAttribute('aria-label')).toBe('DB_URL');

  const saved = holdPost();
  await enter('value', 's3cret-value');
  await pressSheet('Save and next');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'DB_URL', value: 's3cret-value' });
  expect(busy(inSheet('Save and next'))).toEqual(['true', true]);
  answers[VALUES] = savedNow('DB_URL');
  await saved.resolve({ names: ['DB_URL'] });
  // The next needed one, before the optional one that the project named earlier.
  expect([alone()!.getAttribute('aria-label'), field('value')!.value, document.activeElement])
    .toEqual(['MAIL_KEY', '', field('value')]);
  expect(document.body.innerHTML).not.toContain('s3cret-value');
  expect(JSON.stringify(app!.store.getState())).not.toContain('s3cret-value');

  await pressSheet('Skip');
  expect(alone()!.getAttribute('aria-label')).toBe('SENTRY_DSN');
  expect(app!.post).toHaveBeenCalledTimes(1);
  // The last one: nothing follows it.
  expect([inSheet('Save and next'), Boolean(inSheet('Save'))]).toEqual([undefined, true]);
  await pressSheet('Skip');
  expect(alone()).toBeNull();
  expect(valueLines().slice(0, 2)).toEqual(['DB_URLneeded · saved', 'SENTRY_DSNoptional · empty']);
  expect(inSheet('Fill the empty values · 2')).toBeDefined();
});

it('adds a name of the owner, replaces a saved value and removes one, and shows no saved value again', async () => {
  const answers = await openLive(running);
  answers[VALUES] = valuesOf(named);
  await openSheet('Environment values');
  expect(field('value')!.type).toBe('password');
  // A refused value stays for another try.
  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'The name of a value does not start with a digit.' }));
  await enter('name', '1X');
  await enter('value', 'other');
  await pressSheet('Save');
  expect([sheetAlert(), field('name')!.value, field('value')!.value])
    .toEqual(['The name of a value does not start with a digit.', '1X', 'other']);
  await enter('name', 'SHOP_TITLE');
  answers[VALUES] = valuesOf([...named, { name: 'SHOP_TITLE', saved: true, asked: false }]);
  app!.post.mockResolvedValueOnce({ names: ['SHOP_TITLE'] });
  await pressSheet('Save');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'SHOP_TITLE', value: 'other' });
  expect([sheetAlert(), field('name')!.value, field('value')!.value, valueLines().at(-1)])
    .toEqual([undefined, '', '', 'SHOP_TITLEnot asked for now · saved']);

  // A saved one opens empty: it is replaced, never shown.
  await openLine('API_KEY');
  expect([field('value')!.value, field('value')!.type]).toEqual(['', 'password']);
  await enter('value', 'n3w-value');
  app!.post.mockResolvedValueOnce({ names: ['API_KEY'] });
  await pressSheet('Save');
  expect(app!.post).toHaveBeenLastCalledWith(VALUES, { name: 'API_KEY', value: 'n3w-value' });
  expect(alone()).toBeNull();
  expect(document.body.innerHTML).not.toMatch(/n3w-value|other/);

  await openLine('OLD_TITLE');
  expect(alone()!.textContent).toContain('The project does not ask for this value now.');
  const removed = holdDelete();
  await pressSheet('Remove');
  expect(app!.del).toHaveBeenCalledWith(`${VALUES}/OLD_TITLE`);
  expect(busy(inSheet('Remove'))).toEqual(['true', true]);
  answers[VALUES] = valuesOf(named.slice(0, 4));
  await removed({ names: [] });
  expect([alone(), lines().length]).toEqual([null, 4]);

  answers[VALUES] = valuesOf([]);
  await told({ change: 'values' });
  expect(sheet().textContent).toContain('No value is saved yet.');
});

it('lists the saved names of an older server that answers names alone', async () => {
  const answers = await openLive(running);
  answers[VALUES] = { names: ['API_KEY', 'SHOP_TITLE'] };
  await openSheet('Environment values');
  expect(valueLines()).toEqual(['API_KEYnot asked for now · saved', 'SHOP_TITLEnot asked for now · saved']);
  expect([...sheet().querySelectorAll('h3')].map(({ textContent }) => textContent)).toEqual(['The agent can change these too', 'Only you enter these', 'Add a value of your own']);
  expect(sheet().querySelector('[role="status"]')).toBeNull();
  await openLine('API_KEY');
  expect([Boolean(inSheet('Remove')), field('value')!.type]).toEqual([true, 'password']);
});

const version = (id: string, hash: string, subject: string, published = false) =>
  ({ id, commit: hash, subject, committedAt: commit.at, publishedAt: commit.publishedAt, published });
const kept = [version('v0', '1a2b3c4d5e', 'Add the first page'), version('v1', commit.id, commit.subject, true)];

it('returns to an earlier version and shows the progress as publishing does', async () => {
  const answers = await openLive({ ...running, versions: kept });
  await openSheet('Earlier versions');
  expect(lines().map((row) => row.querySelector('code')!.textContent)).toEqual(['3f2a91c', '1a2b3c4']);
  expect(line('3f2a91c').textContent).toContain('On the address now');
  expect(line('3f2a91c').querySelector('button')).toBeNull();
  expect(line('1a2b3c4').textContent).toContain('Add the first page');
  expect(line('1a2b3c4').textContent).toMatch(/\d:\d\d/);

  const answer = holdPost();
  await pressSheet('Return to this version');
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/versions/v0`, {}]]);
  expect(busy(inSheet('Return to this version'))).toEqual(['true', true]);
  answers[LIVE] = { ...publishing, versions: kept, publishing: { step: 'start', commit: kept[0].commit } };
  await told({ change: 'publishing', step: 'start' });
  expect(sheet().querySelector('[role="status"]')!.textContent).toBe('Publishing · starting');
  expect(line('3f2a91c').textContent).toContain('On the address now');

  const back = { ...running, commit: { ...commit, id: kept[0].commit, subject: kept[0].subject },
    versions: [{ ...kept[1], published: false }, { ...kept[0], published: true }] };
  answers[LIVE] = back;
  await answer.resolve(back);
  expect(line('1a2b3c4').textContent).toContain('On the address now');
  expect(card()).toContain('Add the first page');

  app!.post.mockRejectedValueOnce(new HttpError(424, { error: 'It did not answer.' }));
  await pressSheet('Return to this version');
  expect(sheetAlert()).toBe('It did not answer.');
});

it('lists the last result of each version and opens one record that scrolls sideways by itself', async () => {
  const answers = await openLive({ ...running, state: 'failed', versions: kept, lastBuild: failedBuild });
  answers[`${LIVE}/builds/v2`] = { ...failedBuild, at: commit.publishedAt, output: 'src/a.ts: error' };
  await openSheet('Build records');
  expect(lines().map((row) => [row.querySelector('code')!.textContent, row.querySelector('p:nth-of-type(2)')!.textContent]))
    .toEqual([['8b10c2e', 'Build or start failed'], ['3f2a91c', 'Built'], ['1a2b3c4', 'Built']]);
  expect(sheet().querySelector('pre')).toBeNull();

  let resolve!: (value: unknown) => void;
  const get = app!.get.getMockImplementation()!;
  app!.get.mockImplementationOnce(() => new Promise((done) => { resolve = done as typeof resolve; }));
  await pressSheet('Show record', line('8b10c2e'));
  expect(busy(inSheet('Show record', line('8b10c2e')))[0]).toBe('true');
  await act(async () => resolve(await get(`${LIVE}/builds/v2`)));
  const record = sheet().querySelector('pre')!;
  expect(record.textContent).toBe('src/a.ts: error');
  expect(record.classList).toContain('overflow-x-auto');
  expect(line('8b10c2e').textContent).toContain('Two type errors.');

  await pressSheet('Hide record');
  expect(sheet().querySelector('pre')).toBeNull();
  // The server has no record of this one.
  await pressSheet('Show record', line('1a2b3c4'));
  expect(sheetAlert()).toBe('The server did not do this and gave no reason.');
});

/** The room at its Live view. A change of `answers[LIVE]` is what the next read gets. */
async function openLive(state: unknown) {
  const answers: Record<string, unknown> = { [LIVE]: state };
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Status');
  await app.click('Live');
  return answers;
}
const told = (data: object) => app!.emit({ stream: roomView.stream, kind: 'live' as never, data });
/** Holds the answer of the next press. */
function holdPost() {
  let settle!: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
  app!.post.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
  return { resolve: (value: unknown) => act(async () => settle.resolve(value)), reject: (error: unknown) => act(async () => settle.reject(error)) };
}

it('is the fourth view, reads the product when it opens and sends nothing', async () => {
  app = await mount({ answers: { [LIVE]: running } });
  await app.open(roomView);
  expect([...host().querySelectorAll('.room-tabs button')].map((tab) => tab.textContent)).toEqual(['Chat', 'Sketch', 'Showcase', 'Status']);
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  expect(reads()).toBe(0);
  await app.click('Status');
  await app.click('Live');
  expect(reads()).toBe(1);
  expect(card()).toContain('Running');
  expect(app.post).not.toHaveBeenCalled();
});

it('shows the product alone at the top with the publish button directly under it', async () => {
  await openLive(running);
  for (const words of ['Running', 'app.example.test', '3f2a91c', 'Tidy the sign-in page', 'Published ']) expect(card()).toContain(words);
  expect(card()).not.toContain('other.example.test');
  const [first, second] = view().children;
  expect(first.matches('section.chat-card')).toBe(true);
  expect([...second.children]).toEqual([primary()]);
});

it.each([
  ['publishing', publishing, ['Publishing · building'], ['failed']],
  ['stopped', { ...running, state: 'stopped', running: false }, ['Stopped'], ['not running']],
  ['failed beside an earlier version', { ...running, state: 'failed', lastBuild: failedBuild },
    ['Failed', 'Two type errors.', 'The earlier version keeps running.'], ['not running']],
  ['failed at the first publishing', { ...notSetUp, state: 'failed', lastBuild: failedBuild }, ['Two type errors.', 'ask for it'], ['earlier']],
  ['failed by itself', { ...running, state: 'failed', running: false }, ['The product is not running.'], ['publishing failed']],
  ['stopped after a failed publishing', { ...running, state: 'stopped', running: false, lastBuild: failedBuild }, ['Stopped', 'Two type errors.'], ['earlier']],
  ['ending again and again', { ...running, state: 'failed', running: false, keepsEnding: true }, ['keeps ending'], ['is not running']],
  ['older than the values', { ...running, valuesNewer: true }, ['older than the saved environment values'], []],
  ['without an address', { ...running, addresses: [] }, ['no public address yet'], []],
])('says in words what is so: %s', async (_name, state, words, absent) => {
  await openLive(state);
  for (const said of words) expect(card()).toContain(said);
  for (const unsaid of absent) expect(card()).not.toContain(unsaid);
});

it('says how to ask for hosting and offers no publish button while nothing is set up', async () => {
  const answers = await openLive(notSetUp);
  expect(card()).toContain('No hosted product.');
  expect(card()).toContain('ask for it in this room’s chat');
  expect([primary(), pressed('Start'), pressed('Stop'), view().querySelector('a')]).toEqual([null, undefined, undefined, null]);
  // Values are entered, and a failed build is read, before anything is published.
  expect(rowNames()).toEqual(ROWS);
  // A server that cannot host says why instead.
  answers[LIVE] = { ...notSetUp, hosting: false, reason: 'This server has no project user.' };
  await told({ change: 'values' });
  expect(card()).toContain('This server has no project user.');
  expect(card()).not.toContain('ask for it');
  expect(view().querySelector('button')).toBeNull();
});

it.each([[4, 'Publish · 4 commits ahead'], [1, 'Publish · 1 commit ahead'], [0, 'Publish · 0 commits ahead'],
  [null, 'Publish · commits ahead not known']])('says how far the release branch is ahead: %s', async (ahead, words) => {
  await openLive({ ...running, ahead });
  expect(label()).toBe(words);
});

it('shows a publishing as in progress at once and as done only after the server says so', async () => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/publish`, {}]]);
  expect(primary()!.getAttribute('aria-busy')).toBe('true');
  expect(primary()!.disabled).toBe(true);
  expect(card()).toContain('Running');

  answers[LIVE] = publishing;
  await answer.resolve(publishing);
  expect(card()).toContain('Publishing · building');
  expect(primary()!.getAttribute('aria-busy')).toBe('true');

  // The event alone brings the end.
  answers[LIVE] = { ...running, commit: { ...commit, id: '8b10c2e00000', subject: 'Add a search' }, ahead: 0 };
  await told({ change: 'published', version: 'v2' });
  expect(card()).toContain('8b10c2e Add a search');
  expect(primary()!.getAttribute('aria-busy')).toBeNull();
  expect(label()).toBe('Publish · 0 commits ahead');
});

it('shows why a publishing was refused, gives the button back and drops the reason after one that went well', async () => {
  await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  await answer.reject(new HttpError(409, { error: 'The product is being stopped now.' }));
  expect(alertText()).toBe('The product is being stopped now.');
  expect(primary()!.disabled).toBe(false);
  await told({ change: 'published' });
  expect(alertText()).toBeUndefined();

  app!.post.mockRejectedValueOnce(new HttpError(424, null));
  await press('Publish · 4 commits ahead');
  expect(alertText()).toBe('The server did not do this and gave no reason.');
});

it('lets the state decide when a press got no answer', async () => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  answers[LIVE] = publishing;
  await answer.reject(new TypeError('offline'));
  expect(card()).toContain('Publishing');
  expect(alertText()).toBeUndefined();
});

it('stops without another question, offers the start in its place and opens the first address', async () => {
  const answers = await openLive(running);
  const link = view().querySelector('a')!;
  expect([link.textContent, link.href]).toEqual(['Open', 'https://app.example.test/']);

  const stopped = { ...running, state: 'stopped', running: false };
  const answer = holdPost();
  await press('Stop');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/stop`, {}]]);
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  expect(card()).toContain('Running');
  answers[LIVE] = stopped;
  await answer.resolve(stopped);
  expect(card()).toContain('Stopped');
  expect(pressed('Stop')).toBeUndefined();

  app!.post.mockRejectedValueOnce(new HttpError(424, { error: 'It did not start.' }));
  await press('Start');
  expect(app!.post).toHaveBeenLastCalledWith(`${LIVE}/start`, {});
  expect(alertText()).toBe('It did not start.');
});

it('says that it could not be read, keeps what it showed and waits for the connection', async () => {
  const answers = await openLive({ state: 'unheard of' });
  expect(alertText()).toBe('Could not read what this project hosts.');
  answers[LIVE] = running;
  await app!.connect('lost');
  await app!.connect('online');
  expect(alertText()).toBeUndefined();
  await app!.connect('lost');
  expect(card()).toContain('Running');
  expect([primary()!.disabled, pressed('Stop')!.disabled]).toEqual([true, true]);
});

it('follows the release branch without an event and tells no count that it could not confirm', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const answers = await openLive({ ...running, ahead: 0 });
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(LIVE_VIEW.refreshMs); });
  expect(label()).toBe('Publish · 0 commits ahead');
  answers[LIVE] = { ...running, ahead: 2 };
  await wait();
  expect(label()).toBe('Publish · 2 commits ahead');

  answers[LIVE] = null;
  await wait();
  expect(label()).toBe('Publish · commits ahead not known');
  expect(card()).toContain('Running');
  answers[LIVE] = { ...running, ahead: 3 };
  await wait();
  expect(label()).toBe('Publish · 3 commits ahead');
  await app!.connect('lost');
  expect(label()).toBe('Publish · commits ahead not known');
  await app!.connect('online');
  expect(label()).toBe('Publish · 3 commits ahead');

  // A hidden page asks nothing until the owner returns, and a closed view nothing at all.
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const before = reads();
  await wait();
  expect(reads()).toBe(before);
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(reads()).toBe(before + 1);
  await app!.click('Chat');
  await wait();
  expect(reads()).toBe(before + 1);
});

it('takes the count back at its limit while the refresh still waits for its answer', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  await openLive({ ...running, ahead: 0 });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  const before = reads();
  let answer!: (value: unknown) => void;
  const get = app!.get.getMockImplementation()!;
  app!.get.mockImplementation((path) => path === LIVE ? new Promise<never>((resolve) => { answer = resolve as typeof answer; }) : get(path));
  await wait(LIVE_VIEW.refreshMs);
  expect(reads()).toBe(before + 1);
  expect(label()).toBe('Publish · 0 commits ahead');
  await wait(LIVE_VIEW.staleMs - LIVE_VIEW.refreshMs);
  expect(reads()).toBe(before + 1);
  expect(label()).toBe('Publish · commits ahead not known');
  expect(card()).toContain('Running');
  await act(async () => answer({ ...running, ahead: 2 }));
  expect(label()).toBe('Publish · 2 commits ahead');
});

it('keeps a stop that runs on the server in progress, and gives it back when it failed', async () => {
  const answers = await openLive({ ...running, running: false, changing: 'stop' });
  expect(card()).toContain('Running');
  expect(card()).not.toContain('not running');
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  expect([pressed('Start'), primary()!.disabled]).toEqual([undefined, true]);
  answers[LIVE] = running;
  await told({ change: 'stop-failed' });
  expect(card()).toContain('Running');
  expect([pressed('Stop')!.disabled, primary()!.disabled]).toEqual([false, false]);
});

it.each([['Stop', 'stop'], ['Publish · 4 commits ahead', 'publish']])('settles a press by the state after a reconnection, and a late answer changes nothing: %s', async (name, change) => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press(name);
  // An event during the press does not settle it.
  await told({ change: 'values' });
  expect(primary()!.disabled).toBe(true);
  await app!.connect('lost');
  // The server still works on it when the connection is back.
  answers[LIVE] = change === 'stop' ? { ...running, changing: 'stop' } : publishing;
  await app!.connect('online');
  expect(primary()!.disabled).toBe(true);
  answers[LIVE] = { ...running, state: 'stopped', running: false, ahead: 0 };
  await told({ change: 'stopped' });
  expect(card()).toContain('Stopped');
  expect([pressed('Start')!.disabled, primary()!.disabled]).toEqual([false, false]);
  await answer.resolve(running);
  expect(card()).toContain('Stopped');
  expect(label()).toBe('Publish · 0 commits ahead');
});

it('drops a late refusal of a press that a reconnection settled, and leaves the next press alone', async () => {
  const answers = await openLive(running);
  const first = holdPost();
  await press('Stop');
  await app!.connect('lost');
  answers[LIVE] = null;
  await app!.connect('online');
  // Nothing was confirmed yet.
  expect(pressed('Stop')!.disabled).toBe(true);
  answers[LIVE] = running;
  await told({ change: 'values' });
  expect(pressed('Stop')!.disabled).toBe(false);
  const second = holdPost();
  await press('Stop');
  await first.reject(new HttpError(409, { error: 'Too late.' }));
  expect(alertText()).toBeUndefined();
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  answers[LIVE] = { ...running, state: 'stopped', running: false };
  await second.resolve(answers[LIVE]);
  expect(card()).toContain('Stopped');
});

it('has no English left in Korean', async () => {
  app = await mount({ language: 'ko', answers: { [LIVE]: { ...running, addresses: [], valuesNewer: true, commit: { ...commit, id: '1234567', subject: '정리' } } } });
  await app.open(roomView);
  await app.click('상태');
  await app.click('라이브');
  expect(label()).toBe('배포 · 4커밋 앞섬');
  expect(view().textContent).not.toMatch(/[A-Za-z]{2,}/);
  for (const name of ['호스트 이름', '환경 값', '이전 버전', '빌드 기록']) {
    await openSheet(name);
    expect(sheet().textContent).not.toMatch(/[A-Za-z]{2,}/);
    await pressSheet('닫기');
  }
});

// A publish card in the conversation (WEB-48).
const REQUESTS = `${LIVE}/requests`;
const asked = {
  id: 'p1', project: project.id, conversation: null, commit: '8b10c2e4d5f6a7', subject: 'Add a search', ahead: 3,
  commands: null, at: '2026-01-06T00:00:00.000Z', state: 'waiting', reason: null,
};
const endLine = (id: string, state: string) => `Publish request ${id} (8b10c2e4d5f6): ${state}`;
const cards = () => [...host().querySelectorAll<HTMLElement>('.publish-card')];
const status = () => cards()[0]?.querySelector('[role="status"]')?.textContent;
const cardButtons = () => [...cards()[0]!.querySelectorAll('button')].map(({ textContent }) => textContent);
const session = { plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 30 };

async function openRequests(requests: object[], extra: Record<string, unknown> = {}, language = 'en') {
  const answers: Record<string, unknown> = { [REQUESTS]: { requests }, ...extra };
  app = await mount({ answers, language });
  await app.open(roomView);
  /** The server changes the requests and says so. */
  return (...next: object[]) => {
    answers[REQUESTS] = { requests: next };
    return app!.emit({ stream: roomView.stream, kind: 'publish' as never, data: next.at(-1) });
  };
}
const pressCard = (name: string) => act(async () => [...cards()[0]!.querySelectorAll('button')]
  .find(({ textContent }) => textContent === name)!.click());

it('names in a waiting card what would go public and offers two answers', async () => {
  const change = await openRequests([asked]);
  expect(cards()).toHaveLength(1);
  for (const words of ['8b10c2e', 'Add a search', '3 commits ahead']) expect(cards()[0]!.textContent).toContain(words);
  expect(cards()[0]!.textContent).not.toContain('commands');
  expect(cardButtons()).toEqual(['Publish', 'Not now']);
  await change({ ...asked, ahead: null, commands: { build: 'npm run <b>build</b>', serve: 'node serve.mjs' } });
  expect([...cards()[0]!.querySelectorAll('.approval-preview')].map(({ textContent }) => textContent))
    .toEqual(['npm run <b>build</b>', 'node serve.mjs']);
  expect(cards()[0]!.textContent).toContain('No count of commits ahead');
  expect(app!.post).not.toHaveBeenCalled();
});

it.each([
  ['published', null, 'Published.'],
  ['failed', 'Two type errors.', 'The publishing failed.'],
])('shows a press on publish at once and its end when the server says so: %s', async (state, reason, words) => {
  const change = await openRequests([asked], { [LIVE]: publishing });
  const answer = holdPost();
  await pressCard('Publish');
  expect(app!.post.mock.calls).toEqual([[`${REQUESTS}/p1`, { answer: 'publish' }]]);
  expect([status(), cardButtons()]).toEqual(['Publishing', []]);
  await change({ ...asked, state: 'publishing' });
  await answer.resolve({ ...asked, state: 'publishing' });
  expect(status()).toBe('Publishing · building');
  await change({ ...asked, state, reason });
  await app!.frame({ type: 'notice', text: endLine('p1', state) });
  expect(status()).toBe(words);
  if (reason) expect(cards()[0]!.textContent).toContain(reason);
  expect(cardButtons()).toEqual([]);
});

it('shows a card as declined after not now', async () => {
  const change = await openRequests([asked]);
  const answer = holdPost();
  await pressCard('Not now');
  expect(app!.post.mock.calls).toEqual([[`${REQUESTS}/p1`, { answer: 'not-now' }]]);
  expect([...cards()[0]!.querySelectorAll('button')].map(({ disabled }) => disabled)).toEqual([true, true]);
  await change({ ...asked, state: 'not-now' });
  await answer.resolve({});
  await app!.frame({ type: 'notice', text: endLine('p1', 'not now') });
  expect([status(), cardButtons()]).toEqual(['Declined. Nothing was published.', []]);
});

it('says why a press was refused and gives the buttons back', async () => {
  await openRequests([asked]);
  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'A publishing runs now.' }));
  await pressCard('Publish');
  expect(cards()[0]!.querySelector('[role="alert"]')!.textContent).toBe('A publishing runs now.');
  expect(cardButtons()).toEqual(['Publish', 'Not now']);
});

const cardAlert = () => cards()[0]!.querySelector('[role="alert"]')?.textContent;
const locked = () => [...cards()[0]!.querySelectorAll('button')].map(({ disabled }) => disabled);
const UNSURE = 'No answer came, so it is not known yet whether this was done. The card shows it once the server tells.';
const UNHEARD = 'No answer came, and the request still waits on the server. Your press can still arrive there. You can press again: only the first answer to arrive counts.';
/** Holds the next read of the requests. */
function holdRead() {
  let settle!: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
  const reply = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  const read = app!.get.getMockImplementation()!;
  let held = false;
  app!.get.mockImplementation((path) => {
    if (held || path !== REQUESTS) return read(path);
    held = true;
    return reply;
  });
  return { resolve: (...requests: object[]) => act(async () => settle.resolve({ requests })), reject: () => act(async () => settle.reject(new Error('late'))) };
}

it('lets the server decide after a connection was lost during a press', async () => {
  await openRequests([asked]);
  holdPost();
  await pressCard('Publish');
  await app!.connect('lost');
  expect([status(), locked()]).toEqual([UNSURE, [true, true]]);
  const read = holdRead();
  await app!.connect('online');
  // Being online again tells nothing of the press.
  expect([status(), locked()]).toEqual([UNSURE, [true, true]]);
  await read.resolve(asked);
  // The press can still arrive there, so it is not told as failed.
  expect([status(), cardAlert(), locked()]).toEqual([UNHEARD, undefined, [false, false]]);
});

it('shows the publishing that began although the answer to the press was lost', async () => {
  await openRequests([asked], { [LIVE]: publishing });
  const answer = holdPost();
  await pressCard('Publish');
  await app!.connect('lost');
  const offline = holdRead();
  await answer.reject(new TypeError('Failed to fetch'));
  await offline.reject();
  const read = holdRead();
  await app!.connect('online');
  expect([status(), cardAlert(), locked()]).toEqual([UNSURE, undefined, [true, true]]);
  await read.resolve({ ...asked, state: 'publishing' });
  expect([status(), cardAlert(), cardButtons()]).toEqual(['Publishing · building', undefined, []]);
});

it.each([
  ['Publish', new TypeError('Failed to fetch')],
  ['Publish', new HttpError(502, null)],
  ['Not now', new TypeError('Failed to fetch')],
])('keeps a press on %s without an answer unsure until a read succeeds: %s', async (name, lost) => {
  const change = await openRequests([asked]);
  const read = holdRead();
  app!.post.mockRejectedValueOnce(lost);
  await pressCard(name);
  expect([status(), cardAlert(), locked()]).toEqual([UNSURE, undefined, [true, true]]);
  await read.reject();
  expect([status(), cardAlert(), locked()]).toEqual([UNSURE, undefined, [true, true]]);
  expect(host().textContent).toContain('Could not load the requests to publish.');
  // Also in a card that was left and opened again.
  await app!.click('Status');
  await app!.click('Live');
  await app!.click('Chat');
  expect([status(), locked()]).toEqual([UNSURE, [true, true]]);
  await change(asked);
  expect([status(), cardAlert(), locked()]).toEqual([UNHEARD, undefined, [false, false]]);
});

it('shows a publishing that begins when the press arrives after the read that followed the loss', async () => {
  const change = await openRequests([asked], { [LIVE]: publishing });
  const answer = holdPost();
  await pressCard('Publish');
  await app!.connect('lost');
  await app!.connect('online');
  expect([status(), cardAlert(), locked()]).toEqual([UNHEARD, undefined, [false, false]]);
  // Neither another read that comes before it nor the lost answer refuses the press.
  await change(asked);
  await answer.reject(new TypeError('Failed to fetch'));
  expect([status(), cardAlert(), locked()]).toEqual([UNHEARD, undefined, [false, false]]);
  await change({ ...asked, state: 'publishing' });
  expect([status(), cardAlert(), cardButtons()]).toEqual(['Publishing · building', undefined, []]);
});

it('takes another press while the first can still arrive', async () => {
  const change = await openRequests([asked]);
  const first = holdPost();
  await pressCard('Publish');
  await app!.connect('lost');
  await app!.connect('online');
  const second = holdPost();
  await pressCard('Not now');
  expect(app!.post.mock.calls.map(([, body]) => body)).toEqual([{ answer: 'publish' }, { answer: 'not-now' }]);
  // The first came too late, which says nothing of the second.
  await first.reject(new HttpError(409, { error: 'The request does not wait for an answer any more.' }));
  expect([cardAlert(), locked()]).toEqual([undefined, [true, true]]);
  await change({ ...asked, state: 'not-now' });
  await second.resolve({});
  await app!.frame({ type: 'notice', text: endLine('p1', 'not now') });
  expect([status(), cardButtons()]).toEqual(['Declined. Nothing was published.', []]);
});

it('does not take a read from before the loss as the outcome of a press', async () => {
  const change = await openRequests([asked]);
  const answer = holdPost(), early = holdRead();
  await change(asked);
  await pressCard('Publish');
  await app!.connect('lost');
  await early.resolve(asked);
  expect([status(), locked()]).toEqual([UNSURE, [true, true]]);
  // An answer that comes after all counts, also before the read after it does.
  holdRead();
  await answer.resolve({ ...asked, state: 'publishing' });
  expect([status(), cardButtons()]).toEqual(['Publishing', []]);
});

it.each([
  ['overtaken', 'A newer request of the project replaced it.', ['Overtaken', 'A newer request of the project replaced it.']],
  ['overtaken', 'A publishing started from Live came first.', ['Overtaken', 'A publishing started from Live came first.']],
  ['interrupted', 'Cut.', ['The outcome is not known.']],
])('says without buttons that a card is %s: %s', async (state, reason, words) => {
  await openRequests([{ ...asked, state, reason }]);
  await app!.frame({ type: 'notice', text: endLine('p1', `${state} — ${reason}`) });
  for (const said of words) expect(cards()[0]!.textContent).toContain(said);
  expect(cardButtons()).toEqual([]);
});

it('shows an external session the card without buttons and without commands', async () => {
  // Even commands the server should not send are not shown.
  await openRequests([{ ...asked, commands: { build: 'npm run build', serve: 'node serve.mjs' } }], { '/api/session': session });
  expect(cards()[0]!.textContent).toContain('Add a search');
  expect(cards()[0]!.textContent).not.toContain('npm run build');
  expect([status(), cardButtons()]).toEqual(['Waiting for an answer on a trusted device.', []]);
});

it('says that the requests could not be read and reads them again', async () => {
  const answers: Record<string, unknown> = { [REQUESTS]: null };
  app = await mount({ answers });
  await app.open(roomView);
  expect(host().textContent).toContain('Could not load the requests to publish.');
  answers[REQUESTS] = { requests: [asked] };
  await act(async () => [...host().querySelectorAll('.chat-scroll button')]
    .find(({ textContent }) => textContent === 'Try again' || textContent === 'Retry')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(host().textContent).not.toContain('Could not load the requests to publish.');
  expect(cards()).toHaveLength(1);
});

it('has a card without English in Korean', async () => {
  await openRequests([{ ...asked, commit: '1234567', subject: '검색', commands: { build: '1', serve: '2' } }], {}, 'ko');
  expect(cardButtons()).toEqual(['배포', '나중에']);
  expect(cards()[0]!.textContent).not.toMatch(/[A-Za-z]{2,}/);
});

// The count of needed values that are empty (WEB-48). It holds back no press.
const emptyBadge = () => view().querySelector('.menu-badge');
const emptyNote = () => view().querySelector('[role="note"]')?.textContent;

it('counts the empty needed values on the row and under the publish button, and keeps the button pressable', async () => {
  const answers = await openLive({ ...running, neededEmpty: 2 });
  expect([emptyBadge()!.textContent, emptyBadge()!.getAttribute('aria-label')]).toEqual(['2', 'Needed values that are empty: 2']);
  expect(emptyBadge()!.closest('button')!.querySelector('.menu-text')!.textContent).toBe('Environment values');
  expect(emptyNote()).toBe('Needed values that are empty: 2');
  expect(primary()!.parentElement!.nextElementSibling!.textContent).toBe(emptyNote());
  expect(primary()!.disabled).toBe(false);
  app!.post.mockResolvedValueOnce({ ...publishing, neededEmpty: 2 });
  answers[LIVE] = { ...publishing, neededEmpty: 2 };
  await press('Publish · 4 commits ahead');
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/publish`, {}]]);
});

it.each([[{ ...running, neededEmpty: 0 }], [running], [{ ...running, neededEmpty: 'two' }]])(
  'shows no count with no needed value empty or an answer without one', async (state) => {
    await openLive(state);
    expect([emptyBadge(), emptyNote(), rowNames()]).toEqual([null, undefined, ROWS]);
  });

it('takes the count away from the row when the last needed value is saved in the sheet', async () => {
  const one = [{ name: 'DB_URL', saved: false, asked: true, needed: true, about: '', form: '', without: '' }];
  const answers = await openLive({ ...running, neededEmpty: 1 });
  answers[VALUES] = { values: one };
  expect(emptyBadge()!.textContent).toBe('1');
  await act(async () => emptyBadge()!.closest('button')!.click());
  await act(async () => [...sheet().querySelectorAll<HTMLButtonElement>('.value-line')][0]!.click());
  await enter('value', 's3cret-value');
  const reads = app!.get.mock.calls.length;
  // The server says that the values changed, and the view reads the product again.
  answers[VALUES] = { values: [{ ...one[0], saved: true }] };
  answers[LIVE] = { ...running, neededEmpty: 0, valuesNewer: true };
  app!.post.mockResolvedValueOnce({ names: ['DB_URL'] });
  await pressSheet('Save');
  await told({ change: 'values' });
  expect(app!.get.mock.calls.length).toBeGreaterThan(reads);
  expect([emptyBadge(), emptyNote()]).toEqual([null, undefined]);
  expect(rowNames()).toEqual(ROWS);
});

it('says on a publish card how many needed values are empty, above its answers, and keeps publish pressable', async () => {
  const change = await openRequests([{ ...asked, neededEmpty: 3 }]);
  const said = [...cards()[0]!.querySelectorAll('p')].find(({ textContent }) => textContent === 'Needed values that are empty: 3')!;
  expect(said.className).toContain('text-warning');
  expect(said.nextElementSibling).toBe(cards()[0]!.querySelector('.chat-actions'));
  expect([...cards()[0]!.querySelectorAll('button')].map(({ disabled }) => disabled)).toEqual([false, false]);
  await pressCard('Publish');
  expect(app!.post.mock.calls).toEqual([[`${REQUESTS}/p1`, { answer: 'publish' }]]);
  // With none empty, and from a server that tells no count, the card says nothing.
  await change({ ...asked, id: 'p2', neededEmpty: 0 });
  expect(cards()[0]!.textContent).not.toContain('Needed values');
  await change({ ...asked, id: 'p3' });
  expect(cards()[0]!.textContent).not.toContain('Needed values');
});

it('reads a waiting card again when the values change, so its count follows a save and a delete', async () => {
  const answers: Record<string, unknown> = { [REQUESTS]: { requests: [{ ...asked, neededEmpty: 1 }] } };
  app = await mount({ answers });
  await app.open(roomView);
  const said = () => cards()[0]!.textContent!.includes('Needed values that are empty: 1');
  expect(said()).toBe(true);
  // Only the `live` stream tells a saved value: no `publish` event follows it.
  answers[REQUESTS] = { requests: [{ ...asked, neededEmpty: 0 }] };
  await told({ change: 'values' });
  expect(said()).toBe(false);
  expect(cardButtons()).toEqual(['Publish', 'Not now']);
  answers[REQUESTS] = { requests: [{ ...asked, neededEmpty: 1 }] };
  await told({ change: 'values' });
  expect(said()).toBe(true);
  // Another change of the product reads no request.
  const reads = () => app!.get.mock.calls.filter(([path]) => path === REQUESTS).length;
  const before = reads();
  await told({ change: 'started' });
  expect(reads()).toBe(before);
});

it('shows an external session the same line on the card', async () => {
  await openRequests([{ ...asked, neededEmpty: 1 }], { '/api/session': session });
  expect(cards()[0]!.textContent).toContain('Needed values that are empty: 1');
  expect(cardButtons()).toEqual([]);
});
