import { PendingButton } from './ui/PendingButton';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { heldKit } from './api/kit';
import { readOmakaseRoom } from './api/omakase';
import { createTransport, lobbyStream, roomStream } from './api/transport';
import { fitAboveKeyboard } from './app/keyboard';
import { browserWatcher, watchBack } from './app/phoneBack';
import { conversationRoom, lastConversation, openTabs, shownKey } from './app/places';
import { holdAtTop } from './app/reveal';
import { hasUnreadResult, isSendBlocked, isWorking, ownerView, shownConversation, type createStore, type View } from './app/store';
import { fill, roomName, roomStatusLabel, t } from './i18n/strings';
import { isPushPlace, type PushPlace } from './features/push/push';
import { Screen } from './owner/Screen';
import { Accounts } from './screens/Accounts';
import { Additions } from './screens/Additions';
import { ExternalEnter } from './screens/ExternalEnter';
import { Home } from './screens/Home';
import { Pair } from './screens/Pair';
import { Lobby, LobbyRecord } from './screens/Lobby';
import { Memory } from './screens/Memory';
import { Room } from './screens/Room';
import { Settings } from './screens/Settings';
import { applyTheme } from './api/theme';
import { ModelControl } from './features/model/ModelChoice';
import { PastConversations } from './features/conversations/PastSheet';
import { ConversationPanel, hasPanel, Tabs, type ReadingPlaces } from './features/conversations/Tabs';
import { NewConversation } from './features/lobby/NewConversation';
import { OmakaseLine } from './features/omakase/OmakaseLine';
import { OmakaseDialog, OmakaseStart, type OmakaseCalls } from './features/omakase/OmakaseStart';
import { newExhibitMemory, type ExhibitPicks } from './features/exhibit/Exhibit';
import { proposalRequest, type RecordPicks } from './features/live/Record';
import { kitReason } from './features/kit/KitCard';
import { OtherWork } from './features/status/OtherWork';
import { RoomMenu } from './features/menu/RoomMenu';
import { offeredVersion } from './features/upgrade/UpgradeNotice';
import { YammyDialog, YammyStart } from './features/yammy/YammyStart';
import { runOf } from './features/yammy/message';
import { Chat } from './chat/Chat';
import type { Speech } from './features/voice/speech';

const EDGE_WIDTH = 24;
const BACK_DISTANCE = 72;
const SLIDE = { type: 'spring', visualDuration: 0.22, bounce: 0 } as const;

