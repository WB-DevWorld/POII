'use client';

// A page of Raw, line by line (components/RawExportViews.tsx). Each line is an element the stylesheet numbers; the pieces
// put together are exactly the text. A field's name is an <i> (the accent), a line holding words the reading view marks a
// <mark>, or, in a long line, only the words. Text all the way: nothing in the raw export is read as HTML.
//
// A client component for the page's weight, not for script: it is drawn in the HTML like the rest and works without
// JavaScript, and the data React takes the page over with then carries the text once and none of the lines' elements
// (some 100 bytes a line), which keeps Side by side within the reading view's 100 KB.
import { rawLines, type RawLine } from '@/lib/raw-lines';

/** A line of Raw: its field's name in the accent, or the quoted words in it. The pieces put together are the line. */
function Line({ line }: { line: RawLine }) {
  if (line.quoted) return <mark>{line.text}</mark>;
  const cut = line.words ?? line.key;
  if (!cut) return <span>{line.text}</span>;
  const [a, z] = cut;
  const piece = line.text.slice(a, z);
  return (
    <span>
      {line.text.slice(0, a)}
      {line.words ? <mark>{piece}</mark> : <i>{piece}</i>}
      {line.text.slice(z)}
    </span>
  );
}

export function RawLines({ text, quoted, midway }: { text: string; quoted: readonly string[]; midway: boolean }) {
  return rawLines(text, quoted, midway)?.map((line, i) => <Line key={i} line={line} />) ?? text;
}
