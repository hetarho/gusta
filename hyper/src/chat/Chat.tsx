import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { recordOf } from '../app/places';
import { isSendBlocked, isWorking, shownConversation, type createStore, type State, type View } from '../app/store';
import { roomStream, type Room } from '../api/transport';
import { heldKit, kitOf } from '../api/kit';
import { KitCard } from '../features/kit/KitCard';
import { SettingCard } from '../features/setup/SettingCard';
import { SettingSheet } from '../features/setup/SettingSheet';
import { AlwaysAllowed } from '../features/rights/AlwaysAllowed';
import { finishedRequests, requestsOf, RightsCard, RightsCards } from '../features/rights/RightsCards';
import { splitKey } from '../api/conversations';
import type { Speech } from '../features/voice/speech';
import { useVoice } from '../features/voice/useVoice';
import { VoiceStatus, VoiceToggle } from '../features/voice/VoiceBar';
import { fill as fillText, t } from '../i18n/strings';
import { EmptyView } from '../ui/EmptyView';
import { Composer } from './Composer';
import { Messages } from './Messages';
import { Question } from './Question';
import { RunSummaryDetails } from './Report';
import { StatusDock } from './StatusDock';
import { Toast, ToastPlace } from './Toast';
import { RunBand } from './RunBand';
import { emptyConversation, type Message } from './reduce';

/** How close to the top of the list the page before it is asked for. */
const NEAR_TOP = 80;
/** A connection that comes back sooner than this is not worth a warning. */
const LINK_MS = 1000;

