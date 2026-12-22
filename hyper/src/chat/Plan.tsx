import type { Plan as Snapshot } from './reduce';
import { t, type Language } from '../i18n/strings';

export function Plan({ lang, snapshot }: { lang: Language; snapshot: Snapshot }) {
  const { plan, work, check } = snapshot;
  const counts = plan ? { completed: plan.completed, total: plan.steps?.length } : work;
  const duration = (ms: number) => new Intl.NumberFormat(lang, { style: 'unit', unit: 'second' }).format(Math.floor(ms / 1000));
  return (
    <section className="chat-card" aria-label={t(lang, 'plan')}>
      <strong>{t(lang, 'plan')}</strong>
      {counts && Number.isFinite(counts.completed) && counts.total > 0 && (
        <progress aria-label={t(lang, 'plan')} value={counts.completed} max={counts.total} />
      )}
      {Array.isArray(plan?.steps) && <ol>{plan.steps.map((step, index) => (
        <li key={index} aria-current={index === plan.completed ? 'step' : undefined}>
          {index < plan.completed && <span aria-hidden="true">✓ </span>}{step}
        </li>
      ))}</ol>}
      {work && <p>{t(lang, 'integrated')} {work.completed}/{work.total}</p>}
      {check && <p>{[
        t(lang, 'verification'),
        typeof check.index === 'number' && typeof check.total === 'number' && `${check.index}/${check.total}`,
        typeof check.elapsed === 'number' && duration(check.elapsed),
        typeof check.quiet === 'number' && `${t(lang, 'lastOutput')} ${duration(check.quiet)}`,
      ].filter(Boolean).join(' · ')}</p>}
    </section>
  );
}
