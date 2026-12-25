import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { AttachButton, imageIssueText, Thumbnails } from '../features/attach/Attachments';
import type { Attachment, ImageIssue } from '../features/attach/image';
import { t, type Language } from '../i18n/strings';
import { SendIcon, StopIcon } from './icons';

export function Composer({ lang, draft, disabled, error, edit, send, stop, stopDisabled, stopReason,
  images, preparing, issue, addImages, removeImage, tools, status, statusShown }: {
  lang: Language; draft: string; disabled: boolean; error: boolean | string;
  edit: (text: string) => void; send: () => void; stop: () => void; stopDisabled: boolean;
  /** Why Stop is dimmed. The tool row's middle line shows it unless `statusShown`. */
  stopReason?: string;
  images: Attachment[]; preparing: boolean; issue?: ImageIssue;
  addImages: (files: File[]) => void; removeImage: (index: number) => void;
  /** Further icon buttons beside the photo icon. */
  tools?: ReactNode;
  /** One line in the middle of the tool row. */
  status?: ReactNode;
  statusShown?: boolean;
}) {
  const reasonId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  // The field is as high as its text, also when voice or a card writes the draft. The stylesheet caps it.
  useLayoutEffect(() => {
    const { style } = field.current!;
    style.height = 'auto';
    style.height = `${field.current!.scrollHeight}px`;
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
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {error && <p className="error" role="alert">{typeof error === 'string' ? error : t(lang, 'sendError')}</p>}
      {issue && <p className="error" role="alert">{imageIssueText(lang, issue)}</p>}
      {preparing && <p role="status">{t(lang, 'preparingImages')}</p>}
      <Thumbnails lang={lang} images={images} remove={removeImage} />
      <textarea ref={field} id="draft" rows={1} value={draft} placeholder={t(lang, 'draft')} aria-label={t(lang, 'draft')}
        onChange={(event) => edit(event.target.value)} onKeyDown={onKeyDown} />
      <div className="tool-row">
        <AttachButton lang={lang} add={addImages} />
        {tools}
        <div className="tool-status">
          {status}
          {stopReason && !statusShown && <span id={reasonId} className="tool-reason">{stopReason}</span>}
        </div>
        {/* Voice has the line: the reason stays Stop's description. */}
        {stopReason && statusShown && <span id={reasonId} className="sr-only">{stopReason}</span>}
        <button className="tool tool-stop" type="button" aria-label={t(lang, 'stop')} aria-describedby={stopReason ? reasonId : undefined}
          disabled={stopDisabled} onClick={stop}><StopIcon /></button>
        <button className="tool tool-send" aria-label={t(lang, 'send')} disabled={blocked}><SendIcon /></button>
      </div>
    </form>
  );
}
