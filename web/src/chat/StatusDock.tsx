// What the agent does now: one small indicator beside the input box, in reach of the thumb, with the Stop of that work. A press on its words
// opens a sheet with the times, the step and the plan.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'motion/react';
import { REDUCED_FADE, SURFACE_EASE } from '../app/motion';
import { Sheet } from '../features/accounts/Sheet';
import { durationLabel, t, type Language } from '../i18n/strings';
import { RaiseIcon, StopIcon } from './icons';
import { delegatedLines, Plan, planCounts } from './Plan';
import type { Conversation, Plan as Snapshot } from './reduce';
import { activityLabel, useNow } from './turn';

export function StatusDock({ lang, turn, plan, stopping, stop, stopDisabled }: {
  lang: Language; turn?: Conversation['turn']; plan?: Snapshot; stopping?: boolean;
  /** None where nothing here can be stopped. */
  stop?: () => void; stopDisabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();
  const now = useNow();
  const since = (at: number) => durationLabel(lang, now - at);
  const label = turn ? t(lang, stopping ? 'stopping' : activityLabel(turn.activity)) : t(lang, plan ? 'plan' : 'working');
  // While the session waits for its background work, the second time is the time waited (HYPER-36).
  const second = turn && (turn.waited === undefined
    ? { name: t(lang, 'lastOutput'), time: since(turn.updated) } : { name: t(lang, 'waited'), time: since(turn.waited) });
  const counts = plan && planCounts(plan);
  // The first delegated task stands for the step that waits for it.
  const step = (plan && delegatedLines(lang, plan)[0]) ?? plan?.plan?.steps?.[plan.plan.completed];
  return (
    <>
      <motion.div className="status-pill" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={{ duration: reduced ? REDUCED_FADE : 0.2, ease: SURFACE_EASE }}>
        {(turn || stop) && <span className="status-spinner" aria-hidden="true" />}
        <span className="status-line">
          <span className="status-label" role="status">{label}</span>
          {turn && (
            <span className="status-time tabular-nums">
              <span className="sr-only">{t(lang, 'elapsed')} </span>{since(turn.started)}
              <span className="sr-only"> · {second!.name} {second!.time}</span>
            </span>
          )}
          {step && <span className="status-step">{step}</span>}
        </span>
        {counts && <span className="plan-count tabular-nums">{counts.done}/{counts.total}</span>}
        <RaiseIcon />
        {/* It covers the words, so that the status stays text of its own and not a button's name. */}
        <button type="button" className="status-open" aria-haspopup="dialog" aria-label={t(lang, 'statusDetails')}
          onClick={() => setOpen(true)} />
        {stop && (
          <button type="button" className="status-stop" aria-label={t(lang, 'stop')} disabled={stopDisabled} onClick={stop}>
            <span aria-hidden="true"><StopIcon /></span>
          </button>
        )}
      </motion.div>
      {open && createPortal(
        <Sheet title={plan ? t(lang, 'plan') : label} close={() => setOpen(false)} dismissable>
          {turn && (
            <div className="plan-now">
              <span className="status-spinner" aria-hidden="true" />
              <strong>{label}</strong>
              <dl className="tabular-nums">
                <div><dt>{t(lang, 'elapsed')}</dt><dd>{since(turn.started)}</dd></div>
                <div><dt>{second!.name}</dt><dd>{second!.time}</dd></div>
              </dl>
            </div>
          )}
          {plan && <Plan lang={lang} snapshot={plan} />}
          <div className="chat-actions wide-action">
            {/* Who looks at the work and wants to end it does not have to close this first. */}
            {stop && <button type="button" className="stop-button" disabled={stopDisabled} onClick={stop}><StopIcon />{t(lang, 'stop')}</button>}
            <button type="button" onClick={() => setOpen(false)}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}
