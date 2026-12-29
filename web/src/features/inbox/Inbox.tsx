// A project's inbox in its room (WEB-45): the owner chooses a level, reads one entry large and answers it. An answer is
// sent at the press and can be taken back until the sheet closes. What it does is the server's to say (ARCH-49).
import { useEffect, useId, useRef, useState } from 'react';
import {
  INBOX_LEVELS, INBOX_PAGE, type InboxActions, type InboxAnswer, type InboxCounts, type InboxEntry, type InboxLevel, type InboxLevelAnswer,
} from '../../api/inbox';
import type { Connection } from '../../api/transport';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { TabRow } from '../../ui/TabRow';
import { dayLabel } from '../notices/day';

const kinds = { waiting: 'inboxWaiting', parked: 'inboxParked', decided: 'inboxDecided', suggest: 'inboxSuggest' } as const;
const about = { 1: 'inboxAbout1', 2: 'inboxAbout2', 3: 'inboxAbout3', 4: 'inboxAbout4', none: 'inboxAboutNone' } as const;
/** The levels that one answer can cover. */
const WHOLE: InboxLevel[] = ['2', '3', '4'];

// What an answer does, by the answer, the kind and the outcome that the server names.
const effects: Partial<Record<string, Key>> = {
  'approve decided leave': 'inboxApproveLeave',
  'approve suggest request': 'inboxApproveSuggest',
  'approve parked request': 'inboxApproveGoOn',
  'approve waiting request': 'inboxApproveGoOn',
  'reject decided request': 'inboxRejectDecided',
  'reject suggest leave': 'inboxRejectSuggest',
  'reject parked request': 'inboxRejectOther',
  'reject waiting request': 'inboxRejectOther',
};
const rejected: Partial<Record<string, Key>> = { built: 'inboxRejectBuilt', 'not-built': 'inboxRejectNotBuilt' };

function effectOf(lang: Language, { kind, level, answers }: InboxEntry, answer: InboxAnswer) {
  const { outcome, built } = answers[answer];
  const does = t(lang, (answer === 'reject' && kind === 'decided' && outcome === 'request' && rejected[built ?? ''])
    || effects[`${answer} ${kind} ${outcome}`] || (outcome === 'leave' ? 'inboxLeaves' : 'inboxAsks'));
  return answer === 'approve' && level === '1' ? fill(t(lang, 'inboxAlone'), { does }) : does;
}

const levelName = (lang: Language, level: InboxLevel) => level === 'none' ? t(lang, 'inboxNoLevel') : fill(t(lang, 'inboxLevel'), { n: level });

// The record writes a day as YYMMDD.
function dayOf(lang: Language, date: string) {
  const [, year, month, day] = date.match(/^(\d\d)(\d\d)(\d\d)$/) ?? [];
  return year ? dayLabel(lang, `20${year}-${month}-${day}T00:00`, new Date()) : date;
}

type List = { entries: InboxEntry[]; next: string | null };
/** The entry that is shown, and its place for when it is gone. Without `id` it is the one that a read finds at that place. */
type Place = { id?: string; at: number };
/** `page`: the page after the last entry, which Next asked for. */
type Failure = { page: boolean; reason: string };
type Busy = InboxAnswer | 'next' | 'counts' | 'level' | 'undo';
/** What became of an answer. `about` names its level and its entry on every other level: it can come after the owner went on. */
type Said = { level: InboxLevel; about: string; text: string; error?: boolean };
/** An answer given in this sheet, with the place its entry had. Without `id` it covered the level. */
type Given = { answerId: string; level: InboxLevel; about: string } & Place;

const START: Place = { at: 0 };
const firstOf = (counts: InboxCounts) => INBOX_LEVELS.find((name) => counts[name] > 0) ?? '1';
const indexIn = (entries: InboxEntry[], { id, at }: Place) => {
  const found = entries.findIndex((entry) => entry.id === id);
  return found < 0 ? Math.max(0, Math.min(at, entries.length - 1)) : found;
};
/** One row for each id: an entry can come twice when the inbox changed between two pages. */
const joined = (shown: InboxEntry[], more: InboxEntry[]) => {
  const known = new Set(shown.map(({ id }) => id));
  return [...shown, ...more.filter(({ id }) => !known.has(id))];
};

