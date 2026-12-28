// The room's menu button and the sheet that lists the room's actions (HYPER-43).
import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { NewConversationIcon, SparkIcon } from '../../chat/icons';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { DefaultsSheet } from '../defaults/DefaultsSheet';
import { usePastSheet } from '../conversations/PastSheet';
import { Inbox } from '../inbox/Inbox';
import { ProjectSettings } from '../settings/ProjectSettings';
import type { SettingActions } from '../../api/settings';
import type { DefaultActions, LearnedList } from '../../api/defaults';
import type { InboxActions, InboxKind, UnsavedEntries } from '../../api/inbox';
import type { Connection } from '../../api/transport';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  );
}

function Row({ icon, name, reason, mark, press }: {
  icon: ReactNode; name: string;
  /** Why the action cannot run now. */
  reason?: string;
  /** What waits for the owner behind the row. */
  mark?: string;
  press: () => void;
}) {
  const nameId = useId();
  const reasonId = useId();
  const markId = useId();
  return (
    <li>
      <button type="button" className="menu-row" aria-labelledby={nameId}
        aria-describedby={reason ? reasonId : mark ? markId : undefined}
        aria-disabled={reason ? true : undefined} onClick={() => { if (!reason) press(); }}>
        {icon}
        <span className="menu-text">
          <span id={nameId} className="menu-name">{name}</span>
          {reason && <span id={reasonId} className="menu-reason">{reason}</span>}
        </span>
        {mark && <span id={markId} className="menu-badge">{mark}</span>}
        <span className="chevron" aria-hidden="true">›</span>
      </button>
    </li>
  );
}

export function RoomMenu({ lang, external, newReason, startNew, settings, learned, inbox, yammyReason, openYammy, past }: {
  lang: Language;
  /** An external session changes no setting and reads no inbox (HYPER-32). */
  external: boolean;
  /** As the plus after the tabs, in reach from the room's other views too. */
  newReason?: string; startNew: () => void;
  /** The room's project settings. An external session never opens them. */
  settings: { project: string; online: boolean; actions: SettingActions; openSetting: (key: string) => void };
  /** The learned defaults and the candidates of the room's project (HYPER-56). An external session never lists them. */
  learned: { list?: LearnedList; actions: DefaultActions };
  /** The inbox of the room's project (HYPER-45). An external session never reads it. */
  inbox: {
    project: string; connection: Connection; actions: InboxActions; roomState?: string;
    waiting?: number; unsaved?: UnsavedEntries;
    /** Another part of the client asks for the sheet, at one kind or at all. `opened` takes the request back. */
    asked: InboxKind | 'all' | null; opened: () => void;
    /** Puts words into the input box of the open conversation and shows it. */
    quote: (text: string) => void;
  };
  yammyReason?: string; openYammy: () => void;
  past: Parameters<typeof usePastSheet>[0];
}) {
  const [open, setOpen] = useState<'menu' | 'projectSettings' | 'learnedDefaults' | 'inbox' | null>(null);
  const [inboxKind, setInboxKind] = useState<InboxKind>();
  const pastSheet = usePastSheet(past);
  const { project, connection, actions, roomState } = inbox;
  const waiting = external ? 0 : inbox.waiting ?? 0;
  // For the mark: read when the room is entered, when its state changes and after a lost connection.
  useEffect(() => {
    if (!external && connection === 'online') void actions.load(project, 'waiting');
  }, [external, connection, project, roomState]);
  useEffect(() => {
    if (!inbox.asked) return;
    if (!external) openInbox(inbox.asked === 'all' ? undefined : inbox.asked);
    inbox.opened();
  }, [inbox.asked]);
  function openInbox(kind?: InboxKind) {
    setInboxKind(kind);
    setOpen('inbox');
  }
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
          {waiting > 0 && (
            <motion.span className="menu-mark unread-dot absolute top-1 right-1" aria-hidden="true"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} />
          )}
        </AnimatePresence>
      </button>
      {/* Outside the view, which slides. Each sheet has its own key, so that one replaces the other. */}
      {open && createPortal(open === 'projectSettings' && !external ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <ProjectSettings lang={lang} {...settings}
            openSetting={(key) => leaveFor(() => settings.openSetting(key))()} />
          {closeButton}
        </Sheet>
      ) : open === 'learnedDefaults' && !external ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <DefaultsSheet lang={lang} project={project} online={connection === 'online'} {...learned} />
          {closeButton}
        </Sheet>
      ) : open === 'inbox' && !external ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <Inbox lang={lang} project={project} connection={connection} actions={actions} unsaved={inbox.unsaved}
            kind={inboxKind}
            quote={(text) => leaveFor(() => inbox.quote(text))()} />
          {closeButton}
        </Sheet>
      ) : open === 'menu' ? (
        <Sheet key="menu" title={t(lang, 'roomMenu')} close={close} dismissable>
          <ul className="space-y-1">
            <Row name={t(lang, 'newConversation')} icon={<NewConversationIcon />} reason={newReason} press={leaveFor(startNew)} />
            {!external && (
              <>
                <Row name={t(lang, 'projectSettings')} press={() => setOpen('projectSettings')}
                  icon={<Icon><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></Icon>} />
                <Row name={t(lang, 'learnedDefaults')} press={() => setOpen('learnedDefaults')}
                  icon={<Icon><path d="M5 4h14v17l-7-4-7 4z" /><path d="M9 10l2 2 4-4" /></Icon>} />
                <Row name={t(lang, 'inbox')} press={() => openInbox()}
                  mark={waiting ? fill(t(lang, 'inboxWaitingCount'), { n: waiting }) : undefined}
                  icon={<Icon><path d="M4 13l3-8h10l3 8v6H4z" /><path d="M4 13h5a3 3 0 0 0 6 0h5" /></Icon>} />
              </>
            )}
            <Row name={t(lang, 'yammyAction')} icon={<SparkIcon />} reason={yammyReason} press={leaveFor(openYammy)} />
            <Row name={t(lang, 'pastConversations')} press={leaveFor(pastSheet.start)}
              icon={<Icon><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></Icon>} />
          </ul>
          {closeButton}
        </Sheet>
      ) : null, document.body)}
      {pastSheet.sheet}
    </>
  );
}
