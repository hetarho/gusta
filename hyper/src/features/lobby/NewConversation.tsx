// The header button for a new conversation in the lobby or a room, and the sheet that asks once (HYPER-24, HYPER-27).
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { NewConversationIcon } from '../../chat/icons';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';

export function NewConversation({ lang, question, busy, working, online, dev, refused, start, dismiss }: {
  lang: Language; question: string; busy: string; working: boolean; online: boolean; dev: boolean;
  /** Why the last start was taken back: the sheet is open again with it. `true` when no reason was given. */
  refused?: true | string;
  /** The empty conversation shows at once. */
  start: () => void; dismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const reasonId = useId();
  const reason = dev ? t(lang, 'devBanner') : working ? busy : null;
  const title = t(lang, 'newConversation');
  const failure = refused === true ? t(lang, 'actionFailed') : refused;
  const close = () => {
    setOpen(false);
    if (refused !== undefined) dismiss();
  };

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
      {(open || failure !== undefined) && createPortal(reason ? (
        <Sheet title={title} close={close} dismissable>
          <p>{failure ?? reason}</p>
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
          </div>
        </Sheet>
      ) : (
        // A refusal that arrives while the sheet is open again shows too.
        <ConfirmSheet key={failure ?? ''} lang={lang} title={title} question={question} refusal={failure}
          action={t(lang, 'newConversationStart')} online={online} confirm={() => { close(); start(); }} close={close} />
      ), document.body)}
    </>
  );
}
