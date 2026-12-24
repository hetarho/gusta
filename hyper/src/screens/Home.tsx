import { useState } from 'react';
import { lobbyStream, roomStream, type Room } from '../api/transport';
import { orderRooms, ownerView, type ExternalMode, type OwnerScreen, type View } from '../app/store';
import { fill, roomStatusLabel, t, type Language } from '../i18n/strings';

// What replaces the header's screens in an external session: what this page is, its end and the way out.
function ExternalBar({ lang, endsAt, logout }: { lang: Language; endsAt: string; logout: () => Promise<boolean> }) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const end = new Date(endsAt);
  const time = Number.isNaN(end.getTime()) ? '' : end.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });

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

export function Home({ lang, rooms, screens, unread, latestNotice, navigate, external, logout }: {
  lang: Language;
  rooms: Room[];
  screens: OwnerScreen[];
  unread: Record<string, boolean>;
  latestNotice: string;
  navigate: (view: View) => void;
  external: ExternalMode | null;
  logout: () => Promise<boolean>;
}) {
  return (
    <section aria-labelledby="rooms-heading">
      <header className="page-heading">
        <p>{t(lang, 'product')}</p>
        <h1 id="rooms-heading">{t(lang, 'home')}</h1>
        {external ? <ExternalBar lang={lang} endsAt={external.endsAt} logout={logout} /> : (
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
              <small>{latestNotice || t(lang, external ? 'externalLobbyHint' : 'lobbyHint')}</small>
            </span>
            <span className="chevron" aria-hidden="true">›</span>
          </button>
        </li>
        {orderRooms(rooms, unread).map((room) => (
          <li key={room.id}>
            <button className="room-row" onClick={() => navigate({ stream: roomStream(room.id), id: room.id, title: room.name })}>
              <span className="room-mark" aria-hidden="true">{Array.from(room.name)[0]?.toUpperCase()}</span>
              <span className="room-text">
                <strong>{room.name}</strong>
                <small>{roomStatusLabel(lang, room)}</small>
              </span>
              {unread[room.id] && <span className="unread-dot" role="img" aria-label={t(lang, 'unread')} />}
              <span className="chevron" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
        {screens.map((screen) => (
          <li key={`screen:${screen.id}`}>
            <button className="room-row" onClick={() => navigate(ownerView(screen))}>
              <span className="room-mark" aria-hidden="true">▦</span>
              <span className="room-text"><strong>{screen.title}</strong></span>
              <span className="chevron" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