function Entry({ lang, entry }: { lang: Language; entry: InboxEntry }) {
  const { level, kind, refs, date } = entry;
  return (
    <article className="chat-card inbox-entry">
      <p className={`type-secondary font-semibold ${level === '1' ? 'text-warning' : 'text-accent'}`}>{levelName(lang, level)}</p>
      {level === 'none' ? <p>{entry.text}</p> : (
        <>
          <p className="type-heading-3">{entry.why}</p>
          <p><strong>{t(lang, 'inboxResult')}</strong> {entry.result}</p>
          <div>
            <p className="type-secondary font-semibold text-muted">{t(lang, 'inboxDetail')}</p>
            <p>{entry.detail}</p>
          </div>
        </>
      )}
      <p className="type-secondary text-muted">{[refs.join(' '), t(lang, kinds[kind]), dayOf(lang, date)].filter(Boolean).join(' · ')}</p>
    </article>
  );
}

export function Inbox({ lang, project, connection, actions, quote, late }: {
  lang: Language;
  project: string;
  connection: Connection;
  actions: InboxActions;
  /** Closes the sheet and puts the words into the input box of the open conversation, `alone` as a message of their own. */
  quote: (text: string, alone?: boolean) => void;
  /** Tells on the page what was refused after the sheet had closed. */
  late: (text: string) => void;
}) {
  const online = connection === 'online';
  const id = useId();
  // Null until the counts say which level is the first that holds an entry.
  const [chosen, setChosen] = useState<InboxLevel | null>(null);
  // For a read that ends after the owner went on.
  const current = useRef<InboxLevel | null>(null);
  const choose = (which: InboxLevel) => setChosen(current.current = which);
  const level = chosen ?? '1';
  // What was read, by level. A failed read leaves it as it is.
  const [lists, setLists] = useState<Partial<Record<InboxLevel, List>>>({});
  const [places, setPlaces] = useState<Partial<Record<InboxLevel, Place>>>({});
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  // By level: a read of another level can fail later.
  const [failures, setFailures] = useState<Partial<Record<InboxLevel, Failure>>>({});
  const [busy, setBusy] = useState<Busy | null>(null);
  const [planned, setPlan] = useState<InboxLevelAnswer & { level: InboxLevel } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [given, setGiven] = useState<Given[]>([]);
  const root = useRef<HTMLDivElement>(null);
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const newest = useRef<Partial<Record<InboxLevel, number>>>({});
  const counted = useRef(0);

  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);

  const list = lists[level];
  const entries = list?.entries ?? [];
  const place = places[level] ?? START;
  const at = indexIn(entries, place);
  // The place after the last entry that was read waits for its page.
  const unread = !place.id && place.at >= entries.length && Boolean(list?.next);
  const entry = unread ? undefined : entries[at] as InboxEntry | undefined;

  /** One page after `shown`. Undefined when it was not read or a newer read of the level was asked for. */
  async function page(which: InboxLevel, request: number, shown?: List, following = false) {
    const answer = await actions.load(project, which, shown?.next ?? undefined);
    if (newest.current[which] !== request) return undefined;
    if (!answer.ok) {
      setFailures((all) => ({ ...all, [which]: { page: following, reason: answer.refusal } }));
      return undefined;
    }
    if (request > counted.current) {
      counted.current = request;
      setCounts(answer.data.counts);
      // The tab without a level goes with its last entry. A read from before a newer one does not decide that.
      if (current.current === 'none' && !answer.data.counts.none && request === asked.current) {
        show(firstOf(answer.data.counts));
        root.current?.focus({ preventScroll: true });
      }
    }
    return { counts: answer.data.counts, list: { entries: joined(shown?.entries ?? [], answer.data.entries), next: answer.data.next } };
  }
  const begin = (which: InboxLevel) => {
    setFailures((all) => ({ ...all, [which]: undefined }));
    return newest.current[which] = ++asked.current;
  };

  /** Reads a level from its newest entry on, as far as `place`. */
  async function load(which: InboxLevel, place: Place) {
    const request = begin(which);
    // One page more for an entry that newer ones moved on.
    const short = (rows: InboxEntry[]) => place.id ? !rows.some(({ id }) => id === place.id) && rows.length <= place.at + INBOX_PAGE : rows.length <= place.at;
    let read = await page(which, request);
    while (read?.list.next && short(read.list.entries)) {
      const before = read.list.entries.length;
      read = await page(which, request, read.list);
      if (read?.list.entries.length === before) break;
    }
    if (!read) return undefined;
    const { list: whole } = read;
    setLists((all) => ({ ...all, [which]: whole }));
    // Held by its id, so that what a later read adds before it never takes its place under a press.
    setPlaces((all) => all[which]?.id ? all : { ...all, [which]: { id: whole.entries[indexIn(whole.entries, place)]?.id, at: indexIn(whole.entries, place) } });
    return read.counts;
  }

  async function open() {
    const read = await load('1', START);
    if (!read) return;
    const first = firstOf(read);
    choose(first);
    if (first !== '1') await load(first, START);
  }

  const again = () => chosen ? load(chosen, places[chosen] ?? START) : open();
  useEffect(() => { if (online) void again(); }, [project, online]);

  function show(which: InboxLevel) {
    choose(which);
    setPlan(null);
    if (online) void load(which, places[which] ?? START);
  }

  function move(to: number, rows = entries) {
    setPlan(null);
    setSaid(null);
    if (rows[to]) setPlaces((all) => ({ ...all, [level]: { id: rows[to].id, at: to } }));
  }

  async function forward() {
    if (busy) return;
    if (entries[at + 1] || !list?.next) return move(at + 1);
    setBusy('next');
    const read = await page(level, begin(level), list, true);
    setBusy(null);
    if (!read) return;
    setLists((all) => ({ ...all, [level]: read.list }));
    move(at + 1, read.list.entries);
  }

  const aboutEntry = (row: InboxEntry) => `${levelName(lang, row.level)} · ${row.why || row.text}`;
  function refused(key: Key, reason: string, of: InboxLevel, about: string) {
    const text = [t(lang, key), reason].filter(Boolean).join(' ');
    if (closed.current) late(`${about} — ${text}`);
    else setSaid({ level: of, about, error: true, text });
  }

  async function answer(row: InboxEntry, which: InboxAnswer) {
    if (busy) return;
    setBusy(which);
    setPlan(null);
    setSaid(null);
    const sent = await actions.answer(project, row.id, which);
    setBusy(null);
    if (!sent.ok) {
      refused('inboxNotAnswered', sent.refusal, level, aboutEntry(row));
      // Without an answer of the server it may have been taken all the same.
      if (!sent.status) void again();
      return;
    }
    const rest = entries.filter((other) => other.id !== row.id);
    // The last entry that was read is not the last of the level: the read after the answer brings the next one.
    const next = { id: (rest[at] ?? (list?.next ? undefined : rest.at(-1)))?.id, at };
    setLists((all) => {
      const shown = all[level];
      return shown ? { ...all, [level]: { ...shown, entries: shown.entries.filter((other) => other.id !== row.id) } } : all;
    });
    setPlaces((all) => ({ ...all, [level]: next }));
    const { answerId, already } = sent.data;
    if (answerId) setGiven((all) => [...all, { answerId, level, about: aboutEntry(row), id: row.id, at }]);
    if (already) setSaid({ level, about: aboutEntry(row), text: t(lang, 'inboxElsewhere') });
    void load(level, next);
  }

  async function askLevel() {
    if (busy) return;
    setBusy('counts');
    setSaid(null);
    const answered = await actions.approveLevel(project, level);
    setBusy(null);
    if (answered.ok) setPlan({ ...answered.data, level });
    else setSaid({ level, about: levelName(lang, level), error: true, text: answered.refusal || t(lang, 'inboxUnread') });
  }

  async function approveLevel(ids: string[]) {
    if (busy) return;
    setBusy('level');
    const answered = await actions.approveLevel(project, level, ids);
    setPlan(null);
    root.current?.focus({ preventScroll: true });
    if (answered.ok) {
      const { answerId, skipped } = answered.data;
      if (answerId) setGiven((all) => [...all, { answerId, level, about: levelName(lang, level), at: 0 }]);
      if (skipped) setSaid({ level, about: levelName(lang, level), text: fill(t(lang, 'inboxSkipped'), { n: skipped }) });
      setPlaces((all) => ({ ...all, [level]: START }));
      await load(level, START);
    } else {
      refused('inboxNotAnswered', answered.refusal, level, levelName(lang, level));
      if (!answered.status) await again();
    }
    setBusy(null);
  }

  async function takeBack() {
    const last = given.at(-1);
    if (busy || !last) return;
    setBusy('undo');
    setPlan(null);
    setSaid(null);
    const undone = await actions.undo(project, last.answerId);
    if (undone.ok || 'final' in undone && undone.final) {
      setGiven((all) => all.filter((each) => each !== last));
      if (given.length === 1) root.current?.focus({ preventScroll: true });
    }
    if (undone.ok) {
      const back = { id: last.id, at: last.at };
      choose(last.level);
      setPlaces((all) => ({ ...all, [last.level]: back }));
      await load(last.level, back);
    } else refused('inboxNotUndone', undone.refusal, last.level, last.about);
    setBusy(null);
  }

  function inChat(row: InboxEntry) {
    quote([`Inbox ${row.id} · ${levelName(lang, row.level)}`, ...(row.level === 'none' ? [row.text] : [row.why, row.result, row.detail])].join('\n'));
  }

  const last = given.at(-1);
  const failed = failures[level];
  const plan = planned?.level === level ? planned : null;
  const shut = entry && entry.answers.approve.outcome === 'refused' && entry.answers.reject.outcome === 'refused';
  const reason = shut && t(lang, entry.answers.approve.reason === 'until-command' ? 'inboxUntil' : 'inboxNoAnswer');
  const describedBy = [!online && `${id}-offline`, entry && `${id}-does`].filter(Boolean).join(' ') || undefined;
  // One request at a time. The pressed button stays enabled, so that the focus stays on it.
  const off = (own: Busy) => !online || busy !== null && busy !== own;
  const choice = (row: InboxEntry, which: InboxAnswer, name: Key, className?: string) => (
    <PendingButton type="button" className={className} lang={lang} pending={busy === which} aria-describedby={describedBy}
      disabled={off(which) || row.answers[which].outcome === 'refused'} onClick={() => void answer(row, which)}>{t(lang, name)}</PendingButton>
  );

  return (
    <div ref={root} className="inbox" tabIndex={-1}>
      {!online && <p id={`${id}-offline`} role="status">{t(lang, connection)}</p>}
      {chosen && counts && (
        <>
          <TabRow id={id} label={t(lang, 'inboxLevels')} className="mb-0" oneLine chosen={level} choose={show}
            // An entry taken back opens its tab before the read that counts it.
            tabs={INBOX_LEVELS.filter((name) => name !== 'none' || counts.none > 0 || level === 'none')
              .map((name) => ({ name, text: `${levelName(lang, name)} ${counts[name]}` }))} />
          <div className="inbox-line type-secondary">
            <p className="min-w-0 flex-1">{t(lang, about[level])}</p>
            {WHOLE.includes(level) && entry && (
              <div className="chat-actions shrink-0">
                <PendingButton type="button" lang={lang} pending={busy === 'counts'} disabled={off('counts')} aria-describedby={online ? undefined : `${id}-offline`}
                  onClick={() => void askLevel()}>{t(lang, 'inboxApproveAll')}</PendingButton>
              </div>
            )}
          </div>
        </>
      )}
      <div key={`${level} ${entry?.id}`} className="inbox-list" id={`${id}-view`} role={chosen ? 'tabpanel' : undefined}
        aria-labelledby={chosen ? `${id}-${level}` : undefined}>
        {entry && <Entry lang={lang} entry={entry} />}
        {!entry && !failed && online && (chosen && list && !list.next ? <p className="empty-line">{t(lang, 'inboxEmpty')}</p>
          : <p role="status">{t(lang, 'loading')}</p>)}
      </div>
      <div className="inbox-foot">
        {failed && (
          <div className="chat-actions">
            <p className="error" role="alert">{failed.reason || t(lang, 'inboxUnread')}</p>
            <button type="button" disabled={!online || busy !== null} onClick={() => void (failed.page && entry ? forward() : again())}>{t(lang, 'retry')}</button>
          </div>
        )}
        {said && (
          <div className="chat-actions inbox-line">
            <p className={`min-w-0 flex-1${said.error ? ' error' : ''}`} role={said.error ? 'alert' : 'status'}>
              {said.level === level ? said.text : `${said.about} — ${said.text}`}
            </p>
            <button type="button" onClick={() => {
              setSaid(null);
              root.current?.focus({ preventScroll: true });
            }}>{t(lang, 'dismissNotice')}</button>
          </div>
        )}
        {plan ? (
          <>
            <p role="status">{fill(t(lang, plan.leave + plan.requests ? 'inboxPlan' : 'inboxPlanNone'),
              { leave: plan.leave, requests: plan.requests, stay: plan.stay })}</p>
            <div className="chat-actions">
              {plan.leave + plan.requests > 0 && (
                <PendingButton type="button" className="primary" lang={lang} pending={busy === 'level'} disabled={off('level')}
                  onClick={() => void approveLevel(plan.ids)}>{t(lang, 'inboxPlanYes')}</PendingButton>
              )}
              <button type="button" disabled={busy !== null} onClick={() => {
                setPlan(null);
                root.current?.focus({ preventScroll: true });
              }}>{t(lang, 'cancel')}</button>
            </div>
          </>
        ) : entry && (
          <>
            <div id={`${id}-does`} className="type-secondary">
              {reason ? <p>{reason}</p> : (['approve', 'reject'] as const).map((which) => (
                <p key={which}><strong>{t(lang, which === 'approve' ? 'inboxApprove' : 'inboxReject')}</strong>: {effectOf(lang, entry, which)}</p>
              ))}
            </div>
            <div className="chat-actions">
              {choice(entry, 'approve', 'inboxApprove', 'primary')}
              {choice(entry, 'reject', 'inboxReject')}
              <button type="button" onClick={() => inChat(entry)}>{t(lang, 'inboxInChat')}</button>
            </div>
          </>
        )}
        {entry && counts && (
          <div className="chat-actions inbox-line">
            <button type="button" disabled={busy !== null || at === 0} onClick={() => move(at - 1)}>{t(lang, 'inboxPrevious')}</button>
            <span className="tabular-nums" aria-live="polite">{at + 1} / {counts[level]}</span>
            <PendingButton type="button" lang={lang} pending={busy === 'next'}
              disabled={entries[at + 1] ? busy !== null : !list?.next || off('next')} onClick={() => void forward()}>{t(lang, 'inboxNext')}</PendingButton>
          </div>
        )}
        {last && (
          <div className="chat-actions">
            <PendingButton type="button" lang={lang} pending={busy === 'undo'} disabled={off('undo')} onClick={() => void takeBack()}>
              {last.id ? t(lang, 'inboxTakeBack') : fill(t(lang, 'inboxTakeBackLevel'), { n: last.level })}
            </PendingButton>
          </div>
        )}
        {counts && counts.requests > 0 && (
          <div className="chat-actions inbox-line">
            <p>{fill(t(lang, 'inboxRequests'), { n: counts.requests })}</p>
            <button type="button" onClick={() => quote(t(lang, 'inboxPlanningText'), true)}>{t(lang, 'inboxPlanning')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
