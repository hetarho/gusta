// The external host name on a trusted device: connect it, watch the steps, disconnect it (WEB-30, ARCH-22).
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ExternalActions, ExternalHost, HostStep } from '../../api/external';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';
import { ConnectSheet } from '../domain/ConnectSheet';
import { OwnerSteps } from '../domain/DomainSection';
import { Line } from './ExternalCards';

const stepNames: Record<string, Key> = {
  token: 'stepToken', address: 'stepAddress', record: 'stepRecord', proxy: 'stepProxy', certificate: 'stepCertificate',
  host: 'stepHost', listener: 'stepListener', sessions: 'stepSessions',
};
const stateNames = { started: 'stepStarted', done: 'stepDone', failed: 'stepFailed' } as const;

function Steps({ lang, steps }: { lang: Language; steps: HostStep[] }) {
  return (
    <ul aria-label={t(lang, 'externalSteps')}>
      {steps.map(({ step, state, reason }) => (
        <li key={step}>
          {/* A step this client has no name for is shown by the server's. */}
          <p className={state === 'failed' ? 'error' : undefined}>
            {stepNames[step] ? t(lang, stepNames[step]) : step}: {t(lang, stateNames[state])}
          </p>
          {reason && <p className="approval-preview">{reason}</p>}
        </li>
      ))}
    </ul>
  );
}

export function HostCard({ lang, online, status, failed, actions }: {
  lang: Language; online: boolean; status: ExternalHost | null; failed: boolean; actions: ExternalActions;
}) {
  const [sheet, setSheet] = useState<'connect' | 'address' | 'disconnect' | null>(null);
  const close = () => setSheet(null);
  const { host = '', state, steps = [] } = status ?? {};
  const running = state === 'connecting' || steps.some((step) => step.state === 'started');
  const told = running || state === 'failed' || steps.some((step) => step.state === 'failed' || step.reason);
  const disconnecting = steps[0]?.action === 'disconnect';
  // A failed step says only its own part for the owner.
  const stopped = steps.find((step) => step.state === 'failed');
  const ownerOnly = [...new Set((stopped ? [stopped] : steps).flatMap((step) => step.ownerOnly))];
  // A name set by hand is the owner's channel: nothing here connects over it or removes it.
  const connects = !running && (state === 'none' || state === 'failed');
  const connected = !running && state === 'connected';
  const disconnects = !running && state === 'failed' && (host !== '' || disconnecting);

  // The name is gone, and its sheet must not come back by itself with the next one.
  useEffect(() => { if (!connected) setSheet((shown) => shown === 'address' ? null : shown); }, [connected]);

  return (
    <>
      {status && (
        <div role="status">
          {connected && <Line name={t(lang, 'externalHostLine')} aside={host} press={() => setSheet('address')} />}
          {state === 'none' && <p>{t(lang, 'externalOff')}</p>}
          {state === 'manual' && <p>{fill(t(lang, 'externalHostManual'), { host })}</p>}
          {state === 'connecting' && <p>{t(lang, 'externalHostConnecting')}</p>}
          {state === 'failed' && (
            <p className="error">
              {t(lang, steps[0]?.action === 'connect' ? 'externalHostFailed' : 'externalHostIncomplete')}
            </p>
          )}
          {((state === 'connected' && running) || (state === 'failed' && host)) && <p>{fill(t(lang, 'externalHost'), { host })}</p>}
          {told && steps.length > 0 && <Steps lang={lang} steps={steps} />}
        </div>
      )}
      {state !== 'none' && state !== 'manual' && <OwnerSteps lang={lang} lines={ownerOnly} />}
      {failed && <p className="error" role="alert">{t(lang, 'externalHostError')}</p>}
      {(failed || connects || disconnects) && (
        <div className="chat-actions">
          {failed && <button type="button" disabled={!online} onClick={actions.load}>{t(lang, 'retry')}</button>}
          {connects && (
            <button type="button" className="primary" disabled={!online} onClick={() => setSheet('connect')}>
              {t(lang, 'externalHostConnect')}
            </button>
          )}
          {disconnects && (
            <button type="button" disabled={!online} onClick={() => setSheet('disconnect')}>{t(lang, 'disconnect')}</button>
          )}
        </div>
      )}
      {sheet === 'connect' && (
        <ConnectSheet lang={lang} title={t(lang, 'externalHostConnect')} field="host" label={t(lang, 'externalHostName')}
          hint={t(lang, 'externalHostHint')} online={online} connect={actions.connect} close={close} />
      )}
      {/* Outside the card, whose rules for its lines would restyle the sheet. */}
      {sheet === 'address' && connected && createPortal(
        <Sheet title={t(lang, 'externalHostLine')} close={close} dismissable>
          <p className="rounded-(--radius-well) border border-edge bg-(--fill-well) p-3 select-text wrap-anywhere">{host}</p>
          <div className="chat-actions">
            <button type="button" disabled={!online} onClick={() => setSheet('disconnect')}>{t(lang, 'disconnect')}</button>
          </div>
        </Sheet>, document.body)}
      {sheet === 'disconnect' && createPortal(
        <ConfirmSheet lang={lang} title={t(lang, 'disconnect')}
          question={t(lang, 'externalHostQuestion')}
          action={t(lang, 'disconnect')} online={online} confirm={actions.disconnect} close={close} />, document.body)}
    </>
  );
}
