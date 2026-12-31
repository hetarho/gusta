// What the card of external access lists (WEB-62): the active sessions as compact cards, the lines that open a sheet,
// and the sheet of the devices that may reconnect (WEB-52).
import { useState } from 'react';
import type { ExternalRight, ExternalScope, ExternalSession } from '../../api/external';
import type { Room } from '../../api/transport';
import { clockLabel, fill, type Language, lengthLabel, roomName, t } from '../../i18n/strings';
import { Chevron } from '../../components/Chevron';
import { PendingButton } from '../../ui/PendingButton';

export function scopeName(lang: Language, scope: ExternalScope, rooms: Room[]) {
  if (scope === 'all') return t(lang, 'externalEveryProject');
  return scope.map((id) => {
    const found = rooms.find((room) => room.id === id);
    return found ? roomName(lang, found) : id;
  }).join(', ');
}

export const lobbyName = (lang: Language, readable: boolean) => t(lang, readable ? 'externalLobbyShown' : 'externalLobbyHidden');

// A rule, not a clock time: each use moves the end, and the list is not read again for it.
export const idleLine = (lang: Language, minutes: number) =>
  fill(t(lang, 'externalIdleLine'), { time: lengthLabel(lang, minutes) });

const clockTime = (lang: Language, at: string) =>
  clockLabel(lang, new Date(at), { month: 'numeric', day: 'numeric' });

/** One line of the card that opens a sheet. `aside` stands at its right and is cut before the name is. */
export function Line({ name, detail, aside, disabled = false, press }: {
  name: string; detail?: string; aside?: string | number; disabled?: boolean; press: () => void;
}) {
  return (
    <button type="button" className="menu-row disabled:opacity-45" aria-haspopup="dialog" disabled={disabled} onClick={press}>
      <span className="menu-text">
        <span>{name}</span>
        {detail && <span className="menu-reason">{detail}</span>}
      </span>
      {aside !== undefined && <span className="max-w-[60%] truncate type-secondary text-muted">{aside}</span>}
      <Chevron direction="right" />
    </button>
  );
}

// The server names an iPhone and an iPad by their system, iOS.
const HANDHELD = /\b(?:iPhone|iPad|iOS|Android|Mobile|Tablet)\b/i;

function DeviceIcon({ label }: { label: string }) {
  const handheld = HANDHELD.test(label);
  return (
    <svg className="icon shrink-0 text-muted" data-device={handheld ? 'handheld' : 'computer'} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {handheld
        ? <><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2" /></>
        : <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>}
    </svg>
  );
}

/** An active session in three lines beside End. A press on it opens the lines that are cut. */
export function SessionCard({ lang, rooms, session, pending, dimmed, disabled, end }: {
  lang: Language; rooms: Room[]; session: ExternalSession;
  /** Its own end is on the way. */
  pending: boolean;
  /** Its end is on the way, alone or with every other one. */
  dimmed: boolean;
  disabled: boolean; end: () => void;
}) {
  const [whole, setWhole] = useState(false);
  const cut = whole ? 'block' : 'block truncate';
  const scope = scopeName(lang, session.projects, rooms);
  const lobby = t(lang, session.lobby ? 'externalLobbyOn' : 'externalLobbyOff');
  const started = fill(t(lang, 'externalStarted'), { start: clockTime(lang, session.startedAt) });
  const idle = fill(t(lang, 'externalIdleShort'), { time: lengthLabel(lang, session.minutes) });
  return (
    <li className={`flex items-center gap-2 rounded-xl border border-edge bg-raised p-3${dimmed ? ' text-muted' : ''}`}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left" aria-expanded={whole}
        onClick={() => setWhole(!whole)}>
        <DeviceIcon label={session.device} />
        <span className="min-w-0 flex-1">
          <span className={`${cut} font-medium`}>{session.device}</span>
          {/* A long scope gives way to the lobby reading, which stays in sight. */}
          <span className={`type-secondary text-muted ${whole ? 'block' : 'flex gap-1'}`}>
            <span className={whole ? undefined : 'min-w-0 truncate'}>{scope}</span>
            {' '}
            <span className={whole ? undefined : 'max-w-[60%] shrink-0 truncate'}>· {lobby}</span>
          </span>
          <span className={`${cut} type-secondary text-muted`}>{started} · {idle}</span>
        </span>
      </button>
      <div className="chat-actions shrink-0">
        <PendingButton lang={lang} pending={pending} type="button" disabled={disabled} onClick={end}>
          {t(lang, 'externalEnd')}
        </PendingButton>
      </div>
    </li>
  );
}

/** The content of the sheet that the line of devices opens. */
export function DevicesSheet({ lang, online, rooms, rights, busy, error, remove, removeAll }: {
  lang: Language; online: boolean; rooms: Room[]; rights: ExternalRight[];
  /** The removal on its way: `right` with the id of a device, or `rights` for all. */
  busy: string | null; error: string | null;
  remove: (id: string) => void; removeAll: () => void;
}) {
  const off = !online || busy !== null;
  return (
    <>
      <ul className="view-list" aria-label={t(lang, 'externalRights')}>
        {rights.map((right) => (
          <li key={right.id} className={`session-row wrap-anywhere${busy === `right ${right.id}` || busy === 'rights' ? ' text-muted' : ''}`}>
            <p>{right.device}</p>
            <p>{scopeName(lang, right.projects, rooms)}</p>
            <p>{lobbyName(lang, right.lobby)}</p>
            <p>{fill(t(lang, 'externalRightUntil'), { time: clockTime(lang, right.until) })}</p>
            <div className="chat-actions">
              <PendingButton lang={lang} pending={busy === `right ${right.id}`} type="button" disabled={off} onClick={() => remove(right.id)}>
                {t(lang, 'remove')}
              </PendingButton>
            </div>
          </li>
        ))}
      </ul>
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <PendingButton lang={lang} pending={busy === 'rights'} type="button" disabled={off} onClick={removeAll}>
          {t(lang, 'externalRemoveAll')}
        </PendingButton>
      </div>
    </>
  );
}
