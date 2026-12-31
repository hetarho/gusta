// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest';
import { conversationKey } from '../../api/conversations';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, type Transport } from '../../api/transport';
import { transcriptText } from '../../app/outbox';
import { createClientBuild, FILE_DRAFT_BUILD_SUFFIX } from '../../app/client-build';
import { createStore } from '../../app/store';
import { restoreFileLabels, type FileUploader } from './file';

// Use the same formatter and parser exercised by the server's chat-files tests.
const { labelOf, filesIn } = await import(new URL('../../../../src/chat-files.mjs', import.meta.url).href) as {
  labelOf(file: { name: string; path: string }): string;
  filesIn(text: string): { id: string; name: string; path: string }[];
};
const id = 'de000000-0000-4000-8000-000000000001';
const name = '보고 (1).pdf';
const path = `/files/${id}/${name}`;
const label = labelOf({ name, path });
const uploaded = { id, name, bytes: 3, label };
const record = { id, name, bytes: 3, removed: false, removesAt: null };
const photo = { mediaType: 'image/png', data: 'AAAA' };
const pdf = new File(['pdf'], name);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}

function tabStorage(quota = Infinity) {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const used = [...entries].reduce((sum, [name, stored]) => sum + (name === key ? 0 : stored.length), 0);
      if (used + value.length > quota) throw new Error('QuotaExceededError');
      entries.set(key, value);
    },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

function fixture(quota?: number) {
  const stream = 'room:one';
  const server = conversationServer(['lobby', stream]);
  const first = server.add(stream, [['Earlier', 'Saved']]);
  const second = server.add(stream, [['Another', 'Saved']]);
  const key = conversationKey(stream, first);
  const view = { stream: key, id: 'one' };
  const storage = tabStorage(quota);
  const session: { paired: true; build?: string } = { paired: true };
  const fileList = { limits: { bytes: 3, count: 1 }, files: [record] };
  const getFiles = vi.fn((): typeof fileList | Promise<typeof fileList> => fileList);
  const del = vi.fn(async () => undefined);
  const post = vi.fn((route: string, body: Record<string, unknown>): Promise<unknown> => Promise.resolve(server.post(route, body) ?? {}));
  const prepare = vi.fn(async () => ({ image: photo }));
  async function open(upload: FileUploader, external = false, client?: ReturnType<typeof createClientBuild>) {
    const store = createStore({
      get: (async (route: string) => {
        if (route === '/api/session') return external ? { plane: 'external', state: 'active', projects: 'all' } : { ...session };
        if (route === '/api/rooms') return [{ id: 'one', name: 'One', state: 'idle', status: '' }];
        if (route === '/api/rooms/one/files') return getFiles();
        const result = server.get(route);
        if (result === undefined) throw new HttpError(404, null);
        return result;
      }) as Transport['get'],
      post: post as Transport['post'],
      del: del as Transport['del'],
      events: (_streams, after, onEvent, onState) => {
        server.listen(onEvent, onState, after);
        return () => {};
      },
    }, undefined, { upload, prepare, fileDraftStorage: storage, client });
    onTestFinished(() => store.stop());
    await store.start();
    store.navigate({ stream, id: 'one' });
    await store.openConversation(stream, first);
    await vi.waitFor(() => expect(store.getState().histories[key]?.page).toBe('ready'));
    return store;
  }
  return { open, stream, first, second, key, view, server, getFiles, del, post, prepare, session, storage };
}

