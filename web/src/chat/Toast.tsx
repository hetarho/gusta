// A passing notice: a glass capsule over the top of the conversation. It takes no room in it. A warning that lasts does
// not stay over the text either: after a while it rests as a coin beside the status, and a press on the coin tells it again.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { REDUCED_FADE, SURFACE_EASE } from '../app/motion';
import { t, type Language } from '../i18n/strings';
import { InfoIcon, WarningIcon } from './icons';

/** Where the notices of a conversation stand: new ones, told again by a coin, and the coins. */
export type ToastPlaces = { top: HTMLElement | null; again: HTMLElement | null; coins: HTMLElement | null };
export const ToastPlace = createContext<ToastPlaces>({ top: null, again: null, coins: null });

/** How long a passing one stays, and how long a warning stays before it rests. */
export const TOAST_MS = 6000;
export const REST_MS = 8000;
/** A push upwards of this many CSS px sends a toast away. */
const PUSH = 24;

export function Toast({ lang, tone = 'info', passing = false, closable = false, told = false, resting = false, after = 0, extra, children }: {
  lang: Language; tone?: 'info' | 'caution';
  /** Leaves by itself. Without this it stays as long as it is drawn. */
  passing?: boolean;
  /** Can be sent away for good. */
  closable?: boolean;
  /** Another line on the page already says it to a screen reader. */
  told?: boolean;
  /** Lasts and is not urgent: it starts as its coin and covers nothing. */
  resting?: boolean;
  /** Milliseconds before it is shown: what is over sooner is not worth a word. */
  after?: number;
  /** Under the line, drawn in the capsule alone: a screen reader hears the line and not this. */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const places = useContext(ToastPlace);
  const reduced = useReducedMotion();
  const caution = tone === 'caution';
  const [at, move] = useState<'waiting' | 'top' | 'coin' | 'again' | 'gone'>(resting ? 'coin' : after ? 'waiting' : 'top');
  useEffect(() => {
    const next = at === 'waiting' ? [after, 'top'] as const
      : at === 'top' && passing ? [TOAST_MS, 'gone'] as const
        : at === 'top' && caution ? [REST_MS, 'coin'] as const : undefined;
    if (!next) return;
    const timer = setTimeout(() => move(next[1]), next[0]);
    return () => clearTimeout(timer);
  }, [at, after, passing, caution]);

  const away = closable || passing ? 'gone' : 'coin';
  const canLeave = closable || passing || caution;
  const capsule = (from: number) => (
    <motion.div key="toast" className="toast" data-tone={tone}
      initial={{ opacity: 0, ...(!reduced && { y: from, scale: 0.96 }) }} animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, ...(!reduced && { y: from, scale: 0.96 }) }}
      transition={{ duration: reduced ? REDUCED_FADE : 0.2, ease: SURFACE_EASE }}
      {...(from < 0 && canLeave && { drag: 'y' as const, dragSnapToOrigin: true, dragConstraints: { top: 0, bottom: 0 }, dragElastic: { top: 0.7, bottom: 0.1 },
        onDragEnd: (_event: unknown, { offset }: { offset: { y: number } }) => {
          if (offset.y < -PUSH) move(away);
        } })}>
      <span className="toast-mark">{caution ? <WarningIcon /> : <InfoIcon />}</span>
      <p role={told || resting ? undefined : 'status'}>{children}</p>
      {extra && <div className="toast-extra">{extra}</div>}
      {(closable || caution) && (
        <button type="button" className="toast-close" aria-label={t(lang, 'dismissNotice')} onClick={() => move(away)}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </motion.div>
  );
  const put = (place: HTMLElement | null, node: ReactNode) => place && createPortal(<AnimatePresence>{node}</AnimatePresence>, place);
  return (
    <>
      {resting && at !== 'gone' && <p className="sr-only" role="status">{children}</p>}
      {put(places.top, at === 'top' && capsule(-12))}
      {caution && put(places.again, at === 'again' && capsule(12))}
      {caution && put(places.coins, (at === 'coin' || at === 'again') && (
        <motion.button key="coin" type="button" className="toast-coin" aria-label={t(lang, 'showNotice')} aria-expanded={at === 'again'}
          initial={{ opacity: 0, ...(!reduced && { scale: 0.6 }) }} animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, ...(!reduced && { scale: 0.6 }) }} transition={{ duration: reduced ? REDUCED_FADE : 0.2, ease: SURFACE_EASE }}
          onClick={() => move(at === 'again' ? 'coin' : 'again')}>
          <WarningIcon />
        </motion.button>
      ))}
    </>
  );
}
