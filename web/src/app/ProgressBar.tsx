/**
 * A thin bar in the theme. Without a value it shows work of unknown length. With `parts` it has a groove for each of them, as wide as its
 * amount and filled as far as it is done, while `value` still tells the whole.
 */
export function ProgressBar({ label, value, max = 100, parts }: {
  label: string; value?: number; max?: number; parts?: { amount: number; done: number }[];
}) {
  const known = value === undefined ? undefined : Math.min(Math.max(value, 0), max);
  return (
    <div className="progress-bar" role="progressbar" aria-label={label} aria-valuenow={known}
      aria-valuemin={known === undefined ? undefined : 0} aria-valuemax={known === undefined ? undefined : max}>
      {(parts ?? [{ amount: max, done: known }]).map(({ amount, done }, index) => (
        <span key={index} className="progress-groove" style={{ flexGrow: amount }}>
          <span style={done === undefined ? undefined : { width: `${(done / amount) * 100}%` }} />
        </span>
      ))}
    </div>
  );
}
