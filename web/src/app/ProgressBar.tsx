/** A thin bar in the theme. Without a value it shows work of unknown length. */
export function ProgressBar({ label, value, max = 100 }: { label: string; value?: number; max?: number }) {
  const known = value === undefined ? undefined : Math.min(Math.max(value, 0), max);
  return (
    <div className="progress-bar" role="progressbar" aria-label={label} aria-valuenow={known}
      aria-valuemin={known === undefined ? undefined : 0} aria-valuemax={known === undefined ? undefined : max}>
      <span style={known === undefined ? undefined : { width: `${(known / max) * 100}%` }} />
    </div>
  );
}
