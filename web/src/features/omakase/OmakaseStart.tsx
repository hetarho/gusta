// The lobby's button of Yammy Omakase and the sheet that starts one (WEB-68).
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toolName } from '../../api/accounts';
import {
  OMAKASE_DEFAULT_HOURS, OMAKASE_HOURS, OMAKASE_TEXT_LENGTH, omakasePath, readOmakaseRefusal, readOmakaseSheet, readOmakaseStarted,
  type OmakaseAgent, type OmakaseRefused, type OmakaseSheet, type OmakaseStart as StartBody, type OmakaseStarted,
} from '../../api/omakase';
import { HttpError, type Transport } from '../../api/transport';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';

/** How long a press waits for its answer before the sheet says that none came. */
export const START_WAIT_MS = 60_000;

export type OmakaseCalls = Pick<Transport, 'get' | 'post'>;

/** The button above the lobby's input box. It only opens the sheet, where a refusal stands. */
export function OmakaseStart({ lang, open }: { lang: Language; open: () => void }) {
  const about = useId();
  return (
    <div className="yammy-line">
      <button type="button" className="omakase-button" aria-haspopup="dialog" aria-describedby={about} onClick={open}>
        {t(lang, 'omakase')}
      </button>
      <span id={about} className="sr-only">{t(lang, 'omakaseDescription')}</span>
    </div>
  );
}

const REFUSALS = {
  value: 'omakaseRefusedValue', trusted: 'omakaseRefusedTrusted', agents: 'omakaseRefusedAgents',
  domain: 'omakaseRefusedDomain', changed: 'omakaseRefusedFailed', failed: 'omakaseRefusedFailed',
} as const satisfies Record<string, Key>;

/** Why it cannot start, with the next step. */
export function refusalText(lang: Language, { reason }: OmakaseRefused) {
  return t(lang, REFUSALS[reason]);
}

export function OthersAtWork({ lang, count }: { lang: Language; count: number }) {
  return count > 0 ? <p className="omakase-allows type-secondary">{fill(t(lang, 'omakaseOthersAtWork'), { n: count })}</p> : null;
}

/** Read only on appearance and reconnection, never on an answer press. */
export function useOthersAtWork(calls: Pick<OmakaseCalls, 'get'>, online: boolean, enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let current = true;
    if (enabled && online) {
      setCount(0);
      void calls.get(omakasePath).then(data => {
        if (current) setCount(readOmakaseSheet(data)?.atWork ?? 0);
      }).catch(() => { if (current) setCount(0); });
    }
    return () => { current = false; };
  }, [calls, online, enabled]);
  return count;
}

let pendingStart: { values: string; press: string } | null = null;

/** The same press can go through at once after these. The others stand until something else has changed. */
const canPressAgain = ({ reason }: OmakaseRefused) => reason === 'value' || reason === 'failed';

export const dayLabel = (lang: Language, hours: number) => fill(t(lang, hours < 24 ? 'omakaseHours' : hours === 24 ? 'omakaseDay' : 'omakaseDays'), { n: hours < 24 ? hours : hours / 24 });

