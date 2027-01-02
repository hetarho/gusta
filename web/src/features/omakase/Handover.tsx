import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { REPORT_KEYS, type OmakaseAsk, type OmakaseEndReason, type OmakaseReport } from '../../api/omakase';
import { OpenIcon } from '../../chat/icons';
import { safeLink } from '../../chat/Report';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';

const ENDS = {
  trials: 'omakaseEndTrials', period: 'omakaseEndPeriod', error: 'omakaseEndError', foundation: 'omakaseEndFoundation', 'left-in-row': 'omakaseEndLeft',
  'nothing-landed': 'omakaseEndNothing', 'no-idea': 'omakaseEndNoIdea', blocked: 'omakaseEndBlocked', publish: 'omakaseEndPublish',
} as const satisfies Record<OmakaseEndReason, Key>;

function Part({ lang, title, children, none }: { lang: Language; title: string; children: ReactNode; none: boolean }) {
  return (
    <section aria-label={title}>
      <p className="type-secondary font-semibold text-muted">{title}</p>
      {none ? <p>{t(lang, 'omakaseNone')}</p> : <ul>{children}</ul>}
    </section>
  );
}

type Props = { lang: Language; ask: OmakaseAsk; name: string };
type Presentation = Props & { report: OmakaseReport };

function Facts({ lang, ask: { landed, left, missing }, name }: Props) {
  return (
    <>
      {(name || landed.length > 0) && <Part lang={lang} title={t(lang, 'omakaseLanded')} none={!landed.length}>{landed.map((title, index) => <li key={index}>{title}</li>)}</Part>}
      {(name || left.length > 0) && <Part lang={lang} title={t(lang, 'omakaseLeft')} none={!left.length}>
        {left.map(({ title, reason: why }, index) => <li key={index}>{title}{why && <span className="text-muted"> · {why}</span>}</li>)}
      </Part>}
      {(name || missing.length > 0) && <Part lang={lang} title={t(lang, 'omakaseMissing')} none={!missing.length}>{missing.map((one, index) => <li key={index}>{one}</li>)}</Part>}
    </>
  );
}

function addressOf({ deployed, address }: OmakaseAsk) {
  return deployed && address && /^https?:\/\//i.test(address) && safeLink(address) ? address : null;
}

function ProductLink({ lang, href }: { lang: Language; href: string }) {
  return (
    <div className="chat-actions">
      <a className="open-link omakase-address" href={href} target="_blank" rel="noopener noreferrer"><span>{t(lang, 'omakaseOpen')}<small>{href}</small></span><OpenIcon /></a>
    </div>
  );
}

function Outcome({ lang, ask, name, asText = false }: Props & { asText?: boolean }) {
  const href = name && addressOf(ask);
  return (
    <>
      <p className="type-display">{t(lang, ask.deployed ? 'omakaseDeployed' : 'omakaseNotDeployed')}</p>
      {!ask.deployed && ask.reason && <p>{t(lang, ENDS[ask.reason])}</p>}
      {name && <strong>{name}</strong>}
      {name && !asText && ask.purpose && <p>{ask.purpose}</p>}
      {href && (asText ? <p>{href}</p> : <ProductLink lang={lang} href={href} />)}
    </>
  );
}

export function RequestFacts(props: Props) {
  return <><Outcome {...props} /><Facts {...props} /></>;
}

const QUESTIONS = {
  what: 'handoverWhat', why: 'handoverWhy', value: 'handoverValue', appeal: 'handoverAppeal', audience: 'handoverAudience',
} as const satisfies Record<typeof REPORT_KEYS[number], Key>;

function differenceLines(lang: Language, { differences, seen }: OmakaseReport) {
  if (!differences) return [];
  return [
    t(lang, seen ? 'handoverSeen' : 'handoverUnseen'),
    ...(!differences.length ? [t(lang, 'handoverSame')] : differences.map(({ line, why }) =>
      `${line} · ${fill(t(lang, 'omakaseDecisionWhy'), { reason: why })}`)),
  ];
}

