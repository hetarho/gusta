import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';
import { DEFAULT_IMAGE_LIMIT, IMAGE_MAX_EDGE, prepareImage, STEP_MS, type ImageCodec, type ImagePreparer } from './image';

/** An encoder whose output size depends only on what it is asked to draw. */
function codec(width: number, height: number, size: (width: number, height: number, quality: number) => number) {
  const drawn: { width: number; height: number; type: string }[] = [];
  const close = vi.fn();
  const fake: ImageCodec = {
    decode: async () => ({
      width, height, close,
      encode: async (w, h, type, quality = 1) => {
        drawn.push({ width: w, height: h, type });
        return new Blob([new Uint8Array(size(w, h, quality))], { type });
      },
    }),
    base64: async (blob) => `${blob.type}:${blob.size}`,
  };
  return { fake, drawn, close };
}
const file = (name: string, bytes = 20, type = 'image/jpeg') => new File([new Uint8Array(bytes)], name, { type });

it('keeps a photo that already fits as it is', async () => {
  const { fake, drawn, close } = codec(800, 600, () => 1);
  expect(await prepareImage(file('small.jpg', 20), DEFAULT_IMAGE_LIMIT, fake)).toEqual({ image: { mediaType: 'image/jpeg', data: 'image/jpeg:20' } });
  expect(drawn).toEqual([]);
  expect(close).toHaveBeenCalledOnce();
});

it('downscales a larger photo until it fits one frame', async () => {
  const limit = { count: 4, bytes: 1000 };
  const { fake, drawn } = codec(4000, 3000, (w, h, quality) => Math.round(w * h * quality / 1000));
  const result = await prepareImage(file('large.jpg', 5000), limit, fake);
  expect(drawn[0]).toMatchObject({ width: IMAGE_MAX_EDGE, height: 1176, type: 'image/jpeg' });
  expect(drawn.length).toBeGreaterThan(2);
  expect(result).toEqual({ image: { mediaType: 'image/jpeg', data: expect.stringMatching(/^image\/jpeg:\d+$/) } });
  if ('image' in result) expect(Number(result.image.data.split(':')[1])).toBeLessThanOrEqual(limit.bytes);
});

it('refuses what cannot fit, is no image or cannot be read', async () => {
  const limit = { count: 4, bytes: 1000 };
  expect(await prepareImage(file('noise.png', 5000, 'image/png'), limit, codec(4000, 3000, () => 1001).fake)).toEqual({ refused: 'size' });
  expect(await prepareImage(file('notes.txt', 5, 'text/plain'), limit, codec(1, 1, () => 1).fake)).toEqual({ refused: 'type' });
  const broken: ImageCodec = { decode: async () => { throw new Error('broken'); }, base64: async () => '' };
  expect(await prepareImage(file('broken.jpg'), limit, broken)).toEqual({ refused: 'type' });
});

describe('a browser that leaves a step without an answer', () => {
  const silent = () => new Promise<never>(() => {});
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('createImageBitmap', silent);
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:picture', revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, drawImage() {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type) => `data:${type};base64,${btoa('drawn')}`);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const picture = (answers: boolean) => vi.stubGlobal('Image', class {
    naturalWidth = 4000; naturalHeight = 3000; onload?: () => void;
    set src(_: string) { if (answers) queueMicrotask(() => this.onload?.()); }
  });

  it('reads and draws the image another way', async () => {
    picture(true);
    const result = prepareImage(file('large.jpg', 5000), DEFAULT_IMAGE_LIMIT);
    await vi.advanceTimersByTimeAsync(STEP_MS * 2);
    vi.useRealTimers();
    expect(await result).toEqual({ image: { mediaType: 'image/jpeg', data: btoa('drawn') } });
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  });

  it('refuses the image when no way answers, so the next one is not held', async () => {
    picture(false);
    const result = prepareImage(file('large.jpg', 5000), DEFAULT_IMAGE_LIMIT);
    await vi.advanceTimersByTimeAsync(STEP_MS * 2);
    expect(await result).toEqual({ refused: 'type' });
  });
});

// The app flow runs the real fitting rules on a fake encoder. A file named huge never fits.
const prepare: ImagePreparer = (picked, limit) => prepareImage(picked, limit, picked instanceof File && picked.name.startsWith('huge')
  ? codec(4000, 3000, () => limit.bytes + 1).fake : codec(100, 100, () => 10).fake);

let app: Awaited<ReturnType<typeof mount>>;
let mounted = false;
afterEach(async () => {
  if (mounted) await app.unmount();
  mounted = false;
});

