// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createEngine } from '../mock/engine';
import { createMockTransport } from '../mock/transport';
import { createTransport, HttpError, READ, type Connection, type ServerEvent } from './transport';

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
  const events: ServerEvent[] = [];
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

it.each(['the answer', 'its body'])('ends a read without %s after the limit, and no request that changes something', async (missing) => {
  vi.useFakeTimers();
  const signals: (AbortSignal | null | undefined)[] = [];
  const request = vi.fn((_path: RequestInfo | URL, init?: RequestInit) => {
    signals.push(init?.signal);
    return missing === 'the answer' ? new Promise<Response>(() => {})
      : Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response);
  });
  const transport = createTransport({ request, EventStream: FakeSource as unknown as typeof EventSource });
  const ended = vi.fn();
  transport.get('/api/lobby/conversations/a').catch(ended);
  const changed = vi.fn();
  transport.post('/api/lobby/frame', {}).then(changed, changed);
  await vi.advanceTimersByTimeAsync(READ.limitMs - 1);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledOnce();
  // Not an answer of the server, so nothing takes it for a refusal.
  expect(ended.mock.calls[0]![0]).not.toBeInstanceOf(HttpError);
  expect(signals[0]!.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(READ.limitMs * 10);
  expect(changed).not.toHaveBeenCalled();
  expect(signals[1]).toBeUndefined();
});

it('leaves no timer behind a read that was answered', async () => {
  vi.useFakeTimers();
  const transport = createTransport({ request: async () => Response.json({ rooms: [] }), EventStream: FakeSource as unknown as typeof EventSource });
  expect(await transport.get('/api/rooms')).toEqual({ rooms: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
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

// The external listener: its session answer has no `paired`, and a session that ended is refused.
function externalPlane() {
  const server = { state: 'active', status: 200 };
  const request = vi.fn(async (path: RequestInfo | URL) => path === '/api/session'
    ? Response.json({ plane: 'external', state: server.state })
    : Response.json({}, { status: server.status }));
  const transport = createTransport({ request, EventStream: FakeSource as unknown as typeof EventSource, retryMs: 10 });
  return { server, request, transport };
}

it('reopens an external stream while the session lives, and never after it ended', async () => {
  vi.useFakeTimers();
  const { server, transport } = externalPlane();
  await transport.get('/api/session');
  const states: (Connection | 'unpaired')[] = [];
  const stop = transport.events([], 0, () => {}, (state) => states.push(state));
  FakeSource.opened[0].onerror?.();
  await vi.advanceTimersByTimeAsync(10);
  expect(FakeSource.opened).toHaveLength(2);

  // The stream of an ended session is refused; the event source does not tell the status, the session answer does.
  server.state = 'none';
  FakeSource.opened[1].onerror?.();
  await vi.advanceTimersByTimeAsync(1000);
  expect(FakeSource.opened).toHaveLength(2);
  expect(states).toEqual(['connecting', 'lost', 'lost', 'unpaired']);
  stop();
});

it('ends the external stream when any request answers 401', async () => {
  vi.useFakeTimers();
  const { server, transport } = externalPlane();
  await transport.get('/api/session');
  const onState = vi.fn();
  transport.events([], 0, () => {}, onState);
  server.status = 403;
  await expect(transport.post('/api/rooms/sample/frame', {})).rejects.toMatchObject({ status: 403 });
  expect(FakeSource.opened[0].close).not.toHaveBeenCalled();

  server.status = 401;
  await expect(transport.post('/api/external/touch', {})).rejects.toMatchObject({ status: 401 });
  expect(onState).toHaveBeenLastCalledWith('unpaired');
  expect(FakeSource.opened[0].close).toHaveBeenCalledOnce();
  // A late error of the closed source starts no retry.
  FakeSource.opened[0].onerror?.();
  await vi.advanceTimersByTimeAsync(1000);
  expect(FakeSource.opened).toHaveLength(1);
});

it('leaves the stream of a paired device to the store after a 401', async () => {
  const transport = createTransport({
    request: async (path) => path === '/api/session' ? Response.json({ plane: 'control', paired: true })
      : Response.json({}, { status: 401 }),
    EventStream: FakeSource as unknown as typeof EventSource,
  });
  await transport.get('/api/session');
  const onState = vi.fn();
  const stop = transport.events([], 0, () => {}, onState);
  await expect(transport.get('/api/rooms')).rejects.toMatchObject({ status: 401 });
  expect(onState.mock.calls).toEqual([['connecting']]);
  expect(FakeSource.opened[0].close).not.toHaveBeenCalled();
  stop();
});
