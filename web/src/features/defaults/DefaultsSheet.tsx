// The sheet of a room's menu that lists the learned defaults and the candidates (WEB-56). A press is applied by the
// server at once: the list changes before the answer and returns to what the server holds when it refuses.
import { useEffect, useState } from 'react';
import type { DefaultActions, LearnedDefault, LearnedList } from '../../api/defaults';
import { fill, t, type Language } from '../../i18n/strings';
import { countedDays } from './DefaultCard';

type Press = 'remove' | 'confirm' | 'refuse';

/** The list as it will be once the server applied the presses that are on their way. */
export function afterPresses(list: LearnedList, presses: Record<string, Press>): Pick<LearnedList, 'defaults' | 'candidates'> {
  const confirmed: LearnedDefault[] = list.candidates.filter(({ id }) => presses[id] === 'confirm')
    .map(({ id, line }) => ({ id, line, scope: 'project', at: '' }));
  return {
    defaults: [...list.defaults.filter(({ id }) => presses[id] !== 'remove'), ...confirmed],
    candidates: list.candidates.filter(({ id }) => !presses[id]),
  };
}

export function DefaultsSheet({ lang, project, online, list, actions }: {
  lang: Language; project: string; online: boolean;
  /** What the store last read of the project: the card of a conversation changes it too. */
  list?: LearnedList;
  actions: DefaultActions;
}) {
  // The server's reason. '' when it gave none, so that the words follow the chosen language.
  const [unread, setUnread] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [removingStyle, setRemovingStyle] = useState(false);
  const [presses, setPresses] = useState<Record<string, Press>>({});

  async function load() {
    setUnread(null);
    const answer = await actions.list(project);
    if (!answer.ok) setUnread(answer.refusal);
  }

  // Read again after a lost connection: a press may have been taken without its answer.
  useEffect(() => { if (online) void load(); }, [project, online]);

  async function press(id: string, kind: Press) {
    setRefused(null);
    setPresses((before) => ({ ...before, [id]: kind }));
    const answer = await (kind === 'remove' ? actions.remove(project, id)
      : kind === 'refuse' ? actions.refuse(project, id) : actions.confirm(project, id, 'project'));
    setPresses(({ [id]: _done, ...rest }) => rest);
    if (answer.ok) return;
    setRefused(answer.refusal);
    // The line may be gone elsewhere, or the press taken without its answer: the list tells.
    void load();
  }

  async function removeStyle() {
    setRefused(null); setRemovingStyle(true);
    const answer = await actions.removeStyle(project);
    setRemovingStyle(false);
    if (!answer.ok) { setRefused(answer.refusal); void load(); }
  }

  const style = removingStyle ? null : list?.style?.kept;
  const shown = list && afterPresses(list, presses);
  const of = list?.conversations ?? 0;
  return (
    <div className="settings-list">
      {!list && unread === null && <p role="status">{t(lang, 'loading')}</p>}
      {unread !== null && (
        <>
          <p className="error" role="alert">{unread || t(lang, 'learnedUnread')}</p>
          <div className="chat-actions">
            <button type="button" disabled={!online} onClick={() => void load()}>{t(lang, 'retry')}</button>
          </div>
        </>
      )}
      {refused !== null && <p className="error" role="alert">{refused || t(lang, 'learnedError')}</p>}
      {shown && !style && !shown.defaults.length && !shown.candidates.length && <p>{fill(t(lang, 'learnedNone'), { n: of })}</p>}
      {shown && (style || shown.defaults.length > 0) && (
        <section aria-label={t(lang, 'learnedDefaults')}>
          <ul>
            {style && <li className="inbox-row">
              <p>{fill(t(lang, 'styleRow'), { line: style.line })}</p>
              <p className="inbox-meta"><span className="inbox-kind">{t(lang, 'learnedGlobal')}</span>
                {style.at && <span>{fill(t(lang, 'learnedConfirmedOn'), { day: countedDays(lang, [style.at]) })}</span>}</p>
              <div className="chat-actions"><button type="button" disabled={!online} onClick={() => void removeStyle()}>{t(lang, 'remove')}</button></div>
            </li>}
            {shown.defaults.map(({ id, line, scope, at }) => (
              <li key={id} className="inbox-row">
                <p>{line}</p>
                <p className="inbox-meta">
                  {scope === 'global' && <span className="inbox-kind">{t(lang, 'learnedGlobal')}</span>}
                  {at && <span>{fill(t(lang, 'learnedConfirmedOn'), { day: countedDays(lang, [at]) })}</span>}
                </p>
                <div className="chat-actions">
                  <button type="button" disabled={!online || Boolean(presses[id])}
                    onClick={() => void press(id, 'remove')}>{t(lang, 'remove')}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {shown && shown.candidates.length > 0 && (
        <section aria-label={t(lang, 'learnedCandidates')}>
          <h3>{fill(t(lang, 'learnedCandidatesAfter'), { n: of })}</h3>
          <ul>
            {shown.candidates.map(({ id, line, counted }) => {
              const filled = Math.max(0, Math.min(counted, of));
              return (
                <li key={id} className="inbox-row">
                  <p>{line}</p>
                  <p className="inbox-meta">
                    <span className="flex items-center gap-1" role="img"
                      aria-label={fill(t(lang, 'learnedCounted'), { n: filled, of })}>
                      {Array.from({ length: of }, (_, index) => (
                        <span key={index} data-filled={index < filled}
                          className={index < filled ? 'unread-dot' : 'unread-dot opacity-30'} />
                      ))}
                    </span>
                  </p>
                  <div className="chat-actions">
                    <button type="button" disabled={!online}
                      onClick={() => void press(id, 'confirm')}>{t(lang, 'learnedConfirmNow')}</button>
                    <button type="button" disabled={!online}
                      onClick={() => void press(id, 'refuse')}>{t(lang, 'learnedDiscard')}</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
