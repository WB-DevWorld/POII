// ADR-0025 §3: one implementation of the place rules in the API (domain/place.ts). fixtures/place-agreement.json holds
// the places apps/api/src/file-reading/places.ts, the second implementation, gave just before it was removed: 9,661 spans
// over the text layers and maps POII reads from the invented PDF, Word, PowerPoint and Excel fixtures. domain/place.ts
// must give the same place on every one of them. The web's copy of the rules is checked against the same file
// (apps/web/test/file-parts.test.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { Place } from '@poii/contracts';
import { crossesSheets, placeOf, type MapPart } from '../src/domain/place.js';

/** A recorded place: the contract's Place, none, or a span from one sheet into another (which no passage may be). */
type Recorded = Place | null | 'invalid_span';
interface Document {
  name: string;
  mediaType: string;
  text: string;
  map: MapPart[];
  /** In the order of `spansOf`, as runs: [how many spans in a row, their place]. */
  places: Array<[number, Recorded]>;
}

const fixture = JSON.parse(readFileSync(new URL('../../../fixtures/place-agreement.json', import.meta.url), 'utf8')) as { documents: Document[] };

/**
 * The spans of a text, in the fixture's order (its `spans` says the rule): from each word (a run of characters that are
 * not white space), the spans to the end of the 1st to the 24th word from it; the first three also widened by one
 * character on each side, when both stay inside the text.
 */
function spansOf(text: string): Array<[number, number]> {
  const words = [...text.matchAll(/\S+/g)].map(m => [m.index, m.index + m[0].length] as const);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= 24 && i + n - 1 < words.length; n++) {
      const start = words[i]![0];
      const end = words[i + n - 1]![1];
      spans.push([start, end]);
      if (n <= 3 && start > 0 && end < text.length) spans.push([start - 1, end + 1]);
    }
  }
  return spans;
}

const expand = (runs: Document['places']): Recorded[] => runs.flatMap(([n, place]) => Array.from({ length: n }, () => place));

/** The place domain/place.ts gives, as the API refuses a span from one sheet into another before it asks for one. */
const kept = (d: Document, start: number, end: number): Recorded =>
  crossesSheets(d.map, start, end) ? 'invalid_span' : placeOf(d.map, d.text, start, end);

describe('one place implementation: domain/place.ts gives the places file-reading/places.ts gave', () => {
  for (const d of fixture.documents) {
    test(d.name, () => {
      const spans = spansOf(d.text);
      const recorded = expand(d.places);
      assert.equal(recorded.length, spans.length, 'one recorded place per span');
      const differ: string[] = [];
      spans.forEach(([start, end], i) => {
        const want = recorded[i]!;
        if (want !== null && want !== 'invalid_span') Place.parse(want);
        const got = kept(d, start, end);
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          differ.push(`[${start}, ${end}) ${JSON.stringify(d.text.slice(start, end).slice(0, 60))}: was ${JSON.stringify(want)}, is ${JSON.stringify(got)}`);
        }
      });
      assert.deepEqual(differ.slice(0, 20), [], `${differ.length} of ${spans.length} spans differ`);
    });
  }

  test('the fixture covers every kind of place, and a span no passage may be', () => {
    const all = fixture.documents.flatMap(d => expand(d.places));
    assert.equal(all.length, 9_661);
    assert.ok(all.includes('invalid_span'), 'a span from one sheet into another');
    const places = all.filter((p): p is Place => p !== null && p !== 'invalid_span');
    const has = (what: string, test: (p: Place) => boolean) => assert.ok(places.some(test), what);
    has('a span over several pages', p => p.kind === 'page' && p.to > p.from);
    has('a span over a page that is a picture', p => p.kind === 'page' && p.from === 2 && p.to === 4);
    has('a span in a slide’s notes', p => p.kind === 'slide' && p.notes);
    has('a span over several slides', p => p.kind === 'slide' && !p.notes && p.to > p.from);
    has('a block of cells', p => p.kind === 'sheet' && p.range.includes(':'));
    has('a cell of a hidden sheet', p => p.kind === 'sheet' && p.sheet === 'Rota');
    has('paragraphs under a heading', p => p.kind === 'paragraph' && p.heading !== null && p.to > p.from);
    has('a paragraph before any heading, or in a file with none', p => p.kind === 'paragraph' && p.heading === null);
  });

  test('where the two differed: a span of nothing but white space has the place of the part it lies in', () => {
    // places.ts gave such a span no place; domain/place.ts, which the API has used for every stored locator, names the
    // part, cell or paragraph it lies in, and none for the blank line between two parts. Only these spans differed, so
    // the fixture holds none of them.
    const pdf = fixture.documents.find(d => d.name.startsWith("PDF: READABLE['three-pages']"))!;
    const space = pdf.text.indexOf(' ');
    assert.deepEqual(kept(pdf, space, space + 1), { kind: 'page', from: 1, to: 1 });
    const gap = pdf.text.indexOf('\n\n');
    assert.equal(kept(pdf, gap, gap + 2), null);
  });
});
