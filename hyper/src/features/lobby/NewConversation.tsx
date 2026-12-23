// The header button for a new conversation in the lobby or a room, and the sheet that asks once (HYPER-24, HYPER-27).
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import { NewConversationIcon } from '../../chat/icons';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';

export function NewConversation({ lang, question, busy, working, online, dev, start }: {
  lang: Language; question: string; busy: string; working: boolean; online: boolean; dev: boolean;
  start: () => Promise<Answer>;
}) {
  const [open, setOpen] = useState(false);
  const reasonId = useId();
  const reason = dev ? t(lang, 'devBanner') : working ? busy : null;
  const title = t(lang, 'newConversation');
  const close = () => setOpen(false);

  return (
    <>
      {/* aria-disabled, not disabled: a phone has no hover, so a press has to give the reason. */}
      <button type="button" className="tool ml-auto aria-disabled:opacity-45" aria-label={title}
        aria-disabled={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined}
        onClick={() => setOpen(true)}>
        <NewConversationIcon />
      </button>
      {reason && <span id={reasonId} hidden>{reason}</span>}
      {/* Outside the header, whose rules for its buttons and lines would restyle the sheet. */}
      {open && createPortal(reason ? (
        <Sheet title={title} close={close} dismissable>
          <p>{reason}</p>
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
          </div>
        </Sheet>
      ) : (
        <ConfirmSheet lang={lang} title={title} question={question}
          action={t(lang, 'newConversationStart')} online={online} confirm={start} close={close} />
      ), document.body)}
    </>
  );
}
