// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createEngine } from '../mock/engine';
import { createMockTransport } from '../mock/transport';
import { createTransport, HttpError, type Connection, type HyperEvent } from './transport';

class FakeSource {
  static opened: FakeSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) { FakeSource.opened.push(this); }
}

afterEach(() => {
  FakeSource.opened = [];
  vi.useRealTimers();
});

it('reopens after the last received id and reports loss and recovery', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => Response.json({ paired: true }));
  const transport = createTransport({ request, EventStream: FakeSource as unknown as typeof EventSource, retryMs: 10 });
  const events: HyperEvent[] = [];
  const states: (Connection | 'unpaired')[] = [];
  const stop = transport.events([], 7, (event) => events.push(event), (state) => states.push(state));
  const [first] = FakeSource.opened;
  expect(new URLSearchParams(first.url.split('?')[1]).get('after')).toBe('7');
  expect(new URLSearchParams(first.url.split('?')[1]).has('streams')).toBe(false);
  first.onopen?.();
  first.onmessage?.({ data: JSON.stringify({ id: 9, stream: 'system', kind: 'connection', data: null }) });
  first.onerror?.();
  expect(first.close).toHaveBeenCalledOnce();
  expect(states).toEqual(['connecting', 'online', 'lost']);

  await vi.advanceTimersByTimeAsync(10);
  const [, second] = FakeSource.opened;
  expect(request).toHaveBeenCalledWith('/api/session', expect.objectContaining({ credentials: 'same-origin' }));
  expect(new URLSearchParams(second.url.split('?')[1]).get('after')).toBe('9');
  second.onopen?.();
  for (const id of [9, 11]) {
    second.onmessage?.({ data: JSON.stringify({ id, stream: 'system', kind: 'connection', data: null }) });
  }
  expect(events.map(({ id }) => id)).toEqual([9, 11]);
  expect(states).toEqual(['connecting', 'online', 'lost', 'online']);
  stop();
  expect(second.close).toHaveBeenCalledOnce();
});

it('reports revocation when the session probe after a stream error is unpaired', async () => {
  vi.useFakeTimers();
  const transport = createTransport({
    request: async () => Response.json({ paired: false }),
    EventStream: FakeSource as unknown as typeof EventSource,
    retryMs: 10,
  });
  const onState = vi.fn();
  const stop = transport.events(['system'], 0, () => {}, onState);
  FakeSource.opened[0].onerror?.();
  await vi.advanceTimersByTimeAsync(10);
  expect(onState).toHaveBeenLastCalledWith('unpaired');
  expect(FakeSource.opened).toHaveLength(1);
  stop();
});

it('deletes with the device cookie and no body, and reports a refusal', async () => {
  const request = vi.fn(async (path: RequestInfo | URL, _init?: RequestInit) => path === '/api/memory/gone'
    ? Response.json({ error: 'refused' }, { status: 409 }) : new Response(null, { status: 204 }));
  const transport = createTransport({ request, EventStream: FakeSource as unknown as typeof EventSource });
  expect(await transport.del('/api/memory/m1')).toBeUndefined();
  expect(request).toHaveBeenCalledWith('/api/memory/m1', { method: 'DELETE', credentials: 'same-origin', cache: 'no-store' });
  await expect(transport.del('/api/memory/gone')).rejects.toMatchObject({ status: 409, data: { error: 'refused' } });
});

it('has del in the mock, which refuses it as an unknown route', async () => {
  await expect(createMockTransport(createEngine('empty')).del('/api/memory/m1')).rejects.toBeInstanceOf(HttpError);
});

it('delivers rights, domain and owner events and drops a kind the contract does not name', () => {
  const transport = createTransport({ EventStream: FakeSource as unknown as typeof EventSource });
  const kinds: string[] = [];
  const stop = transport.events([], 0, ({ kind }) => kinds.push(kind), () => {});
  for (const [index, kind] of ['rights', 'domain', 'unknown', 'owner'].entries()) {
    FakeSource.opened[0].onmessage?.({ data: JSON.stringify({ id: index + 1, stream: 'system', kind, data: {} }) });
  }
  expect(kinds).toEqual(['rights', 'domain', 'owner']);
  stop();
});
