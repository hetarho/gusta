import type { Plan as Snapshot } from './reduce';
import { ProgressBar } from '../app/ProgressBar';
import { durationLabel, t, type Language } from '../i18n/strings';

/** The finished steps and all steps, where the snapshot says both. */
export function planCounts({ plan, work }: Snapshot) {
  const counts = plan ? { completed: plan.completed, total: plan.steps?.length } : work;
  if (!counts || !Number.isFinite(counts.completed) || !(counts.total! > 0)) return null;
  return { done: Math.min(Math.max(counts.completed, 0), counts.total!), total: counts.total! };
}

export function Plan({ lang, snapshot }: { lang: Language; snapshot: Snapshot }) {
  const { plan, work, check } = snapshot;
  const known = planCounts(snapshot);
  return (
    <section className="plan-panel" aria-label={t(lang, 'plan')}>
      <div className="plan-heading">
        <strong>{t(lang, 'plan')}</strong>
        {known && <span className="text-accent tabular-nums">{known.done}/{known.total}</span>}
      </div>
      {known && <ProgressBar label={t(lang, 'plan')} value={known.done} max={known.total} />}
      {Array.isArray(plan?.steps) && <ol className="plan-steps" role="list">{plan.steps.map((step, index) => {
        const state = index < plan.completed ? 'done' : index === plan.completed ? 'current' : 'later';
        return (
          <li key={index} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="plan-mark" aria-hidden="true">{marks[state]}</span>
            <span className="min-w-0">{step}</span>
          </li>
        );
      })}</ol>}
      {work && <p>{t(lang, 'integrated')} {work.completed}/{work.total}</p>}
      {check && <p className="tabular-nums">{[
        t(lang, 'verification'),
        typeof check.index === 'number' && typeof check.total === 'number' && `${check.index}/${check.total}`,
        typeof check.elapsed === 'number' && durationLabel(lang, check.elapsed),
        typeof check.quiet === 'number' && `${t(lang, 'lastOutput')} ${durationLabel(lang, check.quiet)}`,
      ].filter(Boolean).join(' · ')}</p>}
    </section>
  );
}

const marks = { done: '✓', current: '●', later: '○' } as const;
