// The card of a letter between two projects (WEB-75), at the end that got it and at the end that sent it.
import { useState } from 'react';
import { WORDS_LENGTH } from '../../api/rights';
import type { Letter, LetterAnswer, LetterPress, LetterPresses, LetterState, StoppedSender } from '../../api/letters';
import type { Message } from '../../chat/reduce';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';

export const isFinished = ({ state }: Letter) => state !== 'waiting' && state !== 'working';

// How the message of an end begins: LETTER_PREFIX and endMessage of src/web-letters.mjs. The one that opens the work has no
// bracket after the id.
const END = /^Letter (\S+) \(/;

/** The letter whose end this message of the server tells. */
export const letterEnd = ({ author, text }: Message) => author === 'server' ? END.exec(text)?.[1] : undefined;

/** The index of the message before which a letter stands whose end no message tells: a sent one after the words of the turn that
 * sent it, a received one before the exchange that followed. undefined when it came before the loaded messages. */
export function cameAt(messages: Message[], letter: Letter, sent: boolean, partly: boolean) {
  const came = Date.parse(letter.at);
  const later = messages.findIndex(({ at }) => at !== undefined && Date.parse(at) > came);
  let place = later < 0 ? messages.length : later;
  if (partly && !messages.slice(0, place).some(({ at }) => at !== undefined)) return undefined;
  if (!sent) while (place > 0 && messages[place - 1].who === 'user') place--;
  return place;
}

const steps = ['letterSent', 'letterAllowed', 'letterWorking', 'letterLanded'] as const satisfies Key[];
const endWords = { refused: 'letterRefused', failed: 'letterFailed', withdrawn: 'letterWithdrawn' } as const satisfies Partial<Record<LetterState, Key>>;

/** How many of the steps the letter reached. One can fail before it was allowed, when its project is removed. */
function reached({ state, to }: Letter) {
  if (state === 'done') return 4;
  return state === 'working' || (state === 'failed' && to.work) ? 3 : 1;
}

function Steps({ lang, letter }: { lang: Language; letter: Letter }) {
  const count = reached(letter);
  const end = letter.state in endWords ? endWords[letter.state as keyof typeof endWords] : undefined;
  return (
    <ol className="letter-steps list-none pl-0">
      {(end ? steps.slice(0, count) : steps).map((step, index) => {
        const present = !end && index === count - 1;
        const mark = index >= count ? '○' : present && letter.state === 'working' ? '●' : '✓';
        return (
          <li key={step} className={present ? 'font-semibold text-accent' : index >= count ? 'text-muted' : undefined} aria-current={present ? 'step' : undefined}>
            <span aria-hidden="true" className="inline-block w-[1.25em]">{mark}</span>{t(lang, step)}
          </li>
        );
      })}
      {end && <li className="font-semibold" aria-current="step"><span aria-hidden="true" className="inline-block w-[1.25em]">✕</span>{t(lang, end)}</li>}
    </ol>
  );
}

/** `sent`: the card stands in the conversation that sent the letter. `press`: the last one here that no read has settled.
 * `open` shows the conversation of the work and resolves to the reason when it cannot. */
export function LetterCard({ lang, letter, sent, press, online, answer, open, className = '' }: {
  lang: Language; letter: Letter; sent: boolean; press?: LetterPress; online: boolean;
  answer: (answer: LetterAnswer, words?: string, stop?: boolean) => unknown;
  open?: () => Promise<string | void>; className?: string;
}) {
  const { state, from, to, what, why, done, text, commit } = letter;
  const [words, setWords] = useState('');
  const [stop, setStop] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const waiting = state === 'waiting';
  const pending = press?.state === 'sent' || press?.state === 'taken';
  const disabled = !online || pending || press?.state === 'unsure';
  const title = fill(t(lang, sent ? 'letterTo' : 'letterFrom'), { name: sent ? to.name : from.name });
  // The project's name is long at times, so the buttons under it keep their height.
  const button = (choice: LetterAnswer, label: Key, send: () => unknown, look = '') => (
    <PendingButton lang={lang} pending={pending && press.answer === choice} type="button" disabled={disabled}
      className={`min-h-(--size-touch) ${look}`} onClick={() => void send()}>{t(lang, label)}</PendingButton>
  );
  const openButton = open && (
    <button type="button" className="min-h-(--size-touch)" disabled={!online} onClick={() => {
      setOpenError(null);
      void open().then((reason) => { if (reason) setOpenError(reason); });
    }}>{t(lang, 'letterOpen')}</button>
  );

  return (
    <section className={`chat-card letter-card ${waiting ? 'border-accent' : ''} ${className}`} aria-label={title}>
      <p><strong className="type-heading-3">{title}</strong></p>
      <dl className="space-y-2">
        {([['letterWhat', what], ...(sent ? [] : [['letterWhy', why], ['letterDone', done]])] as [Key, string][]).map(([label, written]) => (
          <div key={label}>
            <dt className="type-secondary text-muted">{t(lang, label)}</dt>
            <dd className="approval-preview">{written}</dd>
          </div>
        ))}
      </dl>
      {sent ? <Steps lang={lang} letter={letter} />
        : !waiting && <p role="status">{t(lang, state === 'working' ? 'letterAllowed' : state === 'done' ? 'letterLanded' : endWords[state])}</p>}
      {isFinished(letter) && text && <p className="approval-preview">{text}</p>}
      {state === 'done' && commit && <p><code>{commit.slice(0, 7)}</code></p>}
      {press?.state === 'refused' && <p className="error approval-preview" role="alert">{press.reason || t(lang, 'actionFailed')}</p>}
      {press?.state === 'unsure' && <p role="status">{t(lang, 'publishUnsure')}</p>}
      {press?.state === 'unheard' && <p role="status">{t(lang, 'letterUnheard')}</p>}
      {openError !== null && <p className="error" role="alert">{openError}</p>}
      {waiting && !sent && <>
        <p className="type-secondary text-muted">{t(lang, 'letterNewConversation')}</p>
        <div className="chat-actions">
          {button('allow', 'letterAllow', () => answer('allow'), 'primary flex-1')}
          {button('refuse', 'refuse', () => answer('refuse', words.trim() || undefined, stop || undefined))}
        </div>
        <details className="refuse-words">
          <summary>{t(lang, 'letterRefuseMore')}</summary>
          <textarea className="block w-full" rows={2} maxLength={WORDS_LENGTH} disabled={disabled} value={words}
            aria-label={t(lang, 'letterReason')} placeholder={t(lang, 'letterReason')} onChange={({ target }) => setWords(target.value)} />
          <label className="value-switch"><input type="checkbox" checked={stop} disabled={disabled}
            onChange={({ target }) => setStop(target.checked)} /> {t(lang, 'letterStop')}</label>
          <p className="type-secondary text-muted">{t(lang, 'letterStopHint')}</p>
        </details>
      </>}
      {waiting && sent && <>
        <p className="type-secondary text-muted">{fill(t(lang, 'letterWaits'), { name: to.name })}</p>
        <div className="chat-actions">{button('withdraw', 'withdraw', () => answer('withdraw'))}</div>
      </>}
      {state === 'working' && (sent || openButton) && <div className="chat-actions">
        {openButton}
        {sent && button('end', 'letterEnd', () => answer('end'))}
      </div>}
      {state === 'working' && sent && <p className="type-secondary text-muted">{fill(t(lang, 'letterEndHint'), { name: to.name })}</p>}
    </section>
  );
}

/** The projects whose letters the room takes no more, as one collapsed line while there is one. */
export function StoppedSenders({ lang, senders, presses, online, takeBack }: {
  lang: Language; senders: StoppedSender[]; presses: LetterPresses; online: boolean; takeBack: (sender: string) => unknown;
}) {
  return senders.length > 0 && (
    <details className="lobby-notices letters-stopped">
      <summary>{fill(t(lang, 'lettersStopped'), { n: senders.length })}</summary>
      <ul className="notice-list">
        {senders.map(({ id, name }) => {
          const press = presses[id];
          const pending = press?.state === 'sent' || press?.state === 'taken';
          return (
            <li className="chat-card" key={id}>
              <p>{name}</p>
              {press?.state === 'refused' && <p className="error" role="alert">{press.reason || t(lang, 'actionFailed')}</p>}
              {press?.state === 'unheard' && <p role="status">{t(lang, 'letterUnheard')}</p>}
              <div className="chat-actions">
                <PendingButton lang={lang} pending={pending} type="button" className="min-h-(--size-touch)" aria-label={`${t(lang, 'letterTakeAgain')} · ${name}`}
                  disabled={!online || pending || press?.state === 'unsure'} onClick={() => void takeBack(id)}>{t(lang, 'letterTakeAgain')}</PendingButton>
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
