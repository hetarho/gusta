// Adding a device of the owner: a card, and a sheet that shows one pairing code and its time left (WEB-5, WEB-62).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../api/accounts';
import type { PairCode } from '../app/store';
import { Sheet } from '../features/accounts/Sheet';
import { Countdown } from '../features/external/ExternalSection';
import { t, type Language } from '../i18n/strings';
import { PendingButton } from '../ui/PendingButton';

export type PairProps = { lang: Language; online: boolean; pairCode: () => Promise<Answer<PairCode>> };

// The digits live here only: closing the sheet drops them.
function Code({ lang, online, pairCode }: PairProps) {
  const [made, setMade] = useState<PairCode | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const asked = useRef(false);

  async function request() {
    setBusy(true);
    const answer = await pairCode();
    setBusy(false);
    setExpired(false);
    setError(answer.ok ? null : answer.refusal || t(lang, 'actionFailed'));
    if (answer.ok) setMade(answer.data);
  }

  // StrictMode runs this twice, and a second code would replace the first one.
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void request();
  }, []);

  // The button pressed last is disabled or leaves, so the focus goes back to the sheet itself.
  useEffect(() => {
    content.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [busy]);

  return (
    <div ref={content} className="space-y-3">
      {made ? (
        <div role="status" className="space-y-1 text-center">
          <p className="type-number">{made.code}</p>
          <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'codeExpires')}
            over={() => { setMade(null); setExpired(true); }} />
        </div>
      ) : error !== null || expired ? (
        <>
          {error !== null ? <p className="error" role="alert">{error}</p> : <p role="status">{t(lang, 'externalCodeExpired')}</p>}
          <div className="chat-actions wide-action">
            <PendingButton lang={lang} pending={busy} type="button" className="primary" disabled={!online || busy}
              onClick={() => void request()}>
              {t(lang, error !== null ? 'retry' : 'newCode')}
            </PendingButton>
          </div>
        </>
      ) : <p role="status">{t(lang, 'loading')}</p>}
    </div>
  );
}

export function PairDevice(props: PairProps) {
  const { lang, online } = props;
  const [open, setOpen] = useState(false);
  return (
    <section className="chat-card" aria-label={t(lang, 'pairAnother')}>
      <strong>{t(lang, 'pairAnother')}</strong>
      <p>{t(lang, 'pairPurpose')}</p>
      <div className="chat-actions">
        <button type="button" className="primary" disabled={!online} onClick={() => setOpen(true)}>{t(lang, 'pairAdd')}</button>
      </div>
      {/* Outside the card, whose rules for its lines would restyle the sheet, and outside the view, which slides. */}
      {open && createPortal(
        <Sheet title={t(lang, 'pairAnother')} dismissable close={() => setOpen(false)}>
          <Code {...props} />
        </Sheet>, document.body)}
    </section>
  );
}
