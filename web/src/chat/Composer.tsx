import { useLayoutEffect, useRef, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AttachButton, imageIssueText, Thumbnails } from '../features/attach/Attachments';
import type { Attachment, ImageIssue } from '../features/attach/image';
import { t, type Language } from '../i18n/strings';
import { SendIcon } from './icons';

export function Composer({ lang, draft, disabled, error, edit, send,
  images, preparing, issue, addImages, removeImage, model, tools, status, statusShown }: {
  lang: Language; draft: string; disabled: boolean; error: boolean | string;
  edit: (text: string) => void; send: () => void;
  images: Attachment[]; preparing: boolean; issue?: ImageIssue;
  addImages: (files: File[]) => void; removeImage: (index: number) => void;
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
  }, [draft]);
  const blocked = disabled || preparing || (!draft.trim() && !images.length);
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
    const pictures = [...clipboardData.files].filter(({ type }) => type.startsWith('image/'));
    // An office program copies its text with a picture of it. The text is what is meant.
    if (!pictures.length || clipboardData.getData('text/plain').trim()) return;
    event.preventDefault();
    addImages(pictures);
  };
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {error && <p className="error" role="alert">{typeof error === 'string' ? error : t(lang, 'sendError')}</p>}
      {issue && <p className="error" role="alert">{imageIssueText(lang, issue)}</p>}
      {preparing && <p role="status">{t(lang, 'preparingImages')}</p>}
      <Thumbnails lang={lang} images={images} remove={removeImage} />
      {status && <div className={statusShown ? 'tool-status' : 'tool-status sr-only'}>{status}</div>}
      <div className="tool-row">
        <AttachButton lang={lang} add={addImages} />
        <textarea ref={field} id="draft" rows={1} value={draft} placeholder={t(lang, 'draft')} aria-label={t(lang, 'draft')}
          onChange={(event) => edit(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
        {model}
        {tools}
        <button className="tool tool-send" aria-label={t(lang, 'send')} disabled={blocked}><SendIcon /></button>
      </div>
    </form>
  );
}
