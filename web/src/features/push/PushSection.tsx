import { useEffect, useState } from 'react';
import { t, type Key, type Language } from '../../i18n/strings';
import type { PushControl } from './push';

export type PushProps = {
  /** Absent in a browser that cannot show pushed notifications. */
  push?: PushControl;
  dev: boolean;
};

export function PushSection({ lang, secure, online, push, dev }: PushProps & {
  lang: Language; secure: boolean; online: boolean;
}) {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ key: Key; refusal?: string } | null>(null);
  // dev registers no device and refuses the request (ARCH-24).
  const usable = dev || !secure ? undefined : push;
  const reason: Key | null = dev ? 'pushOnDev' : !secure ? 'pushNeedsHttps' : !push ? 'pushUnsupported'
    : push.permission() === 'denied' ? 'pushBlocked' : null;

  useEffect(() => {
    if (!usable || !online) return;
    let shown = true;
    void usable.read().then((answer) => {
      if (!shown) return;
      if (answer.ok) setOn(answer.data.on);
      setError(answer.ok ? null : { key: 'pushUnread' });
    });
    return () => { shown = false; };
  }, [usable, online]);

  async function change() {
    if (!usable) return;
    setError(null);
    const changing = on ? usable.turnOff() : usable.turnOn();
    setBusy(true);
    const result = await changing;
    setBusy(false);
    if (result.on !== undefined) setOn(result.on);
    if (result.failed) setError({ key: 'pushFailed', refusal: result.refusal });
  }

  return (
    <section className="chat-card" aria-label={t(lang, 'pushTitle')}>
      <strong>{t(lang, 'pushTitle')}</strong>
      <p>{t(lang, 'pushHint')}</p>
      {on !== undefined && <p role="status">{t(lang, on ? 'pushOn' : 'pushOff')}</p>}
      {reason && <p>{t(lang, reason)}</p>}
      {error && <p className="error" role="alert">{error.refusal || t(lang, error.key)}</p>}
      <div className="chat-actions">
        <button type="button" className="primary" disabled={Boolean(reason) || !online || busy || on === undefined}
          onClick={() => void change()}>
          {t(lang, on ? 'pushTurnOff' : 'pushTurnOn')}
        </button>
      </div>
    </section>
  );
}
