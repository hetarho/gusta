import { afterEach, expect, it } from 'vitest';
import { mount, project } from '../../test/harness';

const path = '/api/previews?project=sample';
const preview = (name: string, kind: string) => ({
  id: name, project: project.id, name, kind, url: `https://${name}--sample.preview.example/`,
});

let app: Awaited<ReturnType<typeof mount>>;
afterEach(() => app.unmount());

const rows = () => [...app.host.querySelectorAll('.preview-row')].map((row) =>
  [row.querySelector('strong')!.textContent, row.querySelector('p')!.textContent]);
const system = (data: unknown) => app.emit({ stream: 'system', kind: 'previews', data });

it('lists previews with name, kind and state, groups a comparison and opens addresses in a new tab', async () => {
  const answers = { [path]: [preview('main', 'branch'), preview('cart-b', 'variant'), preview('wire', 'sketch'), preview('cart-a', 'variant')] };
  app = await mount({ answers });
  await app.open();
  await app.click('Previews');
  expect(rows()).toEqual([
    ['main', 'Branch · Open'], ['cart-a', 'Variant · Open'], ['cart-b', 'Variant · Open'], ['wire', 'Sketch · Open'],
  ]);
  const comparison = app.host.querySelector('[aria-label="Comparison cart"]')!;
  expect([...comparison.querySelectorAll('h3, strong')].map((element) => element.textContent))
    .toEqual(['Comparison: cart', 'cart-a', 'cart-b']);
  const link = comparison.querySelector('a')!;
  expect(link.getAttribute('href')).toBe('https://cart-a--sample.preview.example/');
  expect(link.target).toBe('_blank');
  // One word is drawn. A screen reader hears which one it opens.
  expect([link.textContent, link.getAttribute('aria-label')]).toEqual(['Open', 'Open preview: cart-a']);
  expect(link.rel).toBe('noopener noreferrer');
});

it('puts what can be opened before what ended, whenever it opened', async () => {
  const answers: Record<string, unknown> = { [path]: [preview('main', 'branch')] };
  app = await mount({ answers });
  await app.open();
  await app.click('Previews');
  answers[path] = [];
  await system({ closed: { id: 'main', project: project.id, kind: 'branch', name: 'main', reason: 'limit' } });
  answers[path] = [preview('wire', 'sketch')];
  await system({ opened: preview('wire', 'sketch') });
  expect(rows().map(([name]) => name)).toEqual(['wire', 'main']);
});

it('follows preview events and shows why one stopped or failed', async () => {
  const answers: Record<string, unknown> = { [path]: [preview('main', 'branch')] };
  app = await mount({ answers });
  // History that replays before the list is asked for leaves no rows behind.
  await system({ closed: { id: 'old', project: project.id, kind: 'branch', name: 'old', reason: 'gone' } });
  await app.open();
  await app.click('Previews');
  expect(rows()).toEqual([['main', 'Branch · Open']]);

  answers[path] = [];
  await system({ closed: { id: 'main', project: project.id, kind: 'branch', name: 'main', reason: 'gone' } });
  await system({ closed: { id: 'docs', project: project.id, kind: 'branch', name: 'docs', reason: 'closed' } });
  await system({ failed: { project: project.id, name: 'cart-a', reason: 'The server exited.' } });
  await system({ opened: preview('other', 'branch') });
  expect(rows()).toEqual([
    ['main', 'Branch · Server ended'], ['docs', 'Branch · Closed'], ['cart-a', 'Preview failed: The server exited.'],
  ]);
  expect(app.host.querySelector('.preview-row a')).toBeNull();

  answers[path] = [preview('main', 'branch')];
  await system({ opened: preview('main', 'branch') });
  expect(rows()).toEqual([
    ['main', 'Branch · Open'], ['docs', 'Branch · Closed'], ['cart-a', 'Preview failed: The server exited.'],
  ]);
  await system({ opened: { ...preview('elsewhere', 'branch'), project: 'another' } });
  expect(rows()).toHaveLength(3);
});

it('links only web addresses and says when the list cannot be read', async () => {
  const answers: Record<string, unknown> = { [path]: [{ ...preview('main', 'branch'), url: 'javascript:alert(1)' }] };
  app = await mount({ answers });
  await app.open();
  await app.click('Previews');
  expect(app.host.querySelector('.preview-row a')).toBeNull();
  answers[path] = { error: 'not a list' };
  await app.click('Chat');
  await app.click('Previews');
  expect(app.host.querySelector('.chat-scroll [role="alert"]')!.textContent).toBe('Could not load the previews.');
});