async function start() {
  app = await mount({ prepare });
  mounted = true;
  await app.open();
  return app;
}
async function pick(files: File[]) {
  const input = app.host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const thumbnails = () => [...app.host.querySelectorAll<HTMLImageElement>('.attachments img')];
const alerts = () => [...app.host.querySelectorAll('.composer [role="alert"]')].map((element) => element.textContent);

it('shows chosen photos as thumbnails and sends them as attach frames before send{images}', async () => {
  await start();
  expect(app.host.querySelector('.composer .attachments')).toBeNull();
  await pick([file('a.jpg', 20), file('b.png', 30, 'image/png')]);
  expect(app.host.querySelector('.composer > .attachments')!.nextElementSibling!.nextElementSibling!.className).toBe('tool-row');
  expect(thumbnails().map((image) => image.getAttribute('src'))).toEqual([
    'data:image/jpeg;base64,image/jpeg:20', 'data:image/png;base64,image/png:30',
  ]);
  await app.click('Send');
  expect(app.frames()).toEqual([
    { type: 'attach', index: 0, mediaType: 'image/jpeg', data: 'image/jpeg:20' },
    { type: 'attach', index: 1, mediaType: 'image/png', data: 'image/png:30' },
    { type: 'send', text: '', images: 2 },
  ]);
  expect(app.host.querySelector('.composer .attachments')).toBeNull();
  expect(app.post.mock.calls.every(([path]) => path === '/api/rooms/sample/frame')).toBe(true);
  expect(thumbnails()).toEqual([]);
});

it('refuses files over the engine limit and shows the limit', async () => {
  await start();
  await app.frame({ type: 'ready', images: { count: 2, bytes: 100 * 1024 } });
  await pick([file('a.jpg'), file('b.jpg'), file('c.jpg')]);
  expect(thumbnails()).toHaveLength(2);
  expect(alerts()).toEqual(['You can attach up to 2 images to one message.']);
  await app.click('Remove image 1');
  expect(thumbnails()).toHaveLength(1);
  expect(alerts()).toEqual([]);
  await pick([file('huge.jpg', 500 * 1024)]);
  expect(thumbnails()).toHaveLength(1);
  expect(alerts()).toEqual(['This image is larger than the 100 KB limit.']);
  expect(app.post).not.toHaveBeenCalled();
});

it('uses the engine default limit until a room reports its own', async () => {
  await start();
  await pick([file('huge.jpg', 600 * 1024), file('a.jpg'), file('b.jpg'), file('c.jpg'), file('d.jpg'), file('e.jpg')]);
  expect(thumbnails()).toHaveLength(DEFAULT_IMAGE_LIMIT.count);
  expect(alerts()).toEqual(['You can attach up to 4 images to one message.']);
});

it('keeps photos with a command and drops staged images before trying a refused send again', async () => {
  await start();
  await pick([file('a.jpg', 20)]);
  await app.type('#draft', '/approve');
  await app.click('Send');
  expect(alerts()).toEqual(['Send images with a message, not a command.']);
  expect(app.post).not.toHaveBeenCalled();

  await app.type('#draft', 'Look at this');
  // The room refuses the message after it took the image.
  app.post.mockResolvedValueOnce({}).mockRejectedValueOnce(new HttpError(409, { state: 'idle', status: 'Busy just now' }));
  await app.click('Send');
  expect(thumbnails()).toHaveLength(1);
  expect(app.store.getState().drafts[roomView.stream]).toBe('Look at this');
  app.post.mockClear();
  await app.click('Send');
  expect(app.frames()).toEqual([
    { type: 'decision', id: '', approve: false },
    { type: 'attach', index: 0, mediaType: 'image/jpeg', data: 'image/jpeg:20' },
    { type: 'send', text: 'Look at this', images: 1 },
  ]);
  expect(thumbnails()).toEqual([]);
});

async function paste(files: File[], text = '') {
  const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files, getData: () => text } });
  await act(async () => {
    app.host.querySelector('#draft')!.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return event.defaultPrevented;
}

it('attaches a pasted screenshot like a chosen photo and sends it', async () => {
  await start();
  expect(await paste([file('image.png', 30, 'image/png')])).toBe(true);
  expect(thumbnails().map((image) => image.getAttribute('src'))).toEqual(['data:image/png;base64,image/png:30']);
  await app.click('Send');
  expect(app.frames()).toEqual([
    { type: 'attach', index: 0, mediaType: 'image/png', data: 'image/png:30' },
    { type: 'send', text: '', images: 1 },
  ]);
});

it('leaves pasted text to the field, also when a picture of it comes along', async () => {
  await start();
  expect(await paste([], 'words')).toBe(false);
  expect(await paste([file('cells.png', 30, 'image/png')], 'a\tb')).toBe(false);
  expect(thumbnails()).toEqual([]);
});


const fileId = '00000000-0000-4000-8000-000000000001';
const filename = 'notes.zip';
const label = `[File ${filename} · /files/${fileId}/${filename}]`;
const listPath = '/api/rooms/sample/files';
const limits = { count: 2, bytes: 4096 };

it('lets copied text through with an SVG representation and uploads an SVG pasted alone', async () => {
  const svg = file('diagram.svg', 24, 'image/svg+xml');
  const upload = vi.fn(async (_path: string, _file: Blob) => ({
    id: fileId, name: svg.name, label: `[File ${svg.name} · /files/${fileId}/${svg.name}]`, bytes: svg.size,
  }));
  app = await mount({ upload, answers: { [listPath]: { files: [], limits } } });
  mounted = true;
  await app.open();

  try {
    expect(await paste([svg], 'Copied text')).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(await paste([svg])).toBe(true);
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0][1]).toBe(svg);
    expect(app.host.querySelector('.composer .file-row-name')?.textContent).toBe(svg.name);
  } finally {
    if (app.button('Remove diagram.svg')) await app.click('Remove diagram.svg');
  }
});

