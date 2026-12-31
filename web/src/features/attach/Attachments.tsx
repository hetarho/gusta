import { useEffect, useId, useRef, useState, type ChangeEvent, type RefObject, type ToggleEvent } from 'react';
import { createPortal } from 'react-dom';
import { ImageIcon, PageIcon, PlusIcon } from '../../chat/icons';
import { fill, t, type Language } from '../../i18n/strings';
import type { Attachment, ImageIssue } from './image';
import { readFileLabel, type readFiles, type UploadRow, type UploadedFile } from './file';

type FileList = Awaited<ReturnType<typeof readFiles>>['files'];
export type FileRecords = ReadonlyMap<string, FileList[number]>;

export function splitFileText(text: string) {
  const files = new Map<string, NonNullable<ReturnType<typeof readFileLabel>>>();
  const lines = text.split(/\r?\n/).filter((line) => {
    const file = readFileLabel(line);
    if (!file) return true;
    if (!files.has(file.id)) files.set(file.id, file);
    return false;
  });
  return { files: [...files.values()], text: files.size ? lines.join('\n') : text };
}

export function useFileRecords(key: string, external: boolean, texts: string[], refresh: number,
  read: (key: string) => Promise<FileList>): FileRecords | undefined {
  const ids = [...new Set(texts.flatMap((text) => splitFileText(text).files.map(({ id }) => id)))].sort().join(',');
  const [result, setResult] = useState<{ key: string; records: FileRecords }>();
  const requested = useRef<{ key: string; refresh: number; ids: Set<string> } | undefined>(undefined);
  const sequence = useRef(0);
  useEffect(() => {
    if (external) {
      sequence.current++;
      requested.current = undefined;
      return;
    }
    const previous = requested.current;
    const known = previous?.key === key ? previous.ids : new Set<string>();
    const visible = ids ? ids.split(',') : [];
    const sent = previous?.key === key && previous.refresh !== refresh && (known.size > 0 || visible.length > 0);
    requested.current = { key, refresh, ids: new Set([...known, ...visible]) };
    if (!sent && !visible.some((id) => !known.has(id))) return;
    const request = ++sequence.current;
    void read(key).then((files) => {
      if (sequence.current === request && requested.current?.key === key) {
        setResult({ key, records: new Map(files.map((file) => [file.id, file])) });
      }
    }).catch(() => {});
  }, [external, ids, key, read, refresh]);
  return !external && result?.key === key ? result.records : undefined;
}

function fileSize(bytes: number, lang: Language) {
  const unit = 1024;
  if (bytes < unit) return `${bytes} B`;
  if (bytes < unit ** 2) return `${Math.round(bytes / unit)} KB`;
  const gb = bytes >= unit ** 3;
  return `${(bytes / unit ** (gb ? 3 : 2)).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${gb ? 'GB' : 'MB'}`;
}

function expiry(lang: Language, removesAt: string | null) {
  if (!removesAt) return '';
  const at = Date.parse(removesAt);
  if (!Number.isFinite(at)) return '';
  const remaining = at - Date.now();
  if (remaining <= 0) return t(lang, 'fileRemovedSoon');
  const days = Math.ceil(remaining / (24 * 60 * 60 * 1000));
  return days === 1 ? t(lang, 'fileDay') : fill(t(lang, 'fileDays'), { n: days });
}

export function FileRow({ lang, name, record, draft, remove }: {
  lang: Language; name: string; record?: FileList[number]; draft?: UploadRow | UploadedFile; remove?: () => void;
}) {
  const removed = record?.removed === true;
  const bytes = draft?.bytes ?? record?.bytes;
  const status = draft && 'status' in draft ? draft.status : undefined;
  const share = draft && 'progress' in draft && status === 'uploading' ? Math.round(draft.progress * 100) : undefined;
  const detail = removed ? t(lang, 'fileRemoved') : [
    bytes === undefined ? '' : fileSize(bytes, lang),
    status === 'interrupted' ? t(lang, 'fileInterrupted') : '',
    share === undefined ? '' : `${share}%`,
    record ? expiry(lang, record.removesAt) : '',
  ].filter(Boolean).join(' · ');
  return <li className="file-row" data-removed={removed || undefined}>
    <PageIcon />
    <div className="file-row-body">
      <div className="file-row-name" title={name}>{name}</div>
      {detail && <div className="file-row-meta">{detail}</div>}
      {share !== undefined && <progress aria-label={name} value={share} max={100} />}
    </div>
    {remove && <button type="button" aria-label={fill(t(lang, 'removeFile'), { name })} onClick={remove}>
      <span aria-hidden="true">×</span>
    </button>}
  </li>;
}


export function imageIssueText(lang: Language, { kind, limit }: ImageIssue) {
  if (kind === 'count') return fill(t(lang, 'imageCount'), { n: limit.count });
  if (kind === 'size') return fill(t(lang, 'imageSize'), { n: Math.round(limit.bytes / 1024) });
  return t(lang, kind === 'command' ? 'imageCommand' : 'imageType');
}

export function Thumbnails({ lang, images, remove }: {
  lang: Language; images: Attachment[]; remove: (index: number) => void;
}) {
  if (!images.length) return null;
  return (
    <ul className="attachments">
      {images.map(({ mediaType, data }, index) => (
        <li key={`${index}-${data.length}`}>
          <img src={`data:${mediaType};base64,${data}`} alt={`${t(lang, 'image')} ${index + 1}`} />
          <button type="button" aria-label={`${t(lang, 'removeImage')} ${index + 1}`} onClick={() => remove(index)}>
            <span aria-hidden="true">×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The + button. Its popover tells images from files (WEB-72). An external session sends images only, so there the button picks them at once. */
export function AttachButton({ lang, external, add }: { lang: Language; external: boolean; add: (files: File[], imagesOnly?: boolean) => void }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const images = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const picked = (imagesOnly: boolean) => ({ currentTarget }: ChangeEvent<HTMLInputElement>) => {
    add([...currentTarget.files ?? []], imagesOnly);
    // The same file can be picked again after it is removed.
    currentTarget.value = '';
  };
  const pick = (input: RefObject<HTMLInputElement | null>) => () => {
    popover.current?.hidePopover?.();
    input.current?.click();
  };
  // Over the button. From the foot of the window, so it stays there when the keyboard of a phone leaves.
  const place = ({ newState, currentTarget }: ToggleEvent<HTMLDivElement>) => {
    if (newState !== 'open') return;
    const { left, top } = button.current!.getBoundingClientRect();
    currentTarget.style.left = `${left}px`;
    currentTarget.style.bottom = `${window.innerHeight - top}px`;
  };
  return (
    <>
      <input ref={images} type="file" accept="image/*" multiple hidden onChange={picked(true)} />
      {!external && <input ref={files} type="file" multiple hidden onChange={picked(false)} />}
      <button ref={button} type="button" className="tool" aria-label={t(lang, 'attach')}
        {...external ? { onClick: pick(images) } : { popoverTarget: id }}><PlusIcon /></button>
      {/* Outside the input box, whose rules for its buttons would restyle the rows. The browser closes it on a press outside, Escape and Back. */}
      {!external && createPortal(
        <div ref={popover} id={id} popover="auto" className="attach-popover" onBeforeToggle={place}>
          <button type="button" className="menu-row" onClick={pick(images)}><ImageIcon />{t(lang, 'image')}</button>
          <button type="button" className="menu-row" onClick={pick(files)}><PageIcon />{t(lang, 'file')}</button>
        </div>, document.body)}
    </>
  );
}
