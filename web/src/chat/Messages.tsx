import { Fragment, useState, type ReactNode } from 'react';
import type { Letter } from '../api/letters';
import type { PublishRequest } from '../api/publish';
import type { RightsRequest } from '../api/rights';
import { cameAt, letterEnd } from '../features/letters/LetterCard';
import { publishEnd } from '../features/live/PublishCard';
import { toldEnds } from '../features/rights/RightsCards';
import { LiveText, type ChipActions } from './format';
import { transcriptText, type Outgoing } from '../app/outbox';
import { answerLines, firstUnread, questionOpen, type Conversation, type Message } from './reduce';
import { FileRow, splitFileText, type FileRecords } from '../features/attach/Attachments';
import type { Attachment } from '../features/attach/image';
import { t, type Language } from '../i18n/strings';

// How a turn without an answer ended (WEB-25).
const endedTexts = { failed: 'turnFailed', stopped: 'turnStopped', cut: 'turnCut' } as const;

export function Messages({ conversation, actions, lang, online, withdraw, withdrawError, choose, held, outgoing = [], rights, publishes, letters, fileRecords }: {
  conversation: Conversation; actions: ChipActions; lang: Language; online: boolean; withdraw: (id: string) => void;
  /** Why taking back this waiting message failed. */
  withdrawError?: (id: string) => string | undefined;
  /** Sends an option as the owner's message. None where the conversation is only read: no option is a button. */
  choose?: (option: string) => void;
  /** No option can be pressed now. */
  held?: boolean;
  outgoing?: Outgoing[];
  fileRecords?: FileRecords;
  /** The card of a finished request takes the place of the message that tells its end. */
  rights?: { finished: RightsRequest[]; card: (request: RightsRequest) => ReactNode };
  publishes?: { finished: PublishRequest[]; card: (request: PublishRequest) => ReactNode };
  /** `sent`: this conversation sent it. One whose end no message tells stands where it came. `partly`: earlier messages are
   * not loaded. */
  letters?: { finished: Letter[]; sent: (letter: Letter) => boolean; partly: boolean; card: (letter: Letter) => ReactNode };
}) {
  const { messages } = conversation;
  const rightsEnds = rights && toldEnds(messages, rights.finished);
  const publishEnds = publishes && toldEnds(messages, publishes.finished, publishEnd);
  const letterEnds = letters && toldEnds(messages, letters.finished, letterEnd);
  const afterTranscript = [...conversation.waiting ?? [], ...outgoing].map(({ text, author }: { text: string; author?: Message['author'] }) => ({ who: 'user', text, author }));
  // The text being written answers what was read, so an unread message stays below it (ARCH-13). That text has the key and
  // the children of the message that will stand in its place: what a code block tells of its copy stays when the answer ends.
  const writtenAt = conversation.partial ? firstUnread(messages) : messages.length;
  const letterCard = (letter: Letter) => <Fragment key={`letter-${letter.id}`}>{letters!.card(letter)}</Fragment>;
  const list = messages.map(({ who, text, author, choices, several, passed, ended, at, answerDetails, server }, index) => {
    const time = at && timeOfDay(at, lang);
    const details = who !== 'user' && !server && answerDetails
      ? [answerDetails.tool, answerDetails.model, answerDetails.effort].filter(Boolean).join(' · ') : '';
    const right = rightsEnds?.get(index);
    if (right) return <Fragment key={`rights-${right.id}`}>{rights!.card(right)}</Fragment>;
    const publish = publishEnds?.get(index);
    if (publish) return <Fragment key={`publish-${publish.id}`}>{publishes!.card(publish)}</Fragment>;
    const letter = letterEnds?.get(index);
    if (letter) return letterCard(letter);
    return (
      <article {...(who === 'user' ? sideOf(lang, author) : { className: 'message', 'aria-label': t(lang, 'coordinator') })} key={index < writtenAt ? index : index + 1}>
        <Planner lang={lang} author={author} />
        {who === 'user' && !server ? <MessageFiles {...{ text, actions, lang, fileRecords }} /> : <LiveText text={text} actions={actions} />}
        {!details && time && <time className="passed-mark answer-time" dateTime={at}>{time}</time>}
        {choices && <Choices lang={lang} options={choices} several={several} later={[...messages.slice(index + 1), ...afterTranscript]}
          open={questionOpen([...messages, ...afterTranscript], index)} choose={choose} held={held} />}
        {details && <div className="passed-mark answer-time">
          <span title={details}>{details}</span>
          {time && <div> · <time dateTime={at}>{time}</time></div>}
        </div>}
        {passed && <div className="passed-mark">{t(lang, passed.read ? 'passedRead' : 'passedOn')}</div>}
        {ended && <div className="passed-mark ended-mark">{t(lang, endedTexts[ended])}</div>}
      </article>
    );
  });
  if (conversation.partial) {
    list.splice(writtenAt, 0, (
      <article className="message written-message" key={writtenAt}>
        <Planner lang={lang} author={undefined} />
        <LiveText text={conversation.partial} actions={actions} />
      </article>
    ));
  }
  if (letters) {
    const told = new Set([...letterEnds!.values()].map(({ id }) => id));
    const untold = letters.finished.filter(({ id }) => !told.has(id))
      .map((letter) => ({ letter, place: cameAt(messages, letter, letters.sent(letter), letters.partly) }));
    // From the last place to the first, so that no insertion moves a place that is still to come.
    for (let place = messages.length; place >= 0; place--) {
      const cards = untold.filter((entry) => entry.place === place).map(({ letter }) => letterCard(letter));
      if (cards.length) list.splice(conversation.partial && place > writtenAt ? place + 1 : place, 0, ...cards);
    }
  }
  return (
    <div className="message-list">
      {list}
      {conversation.error && <p className="error" role="alert">{conversation.error}</p>}
      {conversation.waiting?.map(({ id, text, author, photos }) => (
        <article {...sideOf(lang, author, 'waiting-message')} key={id}>
          <Planner lang={lang} author={author} />
          <MessageFiles {...{ text, actions, lang, fileRecords }} />
          <Photos lang={lang} photos={photos} />
          <div className="waiting-mark">
            <span>{t(lang, 'waitingToSend')}</span>
            <button type="button" disabled={!online} onClick={() => withdraw(id)}>{t(lang, 'withdraw')}</button>
          </div>
          {withdrawError?.(id) && <div className="error" role="alert">{withdrawError(id)}</div>}
        </article>
      ))}
      {outgoing.map((entry) => {
        const { id, text, photos, state } = entry;
        return (
          <article className="message owner-message" aria-label={t(lang, 'you')} key={`outgoing-${id}`}>
            <MessageFiles {...{ actions, lang, fileRecords }} text={state === 'taken' ? transcriptText(entry) : text} />
            {state !== 'taken' && <Photos lang={lang} photos={photos} />}
            {state !== 'taken' && <div className="waiting-mark">{t(lang, 'sendingMessage')}</div>}
          </article>
        );
      })}
    </div>
  );
}

