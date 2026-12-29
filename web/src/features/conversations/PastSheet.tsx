// Every conversation of the lobby or of a room: its sheet and the button at the end of the tab line (WEB-40).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { pastConversations, pastNeedsOwner, type State } from '../../app/store';
import { roomStream } from '../../api/transport';
import { sizeLabel, type Workspace, type WorkspaceActions } from '../../api/workspaces';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { dayTimeLabel } from '../notices/day';
import { stateTexts, tabState, titleOf } from './Tabs';

/** How close to the end of the list the next page is asked for. */
const NEAR_END = 96;

type Past = {
  state: State; stream: string;
  /** Reads the list from its start, or with `more` its next page. */
  load: (more: boolean) => void;
  /** Shows a conversation, as a tab where one can be opened. It starts no session. */
  show: (id: string) => void;
  /** In a room: reads and removes its workspaces that hold work not landed (WEB-41). */
  workspaces?: WorkspaceActions;
};

const roomPrefix = roomStream('');
const HOUR = 60 * 60 * 1000;

/** How long ago the workspace was made, in the words of the language. */
function ageLabel(lang: Language, age: number | null) {
  if (age === null) return '';
  const hours = Math.floor(age / HOUR), relative = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
  return hours < 24 ? relative.format(-hours, 'hour') : relative.format(-Math.floor(hours / 24), 'day');
}

/** What has not landed: commits, changed files or both. */
function unlanded(lang: Language, { commits, dirty }: Workspace) {
  return [
    commits > 0 && fill(t(lang, 'workspaceCommits'), { n: commits }),
    dirty === null ? t(lang, 'workspaceFilesUnknown') : dirty > 0 && fill(t(lang, 'workspaceFiles'), { n: dirty }),
  ].filter(Boolean).join(', ');
}

/** The mark of a conversation whose workspace holds work not landed, and its removal after the owner's yes. */
function KeptWorkspace({ lang, title, workspace, disabled, remove }: {
  lang: Language; title: string; workspace: Workspace; disabled: boolean;
  /** Answers why it was not removed, '' without a reason from the server, or null when it is gone. */
  remove: () => Promise<string | null>;
}) {
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const lost = unlanded(lang, workspace);

  async function confirm() {
    setRemoving(true);
    setFailure(null);
    const refused = await remove();
    setRemoving(false);
    setAsking(false);
    setFailure(refused);
  }

  return (
    <div className="past-workspace space-y-2 px-2 pb-2 type-secondary">
      <p className="flex flex-wrap items-center gap-x-2 text-muted">
        <span className="past-workspace-mark">{t(lang, 'workspaceKept')}</span>
        {[sizeLabel(workspace.bytes), ageLabel(lang, workspace.age), lost].filter(Boolean).map((text) => <span key={text}>{text}</span>)}
      </p>
      {failure !== null && <p className="error" role="alert">{failure || t(lang, 'workspaceRemoveFailed')}</p>}
      {asking ? (
        <div className="setting-confirm" role="group" aria-label={t(lang, 'workspaceRemove')}>
          <p>{fill(t(lang, 'workspaceRemoveQuestion'), { title, lost })}</p>
          <div className="chat-actions">
            <button type="button" disabled={removing} onClick={() => setAsking(false)}>{t(lang, 'cancel')}</button>
            <button type="button" className="primary" disabled={removing || disabled} onClick={() => void confirm()}>
              {t(lang, 'workspaceRemoveYes')}
            </button>
          </div>
        </div>
      ) : (
        <div className="chat-actions">
          <button type="button" disabled={disabled} onClick={() => { setFailure(null); setAsking(true); }}>{t(lang, 'workspaceRemove')}</button>
        </div>
      )}
    </div>
  );
}

