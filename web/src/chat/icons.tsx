// The drawings of the input box, the tabs, the status and the toasts. They take the colour of their button and the size of --size-icon.
import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  );
}

export const ImageIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.5" />
    <path d="m4 18 5-4 3 2 4-4 5 5" />
  </Icon>
);

export const PageIcon = () => (
  <Icon><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10Zm0 0v7h7M8 14h8m-8 3h5" /></Icon>
);

export const MicrophoneIcon = () => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </Icon>
);

export const SendIcon = () => <Icon><path d="M12 20V4M5 11l7-7 7 7" /></Icon>;

export const StopIcon = () => <Icon><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></Icon>;

export const PlusIcon = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;

export const NewConversationIcon = PlusIcon;

export const CloseIcon = () => <Icon><path d="m6 6 12 12M18 6 6 18" /></Icon>;

/** Two sheets, one over the other. */
export const CopyIcon = () => (
  <Icon>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2" />
  </Icon>
);

/** A conversation. */
export const TalkIcon = () => <Icon><path d="M20 15a3 3 0 0 1-3 3h-6l-5 3.5V18a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3z" /></Icon>;

/** What opens beside the client. */
export const OpenIcon = () => <Icon><path d="M8 7h9v9M17 7 7 17" /></Icon>;

export const SparkIcon = () => <Icon><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" /></Icon>;

export const RaiseIcon = () => <Icon><path d="m6 15 6-6 6 6" /></Icon>;

/** What opens below its button. */
export const DownIcon = () => <Icon><path d="m6 9 6 6 6-6" /></Icon>;

/** To the end of the conversation. */
export const NewestIcon = () => <Icon><path d="M12 4v16M5 13l7 7 7-7" /></Icon>;

export const InfoIcon = () => <Icon><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></Icon>;

export const GlobeIcon = () => (
  <Icon><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9S14.500 18.500 12 21c-2.500-2.500-3.500-5.500-3.500-9S9.500 5.500 12 3z" /></Icon>
);

export const WarningIcon = () => <Icon><path d="M12 4 2.8 19.5h18.4zM12 10v4M12 17h.01" /></Icon>;
