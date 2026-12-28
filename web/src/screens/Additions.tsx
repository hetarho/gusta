// What the owner added to this server. It only lists: removing one is asked for in the lobby.
import type { Addition } from '../app/store';
import { t, type Language } from '../i18n/strings';

export function Additions({ lang, additions, failed, retry }: {
  lang: Language; additions: Addition[] | null; failed: boolean; retry: () => void;
}) {
  return (
    <div className="chat-scroll">
      {failed && (
        <section className="chat-card">
          <p className="error" role="alert">{t(lang, 'additionsError')}</p>
          <div className="chat-actions">
            <button type="button" onClick={retry}>{t(lang, 'retry')}</button>
          </div>
        </section>
      )}
      {!additions && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {additions?.length === 0 && <p className="chat-card empty-line">{t(lang, 'noAdditions')}</p>}
      {Boolean(additions?.length) && (
        <>
          <ul>
            {additions!.map(({ name, purpose, off }) => (
              <li className="chat-card" key={name}>
                <strong>{name}</strong>
                <p>{purpose}</p>
                {off && <p className="text-warning">{t(lang, 'additionOff')}</p>}
              </li>
            ))}
          </ul>
          <p className="px-6 pt-3 type-secondary text-muted">{t(lang, 'additionsRemove')}</p>
        </>
      )}
    </div>
  );
}
