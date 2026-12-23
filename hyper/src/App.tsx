import { useEffect, useRef, useSyncExternalStore } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { reportName } from './api/reports';
import type { createStore, View } from './app/store';
import { roomStatusLabel, t } from './i18n/strings';
import { Accounts } from './screens/Accounts';
import { Home } from './screens/Home';
import { Pair } from './screens/Pair';
import { Lobby } from './screens/Lobby';
import { Room } from './screens/Room';
import { Settings } from './screens/Settings';
import { Chat } from './chat/Chat';
import type { Speech } from './features/voice/speech';

const EDGE_WIDTH = 24;
const BACK_DISTANCE = 72;
const SLIDE = { type: 'spring', visualDuration: 0.22, bounce: 0 } as const;

export function App({ store, speech }: { store: ReturnType<typeof createStore>; speech?: Speech }) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { lang, view } = state;
  const conversation = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  // Installing and voice mode need HTTPS.
  const secure = window.isSecureContext !== false;
  const room = view?.id ? state.rooms.find(({ id }) => id === view.id) : undefined;

  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);

  useEffect(() => {
    const onPop = () => {
      if (store.getState().phase === 'home') store.navigate(window.history.state?.hyperView ?? null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [store]);

  function openView(next: View) {
    if (view?.stream === next.stream) return;
    window.history.pushState({ hyperView: next }, '');
    store.navigate(next);
  }

  function back() {
    if (window.history.state?.hyperView?.stream === view?.stream) window.history.back();
    else store.navigate(null);
  }


  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  return (
    <main className="shell">
      {state.phase === 'loading' && <p className="banner" role="status">{t(lang, 'connecting')}</p>}
      {state.phase === 'unavailable' && (
        <section className="pair-panel">
          <p role="alert">{t(lang, 'unavailable')}</p>
          <button className="primary" onClick={() => void store.start()}>{t(lang, 'retry')}</button>
        </section>
      )}
      {state.phase === 'pair' && <Pair lang={lang} error={state.pairError} busy={state.pairing} onPair={store.pair} />}
      {state.phase === 'home' && (
        <>
          {state.connection !== 'online' && <p className="banner" role="status">{t(lang, state.connection)}</p>}
          <div className="navigation">
            <AnimatePresence initial={false} mode="popLayout">
              {view ? (
                <motion.section ref={conversation} key={view.stream} className="conversation"
                  initial={reduceMotion ? false : { x: '100%' }}
                  animate={{ x: 0 }}
                  exit={reduceMotion ? undefined : { x: '100%' }}
                  transition={reduceMotion ? { duration: 0 } : SLIDE}
                  onPanEnd={(event, { offset }) => {
                    const left = conversation.current?.getBoundingClientRect().left;
                    if (left === undefined) return;
                    const start = event.clientX - offset.x - left;
                    if (start <= EDGE_WIDTH && offset.x >= BACK_DISTANCE && Math.abs(offset.y) < offset.x) {
                      back();
                    }
                  }}
                >
                  <header className="conversation-heading">
                    <button aria-label={t(lang, 'back')} onClick={back}>‹</button>
                    <div>
                      <h1>{view.screen ? t(lang, view.screen) : room?.name ?? view.title ?? t(lang, 'lobby')}</h1>
                      {room && <p>{roomStatusLabel(lang, room)}</p>}
                    </div>
                  </header>
                  {view.screen === 'settings' ? (
                    <Settings lang={lang} secure={secure} setLanguage={store.setLanguage}
                      online={state.connection === 'online'} pairCode={store.pairCode}
                      domain={{ domain: state.domain, progress: state.domainProgress, failed: state.domainError,
                        actions: store.domainActions }} />
                  ) : view.screen === 'accounts' ? (
                    <Accounts lang={lang} accounts={state.accounts} failed={state.accountsError}
                      online={state.connection === 'online'} load={store.loadAccounts} actions={store.accountActions} />
                  ) : view.id ? (
                    <Room key={view.stream} lang={lang} roomId={view.id} requestedReport={view.report} loadReport={store.loadReport}
                      previews={state.previews[view.id]} previewsFailed={Boolean(state.previewErrors[view.id])}
                      online={state.connection === 'online'} loadPreviews={store.loadPreviews}
                      chat={<Chat store={store} state={state} view={view} room={room} speech={speech} secure={secure}
                        reduceMotion={Boolean(reduceMotion)} />}
                      summary={state.conversations[view.stream]?.report}
                      latestReport={state.notices.map((notice) => notice.project?.id === view.id ? reportName(notice.links?.report) : undefined).find(Boolean)} />
                  ) : (
                    <Chat store={store} state={state} view={view} speech={speech} secure={secure}
                      reduceMotion={Boolean(reduceMotion)}>
                      <Lobby lang={lang} notices={state.notices} open={openView} />
                    </Chat>
                  )}
                </motion.section>
              ) : (
                <motion.div key="home" className="room-index">
                  <Home lang={lang} rooms={state.rooms} latestNotice={state.latestNotice}
                    unread={state.unread} navigate={openView} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </>
      )}
    </main>
  );
}
