import { HttpError, type Transport } from '../../api/transport';
import { filePath, filesPath } from '../../api/conversations';
import type { Attachment as Photo } from './image';

export type UploadedFile = { id: string; name: string; bytes: number; label: string };
export type UploadRow = { id: string; name: string; bytes: number; progress: number; status: 'uploading' | 'interrupted' };
export type ReadyAttachment = Photo | UploadedFile;
export type Attachment = ReadyAttachment | UploadRow;
type FileRecord = Omit<UploadedFile, 'label'> & { removesAt: string | null; removed: boolean };
type Limits = { bytes: number; count: number };

export const isPhoto = (item: Attachment): item is Photo => 'mediaType' in item;
// Raster formats the picker can send through photo preparation. Source documents go through the file uploader.
const PHOTO_MIMES = new Set([
  'image/apng', 'image/avif', 'image/bmp', 'image/gif', 'image/heic', 'image/heic-sequence',
  'image/heif', 'image/heif-sequence', 'image/jpeg', 'image/jpg', 'image/jxl', 'image/png',
  'image/tiff', 'image/webp', 'image/x-ms-bmp', 'image/x-png',
]);
export const isPhotoMime = (type: string) => PHOTO_MIMES.has(type);
export const isUploaded = (item: Attachment): item is UploadedFile => 'label' in item;
export const isReady = (item: Attachment): item is ReadyAttachment => isPhoto(item) || isUploaded(item);

const fields = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function identity(value: unknown) {
  const { id, name, bytes } = fields(value);
  return typeof id === 'string' && UUID.test(id) && typeof name === 'string' && !!name && whole(bytes)
    ? { id, name, bytes } : undefined;
}

export function readFileLabel(line: string) {
  const match = /^\[File ([^·]+) · (\/.+)\]$/.exec(line);
  if (!match) return;
  const [, name, path] = match;
  const parts = path.slice(1).split('/');
  const id = parts.at(-2);
  if (!id || !UUID.test(id) || parts.at(-1) !== name || parts.some((part) => !part || part === '.' || part === '..')
    || name !== name.trim() || /[\p{Cc}\p{Zl}\p{Zp}\[\]\\]/u.test(name)) return;
  return { id, name, label: line };
}

function readUploadedFile(value: unknown): UploadedFile | undefined {
  const file = identity(value);
  const { label } = fields(value);
  const parsed = typeof label === 'string' ? readFileLabel(label) : undefined;
  if (file && parsed && parsed.id === file.id && parsed.name === file.name) return { ...file, label: parsed.label };
}

function labelLines(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  const labels = [];
  let at = lines.length;
  while (at > 0) {
    const file = readFileLabel(lines[at - 1]);
    if (!file) break;
    labels.unshift(file);
    at--;
  }
  return { lines, at, labels };
}

export const fileLabels = (text: string) => labelLines(text).labels;

export function restoreFileLabels(text: string, records: FileRecord[]) {
  const { lines, at, labels } = labelLines(text);
  const files = new Map<string, UploadedFile>();
  const kept = labels.filter((label) => {
    const file = records.find(({ id, name, removed }) => id === label.id && name === label.name && !removed);
    if (!file) return true;
    if (!files.has(file.id)) files.set(file.id, { id: file.id, name: file.name, bytes: file.bytes, label: label.label });
    return false;
  });
  return files.size
    ? { text: [...lines.slice(0, at), ...kept.map(({ label }) => label)].join('\n'), files: [...files.values()] }
    : { text, files: [] };
}

export async function readFiles(transport: Transport, key: string): Promise<{ files: FileRecord[]; limits?: Limits }> {
  const { files, limits } = fields(await transport.get(filesPath(key)));
  const { bytes, count } = fields(limits);
  return {
    limits: whole(bytes) && whole(count) ? { bytes, count } : undefined,
    files: Array.isArray(files) ? files.flatMap((entry) => {
      const file = identity(entry);
      const { removesAt, removed } = fields(entry);
      return file ? [{ ...file, removesAt: typeof removesAt === 'string' ? removesAt : null, removed: removed === true }] : [];
    }) : [],
  };
}

export const deleteFile = (transport: Transport, key: string, id: string) => transport.del(filePath(key, id));

export type FileUploader = (path: string, file: Blob, options: {
  signal: AbortSignal; progress: (share: number) => void;
}) => Promise<UploadedFile>;

export const uploadFile: FileUploader = (path, file, { signal, progress }) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  const fail = () => reject(new Error('Upload failed'));
  request.open('POST', path);
  request.setRequestHeader('Content-Type', 'application/octet-stream');
  request.responseType = 'json';
  request.upload.onprogress = ({ loaded, total, lengthComputable }) => {
    if (lengthComputable && total > 0) progress(loaded / total);
  };
  request.onload = () => {
    if (request.status < 200 || request.status >= 300) return reject(new HttpError(request.status, request.response));
    const uploaded = readUploadedFile(request.response);
    if (uploaded) resolve(uploaded);
    else fail();
  };
  request.onerror = request.ontimeout = fail;
  request.onabort = () => reject(signal.reason);
  request.onloadend = () => signal.removeEventListener('abort', abort);
  signal.addEventListener('abort', abort, { once: true });
  request.send(file);
});

export function readDraftAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<Attachment>((item) => {
    const { mediaType, data, id, name, bytes, status } = fields(item);
    if (typeof mediaType === 'string' && typeof data === 'string') return [{ mediaType, data }];
    const file = readUploadedFile(item);
    if (file) return [file];
    if ((status === 'uploading' || status === 'interrupted') && typeof id === 'string' && typeof name === 'string' && whole(bytes)) {
      return [{ id: status === 'uploading' ? `interrupted-${id}` : id, name, bytes, status: 'interrupted', progress: 0 }];
    }
    return [];
  });
}
