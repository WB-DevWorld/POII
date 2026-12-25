'use client';

// The line over a message in the Reader's text: who wrote it, at a glance (initials for a person, a spark for an
// assistant; steps 3 to 5) and in words, and when. The words come ready from the server, the full time in `full`.
//
// A client component for the page's weight, not for script: a page of a conversation has this line some twenty times,
// and the data React takes the page over with then carries its words and none of its elements (reading view, 100 KB).
import { Icon } from './Icon';
import s from './MessageHead.module.css';

export function MessageHead({ name, letters, at, when, full }: {
  name: string;
  /** The person's initials; none for an assistant. */
  letters?: string;
  /** When it was written, for a program, in short words and in full; none when the time was not recorded. */
  at?: string;
  when?: string;
  full?: string;
}) {
  return (
    <header className={s.head}>
      {letters ? (
        <span className={s.avatar} aria-hidden="true">{letters}</span>
      ) : (
        <span className={s.avatar} data-assistant="" aria-hidden="true">
          <Icon name="spark" />
        </span>
      )}
      <span className={s.speaker}>{name}</span>
      {at ? <time className={s.when} dateTime={at} title={full}>{when}</time> : <span className={s.when}>time not recorded</span>}
    </header>
  );
}