it('uploads a file with progress, waits to send, and reconciles the mixed message with the server text', async () => {
  const f = fixture();
  const done = deferred<typeof uploaded>();
  const upload = vi.fn<FileUploader>((_route, _file, { progress }) => {
    progress(0.5);
    return done.promise;
  });
  const store = await f.open(upload);
  store.editDraft(f.key, 'Read it');
  const adding = store.addImages(f.key, [new File(['photo'], 'pic.png', { type: 'image/png' }), pdf]);
  await vi.waitFor(() => expect(store.getState().draftAttachments[f.key]).toContainEqual(
    expect.objectContaining({ name, status: 'uploading', progress: 0.5 }),
  ));
  expect(f.prepare).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0]?.[0]).toBe(`/api/rooms/one/files?${new URLSearchParams({ name })}`);
  expect(await store.send(f.view)).toBe(false);
  done.resolve(uploaded);
  await adding;
  const reply = deferred<unknown>();
  f.post.mockImplementationOnce(async () => ({})).mockImplementationOnce(() => reply.promise);
  const limits = deferred<Awaited<ReturnType<typeof f.getFiles>>>();
  f.getFiles.mockReturnValueOnce(limits.promise);
  const framesBeforeSend = f.post.mock.calls.length;
  const sending = store.send(f.view);
  const wire = `Read it\n${label}`;
  const queued = store.getState();
  const framesBeforeLimits = f.post.mock.calls.length;
  store.editDraft(f.key, 'Next');
  limits.resolve({ limits: { bytes: 3, count: 1 }, files: [record] });
  expect(queued.outbox[f.key]).toEqual([expect.objectContaining({ state: 'queued', text: wire })]);
  expect(queued.drafts[f.key]).toBe('');
  expect(queued.draftAttachments[f.key]).toEqual([]);
  expect(framesBeforeLimits).toBe(framesBeforeSend);
  await vi.waitFor(() => expect(f.post).toHaveBeenLastCalledWith('/api/rooms/one/frame',
    { conversation: f.first, type: 'send', text: wire, images: 1 }));
  const frames = f.post.mock.calls.filter(([, body]) => body.type === 'attach');
  expect(frames).toEqual([['/api/rooms/one/frame', { ...photo, type: 'attach', index: 0, conversation: f.first }]]);
  const entry = store.getState().outbox[f.key][0];
  expect(transcriptText(entry)).toBe(`${wire}\n[Image 1]`);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'wait', text: `${wire}\n[Image 1]`, images: 1 });
  expect(store.getState().outbox[f.key]).toBeUndefined();
  reply.resolve({});
  expect(await sending).toBe(true);
  expect(store.getState().drafts[f.key]).toBe('Next');
  expect(await store.postFrame(f.view, { type: 'withdraw', id: 'wait' })).toBe(true);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'wait', withdrawn: true });
  expect(store.getState().drafts[f.key]).toBe('Read it\nNext');
  expect(store.getState().draftAttachments[f.key]).toEqual(expect.arrayContaining([uploaded, photo]));
});

it('leaves the draft alone on size, count and upload refusals and cancels or deletes the chosen row', async () => {
  const f = fixture();
  const pending = deferred<typeof uploaded>();
  const upload = vi.fn<FileUploader>()
    .mockResolvedValueOnce(uploaded)
    .mockRejectedValueOnce(new HttpError(507, { reason: 'There is no room for this file.' }))
    .mockImplementationOnce((_route, _file, { signal }) => {
      signal.addEventListener('abort', () => pending.reject(signal.reason), { once: true });
      return pending.promise;
    });
  const store = await f.open(upload);
  store.editDraft(f.key, 'Keep this');
  await store.addImages(f.key, [new File(['four'], 'large.zip'), pdf]);
  expect(store.getState().messageErrors[f.key]).toMatch(/byte limit/);
  expect(upload).toHaveBeenCalledOnce();
  await store.addImages(f.key, [new File(['one'], 'other.zip')]);
  expect(store.getState().messageErrors[f.key]).toMatch(/up to 1 file/);
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded]);
  store.removeAttachment(f.key, 0);
  expect(f.del).toHaveBeenCalledWith(`/api/rooms/one/files/${id}`);
  await store.addImages(f.key, [pdf]);
  expect(store.getState().messageErrors[f.key]).toBe('There is no room for this file.');
  const adding = store.addImages(f.key, [pdf]);
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(3));
  store.removeAttachment(f.key, 0);
  await adding;
  expect(upload.mock.calls[2][2].signal.aborted).toBe(true);
  expect(f.del).toHaveBeenCalledOnce();
  expect(store.getState()).toMatchObject({ drafts: { [f.key]: 'Keep this' }, draftAttachments: { [f.key]: [] } });
});

