import { useRef } from 'react';
import { PhotoIcon } from '../../chat/icons';
import { fill, t, type Language } from '../../i18n/strings';
import type { Attachment, ImageIssue } from './image';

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

export function AttachButton({ lang, add }: { lang: Language; add: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={({ currentTarget }) => {
        add([...currentTarget.files ?? []]);
        // The same photo can be picked again after it is removed.
        currentTarget.value = '';
      }} />
      <button type="button" className="tool" aria-label={t(lang, 'attach')} onClick={() => input.current?.click()}><PhotoIcon /></button>
    </>
  );
}
