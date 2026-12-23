import { formatText, type ChipActions } from './format';
import type { Conversation } from './reduce';
import { t, type Language } from '../i18n/strings';

export function Messages({ conversation, actions, lang, online, withdraw }: {
  conversation: Conversation; actions: ChipActions; lang: Language; online: boolean; withdraw: (id: string) => void;
}) {
  return (
    <div className="message-list">
      {conversation.messages.map(({ who, text }, index) => (
        <article className={who === 'user' ? 'message owner-message' : 'message'}
          aria-label={t(lang, who === 'user' ? 'you' : 'coordinator')} key={index}>
          {formatText(text, actions)}
        </article>
      ))}
      {conversation.partial && <article className="message">{formatText(conversation.partial, actions)}</article>}
      {conversation.error && <p className="error" role="alert">{conversation.error}</p>}
      {conversation.waiting?.map(({ id, text }) => (
        <article className="message owner-message waiting-message" aria-label={t(lang, 'you')} key={id}>
          {formatText(text, actions)}
          <div className="waiting-mark">
            <span>{t(lang, 'waitingToSend')}</span>
            <button type="button" disabled={!online} onClick={() => withdraw(id)}>{t(lang, 'withdraw')}</button>
          </div>
        </article>
      ))}
    </div>
  );
}