export function Chat({ store, state, view, room, speech, secure, reduceMotion, children, yammy }: {
  store: ReturnType<typeof createStore>; state: State;
  view: View; room?: Room; speech?: Speech; secure: boolean; reduceMotion: boolean; children?: ReactNode; yammy?: ReactNode;
}) {
  const { lang } = state;
  // An external session changes no setting and answers no rights request (HYPER-32).
  const external = Boolean(state.external);
  const conversation = shownConversation(state, view.stream) ?? emptyConversation;
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLDivElement>(null);
  const [toastTop, setToastTop] = useState<HTMLElement | null>(null);
  const [toastAgain, setToastAgain] = useState<HTMLElement | null>(null);
  const [toastCoins, setToastCoins] = useState<HTMLElement | null>(null);
  const toastPlaces = useMemo(() => ({ top: toastTop, again: toastAgain, coins: toastCoins }), [toastTop, toastAgain, toastCoins]);
  const follow = useRef(true);
  // The view's stream is the key of the shown conversation.
  const history = state.histories[view.stream];
  const earlier = history?.earlier;
  // A conversation with a title has messages: until they are here the list says why it is empty.
  const unread = history && history.page !== 'ready' && !conversation.messages.length
    && recordOf(state, view.stream)?.title ? history.page : undefined;
  // The line above the messages about the earlier ones.
  const above = earlier === 'loading' || earlier === 'failed' ? earlier : undefined;
  const drawn = useRef<{ first?: Message; height: number; above?: string }>(undefined);
  // The conversation goes on behind the glass of the input box, so the list ends with as much room as that is high.
  function measureInput() {
    const box = input.current;
    box?.parentElement?.style.setProperty('--console-height', `${box.offsetHeight}px`);
  }
  // Before the effect below, which goes to the end of the list.
  useLayoutEffect(measureInput, []);
  useLayoutEffect(() => {
    const list = transcript.current;
    if (!list) return;
    const before = drawn.current;
    const [first] = conversation.messages;
    if (follow.current) list.scrollTop = list.scrollHeight;
    // What came or went above the reading place moves it by that height.
    else if (before && (before.above !== above
      || (before.first !== first && before.first && conversation.messages.includes(before.first)))) {
      list.scrollTop += list.scrollHeight - before.height;
    }
    drawn.current = { first, height: list.scrollHeight, above };
  });
  function loadNearTop() {
    const list = transcript.current;
    if (list && earlier === 'more' && state.connection === 'online' && list.scrollTop <= NEAR_TOP) {
      void store.loadEarlier(view.stream);
    }
  }
  // A list that is not filled brings no scroll event.
  useEffect(loadNearTop, [earlier, state.connection]);
  // The keyboard opening or the input box growing changes the height of the list, or of its end, without a new message.
  useEffect(() => {
    const list = transcript.current;
    if (!list || !('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(() => {
      measureInput();
      if (follow.current) list.scrollTop = list.scrollHeight;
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
  const sendError = state.messageErrors[view.stream] || state.sendError;
  const locked = room?.state === 'locked' || Boolean(run);
  // A held room starts nothing new (HYPER-46): the card takes the input box's place.
  const project = view.id;
  const kit = kitOf(room);
  const kitHeld = Boolean(heldKit(room));
  // The room's own state is the most urgent one, so a working conversation can stand behind a question.
  const roomWorks = kitHeld && (isWorking(conversation, state.rooms.find(({ id }) => id === project))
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
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => {}); };
  const suggestion = !external && !kitHeld && !locked && !conversation.active && !conversation.approval && state.connection === 'online'
    ? conversation.suggestion : undefined;
  const sheet = state.sheet?.stream === view.stream ? state.sheet : undefined;
  const rights = view.id ? state.rights[view.id] : undefined;
  // What is always allowed is the room's. A card is of its conversation only.
  const requests = requestsOf(rights?.requests ?? [], splitKey(view.stream).id);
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
  const voiceUnavailable = !secure ? 'voiceNeedsHttps' : speech ? undefined : 'voiceUnsupported';
  const viewOnly = (content: ReactNode) => state.dev && view.id ? <fieldset disabled className="contents">{content}</fieldset> : content;
  const plan = conversation.active ? conversation.plan : undefined;
  const nothingYet = (!history || history.page === 'ready') && !conversation.messages.length && !conversation.partial && !conversation.active
    && !conversation.waiting?.length && !outbox?.length && !conversation.approval && !conversation.questions && !conversation.error
    && !locked && !kitHeld && !requests.length;
  return (
    <ToastPlace.Provider value={toastPlaces}>
      {viewOnly(<>
      {children}
      {view.id && rights && <AlwaysAllowed lang={lang} project={view.id} kinds={rights.always}
        marked={!external && rights.external}
        online={state.connection === 'online'} withdraw={store.withdrawRights} />}
      </>)}
      {/* The conversation, with what floats over it: toasts at its top, and the status with the resting warnings at its end. */}
      <div className="chat-stage">
      {viewOnly(<>
      {/* The reading place is kept here, so the browser's own anchoring would move it twice. */}
      <div ref={transcript} className="chat-scroll [overflow-anchor:none]" onScroll={({ currentTarget }) => {
        follow.current = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 48;
        if (drawn.current) drawn.current.height = currentTarget.scrollHeight;
        loadNearTop();
      }}>
        {unread === 'loading' && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
        {unread === 'failed' && <p className="chat-card error" role="alert">{t(lang, 'conversationUnread')}</p>}
        {above === 'failed' && (
          <section className="chat-card animate-[notice-in_0.15s_ease-out]">
            <p className="error" role="alert">{t(lang, 'earlierError')}</p>
            <div className="chat-actions">
              <button type="button" disabled={offline} onClick={() => void store.loadEarlier(view.stream)}>{t(lang, 'retry')}</button>
            </div>
          </section>
        )}
        {nothingYet && <EmptyView line={t(lang, 'emptyTalk')} hint={view.id && t(lang, 'emptyTalkRoom')} />}
        <Messages lang={lang} conversation={{ ...conversation, waiting }} actions={{ copy, fill: draftCommand }}
          online={state.connection === 'online'} withdraw={(id) => void store.postFrame(view, { type: 'withdraw', id })}
          withdrawError={(id) => pressError(`withdraw:${id}`, 'withdrawError')}
          held={held} outgoing={outbox} choose={(text) => void store.choose(view, text)}
          rights={rights && { finished: finishedRequests(requests), card: (request) =>
            <RightsCard lang={lang} request={request} online={state.connection === 'online'} className="mx-0 mt-0" /> }} />
        {suggestion && <SettingCard lang={lang} suggestion={suggestion}
          keep={() => store.dismissSuggestion(view.stream)} open={() => void store.openSetup(view, suggestion)} />}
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
      </div>
      </>)}
      <div className="toasts" ref={setToastTop} />
      <div className="status-dock">
        <div className="toasts-again" ref={setToastAgain} />
        <div className="status-row">
          <AnimatePresence>
            {(conversation.turn || plan) && <StatusDock key="status" lang={lang} turn={conversation.turn} plan={plan} stopping={stopping} />}
          </AnimatePresence>
          <div className="toast-coins" ref={setToastCoins} />
        </div>
      </div>
      {/* The shell's banner says it to a screen reader, in every view. */}
      {state.connection !== 'online' && <Toast key={state.connection} lang={lang} tone="caution" told after={LINK_MS}>{t(lang, state.connection)}</Toast>}
      {history?.behind && <Toast lang={lang} tone="caution">{t(lang, 'conversationBehind')}</Toast>}
      {above === 'loading' && <Toast lang={lang}>{t(lang, 'earlierLoading')}</Toast>}
      </div>
      {/* Only the change around the run band moves: a box that grows while typing must not stretch. */}
      <motion.div ref={input} layout={!reduceMotion} layoutDependency={locked} className="chat-input" transition={{ duration: reduceMotion ? 0 : 0.18 }}>
        {(boxTaken || kitHeld) && sendError && <p className="error" role="alert">
          {typeof sendError === 'string' ? sendError : t(lang, 'sendError')}
        </p>}
        {viewOnly(locked && !pressed.includes('dismissRun') && <RunBand lang={lang} run={run} disabled={blocked}
          stopping={pressed.includes('stopRun')}
          error={pressError('stopRun', 'stopError') ?? pressError('dismissRun', 'closeError') ?? stopError}
          stop={() => void store.postFrame(view, { type: 'stopRun' })}
          dismiss={() => void store.postFrame(view, { type: 'dismissRun' })} />)}
        {!locked && yammy}
        {project && viewOnly(<KitCard lang={lang} kit={kit} change={state.kits[project]} result={state.kitResults[project]}
          starting={Boolean(state.kitStarting[project])} refusal={state.kitRefusals[project]} working={roomWorks}
          online={!offline} external={external} press={() => void store.changeKit(project)}
          dismiss={() => store.dismissKitResult(project)} />)}
        {/* Without the input box a turn that works can still be stopped. */}
        {kitHeld && conversation.active && viewOnly(
          <div className="chat-actions mx-3 mb-2">
            {pressError('interrupt', 'stopError') && <p className="error" role="alert">{pressError('interrupt', 'stopError')}</p>}
            <button type="button" disabled={blocked || stopping}
              onClick={() => void store.postFrame(view, { type: 'interrupt' })}>{t(lang, 'stop')}</button>
          </div>)}
        {viewOnly(!boxTaken && !kitHeld && <Composer lang={lang} draft={draft} error={pressError('interrupt', 'stopError') ?? sendError} edit={fill}
          disabled={offline || Boolean(view.id && !room) || isSendBlocked(conversation, room)}
          send={() => void store.send(view)}
          stop={() => void store.postFrame(view, { type: 'interrupt' })}
          stopDisabled={blocked || !conversation.active || stopping}
          stopReason={conversation.active ? undefined : t(lang, 'noTurnToStop')}
          images={state.attachments[view.stream] ?? []} preparing={Boolean(state.preparing[view.stream])}
          issue={state.imageIssues[view.stream]}
          addImages={(files) => void store.addImages(view.stream, files)}
          removeImage={(index) => store.removeImage(view.stream, index)}
          tools={<VoiceToggle lang={lang} {...voice} unavailable={voiceUnavailable} statusId={voiceStatusId} />}
          status={<VoiceStatus lang={lang} {...voice} unavailable={voiceUnavailable} id={voiceStatusId} />}
          statusShown={Boolean(voiceUnavailable) || voice.failed || voice.phase !== 'off'} />)}
      </motion.div>
      {viewOnly(sheet && <SettingSheet lang={lang} sheet={sheet} edit={store.editSheet}
        save={() => void store.saveSheet()} close={store.closeSheet} />)}
    </ToastPlace.Provider>
  );
}
