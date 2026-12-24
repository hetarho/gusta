import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { t, type Language } from '../i18n/strings';

export function PendingButton({ pending, lang, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  pending: boolean; lang: Language; children: ReactNode;
}) {
  return <button {...props} aria-busy={pending || undefined} data-progress={`◌ ${t(lang, 'inProgress')}`}>
    <span className="pending-button-label" aria-hidden={pending || undefined}>{children}</span>
    {pending && <span className="pending-button-progress" role="status"><span aria-hidden="true" className="pending-button-mark">◌</span> {t(lang, 'inProgress')}</span>}
  </button>;
}
