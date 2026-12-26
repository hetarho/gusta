import { useState } from 'react';
import contract from '@contract';
import type { ExternalMode } from '../app/store';
import { fill, lengthLabel, t, type Language } from '../i18n/strings';

const CODE_LENGTH: number = contract.externalCodeLength;

/** The external page before a session: the code, or Reconnect for a device that may (HYPER-52), then the wait for a trusted device. It shows nothing else of the server. */
export function ExternalEnter({ lang, mode, onEnter }: {
  lang: Language; mode: ExternalMode; onEnter: (code?: string) => void;
}) {
  return (
    <section className="pair-panel">
      <div className="photo photo-entry" aria-hidden="true" />
      {mode.state === 'waiting' ? <Waiting lang={lang} mode={mode} /> : <CodeForm lang={lang} mode={mode} onEnter={onEnter} />}
    </section>
  );
}

function errorText(lang: Language, { status, refusal, triesLeft, reconnect }: NonNullable<ExternalMode['error']>) {
  if (status === 429) return t(lang, 'externalRateLimited');
  if (triesLeft === 0) return t(lang, 'externalDiscarded');
  return refusal || t(lang, reconnect ? 'externalReconnectError' : 'externalEnterError');
}

function CodeForm({ lang, mode: { notice, error, entering, reconnect, reconnecting }, onEnter }: {
  lang: Language; mode: ExternalMode; onEnter: (code?: string) => void;
}) {
  const [code, setCode] = useState('');
  const complete = code.length === CODE_LENGTH;
  return (
    <>
      <h1>{t(lang, 'externalAccess')}</h1>
      {notice && <p role="status">{t(lang, notice === 'ended' ? 'externalEnded' : 'externalUnapproved')}</p>}
      <p id="external-help">{t(lang, 'externalEnterHint')}</p>
      <form onSubmit={(event) => { event.preventDefault(); if (complete) onEnter(code); }}>
        <label htmlFor="external-code">{t(lang, 'externalCode')}</label>
        <input id="external-code" inputMode="numeric" autoComplete="off" required
          aria-describedby="external-help" aria-invalid={error && !error.reconnect ? true : undefined}
          value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH))} />
        {error && (
          <p className="error" role="alert">
            {errorText(lang, error)}
            {Boolean(error.triesLeft) && error.status !== 429 && <span> {t(lang, 'attempts')}: {error.triesLeft}</span>}
          </p>
        )}
        <button className="primary" disabled={entering || reconnecting || !complete}>
          {t(lang, entering ? 'connecting' : 'externalEnter')}
        </button>
      </form>
      {reconnect && (
        <>
          <p id="external-reconnect-help">{t(lang, 'externalReconnectHint')}</p>
          <button type="button" className="primary" aria-describedby="external-reconnect-help"
            disabled={entering || reconnecting} onClick={() => onEnter()}>
            {t(lang, reconnecting ? 'externalReconnecting' : 'externalReconnect')}
          </button>
        </>
      )}
    </>
  );
}

function Waiting({ lang, mode: { confirm, device, projects, lobby, minutes } }: { lang: Language; mode: ExternalMode }) {
  return (
    <>
      <h1>{t(lang, 'externalWaiting')}</h1>
      <p>{t(lang, 'externalConfirmNumber')}</p>
      <p className="type-number" data-confirm>{confirm}</p>
      {/* The trusted devices show the same label beside the number (HYPER-31). */}
      {device && <p data-device>{device}</p>}
      <p role="status">{t(lang, 'externalApproveSame')}</p>
      {/* The session answer tells the scope and the length together. */}
      {minutes > 0 && (
        <>
          <p>{t(lang, 'externalScope')}: {projects === 'all' ? t(lang, 'externalEveryProject') : projects.map(({ name }) => name).join(', ')}</p>
          <p>{fill(t(lang, 'externalIdleLine'), { time: lengthLabel(lang, minutes) })}</p>
          <p>{t(lang, lobby ? 'externalLobbyShown' : 'externalLobbyHidden')}</p>
        </>
      )}
    </>
  );
}