export function App({ store, speech, calls }: {
  store: ReturnType<typeof createStore>; speech?: Speech;
  /** What the sheet of Yammy Omakase asks the server through. Without it, the browser's own. */
  calls?: OmakaseCalls;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { lang, view, external } = state;
  const conversation = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  // Installing and voice mode need HTTPS.
  const secure = window.isSecureContext !== false;
  const room = view?.id ? state.rooms.find(({ id }) => id === view.id) : undefined;
  const screen = view?.screenId ? state.ownerScreens.find(({ id }) => id === view.screenId) : undefined;
  // The chat acts on the conversation that is shown. The other views of a room are the room's.
  const chatView = view && !view.screen ? { ...view, stream: shownKey(state, view.stream) } : null;
  const chatRoom = chatView ? conversationRoom(state, room, chatView.stream) : undefined;
  const [reading] = useState<ReadingPlaces>(() => new Map());
  // What Sketch and Showcase showed last, while one room is open (WEB-53). Another view starts anew.
  const exhibitMemory = useMemo(newExhibitMemory, [view?.stream]);
  // What became of inbox answers that were refused after their sheet had closed (WEB-45).
  const [lateAnswers, tellLate] = useState<string[]>([]);
  // Where "Stop all" was pressed last, so an error stands in the sheet or in the band (WEB-28).
  const [yammyStopFrom, setYammyStopFrom] = useState<{ room: string; where: 'band' | 'sheet' } | null>(null);
  const [omakaseCalls] = useState(() => calls ?? createTransport());
  // The view the sheet of Yammy Omakase is open over, and its direction, which stays while the client is open (WEB-68).
  const [omakaseOver, openOmakase] = useState<View | null>(null);
  const [omakaseDirection, setOmakaseDirection] = useState('');
  // The header's place for the switch of a room's views. A view that slides out must not take the next one's away.
  const [switchPlace, setSwitchPlace] = useState<HTMLElement | null>(null);
  // The view of a room that a new conversation turned to the chat, and how often. A new key opens the room at its chat.
  const [turned, turn] = useState<{ view: View; times: number } | null>(null);
  const toChat = turned && turned.view === view ? turned.times : 0;
  // The room whose inbox is to open once its menu is on the screen, and the kind to open it at.
  // A button of an owner's screen waits like the lobby's own send button.
  const requestBlocked = state.dev || state.connection !== 'online' || state.sending || isSendBlocked(shownConversation(state, lobbyStream));
  // What a pressed notification asked for, until the rooms are there to open it.
  const asked = useRef<{ room: string; conversation?: string } | null>(null);
  const askedPlace = useRef<PushPlace | null>(null);
  // The view that shows the place, and how many presses asked for it: each one shows it again, also on the screen that is already open.
  const [placeAsked, askPlace] = useState<{ view: View | null; times: number } | null>(null);

  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);

  useEffect(() => fitAboveKeyboard(window), []);

  // The worker opens a new client at `?room=<id>&conversation=<id>` or `?open=<place>`: read them once and take them out
  // of the address.
  useEffect(() => {
    const url = new URL(window.location.href);
    const room = url.searchParams.get('room');
    const conversation = url.searchParams.get('conversation') ?? undefined;
    const place = url.searchParams.get('open');
    if (room === null && conversation === undefined && place === null) return;
    for (const name of ['room', 'conversation', 'open']) url.searchParams.delete(name);
    window.history.replaceState(window.history.state, '', url);
    if (room !== null) asked.current = { room, conversation };
    else if (isPushPlace(place)) askedPlace.current = place;
  }, []);

  // A room that is no longer there opens home.
  function openAsked() {
    const { phase, rooms } = store.getState();
    const wanted = asked.current;
    if (phase !== 'home' || wanted === null) return;
    asked.current = null;
    const found = rooms.find((entry) => entry.id === wanted.room);
    if (found) openView({ stream: roomStream(found.id), id: found.id, title: roomName(lang, found), conversation: wanted.conversation });
    else store.navigate(null);
  }

  // The external access section is on the Connection tab of Settings (WEB-52). An external session has no such notification.
  function openAskedPlace() {
    if (store.getState().phase !== 'home' || askedPlace.current === null) return;
    askedPlace.current = null;
    openView({ stream: 'settings', screen: 'settings', tab: 'connection' });
    const shown = store.getState().view;
    askPlace((before) => ({ view: shown, times: (before?.times ?? 0) + 1 }));
  }
  useEffect(() => {
    if (!placeAsked || view?.screen !== 'settings') return;
    const section = [...document.querySelectorAll<HTMLElement>('section[aria-label]')]
      .find((entry) => entry.getAttribute('aria-label') === t(lang, 'externalAccess'));
    const scroller = section?.closest<HTMLElement>('.chat-scroll');
    if (section && scroller) return holdAtTop(scroller, section);
  }, [placeAsked]);

  useEffect(() => { openAsked(); openAskedPlace(); }, [state.phase]);

  useEffect(() => store.push?.onOpenPlace((place) => {
    askedPlace.current = place;
    openAskedPlace();
  }), [store]);

  useEffect(() => store.push?.onOpenRoom((room, conversation) => {
    asked.current = { room, conversation };
    openAsked();
  }), [store]);

  // The model control is of the shown conversation: its choice is read when that one comes to the screen (WEB-38).
  const modelKey = chatView?.stream;
  useEffect(() => { if (modelKey) store.loadModel(modelKey); }, [modelKey]);

  useEffect(() => {
    const onPop = () => {
      if (store.getState().phase === 'home') store.navigate(window.history.state?.hyperView ?? null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [store]);

  function openView({ conversation, ...next }: View) {
    const current = store.getState().view;
    if (current?.stream !== next.stream) {
      // One entry above home for whatever view is shown: a view, and home that back() left there, give it to the next
      // one. So one step back reaches home, and visits do not pile up (WEB-66).
      if (window.history.state?.hyperView === undefined) window.history.pushState({ hyperView: next }, '');
      else window.history.replaceState({ hyperView: next }, '');
      store.navigate(next);
    } else if (conversation && !hasPanel(next.stream)) {
      // The room is in front at another of its views: the conversation is in its chat.
      turn((before) => ({ view: current, times: (before?.view === current ? before.times : 0) + 1 }));
    }
    if (conversation) void store.openLinked(next.stream, conversation);
  }

  // Always home. Not history.back(): a page inside a showcase's frame adds its own steps to the same history, and
  // those would be undone first.
  function back() {
    if (window.history.state?.hyperView) window.history.replaceState({ hyperView: null }, '');
    store.navigate(null);
  }

  const [createWatcher] = useState(browserWatcher);
  useEffect(() => {
    if (!createWatcher) return;
    const phone = watchBack(createWatcher, {
      shown: () => store.getState().phase === 'home' && store.getState().view !== null,
      leave: back,
    });
    // Every way to another screen goes through the store.
    const unsubscribe = store.subscribe(phone.sync);
    return () => {
      unsubscribe();
      phone.stop();
    };
  }, [store, createWatcher]);

  function request(text: string) {
    if (requestBlocked) return;
    openView({ stream: lobbyStream });
    void store.sendRequest(text);
  }

  // A link names a target of the catalog. A room or a screen that is not there is not opened.
  function follow(target: string) {
    const [kind, id] = target.split(':');
    if (kind === 'lobby') openView({ stream: lobbyStream });
    else if (kind === 'accounts' || kind === 'settings') openView({ stream: kind, screen: kind });
    else if (kind === 'room') {
      const found = state.rooms.find((entry) => entry.id === id);
      if (found) openView({ stream: roomStream(found.id), id: found.id, title: roomName(lang, found) });
    } else if (kind === 'screen') {
      const found = state.ownerScreens.find((entry) => entry.id === id);
      if (found) openView(ownerView(found));
    }
  }

  // An external session reads only the open tabs of the lobby (WEB-32): one that was closed gives way to another.
  const lobbyTabs = external ? openTabs(state, lobbyStream) : [];
  const lobbyClosed = lobbyTabs.length > 0 && !lobbyTabs.some(({ id }) => id === state.places[lobbyStream]?.shown);
  useEffect(() => { if (lobbyClosed) store.showConversation(lobbyStream, lobbyTabs.at(-1)!.id); }, [lobbyClosed]);

  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  // The external page asks for no install (WEB-31). Its origin never becomes a trusted device's.
  const isExternal = Boolean(external);
  useEffect(() => {
    if (isExternal) document.querySelector('link[rel="manifest"]')?.remove();
  }, [isExternal]);

  // A disabled fieldset disables every control inside it: on dev nothing there starts or continues a session.
  const viewOnly = (chat: ReactNode) => state.dev ? <fieldset disabled className="contents">{chat}</fieldset> : chat;
  const { version, upgrade } = state;
  const offered = offeredVersion(version, upgrade, state.dev);

  // The room's status or the lobby's version.
  const omakase = readOmakaseRoom(room?.omakase);
  // The browser bar continues the header, which is purple in the room of an omakase project (WEB-68).
  const purple = Boolean(omakase);
  useLayoutEffect(() => {
    applyTheme(state.theme);
    const fill = purple && getComputedStyle(document.documentElement).getPropertyValue('--tone-yammy-fill').trim();
    if (fill) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', fill);
  }, [state.theme, purple]);
  const statusLine = room ? roomStatusLabel(lang, room)
    : version ? fill(t(lang, 'versionRunning'), { version: version.running }) : '';
  // The control in the input box for the orchestrator's tool and model (WEB-38). An external session has none (WEB-32).
  function modelControl(stream: string) {
    if (external) return null;
    const key = shownKey(state, stream);
    const conversation = shownConversation(state, stream);
    // A new one for each conversation: an open sheet must not turn to another one's choice.
    return (
      <ModelControl key={key} lang={lang} status={statusLine} choice={state.modelChoices[key]} conversation={conversation}
        working={room ? isWorking(conversation, chatRoom) : Boolean(conversation?.active)}
        connection={state.connection} load={() => store.loadModel(key)}
        choose={(tool, model) => store.chooseModel(key, tool, model)}
        dismiss={() => store.dismissModelError(key)} />
    );
  }

  const reasonNotToStart = state.dev ? t(lang, 'devBanner')
    : state.connection === 'online' ? undefined : t(lang, state.connection);
  // A held room starts nothing new, and what would start says why (WEB-46).
  const kit = heldKit(room);
  const heldReason = kit && kitReason(lang, kit);
  const newReason = state.dev ? reasonNotToStart : heldReason ?? reasonNotToStart;
  // What leads into a conversation of a room turns it to its chat from its other views.
  function showChat(view: View) {
    if (!hasPanel(view.stream)) turn({ view, times: toChat + 1 });
  }
  /** Shows the conversation a link or a line names. Resolves to the reason when it cannot. */
  async function followConversation(stream: string, id: string) {
    // Without a connection a known one is read at once, and as a tab when the connection is back.
    if (state.connection !== 'online' && state.places[stream]?.records[id]) store.showConversation(stream, id);
    return store.openLinked(stream, id);
  }
  function startInRoom(view: View, id: string) {
    showChat(view);
    void store.newRoomConversation(id);
  }
  function openYammy(view: View, chat: View) {
    showChat(view);
    void store.openYammy(chat);
  }
  function stopYammy(id: string, where: 'band' | 'sheet') {
    setYammyStopFrom({ room: id, where });
    return store.stopYammyRun(id);
  }
  const yammyRun = runOf(room);
  const yammyStopping = Boolean(room && state.yammyStopping[room.id]);
  const yammyStopRaw = room ? state.yammyStopErrors[room.id] : undefined;
  const yammyStopText = yammyStopRaw === true ? t(lang, 'stopError') : yammyStopRaw;
  const yammySheetError = room && yammyStopFrom?.room === room.id && yammyStopFrom.where === 'sheet' ? yammyStopText : undefined;
  const yammyBandError = room && yammyStopFrom?.room === room.id && yammyStopFrom.where === 'sheet' ? undefined : yammyStopText;
  // The sheet of a setting lies over a conversation: the room's chat, or the lobby's from its Settings.
  function openRoomSetting(view: View, chat: View, key: string) {
    showChat(view);
    void store.openSetting(chat, key);
  }
  // What the inbox puts into the input box of the room's open conversation (WEB-45). The owner sends it.
  function quoteInRoom(view: View, chat: View, text: string, alone?: boolean) {
    showChat(view);
    store.quoteInDraft(chat.stream, text, alone);
  }
  // What the rows of the record in a room's Live lead to (WEB-54). None sends or starts anything.
  function recordPicks(view: View, id: string): RecordPicks {
    // As the new-conversation button: not in a held room and not without a connection.
    return heldReason || reasonNotToStart ? {} : {
      proposal: (row) => {
        showChat(view);
        void store.prepareRoomConversation(id, proposalRequest(lang, row));
      },
    };
  }
  function openLobbySetting(key: string) {
    openView({ stream: lobbyStream });
    void store.openSetting({ stream: lobbyStream }, key);
  }
  function pastOf(stream: string) {
    return {
      state, stream, load: (more: boolean) => void store.loadPast(stream, more),
      workspaces: store.workspaceActions,
      show: (id: string) => {
        // An external session opens no tab (WEB-32), and without a connection none can be opened: the conversation is only read.
        if (external || reasonNotToStart) store.showConversation(stream, id);
        else void store.openConversation(stream, id);
      },
    };
  }
  // What the picks of a room's Sketch and Showcase lead to (WEB-53). None sends or starts anything.
  function exhibitPicks(view: View, chat: View, id: string): ExhibitPicks {
    return {
      say: (text, conversation) => {
        if (conversation) void store.quoteInLinked(view.stream, conversation, text);
        else quoteInRoom(view, chat, text);
      },
      // As the new-conversation button: not in a held room and not without a connection.
      ...(!heldReason && !reasonNotToStart && {
        start: (text) => {
          showChat(view);
          void store.prepareRoomConversation(id, text);
        },
      }),
    };
  }
  // The plus after the tabs. Where no tabs are it stands in the header: with an older server, which has one conversation for each place.
  // A room's other views have none.
  function newConversation(view: View) {
    if (view.stream === lobbyStream) {
      return !external && <NewConversation lang={lang} reason={reasonNotToStart} start={() => void store.newLobbyConversation()} />;
    }
    // An external session starts one too: its allow-list names it for every room it sees (WEB-32).
    return room && <NewConversation lang={lang} reason={newReason} start={() => startInRoom(view, room.id)} />;
  }
  // A chat without a tab line has in its header what stands at the two ends of that line (WEB-43).
  function headerButtons(view: View) {
    // An external session only reads the lobby (WEB-32).
    if (view.stream === lobbyStream && external) return null;
    return <>{newConversation(view)}<PastConversations {...pastOf(view.stream)} /></>;
  }
  function tabLine(view: View) {
    const { stream } = view;
    // An external session closes no tab, and of the lobby it only reads the open ones (WEB-32).
    const readOnly = Boolean(external) && stream === lobbyStream;
    return (
      <Tabs state={state} stream={stream} show={(id) => store.showConversation(stream, id)} readOnly={readOnly}
        close={external ? undefined : (id) => void store.closeConversation(stream, id)}
        dismissTab={() => store.dismissTabError(stream)} dismissNew={() => store.dismissConversationError(stream)}
        add={newConversation(view)}
        end={readOnly ? undefined : <PastConversations {...pastOf(stream)} />} />
    );
  }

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
      {state.phase === 'external' && state.external && (
        <ExternalEnter lang={lang} mode={state.external} onEnter={store.enterExternal} />
      )}
      {state.phase === 'home' && (
        <>
          {state.connection !== 'online' && <p className="banner connection-banner" role="status">{t(lang, state.connection)}</p>}
          {state.dev && <p className="banner" role="status">{t(lang, 'devBanner')}</p>}
          {lateAnswers.length > 0 && (
            <div className="inbox-late">
              {lateAnswers.map((text, index) => <p key={index} className="error" role="alert">{text}</p>)}
              <div className="chat-actions"><button type="button" onClick={() => tellLate([])}>{t(lang, 'close')}</button></div>
            </div>
          )}
          <div className="navigation">
            <AnimatePresence initial={false} mode="popLayout">
              {/* A view that slides out must not take the next one's place in the ref: the edge swipe measures from it. */}
              {view ? (
                <motion.section ref={(node) => { if (node) conversation.current = node; }} key={view.stream} className="conversation" data-mark={omakase ? 'omakase' : undefined}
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
                  <header className="conversation-heading" data-mark={omakase ? 'omakase' : undefined}>
                    <button aria-label={t(lang, 'back')} onClick={back}>‹</button>
                    {/* The title takes the free width: a long name shortens down to its least width, then the switch scrolls.
                        On larger text the switch has a line of its own. */}
                    <div className={room || view.stream === lobbyStream
                      ? 'heading-name' : undefined}>
                      <h1 className={room || view.stream === lobbyStream ? 'truncate' : undefined}>{view.screen === 'owner' ? screen?.title : view.screen ? t(lang, view.screen) : (room && roomName(lang, room)) ?? view.title ?? t(lang, 'lobby')}</h1>
                      {/* The status of an external session begins with the word. */}
                      {omakase && !(external && statusLine) && <span className="tab-word">{t(lang, 'omakaseWord')}</span>}
                      {/* An external session's title has the status under it, as text. */}
                      {external && (room || view.stream === lobbyStream) && statusLine && <p>{room && omakase ? roomStatusLabel(lang, room, true) : statusLine}</p>}
                    </div>
                    {view.stream === lobbyStream && offered && (
                      // The heading's own buttons are square: this one is as wide as its words.
                      <PendingButton lang={lang} pending={state.upgradeStarting} type="button" className="heading-update w-auto px-2 type-secondary font-medium" onClick={() => void store.startUpgrade()}
                        disabled={state.upgradeStarting || state.connection !== 'online'}>
                        {fill(t(lang, 'upgradeTo'), { version: offered })}
                      </PendingButton>
                    )}
                    {view.stream === lobbyStream && !state.places[lobbyStream] && headerButtons(view)}
                    {view.id && <div className="heading-views flex min-w-0" ref={(place) => { if (place) setSwitchPlace(place); }} />}
                    {/* An external session would find the sheet empty (WEB-32). */}
                    {room && chatView && !external && (
                      <RoomMenu lang={lang}
                        settings={{ project: room.id, online: state.connection === 'online', actions: store.settingActions,
                          openSetting: (key) => openRoomSetting(view, chatView, key) }}
                        omakase={omakase ? undefined : store.omakase}
                        learned={{ list: state.learned[room.id], actions: store.defaultActions }}
                        inbox={{ project: room.id, connection: state.connection, actions: store.inboxActions, roomState: room.state,
                          counts: state.inboxCounts[room.id],
                          quote: (text, alone) => quoteInRoom(view, chatView, text, alone),
                          late: (text) => tellLate((all) => [...all, `${roomName(lang, room)}: ${text}`]) }} />
                    )}
                  </header>
                  {view.screen === 'settings' ? (
                    <>
                      <div className="chat-actions shrink-0 px-3 pt-3">
                        <button type="button" className="text-accent underline"
                          onClick={() => openView({ stream: 'additions', screen: 'additions' })}>{t(lang, 'additions')}</button>
                        <button type="button" className="text-accent underline"
                          onClick={() => openView({ stream: 'memory', screen: 'memory' })}>{t(lang, 'memory')}</button>
                      </div>
                      <Settings lang={lang} secure={secure} setLanguage={store.setLanguage} openOn={view.tab}
                        connectionAsked={placeAsked?.view === view ? placeAsked.times : 0}
                        theme={external ? undefined : { current: state.theme, pending: state.themePending,
                          error: state.themeError, choose: (theme) => void store.chooseTheme(theme) }}
                        notifications={external ? undefined : { push: store.push, dev: state.dev }}
                        gusta={external ? undefined : { actions: store.settingActions, openSetting: openLobbySetting }}
                        tools={external ? undefined : { tools: state.tools, actions: store.toolsActions }}
                        online={state.connection === 'online'} pairCode={store.pairCode}
                        domain={{ domain: state.domain, progress: state.domainProgress, failed: state.domainError,
                          actions: store.domainActions }}
                        external={{ external: state.externalAccess, failed: state.externalAccessError, rooms: state.rooms,
                          hostName: state.externalHost, hostFailed: state.externalHostError,
                          actions: store.externalActions }} />
                    </>
                  ) : view.screen === 'additions' ? (
                    <Additions lang={lang} additions={state.additions} failed={state.additionsError}
                      retry={() => void store.loadOwner()} />
                  ) : view.screen === 'memory' ? (
                    <Memory lang={lang} entries={state.memory} failure={state.memoryError}
                      online={state.connection === 'online'} load={store.loadMemory} remove={store.deleteMemory} />
                  ) : view.screen === 'owner' ? (
                    screen && <Screen lang={lang} definition={screen.definition} sources={{ rooms: state.rooms }}
                      onAction={request} onLink={follow} disabled={requestBlocked} />
                  ) : view.screen === 'accounts' ? (
                    <Accounts lang={lang} accounts={state.accounts} failed={state.accountsError}
                      online={state.connection === 'online'} load={store.loadAccounts} actions={store.accountActions} />
                  ) : view.id && chatView ? (
                    <Room key={`${view.stream}#${toChat}`} switchPlace={switchPlace} headerButtons={headerButtons(view)}
                      tabbed={Boolean(state.places[view.stream])} lang={lang} roomId={view.id} roomState={room?.state}
                      progress={store.progress} picks={recordPicks(view, view.id)}
                      exhibitPicks={exhibitPicks(view, chatView, view.id)} exhibitMemory={exhibitMemory} online={state.connection === 'online'}
                      statusTab={store.statusTab} keepStatusTab={store.keepStatusTab}
                      omakase={{ room: omakase, source: store.omakase, calls: omakaseCalls, external: isExternal, dev: state.dev, home: back }}
                      showConversation={(id) => followConversation(view.stream, id)}
                      chat={(link, parts) => <>
                        {tabLine(view)}
                        <OtherWork lang={lang} read={store.progress.work} roomId={view.id!} shown={state.places[view.stream]?.shown}
                          states={Object.values(state.places[view.stream]?.records ?? {})} online={state.connection === 'online'}
                          show={(id) => followConversation(view.stream, id)}
                          progress={link(`/rooms/${encodeURIComponent(view.id!)}?view=status&tab=progress`)}>
                          {(otherWork) => (
                            <ConversationPanel state={state} stream={view.stream} reading={reading}>
                              {/* The one line of an omakase room is that of its work, also in the conversation of a proposal: no band of a run (WEB-28). */}
                              <Chat store={store} state={state} view={chatView} room={omakase && chatRoom ? { ...chatRoom, yammy: null } : chatRoom} speech={speech} secure={secure} link={link} parts={parts}
                                model={room && modelControl(view.stream)} reduceMotion={Boolean(reduceMotion)}
                                yammy={room && (omakase
                                  ? <OmakaseLine key={room.id} lang={lang} project={room.id} omakase={omakase} calls={omakaseCalls}
                                    online={state.connection === 'online'} dev={state.dev}>{parts.decisions}</OmakaseLine>
                                  : <YammyStart lang={lang} run={yammyRun} held={heldReason} dev={state.dev}
                                    open={() => openYammy(view, chatView)} />)}
                                otherWork={room && otherWork}
                                yammyBand={room && !omakase ? {
                                  open: () => openYammy(view, chatView),
                                  stoppingAll: yammyStopping,
                                  stopAllError: yammyBandError,
                                  stopAll: () => { void stopYammy(room.id, 'band'); },
                                } : undefined} />
                            </ConversationPanel>
                          )}
                        </OtherWork>
                        {room && !omakase && (
                          <YammyDialog lang={lang} sheet={state.yammy[chatView.stream] ?? null} run={yammyRun}
                            titleOf={(conversation) => state.places[view.stream]?.records[conversation]?.title}
                            held={heldReason} online={state.connection === 'online'} dev={state.dev}
                            stoppingAll={yammyStopping} stopError={yammySheetError}
                            show={(conversation) => void store.openLinked(view.stream, conversation)}
                            start={(choices) => void store.startYammy(chatView, choices, () => hasPanel(view.stream))}
                            stopAll={async () => { if (await stopYammy(room.id, 'sheet')) store.closeYammy(chatView.stream); }}
                            close={() => store.closeYammy(chatView.stream)} />
                        )}
                      </>} />
                  ) : (
                    <>
                      {(!external || external.lobby) && tabLine(view)}
                      {/* Outside the chat: dev disables the chat, and the notices only lead elsewhere. */}
                      <Lobby lang={lang} notices={state.notices} unread={state.unreadNotices} read={store.readNotice}
                        readAll={store.readAllNotices}
                        open={openView} upgrade={external ? undefined : {
                        upgrade, version, dev: state.dev, closed: state.upgradeClosed, refusal: state.upgradeRefusal,
                        starting: state.upgradeStarting, online: state.connection === 'online',
                        start: store.startUpgrade, close: store.closeUpgrade, move: state.move }} />
                      {external && !external.lobby ? <LobbyRecord lang={lang} readable={false} /> : external ? (
                        <ConversationPanel state={state} stream={lobbyStream} reading={reading}>
                          <LobbyRecord lang={lang} readable conversation={shownConversation(state, lobbyStream)} />
                        </ConversationPanel>
                      ) : viewOnly(<ConversationPanel state={state} stream={lobbyStream} reading={reading}>
                        <Chat store={store} state={state} view={chatView ?? view} speech={speech} secure={secure}
                          model={modelControl(view.stream)} reduceMotion={Boolean(reduceMotion)}
                          yammy={<OmakaseStart lang={lang} open={() => openOmakase(view)} />} />
                      </ConversationPanel>)}
                      {!external && omakaseOver === view && (
                        <OmakaseDialog lang={lang} online={state.connection === 'online'} calls={omakaseCalls}
                          direction={omakaseDirection} setDirection={setOmakaseDirection} close={() => openOmakase(null)}
                          started={({ room: id, conversation }) => {
                            setOmakaseDirection('');
                            openOmakase(null);
                            // The owner may have gone elsewhere meanwhile.
                            if (store.getState().view !== view) return;
                            openView({ stream: roomStream(id), id, title: t(lang, 'omakaseUnnamed'), conversation });
                          }} />
                      )}
                    </>
                  )}
                </motion.section>
              ) : (
                <motion.div key="home" className="room-index">
                  <Home lang={lang} rooms={state.rooms} screens={state.ownerScreens}
                    lastConversation={lastConversation(state.places[lobbyStream], Boolean(external))}
                    unreadResult={hasUnreadResult(state, lobbyStream, Boolean(external))} unreadNotices={state.unreadNotices.length > 0}
                    unread={state.unread} navigate={openView} external={external} logout={store.logout} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </>
      )}
    </main>
  );
}