it('keeps an over-limit draft after a withdrawal joins its files with the current draft', async () => {
  const f = fixture();
  const secondId = 'de000000-0000-4000-8000-000000000002';
  const secondFile = { ...uploaded, id: secondId, label: labelOf({ name, path: `/files/${secondId}/${name}` }) };
  const store = await f.open(vi.fn<FileUploader>().mockResolvedValue(secondFile));
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'wait', text: `Read it\n${label}` });
  store.editDraft(f.key, 'Keep this');
  await store.addImages(f.key, [pdf]);
  expect(await store.postFrame(f.view, { type: 'withdraw', id: 'wait' })).toBe(true);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'wait', withdrawn: true });

  const limits = deferred<Awaited<ReturnType<typeof f.getFiles>>>();
  f.getFiles.mockReturnValueOnce(limits.promise);
  const sending = store.send(f.view);
  store.editDraft(f.key, 'Next message');
  const next = store.send(f.view);
  store.editDraft(f.key, 'Still typing');
  limits.resolve({ limits: { bytes: 3, count: 1 }, files: [record] });

  expect(await sending).toBe(false);
  expect(await next).toBe(false);
  expect(store.getState().outbox[f.key]).toBeUndefined();
  expect(f.post.mock.calls.some(([, frame]) => frame.type === 'send')).toBe(false);
  expect(store.getState().drafts[f.key]).toBe('Read it\nKeep this\nNext message\nStill typing');
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded, secondFile]);
  expect(store.getState().messageErrors[f.key]).toMatch(/up to 1 file/);
  store.removeAttachment(f.key, 1);
  expect(await store.send(f.view)).toBe(true);
  expect(f.post).toHaveBeenLastCalledWith('/api/rooms/one/frame', expect.objectContaining({
    type: 'send', text: `Read it\nKeep this\nNext message\nStill typing\n${label}`,
  }));
});

it('keeps completed files through a tab change, a reload and a refused send', async () => {
  const f = fixture();
  const done = deferred<typeof uploaded>();
  const upload = vi.fn<FileUploader>().mockResolvedValueOnce(uploaded).mockReturnValueOnce(done.promise);
  const firstPage = await f.open(upload);
  firstPage.editDraft(f.key, 'Keep it');
  await firstPage.addImages(f.key, [pdf]);
  expect(await firstPage.openConversation(f.stream, f.second)).toBe(true);
  expect(firstPage.getState().draftAttachments[conversationKey(f.stream, f.second)]).toBeUndefined();
  f.getFiles.mockImplementation(() => ({ limits: { bytes: 3, count: 2 }, files: [record] }));
  const adding = firstPage.addImages(f.key, [new File(['zip'], 'upload.zip')]);
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
  firstPage.stop();
  const store = await f.open(upload);
  expect(store.getState().drafts[f.key]).toBe('Keep it');
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded, expect.objectContaining({
    name: 'upload.zip', status: 'interrupted', progress: 0,
  })]);
  expect(store.getState().messageErrors[f.key]).toMatch(/Pick the file again/);
  f.post.mockRejectedValueOnce(new HttpError(409, { error: 'Send refused.' }));
  expect(await store.send(f.view)).toBe(false);
  expect(store.getState().drafts[f.key]).toBe('Keep it');
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded, expect.objectContaining({ status: 'interrupted' })]);
  done.reject(new Error('The prior page closed'));
  await adding;
});

