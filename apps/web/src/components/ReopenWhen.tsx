/** What would make a rejected record worth looking at again (`reopen_when` in `recordExtras` of GET /v1/me, ADR-0027). */
export function ReopenWhen({ id }: { id: string }) {
  return (
    <>
      <label htmlFor={id}>What would make it worth looking at again? (optional)</label>
      <input id={id} name="reopenWhen" maxLength={1000} />
    </>
  );
}
