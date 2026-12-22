import { useEffect, useRef, useSyncExternalStore } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { createStore } from './app/store';
import { t } from './i18n/strings';
import { Home } from './screens/Home';
import { Pair } from './screens/Pair';

const EDGE_WIDTH = 24;
const BACK_DISTANCE = 72;
const SLIDE = { type: 'spring', visualDuration: 0.22, bounce: 0 } as const;

export function App({ store }: { store: ReturnType<typeof createStore> }) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { lang, view } = state;
  const conversation = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  const draft = view ? state.drafts[view.stream] ?? '' : '';
  const room = view?.id ? state.rooms.find(({ id }) => id === view.id) : undefined;

  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);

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
                      store.navigate(null);
                    }
                  }}
                >
                  <header className="conversation-heading">
                    <button aria-label={t(lang, 'back')} onClick={() => store.navigate(null)}>‹</button>
                    <div>
                      <h1>{room?.name ?? view.title ?? t(lang, 'lobby')}</h1>
                      {room && <p>{room.status || t(lang, room.state)}</p>}
                    </div>
                  </header>
                  <form className="composer" onSubmit={(event) => { event.preventDefault(); void store.send(view); }}>
                    {state.sendError && <p className="error" role="alert">{t(lang, 'sendError')}</p>}
                    <label htmlFor="draft">{t(lang, 'draft')}</label>
                    <div>
                      <textarea id="draft" rows={2} value={draft}
                        onChange={(event) => store.editDraft(view.stream, event.target.value)} />
                      <button className="primary" disabled={!draft.trim() || state.connection !== 'online' ||
                        state.sending || Boolean(view.id && room?.state !== 'idle')}>
                        {t(lang, 'send')}
                      </button>
                    </div>
                  </form>
                </motion.section>
              ) : (
                <motion.div key="home">
                  <Home lang={lang} rooms={state.rooms} latestNotice={state.latestNotice}
                    unread={state.unread} navigate={store.navigate} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </>
      )}
    </main>
  );
}
