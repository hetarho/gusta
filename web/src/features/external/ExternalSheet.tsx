// The first two states of the sheet that Allow external access opens: the scope, then the code (WEB-31, WEB-62).
import { useState } from 'react';
import { externalLengths, type ExternalCode, type ExternalGrant } from '../../api/external';
import type { Room } from '../../api/transport';
import { type Language, lengthLabel, roomName, t } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { idleLine, scopeName } from './ExternalCards';
import { Countdown } from './ExternalSection';

// The whole line presses, not only the mark.
const ROW = 'flex min-h-(--size-target) items-center gap-3 border-t border-edge py-1';
const MARK = 'min-h-0 shrink-0 accent-accent';

/** A code with its digits and the choices it was made with. */
export type MadeCode = ExternalCode & { grant: ExternalGrant };

/** Shows `made`, or asks the scope without it. It stays mounted between the two, so a code that ended leaves the choices. */
export function ExternalSheet({ lang, online, rooms, host, made, expired, busy, error, issue, cancel, over }: {
  lang: Language; online: boolean; rooms: Room[]; host: string; made: MadeCode | null;
  /** The code that was shown here ran out of time. */
  expired: boolean;
  /** The request on its way, by the name of its button. */
  busy: string | null; error: string | null;
  issue: (grant: ExternalGrant) => void; cancel: () => void; over: () => void;
}) {
  const first = made?.grant;
  const [every, setEvery] = useState(first?.projects === 'all');
  const [ticked, setTicked] = useState<string[]>(Array.isArray(first?.projects) ? first.projects : []);
  const [lobby, setLobby] = useState(first?.lobby ?? false);
  const [minutes, setMinutes] = useState(first?.minutes ?? externalLengths[0]);
  const off = !online || busy !== null;
  const refusal = error !== null && <p className="error" role="alert">{error}</p>;

  if (made) {
    return (
      <>
        <div className="space-y-1 text-center">
          <p className="type-number">{made.code}</p>
          <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'externalCodeExpires')} over={over} />
        </div>
        <div className="rounded-(--radius-well) border border-edge bg-(--fill-well) p-3">
          <p className="type-secondary text-muted">{t(lang, 'externalAddress')}</p>
          <p className="select-text wrap-anywhere">{`https://${host}`}</p>
        </div>
        <p>{t(lang, 'externalScope')}: {scopeName(lang, made.grant.projects, rooms)}</p>
        <p>{idleLine(lang, made.grant.minutes)}</p>
        {refusal}
        {/* At the left and not wide: when the approval takes this place, Refuse stands here and not Approve. */}
        <div className="chat-actions">
          <PendingButton lang={lang} pending={busy === 'cancel'} type="button" disabled={off} onClick={cancel}>
            {t(lang, 'externalCancelCode')}
          </PendingButton>
        </div>
      </>
    );
  }

  const chosen = rooms.map((room) => room.id).filter((id) => ticked.includes(id));
  return (
    <>
      {expired && <p role="status">{t(lang, 'externalCodeExpired')}</p>}
      <fieldset className="min-w-0" disabled={busy !== null}>
        <legend>{t(lang, 'externalWhich')}</legend>
        {/* Many projects scroll here, so that the button stays in reach. */}
        <div className="max-h-[30dvh] overflow-y-auto px-1">
          <label className={ROW}>
            <input type="checkbox" className={MARK} checked={every}
              onChange={({ target }) => {
                setEvery(target.checked);
                setTicked([]);
              }} />
            <span>{t(lang, 'externalEveryProject')}</span>
          </label>
          {rooms.map((room) => ({ id: room.id, name: roomName(lang, room) })).map(({ id, name }) => (
            <label key={id} className={ROW}>
              <input type="checkbox" className={MARK} checked={ticked.includes(id)} disabled={every}
                onChange={({ target }) =>
                  setTicked(target.checked ? [...ticked, id] : ticked.filter((entry) => entry !== id))} />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <button type="button" role="switch" className="switch w-full justify-between text-left" aria-checked={lobby}
        disabled={busy !== null} onClick={() => setLobby(!lobby)}>
        <span>{t(lang, 'externalReadLobby')}</span>
        <span className="switch-track shrink-0" aria-hidden="true" />
      </button>
      <fieldset disabled={busy !== null}>
        <legend>{t(lang, 'externalLength')}</legend>
        <div className="chat-actions setting-choices">
          {externalLengths.map((length) => (
            <button type="button" key={length} aria-pressed={length === minutes} onClick={() => setMinutes(length)}>
              {lengthLabel(lang, length)}
            </button>
          ))}
        </div>
      </fieldset>
      {refusal}
      <div className="chat-actions wide-action">
        <PendingButton lang={lang} pending={busy === 'issue'} type="button" className="primary"
          disabled={off || !(every || chosen.length)}
          onClick={() => issue({ projects: every ? 'all' : chosen, lobby, minutes })}>
          {t(lang, 'externalIssue')}
        </PendingButton>
      </div>
    </>
  );
}
