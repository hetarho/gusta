import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { isSendBlocked, type createStore, type State, type View } from '../app/store';
import type { Room } from '../api/transport';
import { t } from '../i18n/strings';
import { Composer } from './Composer';
import { Messages } from './Messages';
import { Plan } from './Plan';
import { Question } from './Question';
import { RunSummaryDetails } from './Report';
import { TurnActivity } from './TurnActivity';
import { RunBand } from './RunBand';
import { emptyConversation } from './reduce';

export function Chat({ store, state, view, room, reduceMotion, children }: {
  store: ReturnType<typeof createStore>; state: State;
  view: View; room?: Room; reduceMotion: boolean; children?: ReactNode;
}) {
  const { lang } = state;
  const conversation = state.conversations[view.stream] ?? emptyConversation;
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const list = transcript.current;
    if (list && follow.current) list.scrollTop = list.scrollHeight;
  });
  const blocked = state.connection !== 'online' || state.sending;
  const locked = room?.state === 'locked' || Boolean(conversation.run);
  const draft = state.drafts[view.stream] ?? '';
  const draftCommand = (command: string) => {
    const current = store.getState().drafts[view.stream] ?? '';
    store.editDraft(view.stream, current.trim() ? current.replace(/\n$/, '') + '\n' + command : command);
  };
  const fill = (text: string) => store.editDraft(view.stream, text);
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => {}); };
  return (
    <>
      {children}
      <div ref={transcript} className="chat-scroll" onScroll={({ currentTarget }) => {
        follow.current = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 48;
      }}>
        <Messages lang={lang} conversation={conversation} actions={{ copy, fill: draftCommand }} />
        {conversation.turn && <TurnActivity lang={lang} turn={conversation.turn} />}
        {!locked && !conversation.active && conversation.showRunSummary && conversation.report && (
          <section className="chat-card run-summary" aria-label={t(lang, 'runEnded')}>
            <strong>{t(lang, 'runEnded')}</strong>
            <RunSummaryDetails summary={conversation.report} lang={lang} />
          </section>
        )}
        {conversation.active && conversation.plan && <Plan lang={lang} snapshot={conversation.plan} />}
        <Question lang={lang} approval={conversation.approval} questions={conversation.questions}
          disabled={blocked || locked || conversation.active} fill={fill}
          decide={(id, approve) => void store.postFrame(view, { type: 'decision', id, approve })} />
      </div>
      <motion.div layout={!reduceMotion} className="chat-input" transition={{ duration: reduceMotion ? 0 : 0.18 }}>
        {locked ? (
          <>
            {state.sendError && <p className="error" role="alert">
              {typeof state.sendError === 'string' ? state.sendError : t(lang, 'sendError')}
            </p>}
            <RunBand lang={lang} status={conversation.run?.status} disabled={blocked}
              stop={() => void store.postFrame(view, { type: 'stopRun' })} />
          </>
        ) : <Composer lang={lang} draft={draft} error={state.sendError} edit={fill}
          disabled={blocked || Boolean(view.id && !room) || isSendBlocked(conversation, room)}
          send={() => void store.send(view)}
          stop={conversation.active
            ? () => void store.postFrame(view, { type: 'interrupt' }) : undefined}
          stopDisabled={blocked} />}
      </motion.div>
    </>
  );
}