/** A message on the owner's side. One of the planning agent stands there too, in its own colour and with its name (WEB-64).
 * A line of the server stands where its other lines do. */
const sideOf = (lang: Language, author: Message['author'], more = '') => author === 'server' ? { className: 'message', 'aria-label': t(lang, 'coordinator') } : ({
  className: ['message owner-message', author && 'planner-message', more].filter(Boolean).join(' '),
  'aria-label': t(lang, author ? 'planningAgent' : 'you'),
});
const Planner = ({ lang, author }: { lang: Language; author: Message['author'] }) =>
  author === 'planner' && <div className="planner-mark">{t(lang, 'planningAgent')}</div>;

/** The time of day an answer was written, in the interface language. '' for a time that cannot be read. */
export function timeOfDay(at: string, lang: Language) {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : '';
}

function MessageFiles({ text, actions, lang, fileRecords }: {
  text: string; actions: ChipActions; lang: Language; fileRecords?: FileRecords;
}) {
  const message = splitFileText(text);
  return <>
    {message.text && <LiveText text={message.text} actions={actions} />}
    {message.files.length > 0 && <ul className="file-rows">
      {message.files.map(({ id, name }) => {
        const record = fileRecords?.get(id);
        return <FileRow key={id} lang={lang} name={name} record={record?.name === name ? record : undefined} />;
      })}
    </ul>}
  </>;
}

function Photos({ lang, photos = [] }: { lang: Language; photos?: Attachment[] }) {
  return photos.length > 0 && <ul className="attachments">
    {photos.map(({ mediaType, data }, index) => (
      <li key={index}><img src={`data:${mediaType};base64,${data}`} alt={`${t(lang, 'image')} ${index + 1}`} /></li>
    ))}
  </ul>;
}

// Hangul, kana, ideographs and full-width forms take twice the room of a Latin letter.
const WIDE = /[\u1100-\u11ff\u3040-\u9fff\uac00-\ud7a3\uff00-\uff60]/g;
/** As wide as half of a phone's answer holds in one line. */
const HALF = 18;
/** Short options stand in two columns, long ones one above the other. */
export const choiceLayout = (options: string[]) =>
  options.length > 1 && options.every((option) => option.length + (option.match(WIDE)?.length ?? 0) <= HALF) ? 'grid' : 'list';

// The options of a question (ARCH-23). Once it is no longer `open`, they only show which the owner answered.
// One that takes `several` is ticked here and sent by Send: the ticks live on this page alone, so a reload shows none.
function Choices({ lang, options, several, later, open, choose, held }: {
  lang: Language; options: string[]; several?: boolean; later: Message[]; open: boolean; choose?: (option: string) => void; held?: boolean;
}) {
  const [ticked, setTicked] = useState<readonly number[]>([]);
  // The next answer of the coordinator closes the question: what the owner writes behind it is of another one.
  const next = later.find(({ author, server }) => !server && !author);
  const answer = next?.who === 'user' ? next.text : undefined;
  const answered = answer === undefined ? [] : several ? answerLines(answer) : [answer.trim()];
  const ticking = several && answer === undefined;
  const off = held || !open;
  const tick = (index: number) => setTicked(ticked.includes(index) ? ticked.filter((other) => other !== index) : [...ticked, index]);
  return <>
    <div className="chat-actions choices" data-layout={choiceLayout(options)}>
      {options.map((option, index) => {
        const chosen = answered.includes(option), marked = chosen || (ticking && ticked.includes(index));
        const className = chosen ? 'chosen' : undefined;
        const name = marked ? <>
          <span aria-hidden="true">✓</span>{option}{chosen && <span className="sr-only">({t(lang, 'chosenOption')})</span>}
        </> : option;
        return choose
          ? <button type="button" className={className} key={index} disabled={off} aria-pressed={ticking ? ticked.includes(index) : undefined}
            onClick={() => (several ? tick(index) : choose(option))}>{name}</button>
          : <span className={className} key={index}>{name}</span>;
      })}
    </div>
    {/* In the order of the question, whatever the order of ticking. */}
    {choose && ticking && <div className="chat-actions choices-send">
      <button type="button" className="primary" disabled={off || ticked.length === 0}
        onClick={() => choose(options.filter((_, index) => ticked.includes(index)).join('\n'))}>{t(lang, 'send')}</button>
    </div>}
  </>;
}
