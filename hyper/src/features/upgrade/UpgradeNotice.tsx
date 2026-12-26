// A newer GUSTA version, the button that starts the upgrade, and its progress and result (HYPER-21). A move that waits
// for open answers is told here too, also a move back (HYPER-20).
import { useState } from 'react';
import { PendingButton } from '../../ui/PendingButton';
import { ProgressBar } from '../../app/ProgressBar';
import { upgrading, type AdditionReport, type MoveState, type UpgradeState, type Version } from '../../app/store';
import { safeLink } from '../../chat/Report';
import { fill, t, type Language } from '../../i18n/strings';

export type UpgradeProps = {
  upgrade: UpgradeState | null; version: Version | null; dev: boolean; online: boolean; starting: boolean;
  closed: string; refusal: string | null;
  start(): void; close(version: string): void;
  move: MoveState | null; moveStarting: boolean; moveRefusal: string | null; moveNow(): void;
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

const answering = (lang: Language, { conversations }: MoveState) => conversations.map(({ project, title }) => {
  const place = project ?? t(lang, 'lobby');
  return title ? `${place} “${title}”` : place;
}).join(', ');

export function UpgradeNotice({ lang, upgrade, version, dev, online, starting, closed, refusal, start, close,
  move, moveStarting, moveRefusal, moveNow }: UpgradeProps & { lang: Language }) {
  const { state, to = '' } = upgrade ?? {};
  const busy = upgrading(upgrade);
  const waiting = state === 'waiting' ? upgrade : null;
  const newer = newerVersion(version);
  // A result says nothing about a version published after it.
  const ended = (state === 'done' || state === 'failed') && (!newer || newer === to) && closed !== to ? upgrade : null;
  const offered = !busy && !waiting && !ended && newer !== closed ? newer : null;
  const held = move?.state === 'waiting' ? move : null;
  if (!busy && !waiting && !ended && !offered && !held && refusal === null) return null;
  const names = held ? answering(lang, held) : '';
  const heldLine = held && fill(t(lang, 'moveWaiting'), { version: held.to, conversations: names });
  // The upgrade's own record can be behind the move's.
  const awaiting = upgrade?.waits === 'answer' && move?.state !== 'starting';
  const step = state === 'moving' ? heldLine ?? t(lang, awaiting ? 'upgradeAwaitingAnswer' : 'upgradeMoving')
    : t(lang, steps[upgrade?.step as keyof typeof steps] ?? 'upgradeInstall');
  const address = safeLink(waiting?.address);
  // What runs or waits for an answer stays.
  const closable = !busy && !waiting && (ended || offered || refusal !== null);
  const updates = offered && !dev;

  return (
    <section className={`chat-card relative shrink-0${closable ? ' pr-12' : ''}`} aria-label="GUSTA">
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
        {/* The progress of a move says it in its step. */}
        {state !== 'moving' && heldLine && <p>{heldLine}</p>}
      </div>
      {held && <MoveNow lang={lang} names={names} online={online} pending={moveStarting} refusal={moveRefusal} send={moveNow} />}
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
      {(updates || address) && (
        <div className="chat-actions">
          {updates && (
            <PendingButton lang={lang} pending={starting} type="button" className="primary" disabled={!online || starting} onClick={start}>
              {t(lang, 'upgradeNow')}
            </PendingButton>
          )}
          {address && <a href={address} target="_blank" rel="noopener noreferrer">{t(lang, 'upgradeDevLink')}</a>}
        </div>
      )}
      {/* The close mark sits in the card's corner, beside the words it closes, and takes no row of its own. */}
      {closable && (
        <button type="button" className="absolute top-1 right-1 mt-0 grid size-(--size-target) place-items-center rounded-full text-muted hover:bg-raised"
          style={{ fontSize: 'var(--size-icon)', lineHeight: 1 }} aria-label={t(lang, 'upgradeClose')}
          onClick={() => close(ended ? to : newer ?? closed)}>×</button>
      )}
    </section>
  );
}

// Only this button cuts the open turns, so it asks once more (HYPER-20).
function MoveNow({ lang, names, online, pending, refusal, send }: {
  lang: Language; names: string; online: boolean; pending: boolean; refusal: string | null; send(): void;
}) {
  const [asked, setAsked] = useState(false);
  return (
    <>
      {asked && <p>{fill(t(lang, 'moveCuts'), { conversations: names })}</p>}
      {refusal !== null && (
        <div role="alert">
          <p className="error">{t(lang, 'moveRefused')}</p>
          {refusal && <p className="approval-preview">{refusal}</p>}
        </div>
      )}
      <div className="chat-actions">
        {asked ? (
          <>
            <button type="button" className="primary" disabled={!online} onClick={() => { setAsked(false); send(); }}>
              {t(lang, 'moveConfirm')}
            </button>
            <button type="button" onClick={() => setAsked(false)}>{t(lang, 'cancel')}</button>
          </>
        ) : (
          <PendingButton lang={lang} pending={pending} type="button" disabled={!online || pending} onClick={() => setAsked(true)}>
            {t(lang, 'moveNow')}
          </PendingButton>
        )}
      </div>
    </>
  );
}
