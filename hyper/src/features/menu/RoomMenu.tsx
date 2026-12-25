// The room's one header button and the sheet that lists the room's actions (HYPER-43).
import { useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NewConversationIcon, SparkIcon } from '../../chat/icons';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { usePastSheet } from '../conversations/PastSheet';
import { ProjectSettings } from '../settings/ProjectSettings';
import type { SettingActions } from '../../api/settings';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  );
}

function Row({ icon, name, reason, press }: {
  icon: ReactNode; name: string;
  /** Why the action cannot run now. */
  reason?: string;
  press: () => void;
}) {
  const nameId = useId();
  const reasonId = useId();
  return (
    <li>
      <button type="button" className="menu-row" aria-labelledby={nameId} aria-describedby={reason ? reasonId : undefined}
        aria-disabled={reason ? true : undefined} onClick={() => { if (!reason) press(); }}>
        {icon}
        <span className="menu-text">
          <span id={nameId} className="menu-name">{name}</span>
          {reason && <span id={reasonId} className="menu-reason">{reason}</span>}
        </span>
        <span className="chevron" aria-hidden="true">›</span>
      </button>
    </li>
  );
}

export function RoomMenu({ lang, external, settings, newReason, startNew, yammyReason, openYammy, past }: {
  lang: Language;
  /** An external session changes no setting and reads no inbox (HYPER-32). */
  external: boolean;
  /** The room's project settings. An external session never opens them. */
  settings: { project: string; online: boolean; actions: SettingActions; openSetting: (key: string) => void };
  newReason?: string; startNew: () => void;
  yammyReason?: string; openYammy: () => void;
  past: Parameters<typeof usePastSheet>[0];
}) {
  const [open, setOpen] = useState<'menu' | 'projectSettings' | 'inbox' | null>(null);
  const pastSheet = usePastSheet(past);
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
      <button type="button" className="tool ml-auto" aria-label={t(lang, 'roomMenu')} aria-haspopup="dialog"
        onClick={() => setOpen('menu')}>
        <Icon><path d="M4 6h16M4 12h16M4 18h16" /></Icon>
      </button>
      {/* Outside the view, which slides. Each sheet has its own key, so that one replaces the other. */}
      {open && createPortal(open === 'projectSettings' && !external ? (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <ProjectSettings lang={lang} {...settings}
            openSetting={(key) => leaveFor(() => settings.openSetting(key))()} />
          {closeButton}
        </Sheet>
      ) : open === 'menu' ? (
        <Sheet key="menu" title={t(lang, 'roomMenu')} close={close} dismissable>
          <ul className="space-y-1">
            {!external && (
              <>
                <Row name={t(lang, 'projectSettings')} press={() => setOpen('projectSettings')}
                  icon={<Icon><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></Icon>} />
                <Row name={t(lang, 'inbox')} press={() => setOpen('inbox')}
                  icon={<Icon><path d="M4 13l3-8h10l3 8v6H4z" /><path d="M4 13h5a3 3 0 0 0 6 0h5" /></Icon>} />
              </>
            )}
            <Row name={t(lang, 'yammyAction')} icon={<SparkIcon />} reason={yammyReason} press={leaveFor(openYammy)} />
            <Row name={t(lang, 'newConversation')} icon={<NewConversationIcon />} reason={newReason} press={leaveFor(startNew)} />
            <Row name={t(lang, 'pastConversations')} press={leaveFor(pastSheet.start)}
              icon={<Icon><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></Icon>} />
          </ul>
          {closeButton}
        </Sheet>
      ) : (
        <Sheet key={open} title={t(lang, open)} close={close} dismissable>
          <p>{t(lang, 'notAvailableYet')}</p>
          {closeButton}
        </Sheet>
      ), document.body)}
      {pastSheet.sheet}
    </>
  );
}
