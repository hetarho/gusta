import { useEffect, useState } from 'react';
import type { Domain, DomainActions, DomainProgress } from '../../api/domain';
import { fill, t, type Language } from '../../i18n/strings';
import { ConfirmSheet } from './ConfirmSheet';
import { ConnectSheet } from './ConnectSheet';

export type DomainProps = {
  domain: Domain | null; progress: DomainProgress | null; failed: boolean; actions: DomainActions;
};

export function OwnerSteps({ lang, lines }: { lang: Language; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <p><strong>{t(lang, 'ownerStep')}</strong></p>
      {lines.map((line) => <p className="approval-preview" key={line}>{line}</p>)}
    </div>
  );
}

function Status({ lang, domain: { base, state }, progress }: {
  lang: Language; domain: Domain; progress: DomainProgress | null;
}) {
  // A step of an earlier run says nothing about the one that is connecting now. After a failure the last
  // step told is the failed one, as its reason is: the contract fixes no `state` values for events.
  const step = state === 'connecting' ? progress?.state !== 'failed' && progress?.state !== 'connected' && progress?.step
    : state === 'failed' && progress?.step;
  return (
    <>
      <div role="status">
        {state === 'none' && <p>{t(lang, 'domainNone')}</p>}
        {state === 'manual' && <p>{fill(t(lang, 'domainManual'), { base })}</p>}
        {state === 'connecting' && <p>{t(lang, 'domainConnecting')}</p>}
        {state === 'connected' && <p>{fill(t(lang, 'domainConnected'), { base })}</p>}
        {state === 'failed' && <p className="error">{t(lang, 'domainFailed')}</p>}
        {step && <p>{fill(t(lang, 'domainStep'), { step })}</p>}
        {state === 'failed' && progress?.reason && <p className="approval-preview">{progress.reason}</p>}
        {state === 'failed' && base && <p>{fill(t(lang, 'domainKept'), { base })}</p>}
      </div>
      {state !== 'none' && state !== 'manual' && <OwnerSteps lang={lang} lines={progress?.ownerOnly ?? []} />}
    </>
  );
}

export function DomainSection({ lang, online, domain, progress, failed, actions }: DomainProps & {
  lang: Language; online: boolean;
}) {
  const [sheet, setSheet] = useState<'connect' | 'ask-replace' | 'replace' | 'disconnect' | null>(null);
  const { load } = actions;
  useEffect(() => { if (online) load(); }, [load, online]);
  const close = () => setSheet(null);
  const { state, base } = domain ?? {};
  // A base that no connection of this server made needs the owner's word before it goes.
  const replaces = state === 'manual' || (state === 'failed' && Boolean(base));

  return (
    <section className="chat-card" aria-label={t(lang, 'previewDomain')}>
      <strong>{t(lang, 'previewDomain')}</strong>
      {!domain && !failed && <p role="status">{t(lang, 'loading')}</p>}
      {domain && <Status lang={lang} domain={domain} progress={progress} />}
      {failed && <p className="error" role="alert">{t(lang, 'domainError')}</p>}
      <div className="chat-actions">
        {failed && <button type="button" disabled={!online} onClick={load}>{t(lang, 'retry')}</button>}
        {(state === 'none' || (state === 'failed' && !base)) && (
          <button type="button" className="primary" disabled={!online} onClick={() => setSheet('connect')}>
            {t(lang, 'connectDomain')}
          </button>
        )}
        {replaces && (
          <button type="button" disabled={!online} onClick={() => setSheet('ask-replace')}>{t(lang, 'replaceBase')}</button>
        )}
        {(state === 'connected' || (state === 'failed' && Boolean(base))) && (
          <button type="button" disabled={!online} onClick={() => setSheet('disconnect')}>{t(lang, 'disconnect')}</button>
        )}
      </div>
      {sheet === 'ask-replace' && (
        <ConfirmSheet lang={lang} title={t(lang, 'replaceBase')} question={fill(t(lang, 'replaceQuestion'), { base: base ?? '' })}
          action={t(lang, 'replace')} online={online} confirm={() => setSheet('replace')} close={close} />
      )}
      {(sheet === 'connect' || sheet === 'replace') && (
        <ConnectSheet lang={lang} title={t(lang, 'connectDomain')} field="base" label={t(lang, 'domainBase')}
          hint={t(lang, 'domainBaseHint')} online={online} close={close}
          connect={(base, token) => actions.connect({ base, token, ...(sheet === 'replace' ? { replace: true } : {}) })} />
      )}
      {sheet === 'disconnect' && (
        <ConfirmSheet key="disconnect" lang={lang} title={t(lang, 'disconnect')} question={t(lang, 'disconnectQuestion')}
          action={t(lang, 'disconnect')} online={online} confirm={actions.disconnect} close={close} />
      )}
    </section>
  );
}
