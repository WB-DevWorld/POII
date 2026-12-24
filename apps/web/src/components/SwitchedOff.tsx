/** The page of a feature this POII has not switched on (ADR-0027 §2). Nothing links to it meanwhile. */
export function SwitchedOff({ title }: { title: string }) {
  return (
    <section>
      <h1>{title}</h1>
      <p className="notice" data-testid="switched-off">
        This is switched off in this POII. The person who runs the server can switch it on.
      </p>
    </section>
  );
}
