import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { recordOf } from '../app/places';
import { isSendBlocked, isWorking, shownConversation, type createStore, type State, type View } from '../app/store';
import { roomStream, type Room } from '../api/transport';
import { heldKit, kitOf } from '../api/kit';
import { KitCard } from '../features/kit/KitCard';
import { ConversationDefault } from '../features/defaults/DefaultCard';
import { SettingCard } from '../features/setup/SettingCard';
import { SettingSheet } from '../features/setup/SettingSheet';
import { marksRoom } from '../api/rights';
import { openTabs } from '../app/places';
import { AlwaysAllowed } from '../features/rights/AlwaysAllowed';
import { finishedRequests, requestsOf, RightsCard, RightsCards } from '../features/rights/RightsCards';
import { finishedPublishes, PublishCard, PublishCards } from '../features/live/PublishCard';
import { isFinished, LetterCard, StoppedSenders } from '../features/letters/LetterCard';
import type { Letter } from '../api/letters';
import { splitKey } from '../api/conversations';
import { runIn, stepText, timeLeft } from '../features/yammy/message';
import { useMinute } from '../features/yammy/YammyStart';
import { readOmakaseRoom } from '../api/omakase';
import type { OmakaseParts } from '../features/omakase/OmakaseRequest';
import { Stage } from '../features/omakase/Stage';
import type { ChipActions } from './format';
import type { Speech } from '../features/voice/speech';
import { useVoice } from '../features/voice/useVoice';
import { VoiceStatus, VoiceToggle } from '../features/voice/VoiceBar';
import { fill as fillText, roomName, t } from '../i18n/strings';
import { EmptyView } from '../ui/EmptyView';
import { useFileRecords } from '../features/attach/Attachments';
import { Composer } from './Composer';
import { Messages } from './Messages';
import { Question } from './Question';
import { RunSummaryDetails } from './Report';
import { NewestIcon } from './icons';
import { StatusDock } from './StatusDock';
import { Toast, ToastPlace } from './Toast';
import { RunBand } from './RunBand';
import { emptyConversation, type Message } from './reduce';

/** How close to the top of the list the page before it is asked for. */
const NEAR_TOP = 80;
/** A connection that comes back sooner than this is not worth a warning. */
const LINK_MS = 1000;
/** Of two scroll places in CSS px: nearer than this they are the same. */
const SAME = 2;
/** How near the end counts as the end. */
const AT_END = 48;
/** How much text below the screen is worth a button to it. */
const BELOW = 120;

/**
 * Where the list stands to show what is newest: at its end, or at the first line of a last answer that is longer than the screen, so that it
 * is read from its beginning.
 */
function newestPlace(list: HTMLElement, toEnd: boolean, presenting: boolean) {
  // Read a long handover from its heading, keeping the card directly below it.
  const handover = presenting ? list.querySelector<HTMLElement>(':scope > .handover') : null;
  const answer = toEnd ? null : handover ?? list.querySelector<HTMLElement>('.message-list:last-child > .message:not(.owner-message):last-child');
  if (!answer) return list.scrollHeight;
  const covered = getComputedStyle(list);
  const [above, below] = [covered.scrollPaddingTop, covered.scrollPaddingBottom].map((value) => parseFloat(value) || 0);
  const height = answer.offsetHeight + (handover?.nextElementSibling?.getBoundingClientRect().height ?? 0);
  if (height <= list.clientHeight - above - below) return list.scrollHeight;
  return answer.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - above;
}

