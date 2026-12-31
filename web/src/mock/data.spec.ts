import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  liveBuildPath, liveChangePath, liveHostPath, liveHostsPath, livePath, liveValuePath, liveValuesPath, readBuild, readHosts,
  readLive, readValueNames,
} from '../api/live';
import { answerPublishPath, publishesPath, readPublishes } from '../api/publish';
import { roomStream, type ServerEvent } from '../api/transport';
import { publishEnd } from '../features/live/PublishCard';
import { initialState } from './data';
import { createEngine } from './engine';
import { createMockTransport } from './transport';

describe('mock modes', () => {
  it('starts the empty mode without projects or rooms', () => {
    const state = initialState('empty');
    expect(state.projects).toEqual([]);
    expect(state.rooms).toEqual({});
    expect(state.lobby).toEqual({ messages: [], notices: [] });
    expect(state.live).toEqual({});
  });
});

describe('mock Live', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function mock() {
    const engine = createEngine('default');
    const transport = createMockTransport(engine);
    const live = async (project: string) => readLive(await transport.get(livePath(project)))!;
    const requests = async (project: string) => readPublishes(await transport.get(publishesPath(project)))!;
    return { engine, transport, live, requests };
  }
  const published = () => vi.advanceTimersByTimeAsync(10_000);

  it('holds a running product, a failed publishing and a project that is not set up', async () => {
    const { transport, live, requests } = mock();
    const shop = await live('shop');
    expect(shop).toMatchObject({ state: 'running', running: true });
    expect(shop.addresses).toHaveLength(3);
    expect(shop.versions.filter((version) => !version.published)).toHaveLength(3);
    const hosts = readHosts(await transport.get(liveHostsPath('shop')))!;
    expect(hosts.names.map(({ host }) => host)).toEqual(['shop.example.com', 'store.example.com']);
    const notes = await live('notes');
    expect(notes).toMatchObject({ state: 'failed', lastBuild: { ok: false } });
    expect(readBuild(await transport.get(liveBuildPath('notes', notes.lastBuild!.version)))!.output).toContain('error');
    for (const project of ['game', 'api']) expect(await live(project)).toMatchObject({ state: 'not set up', commands: false });
    expect((await requests('shop')).map(({ state }) => state)).toEqual(['waiting']);
  });

  it('publishes through publishing to running and tells each change', async () => {
    const { transport, live, requests } = mock();
    const events: ServerEvent[] = [];
    const stop = transport.events([roomStream('shop')], 0, (event) => events.push(event), () => {});
    const answer = readLive(await transport.post(liveChangePath('shop', 'publish'), {}))!;
    expect(answer).toMatchObject({ state: 'publishing', step: 'prepare' });
    expect((await requests('shop'))[0].state).toBe('overtaken');
    await expect(transport.post(liveChangePath('shop', 'publish'), {})).rejects.toMatchObject({ status: 409 });
    await published();
    const after = await live('shop');
    expect(after).toMatchObject({ state: 'running', step: null, ahead: 0 });
    expect(after.versions).toHaveLength(5);
    expect(events.map((event) => event.kind as string)).toEqual(expect.arrayContaining(['live', 'publish']));
    stop();
  });

  it('returns, stops and starts', async () => {
    const { transport, live } = mock();
    const before = await live('shop');
    await transport.post(liveChangePath('shop', 'return:shop-v2'), {});
    await published();
    const returned = await live('shop');
    expect(returned.versions.map(({ id }) => id)).toEqual(['shop-v1', 'shop-v3', 'shop-v4', 'shop-v2']);
    expect(returned.versions.filter((version) => version.published).map(({ id }) => id)).toEqual(['shop-v2']);
    expect(returned.versions.at(-1)!.publishedAt).toBe(returned.commit!.publishedAt);
    expect(Date.parse(returned.commit!.publishedAt)).toBeGreaterThan(Date.parse(before.commit!.publishedAt));
    // It was not built again.
    expect(returned.lastBuild).toMatchObject({ version: 'shop-v2', ok: true, at: before.versions[1].publishedAt });
    expect(returned.ahead).toBe(4);
    expect(readLive(await transport.post(liveChangePath('shop', 'stop'), {}))).toMatchObject({ state: 'stopped', running: false });
    expect(readLive(await transport.post(liveChangePath('shop', 'start'), {}))).toMatchObject({ state: 'running', running: true });
    await expect(transport.post(liveChangePath('game', 'publish'), {})).rejects.toMatchObject({ status: 409 });
  });

  it('leaves no failed build after a return to a kept version', async () => {
    const { transport, live } = mock();
    const { lastBuild: failed } = await live('notes');
    await expect(transport.post(liveChangePath('notes', 'return:notes-v2'), {})).rejects.toMatchObject({ status: 409 });
    await transport.post(liveChangePath('notes', 'return:notes-v1'), {});
    await published();
    const after = await live('notes');
    expect(after).toMatchObject({ state: 'running', lastBuild: { version: 'notes-v1', ok: true, reason: '' } });
    await expect(transport.get(liveBuildPath('notes', failed!.version))).rejects.toMatchObject({ status: 404 });
    expect(readBuild(await transport.get(liveBuildPath('notes', 'notes-v1')))).toMatchObject({ ok: true, commit: after.commit!.id });
  });

  it('keeps value names only, and connects and removes a host name', async () => {
    const { transport, live } = mock();
    const set = readValueNames(await transport.post(liveValuesPath('shop'), { name: 'API_URL', value: 'kept-nowhere' }));
    expect(set).toContain('API_URL');
    expect((await live('shop')).valuesNewer).toBe(true);
    expect(JSON.stringify(createEngine('default').getState().live)).not.toContain('kept-nowhere');
    expect(readValueNames(await transport.del(liveValuePath('shop', 'API_URL')))).not.toContain('API_URL');
    expect(readValueNames(await transport.get(liveValuesPath('shop')))).toEqual(['PAGE_SIZE', 'PAYMENT_KEY', 'SHOP_TITLE', 'SITE_TITLE']);

    // The needed values that are empty are counted again with each save and removal, for Live and for a waiting card.
    const counts = async () => [(await live('shop')).neededEmpty,
      ...readPublishes(await transport.get(publishesPath('shop')))!.map((request) => request.neededEmpty)];
    expect(await counts()).toEqual([1, 1]);
    await transport.post(liveValuesPath('shop'), { name: 'DATABASE_URL', value: 'kept-nowhere' });
    expect(await counts()).toEqual([0, 0]);
    await transport.del(liveValuePath('shop', 'PAYMENT_KEY'));
    await transport.del(liveValuePath('shop', 'DATABASE_URL'));
    expect(await counts()).toEqual([2, 2]);
    await transport.post(liveValuesPath('shop'), { name: 'PAYMENT_KEY', value: 'kept-nowhere' });

    const added = readHosts(await transport.post(liveHostsPath('shop'), { host: 'new.example.com' }))!;
    expect(added.names.at(-1)).toMatchObject({ host: 'new.example.com', state: 'connecting' });
    await published();
    expect((await live('shop')).addresses).toContain('https://new.example.com/');
    const removed = readHosts(await transport.del(liveHostPath('shop', 'new.example.com')))!;
    expect(removed.names).toHaveLength(2);
    await expect(transport.post(liveHostsPath('shop'), { host: 'shop.example.org' })).rejects.toMatchObject({ status: 409 });
  });

  it('ends the waiting card as published when publish is pressed', async () => {
    const { engine, transport, live, requests } = mock();
    const [waiting] = await requests('shop');
    await transport.post(answerPublishPath('shop', waiting.id), { answer: 'publish' });
    expect((await requests('shop'))[0].state).toBe('publishing');
    await published();
    expect((await requests('shop'))[0].state).toBe('published');
    expect((await live('shop')).commit!.id).toBe(waiting.commit);
    const last = engine.getState().rooms.shop!.timeline.at(-1)!;
    expect(last.type === 'message' && publishEnd({ who: 'assistant', text: last.message.text })).toBe(waiting.id);
  });
});
