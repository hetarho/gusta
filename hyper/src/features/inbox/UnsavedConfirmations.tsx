// Tells a confirmation that was not saved on the screen that is shown: its sheet is closed by then (HYPER-45).
import type { UnsavedEntries } from '../../api/inbox';
import { t, type Language } from '../../i18n/strings';

export function unsavedText(lang: Language, reasons: string[]) {
  return [t(lang, 'inboxUnsaved'), ...new Set(reasons)].filter(Boolean).join(' ');
}

/** The entry is in its inbox again and is confirmed there: no button here settles what may be several entries. */
export function UnsavedConfirmations({ lang, rooms, unsaved, openInbox, dismiss }: {
  lang: Language; rooms: { id: string; name: string }[];
  /** By project id. */
  unsaved: Record<string, UnsavedEntries>;
  openInbox: (project: string) => void; dismiss: (project: string) => void;
}) {
  return rooms.filter(({ id }) => unsaved[id]).map(({ id, name }) => (
    <div key={id} className="inbox-unsaved">
      <p className="error" role="alert">{name}: {unsavedText(lang, Object.values(unsaved[id]))}</p>
      <div className="chat-actions">
        <button type="button" className="text-accent" onClick={() => openInbox(id)}>{t(lang, 'inboxOpen')}</button>
        <button type="button" onClick={() => dismiss(id)}>{t(lang, 'close')}</button>
      </div>
    </div>
  ));
}
