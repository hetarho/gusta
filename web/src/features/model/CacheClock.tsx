// How long the next message still reads the prompt cache, beside the model in the input box and in its sheet (WEB-65).
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { REDUCED_FADE, SURFACE_EASE } from '../../app/motion';
import type { PromptCache } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';

const MINUTE_MS = 60_000;
/** The warning colour starts when these minutes are shown, but never before this share of the lifetime is left. */
const SOON_MINUTES = 10;
const SOON_SHARE = 1 / 5;
const FADE = 0.2;
/** How often the time is read again. */
export const CACHE_READ_MS = 10_000;

export type CacheLeft = {
  /** Whole minutes left, and whole minutes since the last response. */
  minutes: number; since: number;
  /** What is left of the lifetime, from 1 to 0. */
  share: number;
  state: 'fresh' | 'soon' | 'expired';
};

/** Null where nothing is shown: past a lifetime that is only a least one, the cache may still be there. */
export function cacheLeft({ at, minutes: lifetime, least }: PromptCache, now: number): CacheLeft | null {
  // The device's clock can be behind the server's.
  const passed = Math.max(0, now - at);
  const left = Math.max(0, lifetime * MINUTE_MS - passed);
  if (!left && least) return null;
  const minutes = Math.floor(left / MINUTE_MS);
  return {
    minutes, since: Math.floor(passed / MINUTE_MS), share: left / (lifetime * MINUTE_MS),
    state: !left ? 'expired' : minutes <= SOON_MINUTES && left <= lifetime * MINUTE_MS * SOON_SHARE ? 'soon' : 'fresh',
  };
}

const timeWords = (lang: Language, count: number, unitDisplay: 'long' | 'narrow' = 'long', unit = 'minute') =>
  new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay, useGrouping: false }).format(count);

const wholeMinutes = (lang: Language, minutes: number) => minutes ? timeWords(lang, minutes) : t(lang, 'cacheUnderMinute');

function leftWords(lang: Language, { least }: PromptCache, { minutes, state }: CacheLeft) {
  if (state === 'expired') return t(lang, 'cacheExpired');
  return minutes && least ? fill(t(lang, 'cacheAbout'), { time: timeWords(lang, minutes) }) : wholeMinutes(lang, minutes);
}

/** What the control's accessible name says of it. */
export const cacheName = (lang: Language, cache: PromptCache, left: CacheLeft) => left.state === 'expired'
  ? t(lang, 'cacheNameExpired') : fill(t(lang, 'cacheName'), { time: leftWords(lang, cache, left) });

/** The ring and the minutes. The control's name has them in words. */
export function CacheClock({ lang, cache, left }: { lang: Language; cache?: PromptCache; left: CacheLeft | null }) {
  const reduced = useReducedMotion();
  const short = () => {
    if (left!.state === 'expired') return t(lang, 'cacheExpired');
    if (!left!.minutes) return t(lang, 'cacheUnderMinuteShort');
    const time = timeWords(lang, left!.minutes, 'narrow');
    return cache!.least ? fill(t(lang, 'cacheAboutShort'), { time }) : time;
  };
  return (
    // One that leaves takes no place, so the control's width changes at once.
    <AnimatePresence initial={false} mode="popLayout">
      {cache && left && (
        <motion.span key="cache" className="cache-clock tabular-nums" data-state={left.state} aria-hidden="true"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: reduced ? REDUCED_FADE : FADE, ease: SURFACE_EASE }}>
          <span className="cache-ring" style={{ '--cache-share': left.share } as React.CSSProperties} />
          {short()}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

export function CacheFacts({ lang, cache, left }: { lang: Language; cache: PromptCache; left: CacheLeft }) {
  const lifetime = cache.minutes % 60 ? timeWords(lang, cache.minutes) : timeWords(lang, cache.minutes / 60, 'long', 'hour');
  return (
    <div className="cache-facts">
      <dl className="tabular-nums">
        <div><dt>{t(lang, 'cacheTimeLeft')}</dt><dd>{leftWords(lang, cache, left)}</dd></div>
        <div><dt>{t(lang, 'cacheSince')}</dt><dd>{wholeMinutes(lang, left.since)}</dd></div>
        <div><dt>{t(lang, 'cacheLifetime')}</dt><dd>{cache.least ? fill(t(lang, 'cacheAtLeast'), { time: lifetime }) : lifetime}</dd></div>
      </dl>
      <p>{t(lang, cache.least ? 'cacheRuleLeast' : 'cacheRule')}</p>
    </div>
  );
}