function Differences({ lines: [seen, ...changes] }: { lines: string[] }) {
  return <div className="space-y-2">
    <p className="text-muted">{seen}</p>
    {changes.map((change, index) => <p key={index}>{change}</p>)}
  </div>;
}

export function ReportLine(props: Presentation) {
  const { lang, report } = props;
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const title = t(lang, 'handoverWhole');
  return (
    <>
      <button type="button" className="stage-whole" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {title}<Chevron direction="right" />
      </button>
      {open && createPortal(
        <Sheet title={title} close={close} dismissable>
          <div className="stage-transcript">
            <article><Outcome {...props} asText /></article>
            {REPORT_KEYS.map((key) => (
              <article key={key}>
                <p className="stage-round">{t(lang, QUESTIONS[key])}</p>
                <strong>{report[key].line}</strong>
                <p>{report[key].detail}</p>
              </article>
            ))}
            {report.differences && <article>
              <p className="stage-round">{t(lang, 'handoverDifferences')}</p>
              <Differences lines={differenceLines(lang, report)} />
            </article>}
            <Facts {...props} />
          </div>
          <div className="chat-actions"><button type="button" onClick={close}>{t(lang, 'close')}</button></div>
        </Sheet>, document.body)}
    </>
  );
}

export function Handover(props: Presentation & { speaker: string; page: number; step: (page: number) => void }) {
  const { lang, ask, report, name, speaker, page, step } = props;
  const index = page - (ask.deployed ? 0 : 1);
  const key = REPORT_KEYS[index];
  const changes = index === REPORT_KEYS.length && report.differences ? differenceLines(lang, report) : null;
  const last = index === REPORT_KEYS.length + (report.differences ? 1 : 0);
  const heading = t(lang, key ? QUESTIONS[key] : changes ? 'handoverDifferences' : last ? 'handoverFacts' : 'omakaseNotDeployed');
  const reason = ask.reason && t(lang, ENDS[ask.reason]);
  const href = key === 'what' && addressOf(ask);
  const position = fill(t(lang, 'handoverPosition'), { n: index + 1, total: REPORT_KEYS.length });
  const summary = key ? [speaker, heading, position, report[key].line, report[key].detail]
    : changes ? [heading, ...changes]
    : last ? [heading, t(lang, 'omakaseLanded'), ask.landed.length, t(lang, 'omakaseLeft'), ask.left.length,
      t(lang, 'omakaseMissing'), ask.missing.length] : [heading, reason];
  // Mount the live region empty so the initial page is announced too. A repeated event leaves its text alone.
  const [announcement, announce] = useState('');
  const words = summary.filter((item) => item !== null).join(' · ');
  useEffect(() => announce(words), [words]);

  return (
    <section className="omakase-stage handover" aria-label={name}>
      <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
      <p className="stage-round">{heading}</p>
      {last || changes ? <div className="handover-facts">
        {changes ? <Differences lines={changes} /> : <Facts {...props} />}
      </div> : (
        <div key={page} className="stage-line handover-answer">
          <strong className="type-display">{key ? report[key].line : reason}</strong>
          {key && <p>{report[key].detail}</p>}
          {key === 'what' && ask.deployed && <p className="stage-note">{name} · {t(lang, 'omakaseDeployed')}</p>}
        </div>
      )}
      {key && <div className="handover-marks" aria-hidden="true">
        {REPORT_KEYS.map((one) => <i key={one} data-active={one === key || undefined} />)}
      </div>}
      {href && <ProductLink lang={lang} href={href} />}
      <div className="chat-actions handover-steps">
        <button type="button" disabled={!page} onClick={() => step(page - 1)}>{t(lang, 'inboxPrevious')}</button>
        <button type="button" className="primary" disabled={last} onClick={() => step(page + 1)}>{t(lang, 'inboxNext')}</button>
      </div>
    </section>
  );
}
