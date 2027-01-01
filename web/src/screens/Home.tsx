import { useState } from 'react';
import type { ConversationRecord } from '../api/conversations';
import { heldKit } from '../api/kit';
import { readOmakaseRoom } from '../api/omakase';
import { lobbyStream, roomStream, type Room } from '../api/transport';
import { Chevron } from '../components/Chevron';
import { orderRooms, ownerView, type ExternalMode, type OwnerScreen, type View } from '../app/store';
import { dayTimeLabel } from '../features/notices/day';
import { lengthLabel, fill, roomName, roomStatusLabel, t, type Language } from '../i18n/strings';

// What replaces the header's screens in an external session: what this page is, its end and the way out.
function ExternalBar({ lang, minutes, logout }: { lang: Language; minutes: number; logout: () => Promise<boolean> }) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const time = lengthLabel(lang, minutes);

  async function leave() {
    setSending(true);
    setFailed(false);
    // A page that left the session is gone by now.
    if (await logout()) return;
    setSending(false);
    setFailed(true);
  }

  return (
    <>
      <p role="status">{fill(t(lang, 'externalSessionLine'), { time })}</p>
      {failed && <p className="error" role="alert">{t(lang, 'logOutError')}</p>}
      <nav className="home-actions">
        <button type="button" disabled={sending} onClick={() => void leave()}>{t(lang, 'logOut')}</button>
      </nav>
    </>
  );
}

// What stands beside it gives way first: the time is shown whole (WEB-10).
function ChatTime({ children }: { children: string }) {
  return <span className="room-time ml-auto shrink-0 whitespace-nowrap type-secondary text-muted">{children}</span>;
}

export function Home({ lang, rooms, screens, unread, lastConversation, unreadResult, unreadNotices, navigate, external, logout }: {
  lang: Language;
  rooms: Room[];
  screens: OwnerScreen[];
  unread: Record<string, boolean>;
  /** The lobby's, as far as this session may read it. */
  lastConversation: ConversationRecord | undefined;
  /** The lobby has an unread result, as far as this session may read it. */
  unreadResult: boolean;
  unreadNotices: boolean;
  navigate: (view: View) => void;
  external: ExternalMode | null;
  logout: () => Promise<boolean>;
}) {
  return (
    <section aria-labelledby="rooms-heading">
      <header className="page-heading">
        <p>{t(lang, 'product')}</p>
        <h1 id="rooms-heading">{t(lang, 'home')}</h1>
        {external ? <ExternalBar lang={lang} minutes={external.minutes} logout={logout} /> : (
          <nav className="home-actions">
            {(['accounts', 'settings'] as const).map((screen) => (
              <button key={screen} onClick={() => navigate({ stream: screen, screen })}>{t(lang, screen)}</button>
            ))}
          </nav>
        )}
      </header>
      <ul className="room-list">
        <li>
          <button className="room-row lobby-row" onClick={() => navigate({ stream: lobbyStream })}>
            <span className="room-mark" aria-hidden="true">✦</span>
            <span className="room-text">
              <strong>{t(lang, 'lobby')}</strong>
              <span className="flex gap-2">
                <small className="min-w-0">{lastConversation?.title ?? t(lang, external ? 'externalLobbyHint' : 'lobbyHint')}</small>
                {lastConversation && <ChatTime>{dayTimeLabel(lang, lastConversation.at)}</ChatTime>}
              </span>
            </span>
            {unreadNotices && <span className="notice-dot" role="img" aria-label={t(lang, 'unreadNotices')} />}
            {unreadResult && <span className="unread-dot" role="img" aria-label={t(lang, 'unread')} />}
            <Chevron direction="right" />
          </button>
        </li>
        {orderRooms(rooms, unread).map((room) => {
          const held = heldKit(room);
          const name = roomName(lang, room);
          const omakase = readOmakaseRoom(room.omakase);
          const waits = !!omakase && room.state === 'question';
          // A server that does not tell the time gets no words about it.
          const chat = room.lastChat === null ? t(lang, 'pastEmpty') : room.lastChat && dayTimeLabel(lang, room.lastChat);
          return (
            <li key={room.id}>
              <button className="room-row" data-mark={omakase ? 'omakase' : undefined} data-waits={waits || undefined}
                onClick={() => navigate({ stream: roomStream(room.id), id: room.id, title: name })}>
                <span className="room-mark" aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}{waits && <span className="room-question">?</span>}</span>
                <span className="room-text">
                  <strong>{name}</strong>
                  <span className="flex gap-2">
                    <small className="min-w-0">{waits ? t(lang, 'omakaseWord') : roomStatusLabel(lang, room)}</small>
                    {chat && <ChatTime>{chat}</ChatTime>}
                  </span>
                </span>
                {held && <span className="kit-mark">{t(lang, held.state === 'missing' ? 'kitInstall' : 'kitUpdate')}</span>}
                {!waits && unread[room.id] && <span className="unread-dot" role="img" aria-label={t(lang, 'unread')} />}
                {waits ? <span className="room-wait-pill">{t(lang, omakase.step === 'proposing' ? 'omakaseCheckProposal' : omakase.step === 'asking' ? 'omakaseCheckResult' : 'question')}</span> : <Chevron direction="right" />}
              </button>
            </li>
          );
        })}
        {screens.map((screen) => (
          <li key={`screen:${screen.id}`}>
            <button className="room-row" onClick={() => navigate(ownerView(screen))}>
              <span className="room-mark" aria-hidden="true">▦</span>
              <span className="room-text"><strong>{screen.title}</strong></span>
              <Chevron direction="right" />
            </button>
          </li>
        ))}
      </ul>
      {!rooms.length && <div className="photo photo-empty" aria-hidden="true" />}
    </section>
  );
}
