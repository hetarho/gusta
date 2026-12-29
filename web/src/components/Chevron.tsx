/** The sign that a row opens something or that a line unfolds (WEB-63). It takes the colour and the size of the text
 *  beside it, and a screen reader passes over it. */
export function Chevron({ direction }: { direction: 'right' | 'down' | 'up' }) {
  return (
    <svg className="chevron" data-direction={direction} width="1em" height="1em" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}
