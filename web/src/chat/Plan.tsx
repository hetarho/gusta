import type { Plan as Snapshot } from './reduce';
import { count } from '../api/live';
import { ProgressBar } from '../app/ProgressBar';
import { durationLabel, t, type Language } from '../i18n/strings';

/** The finished steps and all steps, where the snapshot says both. */
function planCounts({ plan, work }: Snapshot) {
  const counts = plan ? { completed: plan.completed, total: plan.steps?.length } : work;
  if (!counts || !Number.isFinite(counts.completed) || !(counts.total! > 0)) return null;
  return { done: Math.min(Math.max(counts.completed, 0), counts.total!), total: counts.total! };
}

/**
 * How much is done, as the bar and the status show it. Of a plan it is the share of its amounts in whole percent, rounded down, with a part of
 * the bar for each step (ARCH-8). Work without a plan has its count.
 */
export function planShare(snapshot: Snapshot) {
  const { plan } = snapshot;
  const known = planCounts(snapshot);
  if (!known) return null;
  if (!plan) return { label: `${known.done}/${known.total}`, value: known.done, max: known.total };
  // With one wrong entry none is used. A step that covers no task has the amount one.
  const tasks = Array.isArray(plan.tasks) && plan.tasks.length === known.total && plan.tasks.every((entry) => count(entry) === entry)
    ? plan.tasks : Array<number>(known.total).fill(0);
  const parts = tasks.map((covered, index) => {
    const amount = Math.max(covered, 1);
    const done = index < known.done ? amount : index === known.done ? Math.min(count(plan.done), covered) : 0;
    return { tasks: covered, amount, done };
  });
  const sum = (of: 'amount' | 'done') => parts.reduce((total, part) => total + part[of], 0);
  // Multiplied first: 29 / 100 * 100 is less than 29.
  const percent = Math.floor((sum('done') * 100) / sum('amount'));
  return { label: `${percent}%`, value: percent, max: 100, parts };
}

const phases = { implementation: 'phaseImplementation', review: 'phaseReview', integration: 'phaseIntegration', verification: 'phaseVerification' } as const;

/** One line for each running delegated task, as "T12 review · 2/4". An entry with a phase this client does not know is left out. */
export function delegatedLines(lang: Language, { delegated }: Snapshot) {
  return (Array.isArray(delegated) ? delegated : []).flatMap(({ task, phase, completed, total }) =>
    Object.hasOwn(phases, phase) ? [`${task} ${t(lang, phases[phase as keyof typeof phases])} · ${completed}/${total}`] : []);
}

export function Plan({ lang, snapshot }: { lang: Language; snapshot: Snapshot }) {
  const { plan, work, check } = snapshot;
  const share = planShare(snapshot);
  const lines = delegatedLines(lang, snapshot);
  const delegated = lines.length > 0 && (
    <ul className="plan-delegated m-0 list-none pl-0 font-normal text-muted tabular-nums" role="list">
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
  );
  const current = Array.isArray(plan?.steps) && plan.completed < plan.steps.length;
  return (
    <section className="plan-panel" aria-label={t(lang, 'plan')}>
      <div className="plan-heading">
        <strong>{t(lang, 'plan')}</strong>
        {share && <span className="tabular-nums">{share.label}</span>}
      </div>
      {share && <ProgressBar label={t(lang, 'plan')} value={share.value} max={share.max} parts={share.parts} />}
      {Array.isArray(plan?.steps) && <ol className="plan-steps" role="list">{plan.steps.map((step, index) => {
        const state = index < plan.completed ? 'done' : index === plan.completed ? 'current' : 'later';
        const part = share?.parts?.[index];
        return (
          <li key={index} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="plan-mark" aria-hidden="true">{marks[state]}</span>
            <span className="plan-step-title">{step}</span>
            {part && part.tasks > 0 && <span className="plan-step-count tabular-nums">{part.done}/{part.tasks}</span>}
            {state === 'current' && delegated}
          </li>
        );
      })}</ol>}
      {!current && delegated}
      {work && <p>{t(lang, 'integrated')} {work.completed}/{work.total}</p>}
      {check && <p className="tabular-nums">{[
        check.task,
        t(lang, 'verification'),
        typeof check.index === 'number' && typeof check.total === 'number' && `${check.index}/${check.total}`,
        typeof check.elapsed === 'number' && durationLabel(lang, check.elapsed),
        typeof check.quiet === 'number' && `${t(lang, 'lastOutput')} ${durationLabel(lang, check.quiet)}`,
      ].filter(Boolean).join(' · ')}</p>}
    </section>
  );
}

const marks = { done: '✓', current: '●', later: '○' } as const;