/** The longest period, as a row of buttons. */
export function Period({ lang, choices, value, pick, disabled }: {
  lang: Language; choices: readonly number[]; value: number; pick: (hours: number) => void; disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled}>
      <legend>{t(lang, 'omakasePeriod')}</legend>
      <div className="period-rows">
        {([
          ['omakaseHoursRow', choices.filter((option) => option < 24)],
          ['omakaseDaysRow', choices.filter((option) => option >= 24)],
        ] as const).map(([label, options]) => options.length > 0 && (
          <div key={label} className="chat-actions setting-choices period-row" role="group" aria-label={t(lang, label)}>
            <span>{t(lang, label)}</span>
            {options.map((option) => (
              <button key={option} type="button" aria-pressed={option === value} onClick={() => pick(option)}>{dayLabel(lang, option)}</button>
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function Agents({ lang, agents }: { lang: Language; agents: OmakaseAgent[] }) {
  return (
    <section aria-label={t(lang, 'omakaseAgents')}>
      <p className="type-secondary text-muted">{t(lang, 'omakaseAgents')}</p>
      <ul className="omakase-agents">
        {agents.map(({ tool, ready }) => (
          <li key={tool} data-ready={ready}>{ready ? toolName(tool) : fill(t(lang, 'omakaseAgentNotNow'), { tool: toolName(tool) })}</li>
        ))}
      </ul>
      <p className="type-secondary text-muted">
        {fill(t(lang, 'omakaseAgentsReady'), { n: agents.filter(({ ready }) => ready).length })}
      </p>
    </section>
  );
}

/** Mounted while the sheet is open, so each opening reads anew what can start. */
export function OmakaseDialog({ lang, online, calls, direction, setDirection, started, close }: {
  lang: Language; online: boolean; calls: OmakaseCalls;
  /** Kept by the client, so that a closed sheet loses no words. */
  direction: string; setDirection: (text: string) => void;
  /** The server has made the project. */
  started: (made: OmakaseStarted) => void; close: () => void;
}) {
  const [sheet, setSheet] = useState<OmakaseSheet | null>(null);
  const [reading, setReading] = useState<'reading' | 'done' | 'failed'>('reading');
  const [hours, setHours] = useState(OMAKASE_DEFAULT_HOURS);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<OmakaseRefused | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const lastRead = useRef(0);
  // The press that waits for its answer. A ref, so that a second press before the next drawing sends nothing.
  const waiting = useRef<symbol | null>(null);
  const lastPress = useRef<symbol | null>(null);

  async function check() {
    const read = ++lastRead.current;
    const latest = () => mounted.current && read === lastRead.current;
    setReading('reading');
    try {
      const answer = readOmakaseSheet(await calls.get(omakasePath));
      if (!latest()) return;
      if (!answer) return setReading('failed');
      setSheet(answer);
      setRefused(answer.refusal && { reason: answer.refusal });
      setReading('done');
    } catch {
      if (latest()) setReading('failed');
    }
  }

  // The request may have been taken: what the server says now decides whether another press can start one.
  function loseAnswer(press: symbol) {
    if (!mounted.current || waiting.current !== press) return;
    waiting.current = null;
    setStarting(false);
    setError(t(lang, 'omakaseNoAnswer'));
    void check();
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!online) {
      if (waiting.current) loseAnswer(waiting.current);
    } else void check();
  }, [online]);

  const choices = sheet?.hours.length ? sheet.hours : OMAKASE_HOURS;
  const period = choices.includes(hours) ? hours : choices[0]!;
  const blocked = !online || starting || reading !== 'done' || Boolean(refused && !canPressAgain(refused));

  async function start() {
    if (blocked || waiting.current) return;
    const press = Symbol();
    waiting.current = lastPress.current = press;
    setStarting(true);
    setError(null);
    setRefused(null);
    const limit = setTimeout(() => loseAnswer(press), START_WAIT_MS);
    const words = direction.trim();
    const values = JSON.stringify([period, words, lang]);
    if (!pendingStart || pendingStart.values !== values) pendingStart = { values, press: crypto.randomUUID() };
    const id = pendingStart.press;
    const body: StartBody = { hours: period, ...(words ? { direction: words } : {}), language: lang, press: id };
    const answered = () => { if (pendingStart?.press === id) pendingStart = null; };
    // An answer that comes late still counts, unless another press followed.
    const settle = () => {
      if (!mounted.current || lastPress.current !== press) return false;
      waiting.current = null;
      setStarting(false);
      return true;
    };
    try {
      const data = await calls.post(omakasePath, body);
      answered();
      const made = readOmakaseStarted(data);
      if (!made) loseAnswer(press);
      else if (settle()) started(made);
    } catch (failure) {
      if (!(failure instanceof HttpError)) loseAnswer(press);
      else {
        answered();
        if (!settle()) return;
        // A read under way was asked before this answer.
        lastRead.current++;
        setReading('done');
        const reason = readOmakaseRefusal(failure.data);
        setRefused(reason ?? null);
        const serverWords = (failure.data as { error?: unknown } | null)?.error;
        setError(reason ? null : typeof serverWords === 'string' && serverWords.trim() ? serverWords : t(lang, 'omakaseStartError'));
      }
    } finally {
      clearTimeout(limit);
    }
  }

  const leave = () => { if (!starting) close(); };
  const readAgain = online && !starting && (reading === 'failed' || (reading === 'done' && refused && !canPressAgain(refused)));

  return createPortal(
    <Sheet title={t(lang, 'omakase')} close={leave} dismissable>
      <form onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <p className="type-secondary text-muted">{t(lang, 'omakaseDescription')}</p>
        {sheet && <Agents lang={lang} agents={sheet.agents} />}
        {!sheet && reading === 'reading' && <p role="status">{t(lang, 'checkingTools')}</p>}
        <Period lang={lang} choices={choices} value={period} pick={setHours} disabled={starting} />
        <label>
          {t(lang, 'omakaseDirection')}
          <textarea rows={3} maxLength={OMAKASE_TEXT_LENGTH} placeholder={t(lang, 'omakaseDirectionPlaceholder')} value={direction}
            readOnly={starting} onChange={({ target }) => setDirection(target.value.slice(0, OMAKASE_TEXT_LENGTH))} />
        </label>
        <p className="omakase-allows type-secondary">{t(lang, 'omakaseAllows')}</p>
        <OthersAtWork lang={lang} count={sheet?.atWork ?? 0} />
        {error && <p className="error" role="alert">{error}</p>}
        {refused && <p className="error" role="alert">{refusalText(lang, refused)}</p>}
        {reading === 'failed' && <p className="error" role="alert">{t(lang, 'omakaseReadError')}</p>}
        <div className="chat-actions">
          <button type="button" disabled={starting} onClick={leave}>{t(lang, 'cancel')}</button>
          {readAgain && <button type="button" onClick={() => void check()}>{t(lang, 'omakaseCheckAgain')}</button>}
          <PendingButton lang={lang} pending={starting} className="primary" disabled={blocked}>{t(lang, 'omakaseStart')}</PendingButton>
        </div>
      </form>
    </Sheet>, document.body);
}
