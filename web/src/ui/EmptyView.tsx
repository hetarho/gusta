/** A view with nothing in it yet: one line of a title on the lit wall and what will come. The views of a room share it. */
export function EmptyView({ line, hint }: { line: string; hint?: string }) {
  return (
    <section className="empty-talk">
      <p className="empty-line">{line}</p>
      {hint && <p>{hint}</p>}
    </section>
  );
}