it('restores known labels after another page sent the message and keeps unresolved labels as text', async () => {
  const f = fixture();
  const store = await f.open(vi.fn<FileUploader>());
  const missingId = 'de000000-0000-4000-8000-000000000002';
  const missing = labelOf({ name: 'unknown.txt', path: `/files/${missingId}/unknown.txt` });
  const wire = `Please read\n${missing}\n${label}`;
  expect(filesIn(wire).at(-1)).toEqual({ id, name, path });
  expect(restoreFileLabels(`${label}\nand then text`, [record]).files).toEqual([]);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'other', text: wire });
  expect(await store.postFrame(f.view, { type: 'withdraw', id: 'other' })).toBe(true);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'other', withdrawn: true });
  expect(store.getState().drafts[f.key]).toBe(`Please read\n${missing}`);
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded]);
});

it('accepts photos alone in an external session without asking for file limits', async () => {
  const f = fixture();
  const upload = vi.fn<FileUploader>();
  const store = await f.open(upload, true);
  await store.addImages(f.key, [pdf, new File(['photo'], 'pic.png', { type: 'image/png' })]);
  expect(store.getState().draftAttachments[f.key]).toEqual([photo]);
  expect(store.getState().messageErrors[f.key]).toMatch(/photos only/);
  expect(f.getFiles).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('leaves a waiting file message in place when an external session tries to withdraw it', async () => {
  const f = fixture();
  const store = await f.open(vi.fn<FileUploader>(), true);
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'file', text: label });

  expect(await store.postFrame(f.view, { type: 'withdraw', id: 'file' })).toBe(false);
  expect(f.post.mock.calls.some(([, frame]) => frame.type === 'withdraw')).toBe(false);
  expect(store.getState().conversations[f.key].waiting).toContainEqual(expect.objectContaining({ id: 'file', text: label }));
  expect(store.getState().pressErrors[f.key]?.['withdraw:file']).toMatch(/paired device/);
  expect(f.getFiles).not.toHaveBeenCalled();
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'text', text: 'Just text' });
  expect(await store.postFrame(f.view, { type: 'withdraw', id: 'text' })).toBe(true);
});

it.each([['drawing.svg', 'image/svg+xml'], ['drawing.psd', 'image/vnd.adobe.photoshop'], ['scan.tiff', 'image/tiff']])(
  'uploads %s as an original and prepares a picked raster photo as before', async (filename, type) => {
  const f = fixture();
  const svg = new File(['source'], filename, { type });
  const svgLabel = labelOf({ name: svg.name, path: `/files/${id}/${svg.name}` });
  const svgFile = { id, name: svg.name, bytes: svg.size, label: svgLabel };
  f.getFiles.mockReturnValue({ limits: { bytes: svg.size, count: 1 }, files: [record] });
  const upload = vi.fn<FileUploader>().mockResolvedValue(svgFile);
  const store = await f.open(upload);
  const png = new File(['photo'], 'pic.png', { type: 'image/png' });
  await store.addImages(f.key, [svg, png]);

  expect(upload).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0][1]).toBe(svg);
  expect(f.prepare).toHaveBeenCalledOnce();
  expect(f.prepare).toHaveBeenCalledWith(png, expect.anything());
  expect(store.getState().draftAttachments[f.key]).toEqual(expect.arrayContaining([svgFile, photo]));
});

it('restores the draft and keeps the notice reason when the engine refuses a waiting file message', async () => {
  const f = fixture();
  const store = await f.open(vi.fn<FileUploader>().mockResolvedValue(uploaded));
  store.editDraft(f.key, 'Read this');
  await store.addImages(f.key, [pdf]);
  const reply = deferred<unknown>();
  f.post.mockImplementationOnce(() => reply.promise);
  const sending = store.send(f.view);
  await vi.waitFor(() => expect(f.post).toHaveBeenCalledWith('/api/rooms/one/frame', expect.objectContaining({ type: 'send' })));
  store.editDraft(f.key, 'New words');
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'refused', text: `Read this
${label}` });
  f.server.say(f.stream, f.first, { type: 'waiting', id: 'refused', withdrawn: true, refused: true });
  f.server.say(f.stream, f.first, { type: 'notice', text: 'The planning agent could not take the message.' });
  reply.resolve({});
  expect(await sending).toBe(false);
  expect(store.getState().drafts[f.key]).toBe('Read this\nNew words');
  expect(store.getState().draftAttachments[f.key]).toEqual([uploaded]);
  expect(store.getState().messageErrors[f.key]).toBe('The planning agent could not take the message.');
});

