// The room's menu button and the sheet that lists what has no button of its own (WEB-43).
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { DefaultsSheet } from '../defaults/DefaultsSheet';
import { Inbox } from '../inbox/Inbox';
import { ProjectSettings } from '../settings/ProjectSettings';
import type { Answer } from '../../api/accounts';
import type { OmakaseDecision, OmakaseRecord } from '../../api/omakase';
import { DecisionList } from '../omakase/OmakaseRequest';
import type { SettingActions } from '../../api/settings';
import type { DefaultActions, LearnedList } from '../../api/defaults';
import type { InboxActions, InboxCounts } from '../../api/inbox';
import type { Connection } from '../../api/transport';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  );
}

function Row({ icon, name, badge, press }: { icon: ReactNode; name: string; badge?: string; press: () => void }) {
  return (
    <li>
      <button type="button" className="menu-row" onClick={press}>
        {icon}
        <span className="menu-text"><span className="menu-name">{name}</span></span>
        {badge && <span className="menu-badge">{badge}</span>}
        <Chevron direction="right" />
      </button>
    </li>
  );
}

export function RoomMenu({ lang, settings, learned, inbox, omakase }: {
  lang: Language;
  /** The room's project settings. */
  settings: { project: string; online: boolean; actions: SettingActions; openSetting: (key: string) => void };
  /** The learned defaults and the candidates of the room's project (WEB-56). */
  learned: { list?: LearnedList; actions: DefaultActions };
  /** The inbox of the room's project (WEB-45). */
  inbox: {
    project: string; connection: Connection; actions: InboxActions; roomState?: string;
    counts?: InboxCounts;
    /** Puts words into the input box of the open conversation and shows it. */
    quote: (text: string, alone?: boolean) => void;
    /** Tells what was refused once the sheet has closed. */
    late: (text: string) => void;
  };
  /** Reads the record of a project that the owner took over from its agents (WEB-70). None while they work. */
  omakase?: { read: (project: string) => Promise<Answer<OmakaseRecord>> };
}) {
  const [open, setOpen] = useState<'menu' | 'projectSettings' | 'learnedDefaults' | 'inbox' | 'omakaseDecisions' | null>(null);
  const [decisions, setDecisions] = useState<OmakaseDecision[]>([]);
  const { project, connection, actions, roomState } = inbox;
  // Level 1 is the owner's to judge, and a waiting entry stands still without an answer (WEB-43).
  const mustJudge = inbox.counts?.[1] ?? 0;
  const waiting = mustJudge > 0 || (inbox.counts?.waiting ?? 0) > 0;
  // For the mark and the row, whose counts every level's read carries: read when the room is entered, when its state changes and after a lost connection.
  useEffect(() => {
    if (connection === 'online') void actions.load(project, '1');
  }, [connection, project, roomState]);
  // Read with the menu: an ordinary project has none, and then no row says anything of them.
  const listed = open === 'menu';
  useEffect(() => {
    if (!listed || !omakase) return;
    let live = true;
    void omakase.read(project).then((answer) => {
      if (live) setDecisions(answer.ok && answer.data?.state === 'taken' ? answer.data.decisions : []);
    });
    return () => { live = false; };
  }, [listed, project, omakase]);
  const close = () => setOpen(null);
  // The menu leaves first, so the next sheet returns the focus to the menu button.
  const leaveFor = (action: () => void) => () => {
    close();
    action();
  };
  const closeButton = (
    <div className="chat-actions">
      <button type="button" onClick={close}>{t(lang, 'close')}</button>
    </div>
  );
  return (
    <>
      <button type="button" className="tool ml-auto relative" aria-haspopup="dialog"
        aria-label={waiting ? `${t(lang, 'roomMenu')}, ${t(lang, 'menuWaiting')}` : t(lang, 'roomMenu')}
        onClick={() => setOpen('menu')}>
        <Icon><path d="M4 6h16M4 12h16M4 18h16" /></Icon>
        <AnimatePresence initial={false}>
          {waiting && (
            <motion.span className="menu-mark unread-dot absolute top-1 right-1" aria-hidden="true"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} />
          )}
        </AnimatePresence>
      </button>
      {/* Outside the view, which slides. Each sheet has its own key, so that one replaces the other. */}
      {open && createPortal(open === 'projectSettings' ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <ProjectSettings lang={lang} {...settings}
            openSetting={(key) => leaveFor(() => settings.openSetting(key))()} />
          {closeButton}
        </Sheet>
      ) : open === 'learnedDefaults' ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <DefaultsSheet lang={lang} project={project} online={connection === 'online'} {...learned} />
          {closeButton}
        </Sheet>
      ) : open === 'inbox' ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <Inbox lang={lang} project={project} connection={connection} actions={actions}
            late={inbox.late}
            quote={(text, alone) => leaveFor(() => inbox.quote(text, alone))()} />
          {closeButton}
        </Sheet>
      ) : open === 'omakaseDecisions' ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <DecisionList lang={lang} decisions={decisions} />
          {closeButton}
        </Sheet>
      ) : open === 'menu' ? (
        <Sheet key="menu" title={t(lang, 'roomMenu')} close={close} dismissable>
          <ul className="space-y-1">
            <Row name={t(lang, 'projectSettings')} press={() => setOpen('projectSettings')}
              icon={<Icon><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></Icon>} />
            <Row name={t(lang, 'learnedDefaults')} press={() => setOpen('learnedDefaults')}
              icon={<Icon><path d="M5 4h14v17l-7-4-7 4z" /><path d="M9 10l2 2 4-4" /></Icon>} />
            <Row name={t(lang, 'inbox')} badge={mustJudge ? fill(t(lang, 'inboxMustJudge'), { n: mustJudge }) : undefined} press={() => setOpen('inbox')}
              icon={<Icon><path d="M4 13l3-8h10l3 8v6H4z" /><path d="M4 13h5a3 3 0 0 0 6 0h5" /></Icon>} />
            {omakase && decisions.length > 0 && <Row name={t(lang, 'omakaseDecisions')} press={() => setOpen('omakaseDecisions')}
              icon={<Icon><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></Icon>} />}
          </ul>
          {closeButton}
        </Sheet>
      ) : null, document.body)}
    </>
  );
}
