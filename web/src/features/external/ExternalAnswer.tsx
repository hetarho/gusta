// The approval of a device that entered a code or asks to reconnect, in the sheet of external access (WEB-31, WEB-52, WEB-62).
import type { ExternalRequest } from '../../api/external';
import type { Room } from '../../api/transport';
import { t, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { idleLine, lobbyName, scopeName } from './ExternalSection';

export function ExternalAnswer({ lang, online, rooms, request, ended, busy, error, answer }: {
  lang: Language; online: boolean; rooms: Room[]; request: ExternalRequest;
  /** The server no longer lists it: nothing is left to answer. */
  ended: boolean;
  busy: string | null; error: string | null; answer: (approve: boolean) => void;
}) {
  const off = !online || busy !== null;
  return (
    <>
      <div className="space-y-1 text-center">
        <p className="type-number">{request.confirm}</p>
        {!ended && <p>{t(lang, 'externalCompare')}</p>}
      </div>
      <p className="rounded-(--radius-well) border border-edge bg-(--fill-well) p-3 wrap-anywhere">{request.device}</p>
      <p>{t(lang, 'externalScope')}: {scopeName(lang, request.projects, rooms)}</p>
      <p>{lobbyName(lang, request.lobby)}</p>
      <p>{idleLine(lang, request.minutes)}</p>
      {error !== null && <p className="error" role="alert">{error}</p>}
      {ended ? <p role="status">{t(lang, 'externalRequestEnded')}</p> : (
        <div className="chat-actions wide-action">
          <PendingButton lang={lang} pending={busy === 'refuse'} type="button" disabled={off} onClick={() => answer(false)}>
            {t(lang, 'refuse')}
          </PendingButton>
          <PendingButton lang={lang} pending={busy === 'approve'} type="button" className="primary" disabled={off}
            onClick={() => answer(true)}>
            {t(lang, 'approve')}
          </PendingButton>
        </div>
      )}
    </>
  );
}