it('opens the unrestricted picker and renders progress for a pasted file and a dropped file', async () => {
  let settle!: () => void;
  const upload = vi.fn(async (_path: string, _file: Blob, { progress }: { progress: (share: number) => void }) => {
    progress(0.5);
    await new Promise<void>((resolve) => { settle = resolve; });
    return { id: fileId, name: filename, label, bytes: 2048 };
  });
  app = await mount({ prepare, upload, answers: { [listPath]: { files: [], limits } } });
  mounted = true;
  await app.open();
  const [images, files] = app.host.querySelectorAll<HTMLInputElement>('input[type="file"]');
  expect([images, files].map((input) => input.getAttribute('accept'))).toEqual(['image/*', null]);
  // The + button opens the popover, and each of its rows opens its own picker (WEB-72).
  const popover = document.getElementById(app.button('Attach files')!.getAttribute('popovertarget')!)!;
  expect(popover.getAttribute('popover')).toBe('auto');
  const rows = [...popover.querySelectorAll('button')];
  expect(rows.map((button) => button.textContent)).toEqual(['Image', 'File']);
  for (const [at, input] of [images, files].entries()) {
    const open = vi.spyOn(input, 'click').mockImplementation(() => {});
    await act(async () => rows[at].click());
    expect(open).toHaveBeenCalledOnce();
  }
  const zip = file(filename, 2048, 'application/zip');
  expect(await paste([zip])).toBe(true);
  const row = () => app.host.querySelector('.composer .file-row');
  expect(row()?.textContent).toContain('notes.zip2 KB · 50%');
  expect(row()?.querySelector('progress')?.value).toBe(50);
  expect(app.button('Send')?.disabled).toBe(true);
  await act(async () => settle());
  expect(row()?.querySelector('progress')).toBeNull();
  expect(app.button('Send')?.disabled).toBe(false);
  await app.click('Remove notes.zip');
  expect(row()).toBeNull();

  const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files: [zip] } });
  await act(async () => { app.host.querySelector('#draft')!.dispatchEvent(drop); });
  expect(drop.defaultPrevented).toBe(true);
  expect(upload).toHaveBeenCalledTimes(2);
  await act(async () => settle());
});

it('renders waiting and sent labels as file rows, using the list to show expiry and removal', async () => {
  const later = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString();
  const file = { id: fileId, name: filename, bytes: 2048, removed: false, removesAt: later };
  const answers = { [listPath]: { files: [file], limits } };
  app = await mount({ answers });
  mounted = true;
  await app.open();
  await app.frame({ type: 'ready', waiting: true });
  await app.frame({ type: 'start', text: `Read it
${label}

A follow-up without files` });
  const body = () => app.host.querySelector('.message-list')!.textContent!;
  expect(body()).toContain('notes.zip2 KB · Removed in 2 days');
  expect(body()).not.toContain('/files/');
  expect(body()).toContain('A follow-up without files');
  await act(async () => app.store.setLanguage('ko'));
  expect(body()).toContain('2일 후 삭제');
  answers[listPath] = { files: [{ ...file, removed: true }], limits };
  await app.type('#draft', '다음');
  await app.click('보내기');
  expect(app.host.querySelector('.message-list .file-row')?.getAttribute('data-removed')).toBe('true');
  expect(body()).toContain('파일이 삭제되었습니다. 다시 첨부하세요.');
  expect(body()).not.toContain('2 KB');

  await app.frame({ type: 'waiting', id: 'other', text: '[File other.txt · /files/00000000-0000-4000-8000-000000000002/other.txt]' });
  expect(app.host.querySelector('.waiting-message .file-row')?.textContent).toBe('other.txt');
});

it('refreshes retention on a text message accepted from another paired device', async () => {
  const file = { id: fileId, name: filename, bytes: 2048, removed: false, removesAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
  const answers = { [listPath]: { files: [file], limits } };
  app = await mount({ answers });
  mounted = true;
  await app.open();
  await app.frame({ type: 'start', text: label });
  const expiry = () => app.host.querySelector('.message-list .file-row-meta')?.textContent;
  expect(expiry()).toBe('2 KB · Removed in 1 day');

  answers[listPath] = { files: [{ ...file, removesAt: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString() }], limits };
  await app.frame({ type: 'waiting', id: 'remote', text: 'Follow up from the other device' });
  expect(expiry()).toBe('2 KB · Removed in 2 days');
});

it('refuses another file from the image row and uploads nothing', async () => {
  const upload = vi.fn();
  const refuse: ImagePreparer = async () => ({ refused: 'type' });
  app = await mount({ prepare: refuse, upload });
  mounted = true;
  await app.open();
  await pick([file('notes.zip', 20, 'application/zip')]);
  expect(alerts()).toEqual(['Could not read this image.']);
  expect(upload).not.toHaveBeenCalled();
  expect(app.host.querySelector('.composer .file-row')).toBeNull();
});
