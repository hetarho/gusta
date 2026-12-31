// The line above Yammy now that names the work of the other conversations of the room, and its sheet (WEB-71).
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { WorkRow } from '../../api/progress';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { useOtherWork } from './useOtherWork';

const phaseTexts = {
  implementation: 'workImplementation', review: 'workReview', integration: 'workIntegration',
  verification: 'workVerification', waiting: 'workWaiting', search: 'workSearch',
} as const satisfies Record<NonNullable<WorkRow['phase']>, string>;

const nameOf = (lang: Language, { title, conversation }: WorkRow) =>
  title?.trim() || t(lang, conversation === null ? 'workOutside' : 'newConversation');

/** The finished tasks out of all of them and the phase. What is not known is left out. */
const detailOf = (lang: Language, { finished, total, phase }: WorkRow) => [
  finished !== null && total !== null && `${finished}/${total}`,
  phase && t(lang, phaseTexts[phase]),
].filter(Boolean).join(' · ');

type Leads = {
  /** Shows a conversation of the room. Resolves to the reason when it cannot. */
  show: (conversation: string) => Promise<string | void>;
  /** Leads to the Progress tab of Status. */
  progress?: () => void;
};

function Line({ lang, rows, show, progress }: Leads & { lang: Language; rows: WorkRow[] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [first] = rows;
  const several = rows.length > 1;
  const detail = several ? '' : detailOf(lang, first);
  async function follow({ conversation }: WorkRow) {
    setOpen(false);
    setError(undefined);
    if (conversation === null) progress?.();
    else setError(await show(conversation) || undefined);
  }
  return (
    <>
      <div className="work-line">
        <button type="button" className="work-button" aria-haspopup={several ? 'dialog' : undefined}
          onClick={() => { if (several) setOpen(true); else void follow(first); }}>
          <span className="status-spinner" aria-hidden="true" />
          <span className="work-title">{nameOf(lang, first)}</span>
          {several && <span className="work-more">{` ${fill(t(lang, 'workMore'), { n: rows.length - 1 })}`}</span>}
          {detail && <span className="work-detail">{` ${detail}`}</span>}
          <Chevron direction="right" />
        </button>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      {open && createPortal(
        <Sheet title={t(lang, 'workOther')} close={() => setOpen(false)} dismissable>
          <ul className="yammy-runs">
            {rows.map((row, at) => {
              const about = detailOf(lang, row);
              return (
                <li key={row.conversation ?? `outside-${at}`}>
                  <button type="button" className="menu-row" onClick={() => void follow(row)}>
                    <span className="tab-mark" data-state="working" aria-hidden="true" />
                    <span className="menu-text">
                      <span className="yammy-run-focus">{nameOf(lang, row)}</span>
                      {about && <span className="menu-reason">{about}</span>}
                    </span>
                    <Chevron direction="right" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="chat-actions">
            <button type="button" onClick={() => setOpen(false)}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}

/**
 * Mount while the Chat view of a room is shown, around the conversation: each conversation has a chat of its own, and a
 * change of the tab must neither read again nor take the line away. `children` places the line.
 */
export function OtherWork({ lang, show, progress, children, ...read }: Leads & Parameters<typeof useOtherWork>[0] & {
  lang: Language; children: (line: ReactNode) => ReactNode;
}) {
  const rows = useOtherWork(read);
  // Without a row the line goes, and with it an open sheet.
  return children(rows.length > 0 && <Line lang={lang} rows={rows} show={show} progress={progress} />);
}
