import { useLayoutEffect, useRef, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AttachButton, FileRow, imageIssueText, Thumbnails } from '../features/attach/Attachments';
import type { ImageIssue } from '../features/attach/image';
import { isPhoto, isReady, type Attachment } from '../features/attach/file';
import { t, type Language } from '../i18n/strings';
import { SendIcon } from './icons';

export function Composer({ lang, placeholder = t(lang, 'draft'), draft, disabled, error, edit, send,
  attachments, external, preparing, issue, addImages, removeAttachment, model, tools, status, statusShown }: {
  lang: Language; placeholder?: string; draft: string; disabled: boolean; error: boolean | string;
  edit: (text: string) => void; send: () => void;
  attachments: Attachment[]; external: boolean; preparing: boolean; issue?: ImageIssue;
  addImages: (files: File[], imagesOnly?: boolean) => void; removeAttachment: (index: number) => void;
  /** The control of the conversation's tool and model, before the further button. */
  model?: ReactNode;
  /** A further icon button, before Send. */
  tools?: ReactNode;
  /** One line above the field. A screen reader finds it also while it is not shown. */
  status?: ReactNode;
  statusShown?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // The field is as high as its text, also when voice or a card writes the draft. The stylesheet caps it. A text of more than one line takes
  // the whole width of the box, with the tools under it, until the field is empty again.
  useLayoutEffect(() => {
    const text = field.current!;
    const { style } = text;
    style.height = 'auto';
    if (!draft) text.form!.removeAttribute('data-tall');
    else if (text.scrollHeight > text.clientHeight + 4) text.form!.setAttribute('data-tall', '');
    style.height = `${text.scrollHeight}px`;
  }, [draft, placeholder]);
  const photos = attachments.flatMap((item, index) => isPhoto(item) ? [{ item, index }] : []);
  const files = attachments.flatMap((item, index) => isPhoto(item) ? [] : [{ item, index }]);
  const uploading = files.some(({ item }) => 'status' in item && item.status === 'uploading');
  const blocked = disabled || preparing || uploading || (!draft.trim() && !attachments.some(isReady));
  const submit = () => { if (!blocked) send(); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // Enter that ends a composition. Safari reports it after the composition, with key code 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    submit();
  };
  const onPaste = (event: ClipboardEvent) => {
    const { clipboardData } = event;
    const files = [...clipboardData.files];
    // An office program copies its text with a picture of it. The text is what is meant.
    if (!files.length || files.every(({ type }) => type.startsWith('image/')) && clipboardData.getData('text/plain').trim()) return;
    event.preventDefault();
    addImages(files);
  };
  const onDrop = (event: DragEvent) => {
    const dropped = [...event.dataTransfer.files];
    if (!dropped.length) return;
    event.preventDefault();
    addImages(dropped);
  };
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={onDrop}>
      {error && <p className="error" role="alert">{typeof error === 'string' ? error : t(lang, 'sendError')}</p>}
      {issue && <p className="error" role="alert">{imageIssueText(lang, issue)}</p>}
      {preparing && <p role="status">{t(lang, 'preparingImages')}</p>}
      <Thumbnails lang={lang} images={photos.map(({ item }) => item)} remove={(index) => removeAttachment(photos[index].index)} />
      {files.length > 0 && <ul className="file-rows">
        {files.map(({ item, index }) => <FileRow key={item.id} lang={lang} name={item.name} draft={item}
          remove={() => removeAttachment(index)} />)}
      </ul>}
      {status && <div className={statusShown ? 'tool-status' : 'tool-status sr-only'}>{status}</div>}
      <div className="tool-row">
        <AttachButton lang={lang} external={external} add={addImages} />
        <textarea ref={field} id="draft" rows={1} value={draft} placeholder={placeholder} aria-label={placeholder}
          onChange={(event) => edit(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
        {model}
        {tools}
        <button className="tool tool-send" aria-label={t(lang, 'send')} disabled={blocked}><SendIcon /></button>
      </div>
    </form>
  );
}
