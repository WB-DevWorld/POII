// ADR-0015 §4: read a very large JSON array (a full-account conversations.json) one element at a time, never
// holding the whole file. Pure: bytes in, elements out. It finds the top-level elements by tracking strings
// (with their escapes) and bracket depth, then JSON.parses each element on its own. Anything that is not a JSON
// array is refused; an element that does not parse is reported with its position, and reading goes on.
//
// ADR-0023 §8: the scan works on bytes, not on decoded text, so each element also comes out as the exact bytes it
// occupies in the stream, with where they start and end. Every character that structures JSON (brackets, braces,
// quotes, backslash, comma, whitespace) is one ASCII byte, and in UTF-8 no byte of a longer character is ever an
// ASCII byte, so finding the structure never needs the text decoded. Nothing is re-serialised: `bytes` is a copy of
// the stream from `byteStart` to `byteEnd`, whatever the file's spacing, key order, escapes or number spelling.

/**
 * One element: its position, the exact bytes it occupies (`byteStart` inclusive, `byteEnd` exclusive, counted from
 * the first byte of the stream, a byte-order mark included), its text as it stands in the file, and the parsed value
 * (or why it does not parse).
 */
export type ArrayElement = { index: number; bytes: Buffer; byteStart: number; byteEnd: number; text: string }
  & ({ value: unknown } | { error: string });

export class NotAJsonArray extends Error {}

/** Tab, line feed, vertical tab, form feed, carriage return, space. */
const isSpace = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_SQUARE = 0x5b;
const CLOSE_SQUARE = 0x5d;
const OPEN_CURLY = 0x7b;
const CLOSE_CURLY = 0x7d;
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf] as const;

export async function* jsonArrayElements(source: AsyncIterable<Uint8Array>, maxElementBytes = 512 * 1024 * 1024): AsyncGenerator<ArrayElement> {
  let started = false;
  let ended = false;
  let inElement = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let parts: Buffer[] = [];
  let partBytes = 0;
  let index = 0;
  /** Bytes of the stream before the current chunk. */
  let base = 0;
  let elementStart = 0;

  const emit = (whole: Buffer): ArrayElement => {
    // A bare value (a number, true, null) ends at the comma or bracket after it: the spaces before that are not part of it.
    let length = whole.length;
    while (length > 0 && isSpace(whole[length - 1]!)) length--;
    const bytes = length === whole.length ? whole : whole.subarray(0, length);
    const text = bytes.toString('utf8');
    const where = { index: index++, bytes, byteStart: elementStart, byteEnd: elementStart + length, text };
    try {
      return { ...where, value: JSON.parse(text) as unknown };
    } catch (error) {
      return { ...where, error: error instanceof Error ? error.message : String(error) };
    }
  };

  function* feed(chunk: Uint8Array): Generator<ArrayElement> {
    let start = inElement ? 0 : -1;
    const finish = function* (end: number): Generator<ArrayElement> {
      // Copied: the source may reuse its buffer for the next chunk.
      parts.push(Buffer.from(chunk.subarray(start, end)));
      const whole = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
      parts = [];
      partBytes = 0;
      inElement = false;
      start = -1;
      yield emit(whole);
    };
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i]!;
      if (ended) {
        if (!isSpace(b)) throw new NotAJsonArray('Unexpected content after the end of the JSON array');
        continue;
      }
      if (!started) {
        if (isSpace(b)) continue;
        // A UTF-8 byte-order mark, only as the very first three bytes of the stream.
        if (base + i < BYTE_ORDER_MARK.length && b === BYTE_ORDER_MARK[base + i]) continue;
        if (b !== OPEN_SQUARE) throw new NotAJsonArray('Expected a JSON array (the file should start with "[")');
        started = true;
        continue;
      }
      if (!inElement) {
        if (isSpace(b) || b === COMMA) continue;
        if (b === CLOSE_SQUARE) {
          ended = true;
          continue;
        }
        inElement = true;
        depth = 0;
        start = i;
        elementStart = base + i;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (b === BACKSLASH) escaped = true;
        else if (b === QUOTE) inString = false;
        continue;
      }
      if (b === QUOTE) {
        inString = true;
      } else if (b === OPEN_CURLY || b === OPEN_SQUARE) {
        depth++;
      } else if (b === CLOSE_CURLY || b === CLOSE_SQUARE) {
        if (depth === 0) {
          // A bare value (number, true, null …) right before the end of the array.
          yield* finish(i);
          ended = true;
          continue;
        }
        depth--;
        if (depth === 0) yield* finish(i + 1);
      } else if (b === COMMA && depth === 0) {
        yield* finish(i);
      }
    }
    if (inElement) {
      const rest = Buffer.from(chunk.subarray(start));
      parts.push(rest);
      partBytes += rest.length;
      if (partBytes > maxElementBytes) throw new NotAJsonArray(`One element is larger than ${maxElementBytes} bytes`);
    }
    base += chunk.length;
  }

  for await (const bytes of source) {
    if (bytes.length) yield* feed(bytes);
  }
  if (!started) throw new NotAJsonArray('The file is empty; expected a JSON array');
  if (!ended) throw new NotAJsonArray('The JSON array is not closed: the file looks cut off');
}
