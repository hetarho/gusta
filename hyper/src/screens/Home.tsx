import { lobbyStream, roomStream, type Room } from '../api/transport';
import { orderRooms, ownerView, type OwnerScreen, type View } from '../app/store';
import { roomStatusLabel, t, type Language } from '../i18n/strings';

export function Home({ lang, rooms, screens, unread, latestNotice, navigate }: {
  lang: Language;
  rooms: Room[];
  screens: OwnerScreen[];
  unread: Record<string, boolean>;
  latestNotice: string;
  navigate: (view: View) => void;
}) {
  return (
    <section aria-labelledby="rooms-heading">
      <header className="page-heading">
        <p>{t(lang, 'product')}</p>
        <h1 id="rooms-heading">{t(lang, 'home')}</h1>
        <nav className="home-actions">
          {(['accounts', 'settings'] as const).map((screen) => (
            <button key={screen} onClick={() => navigate({ stream: screen, screen })}>{t(lang, screen)}</button>
          ))}
        </nav>
      </header>
      <ul className="room-list">
        <li>
          <button className="room-row lobby-row" onClick={() => navigate({ stream: lobbyStream })}>
            <span className="room-mark" aria-hidden="true">✦</span>
            <span className="room-text">
              <strong>{t(lang, 'lobby')}</strong>
              <small>{latestNotice || t(lang, 'lobbyHint')}</small>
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
