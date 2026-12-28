// The card that asks in a room's conversation whether a candidate becomes a learned default (HYPER-56). A press goes to
// the server's route and sends no message: it is not the option buttons of a question (ARCH-23).
import { useEffect, useRef, useState } from 'react';
import type { AskedDefault, Candidate, DefaultActions, LearnedList, LearnedScope } from '../../api/defaults';
import type { Message } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';

export type CardResult = LearnedScope | 'refused';
const closedKeys = { project: 'learnedNowProject', global: 'learnedNowGlobal', refused: 'learnedNot' } as const;

/** The closed line of an answered card, in the words the server keeps in the conversation. */
export const closedLine = (lang: Language, result: CardResult, line: string) =>
  fill(t(lang, closedKeys[result]), { line }) + (result === 'refused' ? '' : ` ${t(lang, 'learnedMenu')}`);

/** The days of the counted conversations, each once, as short dates. */
export function countedDays(lang: Language, days: string[]) {
  const format = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return [...new Set(days)].map((day) => {
    const date = new Date(`${day}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? day : format.format(date);
  }).join(' · ');
}

export function DefaultCard({ lang, card, online, error, press }: {
  lang: Language; card: AskedDefault; online: boolean; error?: string; press: (result: CardResult) => void;
}) {
  return (
    <section className="chat-card" aria-label={t(lang, 'learnedAsk')}>
      <strong>{t(lang, 'learnedAsk')}</strong>
      <p>{card.line}</p>
      {card.days.length > 0 && <p className="type-secondary text-muted">{fill(t(lang, 'learnedDays'), { days: countedDays(lang, card.days) })}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" className="primary" disabled={!online} onClick={() => press('project')}>{t(lang, 'learnedProject')}</button>
        <button type="button" disabled={!online} onClick={() => press('global')}>{t(lang, 'learnedGlobal')}</button>
        <button type="button" disabled={!online} onClick={() => press('refused')}>{t(lang, 'learnedNo')}</button>
      </div>
    </section>
  );
}

/**
 * The card of one conversation. `asked` is the candidate of an answer this page saw. A page that opens the conversation
 * later reads the waiting one from the server's list. The server keeps the closed line in the conversation: until that
 * line is among `messages`, the pressed card stands for it.
 */
export function ConversationDefault({ lang, project, conversation, asked, messages, online, actions, known }: {
  lang: Language; project: string; conversation?: string; asked?: AskedDefault; messages: Message[]; online: boolean;
  actions: DefaultActions;
  /** What the store last read of the project: the menu's sheet changes it too. */
  known?: LearnedList;
}) {
  // `seen`: the asked candidate the list was read with. A later answer's candidate is newer than the list.
  const [list, setList] = useState<{ seen?: string; candidates: Candidate[] }>();
  const [closed, setClosed] = useState<{ id: string; text: string }>();
  const [error, setError] = useState('');
  const [reads, readAgain] = useState(0);
  const seen = asked?.id;
  useEffect(() => {
    if (!online || !conversation) return undefined;
    let current = true;
    void actions.list(project).then((answer) => {
      if (current && answer.ok) setList({ seen, candidates: answer.data.candidates });
    });
    return () => { current = false; };
  }, [actions, project, conversation, seen, online, reads]);

  // A candidate confirmed or discarded in the menu's sheet no longer asks here.
  // What was known before this card came may be older than the answer that asks.
  const before = useRef(known);
  useEffect(() => { if (known && known !== before.current) setList({ seen, candidates: known.candidates }); }, [known]);

  const waiting = list && list.seen === seen ? list.candidates.findLast((candidate) => candidate.asked === conversation) : asked;
  const card = waiting && waiting.id !== closed?.id ? waiting : undefined;
  const told = closed && !messages.some(({ server, text }) => server && text === closed.text) ? closed.text : undefined;

  async function press(result: CardResult) {
    if (!card) return;
    const { id, line } = card;
    setError('');
    setClosed({ id, text: closedLine(lang, result, line) });
    const answer = await (result === 'refused' ? actions.refuse(project, id) : actions.confirm(project, id, result));
    if (answer.ok) {
      setList({ seen, candidates: answer.data.candidates });
      if (answer.data.told) setClosed({ id, text: answer.data.told });
      return;
    }
    setClosed(undefined);
    setError(answer.refusal || t(lang, 'learnedError'));
    // The candidate may be answered or removed elsewhere: the list tells whether the card still asks.
    readAgain((count) => count + 1);
  }

  return (
    <>
      {told && <p className="chat-card" role="status">{told}</p>}
      {card && <DefaultCard lang={lang} card={card} online={online} error={error || undefined} press={(result) => void press(result)} />}
      {!card && !told && error && <p className="chat-card error" role="alert">{error}</p>}
    </>
  );
}
