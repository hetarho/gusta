// The button for a new conversation in the lobby or a room (HYPER-24, HYPER-27): the plus right after the tabs, or in the
// header of a view without them.
import { useId } from 'react';
import { NewConversationIcon } from '../../chat/icons';
import { t, type Language } from '../../i18n/strings';

export function NewConversation({ lang, reason, start }: {
  lang: Language;
  /** Why nothing can start now. Work in another conversation is no reason. */
  reason?: string;
  /** The empty conversation shows at once. */
  start: () => void;
}) {
  const reasonId = useId();
  return (
    <>
      <button type="button" className="tool -outline-offset-2 aria-disabled:opacity-45" aria-label={t(lang, 'newConversation')}
        aria-disabled={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined}
        onClick={() => { if (!reason) start(); }}>
        <NewConversationIcon />
      </button>
      {reason && <span id={reasonId} hidden>{reason}</span>}
    </>
  );
}