/** The sheet and what opens it, for the button at the end of the tab line and for the room's menu. */
export function usePastSheet({ state, stream, load, show, workspaces }: Past) {
  const { lang, connection } = state;
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const askedMore = useRef(false);
  const online = connection === 'online';
  const past = state.past[stream];
  const rows = open ? pastConversations(state, stream) : [];
  const project = workspaces && stream.startsWith(roomPrefix) ? stream.slice(roomPrefix.length) : null;
  // By conversation, the workspaces of the room as the server measured them when the sheet opened. null: not read.
  const [kept, setKept] = useState<Record<string, Workspace> | null | 'failed'>(null);
  const reads = useRef(0);

  async function readKept() {
    if (!project || !workspaces) return;
    const read = ++reads.current;
    const answer = await workspaces.load(project);
    if (read !== reads.current) return;
    setKept(answer.ok ? Object.fromEntries(answer.data.map((entry) => [entry.conversation, entry])) : 'failed');
  }

  async function removeKept(conversation: string) {
    const answer = await workspaces!.remove(project!, conversation);
    if (!answer.ok) return answer.refusal;
    setKept((known) => known && known !== 'failed' ? Object.fromEntries(Object.entries(known).filter(([id]) => id !== conversation)) : known);
    return null;
  }

  function request(more: boolean) {
    askedMore.current = more;
    load(more);
  }

  function loadNear() {
    const rowsBox = list.current;
    if (!rowsBox || !online || past?.state !== 'ready' || !past.next) return;
    if (rowsBox.scrollHeight - rowsBox.clientHeight - rowsBox.scrollTop <= NEAR_END) request(true);
  }

  // A page that does not fill the list brings no scroll event.
  useEffect(loadNear, [open, past?.state, past?.next]);

  function start() {
    setOpen(true);
    setKept(null);
    if (!online) return;
    request(false);
    void readKept();
  }

  // Outside the view, which slides and whose line folds away.
  const sheet = open && createPortal(
    <Sheet title={t(lang, 'pastConversations')} close={() => setOpen(false)} dismissable>
      {!online && <p role="status">{t(lang, connection)}</p>}
      {online && kept === 'failed' && past?.state !== 'unsupported' && <p className="error" role="alert">{t(lang, 'workspacesError')}</p>}
      <div ref={list} className="past-list max-h-[60dvh] space-y-1 overflow-y-auto" onScroll={loadNear}>
        {rows.length > 0 && (
          <ul className="space-y-1">
            {rows.map((record) => {
              const mark = tabState(state, record);
              const workspace = kept && kept !== 'failed' ? kept[record.id] : undefined;
              return (
                <li key={record.id}>
                  <button type="button" className="block w-full rounded-lg px-2 py-2 text-left -outline-offset-2 hover:bg-raised"
                    aria-current={record.id === state.places[stream]?.shown || undefined}
                    onClick={() => {
                      show(record.id);
                      setOpen(false);
                    }}>
                    <span className="past-title block truncate font-semibold">{titleOf(lang, record)}</span>
                    <span className="flex flex-wrap items-center gap-x-2 type-secondary text-muted">
                      <span className="past-time">{dayTimeLabel(lang, record.at)}</span>
                      {mark && (
                        <span className="past-state flex items-center gap-1">
                          <span className="tab-mark" data-state={mark} aria-hidden="true">{mark === 'question' && '?'}</span>
                          {t(lang, stateTexts[mark])}
                        </span>
                      )}
                    </span>
                  </button>
                  {workspace && (
                    <KeptWorkspace lang={lang} title={titleOf(lang, record)} workspace={workspace} disabled={!online}
                      remove={() => removeKept(record.id)} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {online && (past?.state === 'failed' ? (
          <>
            <p className="error" role="alert">{t(lang, 'pastError')}</p>
            <div className="chat-actions">
              <button type="button" onClick={() => request(askedMore.current)}>{t(lang, 'retry')}</button>
            </div>
          </>
        ) : past?.state === 'unsupported' ? <p className="empty-line">{t(lang, 'pastUnsupported')}</p>
          : past?.state !== 'ready' ? <p role="status">{t(lang, 'loading')}</p>
          : !rows.length && <p className="empty-line">{t(lang, 'pastEmpty')}</p>)}
      </div>
      <div className="chat-actions">
        <button type="button" onClick={() => setOpen(false)}>{t(lang, 'close')}</button>
      </div>
    </Sheet>, document.body);

  return { start, request, sheet };
}

export function PastConversations(props: Past) {
  const { state, stream } = props;
  const { lang } = state;
  const online = state.connection === 'online';
  const { start, request, sheet } = usePastSheet(props);
  const marked = pastNeedsOwner(state, stream);
  const label = t(lang, 'pastConversations');

  // The mark needs the closed conversations before the sheet is opened, also after the server was away.
  useEffect(() => { if (online) request(false); }, [online]);

  return (
    <div className="tab-end">
      <button type="button" className="tool relative -outline-offset-2" aria-haspopup="dialog"
        aria-label={marked ? `${label}, ${t(lang, 'pastNeedsOwner')}` : label}
        onClick={start}>
        <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
        </svg>
        <AnimatePresence initial={false}>
          {marked && (
            <motion.span className="past-mark unread-dot absolute top-1 right-1" aria-hidden="true"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} />
          )}
        </AnimatePresence>
      </button>
      {sheet}
    </div>
  );
}
