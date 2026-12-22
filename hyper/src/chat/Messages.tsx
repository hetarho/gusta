import { formatText, type ChipActions } from './format';
import type { Conversation } from './reduce';
import { t, type Language } from '../i18n/strings';

export function Messages({ conversation, actions, lang }: {
  conversation: Conversation; actions: ChipActions; lang: Language;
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
    </div>
  );
}
