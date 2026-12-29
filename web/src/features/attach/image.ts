export type ImageLimit = { count: number; bytes: number };
export type Attachment = { mediaType: string; data: string };
type Refusal = 'size' | 'type';
export type ImageIssue = { kind: Refusal | 'count' | 'command'; limit: ImageLimit };
type Prepared = { image: Attachment } | { refused: Refusal };
export type ImagePreparer = (file: Blob, limit: ImageLimit) => Promise<Prepared>;

/** The engine's own limit (IMAGE_LIMIT in src/editor-chat.mjs), used until a room's `ready` frame reports it. */
export const DEFAULT_IMAGE_LIMIT: ImageLimit = { count: 4, bytes: 520 * 1024 };
/** The long edge the coordinators still read at full detail. */
export const IMAGE_MAX_EDGE = 1568;
const ATTEMPTS = 5;
const SHRINK = 0.75;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

type DecodedImage = {
  width: number;
  height: number;
  encode: (width: number, height: number, type: string, quality?: number) => Promise<Blob | null>;
  close: () => void;
};
export type ImageCodec = {
  decode: (file: Blob) => Promise<DecodedImage>;
  base64: (blob: Blob) => Promise<string>;
};

/** Makes a file fit one `attach` frame. A file that already fits stays as it is. */
export async function prepareImage(file: Blob, limit: ImageLimit, codec: ImageCodec = browserCodec): Promise<Prepared> {
  if (!file.type.startsWith('image/')) return { refused: 'type' };
  let decoded: DecodedImage;
  try { decoded = await codec.decode(file); } catch { return { refused: 'type' }; }
  try {
    const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(decoded.width, decoded.height));
    if (scale === 1 && TYPES.includes(file.type) && file.size <= limit.bytes) {
      return { image: { mediaType: file.type, data: await codec.base64(file) } };
    }
    // A screenshot stays sharp as PNG. A photo is far smaller as JPEG.
    const formats: [string, number?][] = file.type === 'image/png'
      ? [['image/png'], ['image/jpeg', 0.9], ['image/jpeg', 0.75]]
      : [['image/jpeg', 0.9], ['image/jpeg', 0.75]];
    let width = Math.max(1, Math.round(decoded.width * scale));
    let height = Math.max(1, Math.round(decoded.height * scale));
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      for (const [type, quality] of formats) {
        const blob = await decoded.encode(width, height, type, quality);
        if (blob && blob.size <= limit.bytes && TYPES.includes(blob.type)) {
          return { image: { mediaType: blob.type, data: await codec.base64(blob) } };
        }
      }
      width = Math.max(1, Math.round(width * SHRINK));
      height = Math.max(1, Math.round(height * SHRINK));
    }
    return { refused: 'size' };
  } catch {
    return { refused: 'type' };
  } finally {
    decoded.close();
  }
}

/** A browser can leave a step without an answer or an error. After this long another way is tried, or the image is refused. */
export const STEP_MS = 8000;

function within<T>(step: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer within ${STEP_MS} ms`)), STEP_MS);
    step.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

type Picture = { source: CanvasImageSource; width: number; height: number; close: () => void };

async function readBitmap(file: Blob): Promise<Picture> {
  const reading = createImageBitmap(file);
  try {
    const bitmap = await within(reading);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch (error) {
    // One that comes too late would keep its memory.
    reading.then((bitmap) => bitmap.close(), () => {});
    throw error;
  }
}

async function readElement(file: Blob): Promise<Picture> {
  const url = URL.createObjectURL(file);
  const close = () => URL.revokeObjectURL(url);
  try {
    const image = new Image();
    await within(new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    }));
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image has no size');
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close };
  } catch (error) {
    close();
    throw error;
  }
}

// The direct way to a canvas's bytes: it holds the page for a moment, but it always answers.
function encodeNow(canvas: HTMLCanvasElement, type: string, quality?: number) {
  const [head, data] = canvas.toDataURL(type, quality).split(',');
  return new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type: head.slice('data:'.length).split(';')[0] });
}

const browserCodec: ImageCodec = {
  async decode(file) {
    const { source, width: fullWidth, height: fullHeight, close } = await readBitmap(file).catch(() => readElement(file));
    let direct = false;
    return {
      width: fullWidth,
      height: fullHeight,
      async encode(width, height, type, quality) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) return null;
        // JPEG has no transparency: keep transparent areas white, not black.
        if (type === 'image/jpeg') {
          context.fillStyle = '#fff';
          context.fillRect(0, 0, width, height);
        }
        context.drawImage(source, 0, 0, width, height);
        if (!direct) {
          try {
            return await within(new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality)));
          } catch { direct = true; }
        }
        return encodeNow(canvas, type, quality);
      },
      close,
    };
  },
  base64: (blob) => within(new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  })),
};