export function Chat({ store, state, view, room, speech, secure, reduceMotion, children, yammy, yammyBand, otherWork, model, link, parts }: {
  store: ReturnType<typeof createStore>; state: State;
  view: View; room?: Room; speech?: Speech; secure: boolean; reduceMotion: boolean; children?: ReactNode; yammy?: ReactNode;
  /** Actions of the Yammy band in the working proposal's conversation (WEB-28). */
  yammyBand?: { open: () => void; stoppingAll: boolean; stopAllError?: string; stopAll: () => void };
  /** The line above the Yammy line while other conversations have work (WEB-71). */
  otherWork?: ReactNode;
  /** The input box's control of the conversation's tool and model. */
  model?: ReactNode;
  /** What pressing a link in a message does (WEB-64). */
  link?: ChipActions['link'];
  /** What a room shows of its omakase project: the record of its stage and the request to the owner (WEB-69, WEB-70). */
  parts?: OmakaseParts;
}) {
  const { lang } = state;
  // An external session changes no setting and answers no rights request (WEB-32).
  const external = Boolean(state.external);
  const conversation = shownConversation(state, view.stream) ?? emptyConversation;
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLDivElement>(null);
  const [toastTop, setToastTop] = useState<HTMLElement | null>(null);
  const [toastAgain, setToastAgain] = useState<HTMLElement | null>(null);
  const [toastCoins, setToastCoins] = useState<HTMLElement | null>(null);
  const toastPlaces = useMemo(() => ({ top: toastTop, again: toastAgain, coins: toastCoins }), [toastTop, toastAgain, toastCoins]);
  const follow = useRef(true);
  // The place that was scrolled to by itself last, and whether the owner stays at the end of this turn's answer: they went there, or saw it
  // written there.
  const placed = useRef(0);
  const wantsEnd = useRef(false);
  // What the place was chosen for, and whether that is the end. Only new words choose it again: neither the keyboard nor typing does.
  const shownFor = useRef<(string | undefined)[]>([]);
  const showsEnd = useRef(true);
  const [away, setAway] = useState(false);
  // The view's stream is the key of the shown conversation.
  const history = state.histories[view.stream];
  const earlier = history?.earlier;
  // A conversation with a title has messages: until they are here the list says why it is empty.
  const unread = history && history.page !== 'ready' && !conversation.messages.length
    && recordOf(state, view.stream)?.title ? history.page : undefined;
  // The line above the messages about the earlier ones.
  const above = earlier === 'loading' || earlier === 'failed' ? earlier : undefined;
  // The conversation where the agents of an omakase project discussed has their stage (WEB-69): in place of its messages until the plan of the
  // first cycle is settled, and above them afterwards. After a take-over the room says nothing of it, and the record names the conversation.
  const omakase = readOmakaseRoom(room?.omakase);
  const discussedIn = omakase ? omakase.conversation : parts?.held.record?.conversation;
  const discussed = Boolean(room && view.id && discussedIn && discussedIn === splitKey(view.stream).id);
  const discussion = discussed ? parts?.held : undefined;
  const staged = Boolean(!parts?.request?.waits && discussion && omakase && discussion.state !== 'none' && (discussion.record?.cycle ?? 1) === 1
    && (['discussing', 'planning'].includes(omakase.step) || (['resting', 'waiting'].includes(omakase.step) && !omakase.named)));
  // The stage is read from its top, so nothing goes to the end by itself while it stands.
  const onStage = useRef(staged);
  onStage.current = staged;
  const page = parts?.request?.page;
  const proposal = parts?.request?.proposal;
  const shownProposal = useRef<number>(undefined);
  const drawn = useRef<{ page?: number; first?: Message; height: number; above?: string }>(undefined);
  // The conversation goes on behind the glass of the input box, so the list ends with as much room as that is high.
  function measureInput() {
    const box = input.current;
    box?.parentElement?.style.setProperty('--console-height', `${box.offsetHeight}px`);
  }
  function showNewest(list: HTMLElement, news = false) {
    if (onStage.current) return;
    const place = newestPlace(list, wantsEnd.current || (showsEnd.current && !news), page !== undefined);
    showsEnd.current = place === list.scrollHeight;
    list.scrollTop = place;
    placed.current = list.scrollTop;
  }
  const measureAway = (list: HTMLElement) => setAway(!onStage.current && list.scrollHeight - list.clientHeight - list.scrollTop > BELOW);
  function goToEnd() {
    const list = transcript.current;
    if (!list) return;
    follow.current = wantsEnd.current = true;
    showNewest(list);
    measureAway(list);
  }
  // Before the effect below, which goes to the newest message.
  useLayoutEffect(measureInput, []);
  const started = conversation.turn?.started;
  useLayoutEffect(() => { if (started) wantsEnd.current = false; }, [started]);
  useLayoutEffect(() => {
    const list = transcript.current;
    if (!list) return;
    const before = drawn.current;
    const [first] = conversation.messages;
    const words = [conversation.messages.at(-1)?.text, conversation.partial];
    const news = words.some((text, at) => text !== shownFor.current[at]);
    shownFor.current = words;
    const turned = page !== undefined && page !== before?.page;
    if (turned && before?.page !== undefined) follow.current = true;
    // A new version is read from its heading. Expanding its unchanged text keeps the reading place.
    const updated = proposal && shownProposal.current !== proposal.version;
    shownProposal.current = proposal?.version;
    const sheet = updated && list.querySelector<HTMLElement>(':scope > .proposal');
    if (sheet) {
      follow.current = wantsEnd.current = false;
      list.scrollTop += sheet.getBoundingClientRect().top - list.getBoundingClientRect().top - (parseFloat(getComputedStyle(list).scrollPaddingTop) || 0);
      placed.current = list.scrollTop;
    } else if (follow.current) {
      if (turned) wantsEnd.current = false;
      showNewest(list, news || turned);
      // An answer read at its end while it is written is followed there, also once it is longer than the screen and when it is finished.
      if (conversation.partial && showsEnd.current) wantsEnd.current = true;
    }
    // What came or went above the reading place moves it by that height.
    else if (before && (before.above !== above
      || (before.first !== first && before.first && conversation.messages.includes(before.first)))) {
      list.scrollTop += list.scrollHeight - before.height;
    }
    drawn.current = { page, first, height: list.scrollHeight, above };
    measureAway(list);
  });
  function onScroll(list: HTMLElement) {
    const end = list.scrollHeight - list.clientHeight;
    const byItself = Math.abs(list.scrollTop - placed.current) < SAME;
    const atEnd = end - list.scrollTop <= AT_END;
    follow.current = atEnd || (follow.current && byItself);
    if (!byItself) wantsEnd.current = atEnd;
    if (drawn.current) drawn.current.height = list.scrollHeight;
    measureAway(list);
  }
  function loadNearTop() {
    const list = transcript.current;
    if (list && earlier === 'more' && state.connection === 'online' && list.scrollTop <= NEAR_TOP) {
      void store.loadEarlier(view.stream);
    }
  }
  // A message of the owner stands below the stage while it is on its way.
  const leaving = staged ? state.outbox[view.stream]?.length ?? 0 : 0;
  useEffect(() => {
    if (leaving && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [leaving]);
  // A list that is not filled brings no scroll event.
  useEffect(loadNearTop, [earlier, state.connection]);
  // The keyboard opening or the input box growing changes the height of the list, or of its end, without a new message.
  useEffect(() => {
    const list = transcript.current;
    if (!list || !('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(() => {
      measureInput();
      if (follow.current) showNewest(list);
      if (drawn.current) drawn.current.height = list.scrollHeight;
    });
    observer.observe(list);
    if (input.current) observer.observe(input.current);
    return () => observer.disconnect();
  }, []);
  const offline = state.connection !== 'online';
  const blocked = offline || state.sending;
  const pressed = state.pressed[view.stream] ?? [];
  const pressErrors = state.pressErrors[view.stream] ?? {};
  const pressError = (key: string, fallback: 'stopError' | 'withdrawError' | 'closeError') => {
    const reason = pressErrors[key];
    return reason === true ? t(lang, fallback) : reason;
  };
  const run = conversation.run;
  const stopError = !run?.stopFailed || pressed.includes('stopRun') ? undefined
    : run.stopReason ? fillText(t(lang, 'stopErrorReason'), { reason: run.stopReason }) : t(lang, 'stopError');
  // A message taken back is gone at once. The server's list stays as it is until its frame.
  const waiting = conversation.waiting?.filter(({ id }) => !pressed.includes(`withdraw:${id}`));
  const stopping = pressed.includes('interrupt');
  const outbox = state.outbox[view.stream];
  const fileRecords = useFileRecords(view.stream, external, [
    ...conversation.messages.filter(({ who, server }) => who === 'user' && !server),
    ...conversation.waiting ?? [],
    ...outbox?.filter(({ state }) => state === 'taken') ?? [],
  ].map(({ text }) => text), state.sentMessages[view.stream] ?? 0, store.listAttachedFiles);
  const sendError = state.messageErrors[view.stream] || state.sendError;
  const locked = room?.state === 'locked' || Boolean(run);
  // The Yammy run of this conversation, until it ends or the owner writes here (WEB-28).
  const conversationId = splitKey(view.stream).id;
  const yammyRun = runIn(room, conversationId);
  const yammyProposal = yammyRun?.proposals.find((one) => one.state === 'working' && one.conversation === conversationId);
  const yammyNow = useMinute(Boolean(yammyRun));
  // In an omakase room the line of the whole work stands there instead, with the one Stop (WEB-28).
  const banded = !omakase && (locked || Boolean(yammyRun));
  // A held room starts nothing new (WEB-46): the card takes the input box's place.
  const project = view.id;
  const kit = kitOf(room);
  const kitHeld = Boolean(heldKit(room));
  // The project has no GUSTA for the tool of this conversation: its card stands above the input box.
  const lacks = project && !kitHeld && !external ? state.kitTools[view.stream] : undefined;
  // The room's own state is the most urgent one, so a working conversation can stand behind a question.
  const roomWorks = (kitHeld || Boolean(lacks)) && (isWorking(conversation, state.rooms.find(({ id }) => id === project))
    || Object.values(state.places[roomStream(project!)]?.records ?? {}).some(({ state }) => state === 'working' || state === 'locked'));
  // An option answers only a free conversation: no turn works and no message waits to be delivered.
  const held = kitHeld || blocked || Boolean(view.id && !room) || conversation.active || room?.state === 'working'
    || Boolean(conversation.waiting?.length) || isSendBlocked(conversation, room);
  // An older server refuses a message during a run, so there the run band takes the input box's place.
  const boxTaken = locked && !conversation.canWait;
  const draft = state.drafts[view.stream] ?? '';
  const draftCommand = (command: string) => {
    const current = store.getState().drafts[view.stream] ?? '';
    store.editDraft(view.stream, current.trim() ? current.replace(/\n$/, '') + '\n' + command : command);
  };
  const fill = (text: string) => store.editDraft(view.stream, text);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Refused, or a page without a clipboard.
      return false;
    }
  };
  const suggestion = !external && !kitHeld && !locked && !conversation.active && !conversation.approval && state.connection === 'online'
    ? conversation.suggestion : undefined;
  const sheet = state.sheet?.stream === view.stream ? state.sheet : undefined;
  const rights = view.id ? state.rights[view.id] : undefined;
  // What is always allowed is the room's. A card is of its conversation only.
  const requests = requestsOf(rights?.requests ?? [], splitKey(view.stream).id);
  const publishes = view.id ? state.publishes[view.id] : undefined;
  const publishRequests = requestsOf(publishes?.requests ?? [], splitKey(view.stream).id);
  const publishCard = { lang, external, online: !offline, live: view.id ? state.live[view.id]?.shown : undefined };
  // An external session reads no letter (WEB-75).
  const roomLetters = view.id && !external ? state.letters[view.id] : undefined;
  const isSent = (letter: Letter) => letter.from.project === view.id;
  const letters = (roomLetters?.letters ?? []).filter((letter) =>
    requestsOf([isSent(letter) ? letter.from : letter.to], splitKey(view.stream).id).length);
  const letterCard = (letter: Letter, className?: string) => {
    const { project: target, work } = letter.to;
    const other = state.rooms.find(({ id }) => id === target);
    return <LetterCard key={letter.id} lang={lang} letter={letter} sent={isSent(letter)} press={roomLetters?.presses[letter.id]}
      online={!offline} className={className} answer={(answer, words, stop) => store.answerLetter(view.id!, letter.id, answer, words, stop)}
      open={other && work ? () => openWork(other, work) : undefined} />;
  };
  /** Shows the conversation that works on a letter, here or in the other room. Resolves to the reason when it cannot. */
  function openWork(other: Room, work: string) {
    const stream = roomStream(other.id);
    if (other.id !== view.id) {
      const next: View = { stream, id: other.id, title: roomName(lang, other) };
      // In place of this room, so that one step back still reaches home (WEB-66).
      window.history.replaceState({ hyperView: next }, '');
      store.navigate(next);
    }
    return store.openLinked(stream, work);
  }
  const voice = useVoice(secure ? speech : undefined, {
    lang,
    // Keep dictation separate from a message that is still being posted in this conversation.
    open: !outbox?.some(({ state }) => state !== 'taken') && !boxTaken && !kitHeld,
    // The settings sheet lies over the whole conversation, and a taken input box takes the indicator away.
    covered: Boolean(sheet) || boxTaken || kitHeld,
    draft: () => store.getState().drafts[view.stream] ?? '',
    edit: fill,
    send: () => store.send(view),
  }, conversation);
  const voiceStatusId = useId();
  // Why voice mode is not available is said on a press.
  const [voiceAsked, askVoice] = useState(false);
  const voiceUnavailable = !secure ? 'voiceNeedsHttps' : speech ? undefined : 'voiceUnsupported';
  const viewOnly = (content: ReactNode) => state.dev && view.id ? <fieldset disabled className="contents">{content}</fieldset> : content;
  const plan = conversation.active ? conversation.plan : undefined;
  // What is sent or chosen is seen, also from further up.
  const andShow = (act: () => void) => {
    follow.current = true;
    act();
  };
  // A room has one line above its input box: the Yammy button or the run that works, the resting warnings and the status. The lobby has no
  // such line, so there the last two float over the end of the conversation.
  const yammyDetail = yammyRun && [
    t(lang, stepText(yammyRun.step) ?? 'working'),
    timeLeft(lang, yammyRun.deadline, yammyNow),
  ].filter(Boolean).join(' · ');
  const band = yammyRun && yammyProposal ? <RunBand lang={lang}
    title={fillText(t(lang, 'yammyProposal'), { n: yammyProposal.number })}
    detail={yammyDetail}
    disabled={blocked || (state.dev && Boolean(view.id))}
    stopping={pressed.includes('stopRun')}
    stopLabel={t(lang, 'yammyStopProposal')}
    stopAll={yammyBand?.stopAll}
    stopAllLabel={t(lang, 'yammyStopAll')}
    stoppingAll={yammyBand?.stoppingAll}
    open={yammyBand?.open}
    error={pressError('stopRun', 'stopError') ?? yammyBand?.stopAllError}
    stop={() => void store.postFrame(view, { type: 'stopRun' })} dismiss={() => {}} />
    : locked && !pressed.includes('dismissRun') && viewOnly(<RunBand lang={lang} run={run} disabled={blocked}
    stopping={pressed.includes('stopRun')}
    error={pressError('stopRun', 'stopError') ?? pressError('dismissRun', 'closeError') ?? stopError}
    stop={() => void store.postFrame(view, { type: 'stopRun' })}
    dismiss={() => void store.postFrame(view, { type: 'dismissRun' })} />);
  // Something at the end of the conversation waits for the owner: the way there says so while that is below the screen.
  const last = conversation.messages.at(-1);
  const asks = Boolean((!held && last?.choices?.length && !conversation.partial && !outbox?.length) || conversation.approval
    || (Array.isArray(conversation.questions) && conversation.questions.length)
    || parts?.request?.waits || (!external && [...requests, ...publishRequests, ...letters.filter((letter) => !isSent(letter))].some(({ state }) => state === 'waiting')));
  const boxError = pressError('interrupt', 'stopError') ?? sendError;
  const status = (
    <>
      <div className="toast-coins" ref={setToastCoins} />
      {away && (
        <button type="button" className="newest-button" data-asks={asks || undefined} aria-label={t(lang, asks ? 'toAnswer' : 'toNewest')} onClick={goToEnd}>
          <span aria-hidden="true"><NewestIcon /></span>
        </button>
      )}
      <AnimatePresence>
        {(conversation.active || conversation.turn) && (
          <StatusDock key="status" lang={lang} turn={conversation.turn} plan={plan} stopping={stopping}
            // With the input box taken the run's own Stop is the one there is.
            stop={conversation.active && !boxTaken ? () => void store.postFrame(view, { type: 'interrupt' }) : undefined}
            stopDisabled={blocked || stopping || (state.dev && Boolean(view.id))} />
        )}
      </AnimatePresence>
    </>
  );
  const nothingYet = (!history || history.page === 'ready') && !conversation.messages.length && !conversation.partial && !conversation.active
    && !conversation.waiting?.length && !outbox?.length && !conversation.approval && !conversation.questions && !conversation.error
    && !locked && !staged && !kitHeld && !requests.length && !publishRequests.length && !letters.length && !parts?.request;
  return (
    <ToastPlace.Provider value={toastPlaces}>
      {viewOnly(<>
      {children}
      </>)}
      {/* The conversation, with what floats over it: toasts at its top, and at its end a warning that is told again. */}
      <div className="chat-stage" data-docked={!yammy || !!proposal || undefined}>
      {viewOnly(<>
      {/* The reading place is kept here, so the browser's own anchoring would move it twice. */}
      <div ref={transcript} className={staged ? 'chat-scroll staged [overflow-anchor:none]' : 'chat-scroll [overflow-anchor:none]'} onScroll={({ currentTarget }) => {
        onScroll(currentTarget);
        loadNearTop();
      }}>
        {/* What is always allowed is looked up at the top of the list and passes with it. Its warning rests beside the status. */}
        {view.id && rights && <AlwaysAllowed lang={lang} project={view.id} kinds={rights.always}
          marked={!external && marksRoom(rights)} holding={external ? undefined : rights.holding}
          order={openTabs(state, view.stream).map(({ id }) => id)}
          online={state.connection === 'online'} withdraw={store.withdrawRights} endMark={() => store.endMark(view.id!)} />}
        {roomLetters && <StoppedSenders lang={lang} senders={roomLetters.stopped} presses={roomLetters.takeBacks} online={!offline}
          takeBack={(sender) => store.takeLetters(view.id!, sender)} />}
        {discussion && <Stage key={project} lang={lang} held={discussion} whole={staged} opened={() => { follow.current = false; }} />}
        {!staged && unread === 'loading' && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
        {!staged && unread === 'failed' && <p className="chat-card error" role="alert">{t(lang, 'conversationUnread')}</p>}
        {!staged && above === 'failed' && (
          <section className="chat-card animate-[notice-in_0.15s_ease-out]">
            <p className="error" role="alert">{t(lang, 'earlierError')}</p>
            <div className="chat-actions">
              <button type="button" disabled={offline} onClick={() => void store.loadEarlier(view.stream)}>{t(lang, 'retry')}</button>
            </div>
          </section>
        )}
        {nothingYet && <EmptyView line={t(lang, 'emptyTalk')} hint={view.id && t(lang, 'emptyTalkRoom')} />}
        <Messages lang={lang} conversation={staged ? { ...conversation, waiting, messages: [], partial: '' } : { ...conversation, waiting }} actions={{ copy, lang, fill: draftCommand, link }}
          online={state.connection === 'online'} withdraw={(id) => void store.postFrame(view, { type: 'withdraw', id })}
          withdrawError={(id) => pressError(`withdraw:${id}`, 'withdrawError')}
          held={held} outgoing={outbox} fileRecords={fileRecords} choose={(text) => andShow(() => void store.choose(view, text))}
          rights={rights && { finished: finishedRequests(requests), card: (request) =>
            <RightsCard lang={lang} request={request} online={state.connection === 'online'} className="mx-0 mt-0" /> }}
          publishes={publishes && { finished: finishedPublishes(publishRequests), card: (request) =>
            <PublishCard {...publishCard} request={request} className="mx-0 mt-0" /> }}
          letters={staged || (history && history.page !== 'ready') ? undefined : { finished: letters.filter(isFinished), sent: isSent, partly: earlier !== undefined && earlier !== 'none',
            card: (letter) => letterCard(letter, 'mx-0 mt-0') }} />
        {suggestion && <SettingCard lang={lang} suggestion={suggestion}
          keep={() => store.dismissSuggestion(view.stream)} open={() => void store.openSetup(view, suggestion)} />}
        {/* It waits whatever the conversation does: a working turn or a sent message leaves it pressable (WEB-56). */}
        {project && !external && <ConversationDefault key={view.stream} lang={lang} project={project} conversation={splitKey(view.stream).id}
          asked={conversation.learned} messages={conversation.messages} online={!offline} actions={store.defaultActions}
          known={state.learned[project]} />}
        {!locked && !conversation.active && conversation.showRunSummary && conversation.report && (
          <section className="chat-card run-summary" aria-label={t(lang, 'runEnded')}>
            <strong>{t(lang, 'runEnded')}</strong>
            <RunSummaryDetails summary={conversation.report} lang={lang} />
          </section>
        )}
        <Question lang={lang} approval={conversation.approval} questions={conversation.questions}
          disabled={blocked || boxTaken || conversation.active} fill={fill}
          decide={(id, approve) => store.postFrame(view, { type: 'decision', id, approve })} />
        {view.id && state.rightsErrors[view.id] && (
          <section className="chat-card">
            <p className="error" aria-live="polite">{t(lang, 'rightsError')}</p>
            <div className="chat-actions">
              <button type="button" onClick={() => void store.loadRights(view.id!)}>{t(lang, 'retry')}</button>
            </div>
          </section>
        )}
        {rights && <RightsCards lang={lang} requests={requests} online={state.connection === 'online'}
          answer={external ? undefined : store.answerRights} />}
        {roomLetters?.failed && (
          <section className="chat-card">
            <p className="error" aria-live="polite">{t(lang, 'lettersError')}</p>
            <div className="chat-actions">
              <button type="button" onClick={() => void store.loadLetters(view.id!)}>{t(lang, 'retry')}</button>
            </div>
          </section>
        )}
        {letters.filter((letter) => !isFinished(letter)).map((letter) => letterCard(letter))}
        {publishes?.failed && (
          <section className="chat-card">
            <p className="error" aria-live="polite">{t(lang, 'publishError')}</p>
            <div className="chat-actions">
              <button type="button" onClick={() => void store.loadPublishes(view.id!)}>{t(lang, 'retry')}</button>
            </div>
          </section>
        )}
        <PublishCards {...publishCard} requests={publishRequests} presses={publishes?.presses ?? {}}
          answer={external ? undefined : (request, answer) => store.answerPublish(view.id!, request, answer)} />
        {parts?.request?.card}
      </div>
      </>)}
      <div className="toasts" ref={setToastTop} />
      <div className="status-dock">
        <div className="toasts-again" ref={setToastAgain} />
        {(!yammy || proposal) && <div className="status-row">{status}</div>}
      </div>
      {/* The shell's banner says it to a screen reader, in every view. */}
      {state.connection !== 'online' && <Toast key={state.connection} lang={lang} tone="caution" told after={LINK_MS}>{t(lang, state.connection)}</Toast>}
      {history?.behind && <Toast lang={lang} tone="caution">{t(lang, 'conversationBehind')}</Toast>}
      {!staged && above === 'loading' && <Toast lang={lang}>{t(lang, 'earlierLoading')}</Toast>}
      </div>
      {/* Only the change around the run band moves: a box that grows while typing must not stretch. */}
      <motion.div ref={input} layout={!reduceMotion} layoutDependency={banded} className="chat-input" transition={{ duration: reduceMotion ? 0 : 0.18 }}>
        {state.draftStorageError && <p className="error" role="alert">{t(lang, 'draftStorageError')}</p>}
        {(boxTaken || kitHeld) && boxError && <p className="error" role="alert">
          {typeof boxError === 'string' ? boxError : t(lang, 'sendError')}
        </p>}
        {otherWork}
        {proposal ? proposal.actions : yammy ? <div className="foot-line" data-run={banded || undefined}>{banded ? band : yammy}{status}</div> : band}
        {project && viewOnly(<KitCard lang={lang} kit={kit} change={state.kits[project]} result={state.kitResults[project]}
          lacks={lacks?.tool} starting={Boolean(lacks ? lacks.starting : state.kitStarting[project])}
          refusal={lacks ? lacks.refusal : state.kitRefusals[project]} working={roomWorks}
          online={!offline} external={external} press={() => void (lacks ? store.installToolKit(view) : store.changeKit(project))}
          dismiss={() => store.dismissKitResult(project)} />)}
        {viewOnly(!boxTaken && !kitHeld && state.heldDrafts[view.stream] && <p className="type-secondary text-muted" role="status">{t(lang, 'draftHeld')}</p>)}
        {viewOnly(!boxTaken && !kitHeld && <Composer lang={lang} placeholder={proposal ? t(lang, 'proposalDraft') : undefined} draft={draft} error={boxError} edit={fill}
          disabled={offline || Boolean(view.id && !room) || isSendBlocked(conversation, room)}
          send={() => andShow(() => void store.send(view))}
          attachments={state.draftAttachments[view.stream] ?? []} external={external} preparing={Boolean(state.preparing[view.stream])}
          issue={state.imageIssues[view.stream]}
          addImages={(files, imagesOnly) => void store.addImages(view.stream, files, imagesOnly)}
          removeAttachment={(index) => store.removeAttachment(view.stream, index)}
          model={model}
          tools={<VoiceToggle lang={lang} {...voice} unavailable={voiceUnavailable} statusId={voiceStatusId} tell={() => askVoice(true)} />}
          status={<VoiceStatus lang={lang} {...voice} unavailable={voiceUnavailable} id={voiceStatusId} />}
          statusShown={(voiceAsked && Boolean(voiceUnavailable)) || voice.failed || voice.phase !== 'off'} />)}
      </motion.div>
      {viewOnly(sheet && <SettingSheet lang={lang} sheet={sheet} edit={store.editSheet}
        save={() => void store.saveSheet()} close={store.closeSheet} />)}
    </ToastPlace.Provider>
  );
}
