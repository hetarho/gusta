// The proposal and the talk below it (WEB-73). All words from the record stay plain text.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import { HttpError } from '../../api/transport';
import { safeLink } from '../../chat/Report';
import { OMAKASE_TEXT_LENGTH, omakaseTrialPath, type TrialRefusal, type OmakaseBodies, type OmakaseChange, type OmakasePlan,
  type OmakaseProposal, type OmakaseRecord } from '../../api/omakase';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';
import { dayLabel, OthersAtWork, useOthersAtWork, type OmakaseCalls } from './OmakaseStart';
import { namesOf } from './Stage';

const labels = {
  name: 'proposalName', purpose: 'proposalPurpose', who: 'proposalWho', instead: 'proposalInstead',
  better: 'proposalBetter', features: 'proposalFeatures', without: 'proposalWithout',
} as const satisfies Record<keyof OmakasePlan, Key>;

function Plan({ lang, plan, rest = false }: { lang: Language; plan: OmakasePlan; rest?: boolean }) {
  return (
    <div className="space-y-2 whitespace-pre-wrap wrap-anywhere">
      {!rest && <><h3 className="type-heading-2">{plan.name}</h3>
      <p>{plan.purpose}</p></>}
      <dl className="space-y-3">
        {(['who', 'instead', 'better', 'features', 'without'] as const).map(part => (
          <div key={part}>
            <dt className="type-secondary font-semibold text-(--tone-yammy)">{t(lang, labels[part])}</dt>
            <dd>{part === 'features' ? <ol>{plan.features.map(({ title, want }, i) =>
              <li key={i}><strong>{title}</strong> {want}</li>)}</ol>
              : part === 'without' ? plan.without.join('\n') || t(lang, 'none') : plan[part]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// The core gives a replacement as "new ← old". Keep common words outside the marks.
function Change({ lang, change }: { lang: Language; change: OmakaseChange }) {
  const { part, kind, text } = change;
  const split = kind === 'changed' ? text.indexOf(' ← ') : -1;
  const added = (kind === 'gone' ? '' : split < 0 ? text : text.slice(0, split)).split(/(\s+)/);
  const removed = (kind === 'gone' ? text : split < 0 ? '' : text.slice(split + 3)).split(/(\s+)/);
  let first = 0, last = 0;
  const length = Math.min(added.length, removed.length);
  while (first < length && added[first] === removed[first]) first++;
  while (last < length - first && added[added.length - last - 1] === removed[removed.length - last - 1]) last++;
  const middle = (words: string[]) => words.slice(first, words.length - last).join('');
  const old = middle(removed), next = middle(added);
  return (
    <div className="whitespace-pre-wrap">
      <strong className="block type-secondary text-muted">{Object.hasOwn(labels, part) ? t(lang, labels[part as keyof OmakasePlan]) : part}</strong>
      {added.slice(0, first).join('')}
      {old && <del className="text-muted"><span className="sr-only">{t(lang, 'proposalRemoved')} </span>{old}</del>}
      {old && next && ' '}
      {next && <ins className="rounded bg-(--tone-yammy-fill) font-semibold text-(--tone-yammy) no-underline">
        <span aria-hidden="true">+ </span><span className="sr-only">{t(lang, 'proposalAdded')} </span>{next}</ins>}
      {added.slice(added.length - last).join('')}
    </div>
  );
}

type VersionProps = { lang: Language; proposal: OmakaseProposal };

function ReadVersion({ lang, proposal, close }: VersionProps & { close: () => void }) {
  return createPortal(
    <Sheet title={fill(t(lang, 'proposalVersion'), { n: proposal.version })} close={close} dismissable>
      <Plan lang={lang} plan={proposal.plan} />
      <div className="chat-actions"><button type="button" onClick={close}>{t(lang, 'close')}</button></div>
    </Sheet>, document.body);
}

export function ApprovedProposal({ lang, proposal }: VersionProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="omakase-decided mx-2 min-h-(--size-touch)" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {fill(t(lang, 'proposalApproved'), { n: proposal.version })} ›
    </button>
    {open && <ReadVersion lang={lang} proposal={proposal} close={() => setOpen(false)} />}
  </>;
}

export type ProposalChoice = 'approve' | 'another' | 'take' | 'away';
type Controls = {
  lang: Language; online: boolean; external: boolean;
  send: <T extends ProposalChoice>(choice: T, body: OmakaseBodies[T]) => Promise<Answer>;
};

const refusalKeys = {
  'old-version': 'trialOld', 'no-core': 'trialMissing', moved: 'trialMoved', 'not-ready': 'trialNotReady',
  failed: 'trialFailed', trusted: 'trialTrusted',
} as const satisfies Record<TrialRefusal | 'trusted', Key>;

function trialFailure(error: unknown): Key {
  const reason = error instanceof HttpError ? (error.data as { reason?: unknown } | null)?.reason : undefined;
  return typeof reason === 'string' && Object.hasOwn(refusalKeys, reason)
    ? refusalKeys[reason as keyof typeof refusalKeys] : 'trialFailed';
}

type TrialProps = { lang: Language; online: boolean; project: string; calls: OmakaseCalls };

function OpenTrial({ lang, online, project, calls, version }: TrialProps & { version: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();
  async function open() {
    // Reserve the tab during the gesture. Preparing the branch can take several minutes.
    const tab = window.open('about:blank', '_blank');
    if (!tab) return setError('trialPopup');
    setBusy(true);
    setError(undefined);
    try {
      tab.opener = null;
      tab.document.body.textContent = t(lang, 'trialPreparing');
      const { address } = await calls.post<{ address: string }>(omakaseTrialPath(project), { version });
      const href = typeof address === 'string' && /^https?:\/\//i.test(address) && safeLink(address);
      if (!href) throw new Error('Invalid trial address');
      if (!tab.closed) tab.location.replace(href);
    } catch (failure) {
      tab.close();
      setError(trialFailure(failure));
    } finally {
      setBusy(false);
    }
  }
  return <div className="space-y-2 py-2">
    <p className="type-secondary text-muted">{t(lang, 'trialNote')}</p>
    <div className="chat-actions">
      <button type="button" className="primary w-full min-h-(--size-touch)! justify-center" disabled={!online || busy}
        onClick={() => void open()}>{t(lang, busy ? 'trialPreparing' : 'trialOpen')}</button>
    </div>
    {error && <p role="alert" className="error">{t(lang, error)}</p>}
  </div>;
}

function Results({ lang, proposal, names }: VersionProps & { names: ReturnType<typeof namesOf> }) {
  const { questions, objection, departure, beforeCore } = proposal;
  return <div className="divide-y divide-edge">
    {beforeCore && <p className="py-2 type-secondary text-warning">{t(lang, 'trialBefore')}</p>}
    {questions.map(({ question, state, value, mark, judges, missed, change, how, limits }, index) => {
      const judgedBy = judges.map(id => names.get(id)?.whole).filter(Boolean).join(', ');
      return <div key={index} className="space-y-1 py-3">
        <h4 className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 font-semibold">
          <span>{question}</span>{' '}
          {state === 'passed' ? <span className="type-secondary text-positive"><span aria-hidden="true">✓ </span>{t(lang, 'trialPassed')}</span>
            : state === 'changed' ? <span className="type-secondary text-warning"><span aria-hidden="true">↻ </span>{t(lang, 'trialChanged')}</span>
            : <span className="type-secondary text-muted">{t(lang, 'trialUntried')}</span>}
        </h4>
        <p className="type-secondary text-muted">{[
          value && fill(t(lang, 'trialValue'), { value }), fill(t(lang, 'trialMark'), { mark }),
          judgedBy && fill(t(lang, 'trialJudges'), { names: judgedBy }),
        ].filter(Boolean).join(' · ')}</p>
        {(how || limits) && <p className="type-secondary text-muted">{[how, limits].filter(Boolean).join(' · ')}</p>}
        {missed && <p>{fill(t(lang, 'trialMissed'), { text: missed })}</p>}
        {change && <p>{fill(t(lang, 'trialChange'), { text: change })}</p>}
      </div>;
    })}
    {objection && <div className="space-y-1 py-3">
      <h4 className="font-semibold">{t(lang, 'trialObjection')}</h4>
      <p>{objection.text}</p>
      <p><strong>{t(lang, 'trialAnswer')}</strong> {objection.answer}</p>
    </div>}
    {departure && <div className="space-y-1 py-3">
      <h4 className="font-semibold">{t(lang, 'trialDeparture')}</h4>
      <p>{departure.what}</p>
      <p><strong>{t(lang, 'trialWhy')}</strong> {departure.why}</p>
      <p><strong>{t(lang, 'trialBetter')}</strong> {departure.better}</p>
    </div>}
  </div>;
}

export function Proposal({ lang, proposal, record, online, send, external, project, calls }:
  VersionProps & Controls & TrialProps & { record: OmakaseRecord }) {
  const tried = proposal.questions.length > 0;
  const [past, setPast] = useState<OmakaseProposal>();
  const [taking, setTaking] = useState(false);
  const { version, plan, changes } = proposal;
  const earlier = record.proposals.slice(0, -1).reverse();
  const names = namesOf(lang, record.participants);
  const talk = record.talk.filter(item => item.cycle === proposal.cycle && item.discussion === proposal.discussion);
  const heading = [fill(t(lang, 'proposalVersion'), { n: version }),
    changes.length && fill(t(lang, 'proposalChanges'), { n: changes.length })].filter(Boolean).join(' · ');
  const [announcement, announce] = useState('');
  useEffect(() => { announce(heading); }, [heading]);

  return <>
    <section className="chat-card omakase-request proposal" aria-label={t(lang, 'omakaseProposing')}>
      <p role="status" aria-atomic="true" className="type-secondary font-semibold text-(--tone-yammy)">{announcement}</p>
      {tried || changes.length ? <>
        <h3 className="type-heading-2">{plan.name}</h3>
        {tried && <>
          <p className="whitespace-pre-wrap">{plan.purpose}</p>
          <Results lang={lang} proposal={proposal} names={names} />
          {proposal.canOpen && !external && <OpenTrial key={`trial-${version}`} lang={lang} online={online}
            project={project} calls={calls} version={version} />}
        </>}
        {changes.map((change, i) => <Change key={i} lang={lang} change={change} />)}
        <details key={version}>
          <summary className="min-h-(--size-touch) cursor-pointer py-3 type-secondary text-accent">{t(lang, changes.length ? 'proposalUnchanged' : 'proposalRest')}</summary>
          <Plan lang={lang} plan={plan} rest={tried} />
        </details>
      </> : <Plan lang={lang} plan={plan} />}
      <div className="flex flex-wrap items-center justify-between gap-2 type-secondary">
        {earlier.length > 0 && <details>
          <summary className="min-h-(--size-touch) cursor-pointer py-3 text-accent">{t(lang, 'proposalEarlier')}</summary>
          <div className="chat-actions">{earlier.map(item =>
            <button type="button" key={item.version} aria-haspopup="dialog" onClick={() => setPast(item)}>
              {fill(t(lang, 'proposalVersion'), { n: item.version })}
            </button>)}</div>
        </details>}
        <button type="button" className="min-h-(--size-touch) text-accent" aria-haspopup="dialog" disabled={!online} onClick={() => setTaking(true)}>
          {t(lang, 'omakaseTake')}
        </button>
      </div>
      {past && <ReadVersion lang={lang} proposal={past} close={() => setPast(undefined)} />}
      {taking && createPortal(<ConfirmSheet lang={lang} title={t(lang, 'omakaseTake')} question={t(lang, 'omakaseTakeQuestion')}
        action={t(lang, 'omakaseTake')} online={online} confirm={() => send('take', {})} close={() => setTaking(false)} />, document.body)}
    </section>
    <div className="message-list">
      {talk.map(({ id, by, text }) => (
        <div key={id} className={by === 'owner' ? 'message owner-message' : 'message'}>
          <strong className="type-secondary">{by === 'owner' ? t(lang, 'you') : names.get(by)?.name ?? t(lang, 'handoverSpeaker')}</strong>
          <p>{text}</p>
        </div>
      ))}
      <p role="status" className="type-secondary text-muted">{record.answering && t(lang, 'proposalAnswering')}</p>
    </div>
  </>;
}

export function ProposalActions({ lang, online, external, send, version, answering, hours, calls, tried = false }: Controls & {
  tried?: boolean; version: number; answering: boolean; hours: number; calls: OmakaseCalls;
}) {
  const [open, setOpen] = useState<'another' | 'away'>();
  const atWork = useOthersAtWork(calls, online, !external);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'approve' | 'another'>();
  const [error, setError] = useState('');
  const close = () => { setOpen(undefined); setError(''); };
  const disabled = !online || !!busy;
  async function submit(choice: 'approve' | 'another') {
    if (disabled || (choice === 'approve' && answering)) return;
    setBusy(choice);
    setError('');
    const result = choice === 'approve' ? await send(choice, { version }) : await send(choice, text.trim() ? { text: text.trim() } : {});
    setBusy(undefined);
    if (result.ok) close();
    else setError(result.refusal);
  }
  if (external) return null;
  return (
    <div className="omakase-request space-y-2 px-2 pt-1 pb-2.5">
      <p className="px-1 type-caption text-muted">{t(lang, tried ? 'proposalTrialOnly' : 'proposalNothing')} {fill(t(lang, 'proposalAllows'), { time: dayLabel(lang, hours) })}</p>
      <OthersAtWork lang={lang} count={atWork} />
      {error && !open && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions grid! grid-cols-[1.1fr_1.1fr_0.8fr] gap-2! [&>button]:min-h-(--size-touch)! [&>button]:min-w-0 [&>button]:justify-center [&>button]:px-1! [&>button]:wrap-anywhere">
        <PendingButton type="button" lang={lang} className="primary" pending={busy === 'approve'} disabled={disabled || answering}
          onClick={() => void submit('approve')}>{version > 1 ? fill(t(lang, 'proposalApprove'), { n: version }) : t(lang, 'approve')}</PendingButton>
        <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => { setError(''); setOpen('another'); }}>{t(lang, 'proposalAnother')}</button>
        <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => { setError(''); setOpen('away'); }}>{t(lang, 'omakaseAway')}</button>
      </div>
      {open && createPortal(open === 'away'
        ? <ConfirmSheet lang={lang} title={t(lang, 'omakaseAway')} question={t(lang, 'omakaseAwayQuestion')} action={t(lang, 'omakaseAway')}
            online={online} confirm={() => send('away', { yes: true })} close={close} />
        : <Sheet title={t(lang, 'proposalAnother')} close={() => { if (!busy) close(); }} dismissable>
          <form onSubmit={event => { event.preventDefault(); void submit('another'); }}>
            <label>{t(lang, 'proposalDirection')}
              <textarea rows={3} readOnly={!!busy} maxLength={OMAKASE_TEXT_LENGTH} value={text} onChange={event => setText(event.target.value)} />
            </label>
            <OthersAtWork lang={lang} count={atWork} />
            {error && <p role="alert" className="error">{error}</p>}
            <div className="chat-actions">
              <button type="button" disabled={!!busy} onClick={close}>{t(lang, 'cancel')}</button>
              <PendingButton lang={lang} className="primary" disabled={disabled} pending={!!busy}>{t(lang, 'proposalAnother')}</PendingButton>
            </div>
          </form>
        </Sheet>, document.body)}
    </div>
  );
}
