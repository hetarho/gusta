import { PendingButton } from '../../ui/PendingButton';
// A newer GUSTA version, the button that starts the upgrade, and its progress and result (HYPER-21).
import { ProgressBar } from '../../app/ProgressBar';
import { upgrading, type AdditionReport, type UpgradeState, type Version } from '../../app/store';
import { safeLink } from '../../chat/Report';
import { fill, t, type Language } from '../../i18n/strings';

export type UpgradeProps = {
  upgrade: UpgradeState | null; version: Version | null; dev: boolean; online: boolean; starting: boolean;
  closed: string; refusal: string | null;
  start(): void; close(version: string): void;
};

const newerVersion = (version: Version | null) =>
  version?.latest && version.latest.localeCompare(version.running, undefined, { numeric: true }) > 0 ? version.latest : null;

/** The version an update button may start: none on dev and none while an upgrade runs. */
export const offeredVersion = (version: Version | null, upgrade: UpgradeState | null, dev: boolean) =>
  dev || upgrading(upgrade) ? null : newerVersion(version);

const steps = { install: 'upgradeInstall', dev: 'upgradeDev', migrate: 'upgradeMigrate' } as const;
const results = {
  kept: 'upgradeKept', changed: 'upgradeChanged', 'not-possible': 'upgradeNotPossible',
} as const satisfies Record<AdditionReport['result'], string>;

export function UpgradeNotice({ lang, upgrade, version, dev, online, starting, closed, refusal, start, close }:
  UpgradeProps & { lang: Language }) {
  const { state, to = '' } = upgrade ?? {};
  const busy = upgrading(upgrade);
  const waiting = state === 'waiting' ? upgrade : null;
  const newer = newerVersion(version);
  // A result says nothing about a version published after it.
  const ended = (state === 'done' || state === 'failed') && (!newer || newer === to) && closed !== to ? upgrade : null;
  const offered = !busy && !waiting && !ended && newer !== closed ? newer : null;
  if (!busy && !waiting && !ended && !offered && refusal === null) return null;
  const step = state === 'moving' ? t(lang, upgrade?.waits === 'answer' ? 'upgradeAwaitingAnswer' : 'upgradeMoving')
    : t(lang, steps[upgrade?.step as keyof typeof steps] ?? 'upgradeInstall');
  const address = safeLink(waiting?.address);

  return (
    <section className="chat-card shrink-0" aria-label="GUSTA">
      {offered && <p><strong>{fill(t(lang, 'upgradeAvailable'), { version: offered })}</strong></p>}
      <div role="status">
        {busy && (
          <>
            <p><strong>{fill(t(lang, 'upgradeRunning'), { version: to })}</strong></p>
            <p>{step}</p>
            <ProgressBar label={step} />
          </>
        )}
        {waiting && <p><strong>{fill(t(lang, 'upgradeWaiting'), { version: to })}</strong></p>}
        {ended?.state === 'done' && <p><strong>{fill(t(lang, 'upgradeDone'), { version: to })}</strong></p>}
        {ended?.state === 'failed' && <p className="error">{fill(t(lang, 'upgradeFailed'), { version: to })}</p>}
      </div>
      {(waiting ?? ended)?.reason && <p className="approval-preview">{(waiting ?? ended)!.reason}</p>}
      {waiting && waiting.additions.length > 0 && (
        <ul className="notice-list">
          {waiting.additions.map(({ name, result, lines }) => (
            <li key={name}>
              <strong>{name}</strong>: {t(lang, results[result])}
              {lines.map((line, index) => <p className="approval-preview" key={index}>{line}</p>)}
            </li>
          ))}
        </ul>
      )}
      {refusal !== null && (
        <div role="alert">
          <p className="error">{t(lang, 'upgradeRefused')}</p>
          {refusal && <p className="approval-preview">{refusal}</p>}
        </div>
      )}
      <div className="chat-actions">
        {offered && !dev && (
          <PendingButton lang={lang} pending={starting} type="button" className="primary" disabled={!online || starting} onClick={start}>
            {t(lang, 'upgradeNow')}
          </PendingButton>
        )}
        {address && <a href={address} target="_blank" rel="noopener noreferrer">{t(lang, 'upgradeDevLink')}</a>}
        {/* What runs or waits for an answer stays. */}
        {!busy && !waiting && (
          <button type="button" className="min-w-(--size-target) justify-center" aria-label={t(lang, 'upgradeClose')}
            onClick={() => close(ended ? to : newer ?? closed)}>×</button>
        )}
      </div>
    </section>
  );
}
