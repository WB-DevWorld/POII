'use client';

// The parts of the Reader that come once for every mark: the tag after its words, the note under a message whose words
// wait for review, and its row in the panel's list. Plain links and words, ready from the server; nothing here runs.
//
// Client components for the page's weight, as Icon and MessageHead are: a page of a conversation being worked on has
// many marks, and the data React takes the page over with then carries each one's words and none of its elements. The
// class names come from the server too, so the Reader's whole stylesheet map stays out of the browser's script.

/** An address with every mention of a mark's id taken out: `|` stands for it, which a written address never holds. */
const at = (link: string, id: string) => link.replaceAll('|', id);

export function MarkTag({ c, id, link, kind, state, words, label, quiet }: {
  c: string; id: string; link: string; kind: string; state: string;
  /** The kind and the state in words; the state's are hidden where a note under the text says them. */
  words: readonly [string, string];
  label: string;
  quiet?: boolean;
}) {
  return (
    <a
      id={`mark-${id}`}
      className={c}
      {...(quiet ? { 'data-dimmed': 'true' } : {})}
      href={at(link, id)}
      aria-label={label}
      data-testid="mark-tag"
      data-evidence={id}
      data-kind={kind}
      data-state={state}
    >
      {words[0]}
      <span>{words[1]}</span>
    </a>
  );
}

export function WaitingNote({ c, words, act, id, link, title }: {
  c: string; words: string;
  /** What the button says; none when its card is open already. */
  act?: string; id: string; link: string; title: string;
}) {
  return (
    <div className={c} data-testid="waiting-note">
      <span>{words}</span>
      {act ? <a className="button secondary" href={at(link, id)} aria-label={`${act}: ${title}`}>{act}</a> : null}
    </div>
  );
}

export type MarkRow = { id: string; title: string; kind: string; state: string };

export function MarkRows({ rows, link, open, titleClass, tagsClass, kinds, states }: {
  rows: readonly MarkRow[]; link: string;
  /** The mark whose card is open. */
  open?: string;
  titleClass: string; tagsClass: string;
  /** For each kind here, its word and what it means; for each state, its word and the tag's class. */
  kinds: Record<string, readonly [string, string]>;
  states: Record<string, readonly [string, string]>;
}) {
  return rows.map(({ id, title, kind, state }) => (
    <li key={id}>
      <a className={titleClass} href={at(link, id)} aria-current={id === open ? 'true' : undefined}>{title}</a>
      <span className={tagsClass}>
        <span className="tag kind" data-code={kind} title={kinds[kind]?.[1]}>{kinds[kind]?.[0]}</span>
        <span className={states[state]?.[1]} data-code={state} data-state={state}>{states[state]?.[0]}</span>
      </span>
    </li>
  ));
}