it.each([false, true])('reloads with file drafts only to a compatible build (compatible: %s)', async (compatible) => {
  const f = fixture();
  const build = `gusta 1.2.0 aaaaaaaaaaaa${FILE_DRAFT_BUILD_SUFFIX}`;
  const reload = vi.fn();
  f.session.build = build;
  const client = createClientBuild({ build, storage: f.storage, reload, reloaded: false });
  const store = await f.open(vi.fn<FileUploader>().mockResolvedValue(uploaded), false, client);
  await store.addImages(f.key, [pdf]);
  f.session.build = `gusta 1.2.0 bbbbbbbbbbbb${compatible ? FILE_DRAFT_BUILD_SUFFIX : ''}`;
  const meet = vi.spyOn(client, 'meet');
  f.server.connect('lost');
  f.server.connect('online');
  await vi.waitFor(() => expect(meet).toHaveBeenCalledWith(f.session.build, true));
  if (compatible) {
    expect(reload).toHaveBeenCalledOnce();
  } else {
    expect(reload).not.toHaveBeenCalled();
    expect(store.getState().draftAttachments[f.key]).toEqual([uploaded]);
    store.removeAttachment(f.key, 0);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  }
});

it('reloads a mixed draft under a shared quota that fits one copy of the photos', async () => {
  const f = fixture(1300);
  const build = `gusta 1.2.0 aaaaaaaaaaaa${FILE_DRAFT_BUILD_SUFFIX}`;
  const reload = vi.fn();
  f.session.build = build;
  const client = createClientBuild({ build, storage: f.storage, reload, reloaded: false });
  const upload = vi.fn<FileUploader>().mockResolvedValue(uploaded);
  const store = await f.open(upload, false, client);
  const picture = { ...photo, data: 'A'.repeat(650) };
  f.prepare.mockResolvedValue({ image: picture });
  store.editDraft(f.key, 'Keep both');
  await store.addImages(f.key, [pdf, new File(['photo'], 'pic.png', { type: 'image/png' })]);
  f.session.build = `gusta 1.2.0 bbbbbbbbbbbb${FILE_DRAFT_BUILD_SUFFIX}`;
  const renewed = vi.spyOn(client, 'renew');
  f.server.connect('lost');
  f.server.connect('online');
  await vi.waitFor(() => expect(renewed).toHaveBeenCalled());
  expect(reload).toHaveBeenCalledOnce();

  store.stop();
  const next = createClientBuild({ build: f.session.build, storage: f.storage, reload, reloaded: true });
  const restored = await f.open(upload, false, next);
  expect(restored.getState().drafts[f.key]).toBe('Keep both');
  expect(restored.getState().draftAttachments[f.key]).toEqual(expect.arrayContaining([picture, uploaded]));
  expect(restored.getState().draftAttachments[f.key]).toHaveLength(2);
});

it('reports when a file draft edit exceeds the storage quota and clears the warning on recovery', async () => {
  const f = fixture(550);
  const store = await f.open(vi.fn<FileUploader>().mockResolvedValue(uploaded));
  await store.addImages(f.key, [pdf]);
  const longText = 'A'.repeat(600);
  store.editDraft(f.key, longText);
  expect(store.getState()).toMatchObject({ draftStorageError: true, drafts: { [f.key]: longText } });
  store.editDraft(f.key, 'Fits');
  expect(store.getState()).toMatchObject({ draftStorageError: false });
});
