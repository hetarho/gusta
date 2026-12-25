// What the agent does now: one glass pill that floats over the end of the conversation, in reach of the thumb. All of it
// opens a sheet with the times and the plan's steps.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'motion/react';
import { REDUCED_FADE, SURFACE_EASE } from '../app/motion';
import { Sheet } from '../features/accounts/Sheet';
import { durationLabel, t, type Language } from '../i18n/strings';
import { RaiseIcon } from './icons';
import { Plan, planCounts } from './Plan';
import type { Conversation, Plan as Snapshot } from './reduce';
import { activityLabel, useNow } from './turn';

function PlanRing({ done, total }: { done: number; total: number }) {
  return (
    <span className="plan-ring">
      <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <circle cx="20" cy="20" r="18" />
        <circle className="plan-ring-done" cx="20" cy="20" r="18" pathLength="100" data-empty={done === 0 || undefined}
          strokeDasharray={`${(done / total) * 100} 100`} />
      </svg>
      <span className="tabular-nums">{done}/{total}</span>
    </span>
  );
}

export function StatusDock({ lang, turn, plan, stopping }: {
  lang: Language; turn?: Conversation['turn']; plan?: Snapshot; stopping?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();
  const now = useNow();
  const since = (at: number) => durationLabel(lang, now - at);
  const label = turn ? t(lang, stopping ? 'stopping' : activityLabel(turn.activity)) : t(lang, 'plan');
  const counts = plan && planCounts(plan);
  const step = plan?.plan?.steps?.[plan.plan.completed];
  return (
    <>
      <motion.div className="status-pill" initial={{ opacity: 0, ...(!reduced && { y: 16 }) }} animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, ...(!reduced && { y: 16 }) }} transition={{ duration: reduced ? REDUCED_FADE : 0.2, ease: SURFACE_EASE }}>
        {turn && <span className="status-spinner" aria-hidden="true" />}
        <span className="status-text">
          <span className="status-line">
            <span className="status-label" role="status">{label}</span>
            {turn && (
              <span className="status-time tabular-nums">
                <span className="sr-only">{t(lang, 'elapsed')} </span>{since(turn.started)}
                <span className="sr-only"> · {t(lang, 'lastOutput')} {since(turn.updated)}</span>
              </span>
            )}
          </span>
          {step && <span className="status-step">{step}</span>}
        </span>
        {counts && <PlanRing {...counts} />}
        <RaiseIcon />
        {/* It covers the pill, so that the status stays text of its own and not a button's name. */}
        <button type="button" className="status-open" aria-haspopup="dialog" aria-label={t(lang, 'statusDetails')}
          onClick={() => setOpen(true)} />
      </motion.div>
      {open && createPortal(
        <Sheet title={plan ? t(lang, 'plan') : label} close={() => setOpen(false)} dismissable>
          {turn && (
            <div className="plan-now">
              <span className="status-spinner" aria-hidden="true" />
              <strong>{label}</strong>
              <dl className="tabular-nums">
                <div><dt>{t(lang, 'elapsed')}</dt><dd>{since(turn.started)}</dd></div>
                <div><dt>{t(lang, 'lastOutput')}</dt><dd>{since(turn.updated)}</dd></div>
              </dl>
            </div>
          )}
          {plan && <Plan lang={lang} snapshot={plan} />}
          <div className="chat-actions wide-action">
            <button type="button" onClick={() => setOpen(false)}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}
