// One component per catalog part. Colours and typefaces are the tokens of theme.css.
import type { ReactNode } from 'react';
import type { PartName } from './bind';

export interface PartProps {
  props: Record<string, string>;
  /** The drawn children, in order. */
  children: ReactNode[];
  onAction: (request: string) => void;
  onLink: (target: string) => void;
  disabled: boolean;
}

const badgeTones: Record<string, string> = { normal: 'text-ink', accent: 'text-accent', warning: 'text-warning' };

export const PARTS: Record<PartName, (part: PartProps) => ReactNode> = {
  column: ({ children }) => <div className="flex min-w-0 flex-col gap-3">{children}</div>,
  row: ({ children }) => <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>,
  card: ({ children }) => <div className="min-w-0 space-y-3 rounded-xl border border-edge px-3 py-2">{children}</div>,
  heading: ({ props }) => <h2 className="min-w-0 text-title font-semibold wrap-anywhere">{props.text}</h2>,
  text: ({ props }) => (
    <p className={`max-w-(--measure) min-w-0 whitespace-pre-wrap wrap-anywhere ${props.tone === 'muted' ? 'text-muted' : ''}`}>{props.text}</p>
  ),
  badge: ({ props }) => (
    <span className={`w-fit min-w-0 rounded-lg bg-raised px-2 text-small wrap-anywhere ${badgeTones[props.tone ?? 'normal']}`}>{props.text}</span>
  ),
  divider: () => <hr className="w-full border-edge" />,
  list: ({ children }) => (
    <ul className="min-w-0 space-y-2">{children.map((child, index) => <li key={index}>{child}</li>)}</ul>
  ),
  button: ({ props, onAction, disabled }) => (
    <button type="button" className="primary w-fit min-w-(--size-target) wrap-anywhere" disabled={disabled}
      onClick={() => onAction(props.action!)}>{props.label}</button>
  ),
  link: ({ props, onLink }) => (
    <button type="button" className="w-fit min-w-(--size-target) rounded-lg px-2 text-left text-accent underline wrap-anywhere"
      onClick={() => onLink(props.target!)}>{props.label}</button>
  ),
};
