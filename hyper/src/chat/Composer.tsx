import { AttachButton, imageIssueText, Thumbnails } from '../features/attach/Attachments';
import type { Attachment, ImageIssue } from '../features/attach/image';
import { t, type Language } from '../i18n/strings';

export function Composer({ lang, draft, disabled, error, edit, send, stop, stopDisabled,
  images, preparing, issue, addImages, removeImage }: {
  lang: Language; draft: string; disabled: boolean; error: boolean | string;
  edit: (text: string) => void; send: () => void; stop?: () => void; stopDisabled: boolean;
  images: Attachment[]; preparing: boolean; issue?: ImageIssue;
  addImages: (files: File[]) => void; removeImage: (index: number) => void;
}) {
  const nothing = !draft.trim() && !images.length;
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); if (!disabled && !preparing) send(); }}>
      {error && <p className="error" role="alert">{typeof error === 'string' ? error : t(lang, 'sendError')}</p>}
      {issue && <p className="error" role="alert">{imageIssueText(lang, issue)}</p>}
      <Thumbnails lang={lang} images={images} remove={removeImage} />
      {preparing && <p role="status">{t(lang, 'preparingImages')}</p>}
      <label htmlFor="draft">{t(lang, 'draft')}</label>
      <div>
        <textarea id="draft" rows={2} value={draft} onChange={(event) => edit(event.target.value)} />
        {stop ? <button className="primary" type="button" disabled={stopDisabled} onClick={stop}>{t(lang, 'stop')}</button>
          : <button className="primary" disabled={disabled || preparing || nothing}>{t(lang, 'send')}</button>}
      </div>
      <AttachButton lang={lang} add={addImages} />
    </form>
  );
}
