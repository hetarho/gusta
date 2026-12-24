import { clockLabel, t, type Language } from '../../i18n/strings';

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** The local day of an ISO time as today, yesterday or its date; '' when it cannot be read. */
export function dayLabel(lang: Language, at: string | undefined, now: Date) {
  const date = new Date(at ?? '');
  if (Number.isNaN(date.getTime())) return '';
  if (sameDay(date, now)) return t(lang, 'today');
  if (sameDay(date, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return t(lang, 'yesterday');
  return date.toLocaleDateString(lang, {
    month: 'long', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

export const timeLabel = (lang: Language, at: string | undefined) => clockLabel(lang, new Date(at ?? ''));
