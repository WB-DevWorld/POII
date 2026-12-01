// ADR-0015 §4: read a very large JSON array (a full-account conversations.json) one element at a time, never
// holding the whole file. Pure: bytes in, parsed elements out. It finds the top-level elements by tracking strings
// (with their escapes) and bracket depth, then JSON.parses each element on its own. Anything that is not a JSON
// array is refused; an element that does not parse is reported with its position, and reading goes on.

/** One element: its position, its exact text as it stands in the file, and the parsed value (or why it does not parse). */
export type ArrayElement = { index: number; text: string; value: unknown } | { index: number; text: string; error: string };

export class NotAJsonArray extends Error {}

const WS = /\s/;

export async function* jsonArrayElements(source: AsyncIterable<Uint8Array>, maxElementChars = 512 * 1024 * 1024): AsyncGenerator<ArrayElement> {
  const decoder = new TextDecoder('utf-8');
  let started = false;
  let ended = false;
  let inElement = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let parts: string[] = [];
  let partChars = 0;
  let index = 0;

  const emit = (text: string): ArrayElement => {
    const at = index++;
    try {
      return { index: at, text, value: JSON.parse(text) };
    } catch (error) {
      return { index: at, text, error: error instanceof Error ? error.message : String(error) };
    }
  };

  function* feed(chunk: string): Generator<ArrayElement> {
    let start = inElement ? 0 : -1;
    const finish = function* (end: number): Generator<ArrayElement> {
      parts.push(chunk.slice(start, end));
      const text = parts.join('').trim();
      parts = [];
      partChars = 0;
      inElement = false;
      start = -1;
      yield emit(text);
    };
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (ended) {
        if (!WS.test(ch)) throw new NotAJsonArray('Unexpected content after the end of the JSON array');
        continue;
      }
      if (!started) {
        if (WS.test(ch) || ch === '﻿') continue;
        if (ch !== '[') throw new NotAJsonArray('Expected a JSON array (the file should start with "[")');
        started = true;
        continue;
      }
      if (!inElement) {
        if (WS.test(ch) || ch === ',') continue;
        if (ch === ']') {
          ended = true;
          continue;
        }
        inElement = true;
        depth = 0;
        start = i;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{' || ch === '[') {
        depth++;
      } else if (ch === '}' || ch === ']') {
        if (depth === 0) {
          // A bare value (number, true, null …) right before the end of the array.
          yield* finish(i);
          ended = true;
          continue;
        }
        depth--;
        if (depth === 0) yield* finish(i + 1);
      } else if (ch === ',' && depth === 0) {
        yield* finish(i);
      }
    }
    if (inElement) {
      const rest = chunk.slice(start);
      parts.push(rest);
      partChars += rest.length;
      if (partChars > maxElementChars) throw new NotAJsonArray(`One element is larger than ${maxElementChars} characters`);
    }
  }

  for await (const bytes of source) {
    const text = decoder.decode(bytes, { stream: true });
    if (text) yield* feed(text);
  }
  const tail = decoder.decode();
  if (tail) yield* feed(tail);
  if (!started) throw new NotAJsonArray('The file is empty; expected a JSON array');
  if (!ended) throw new NotAJsonArray('The JSON array is not closed: the file looks cut off');
}
