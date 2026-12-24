// ADR-0029: sentences of a meeting that word a decision ("we decided to …", "let's go with …"). Pure, a fixed list of
// English phrases, no AI. It finds wording, not truth: each hit only becomes a candidate that a person confirms or
// rejects. Questions and denials ("we haven't decided") are left out.
import { readingLayout } from '../reading-layout.js';

export interface DecisionSentence {
  startChar: number;
  endChar: number;
  text: string;
  /** The block's speaker label, with the place in the meeting. */
  speaker: string;
}

const WORDED = [
  /\b(?:we|we've|we have|i|i've|i have|they|they've|the (?:team|board|group))\s+(?:have\s+|has\s+)?(?:all\s+|now\s+|just\s+|already\s+|finally\s+)?(?:decided|agreed|settled)\s+(?:to|on|that|not to|against|we)\b/i,
  /\b(?:it is|it's|that is|that's|this is)\s+(?:now\s+)?(?:decided|agreed|settled)\b/i,
  /\b(?:the|our|a|final)\s+decision\s+(?:is|was|will be)\b(?!\s+(?:due|pending|still|not|yet))/i,
  /^decision\s*[:-]\s*\S/i,
  /\b(?:let's|let us|we'll|we will|we're going to|we are going to|we're)\s+(?:just\s+)?(?:go|going|stick|sticking)\s+with\b/i,
  /^agreed[,.:]\s*(?:we|let's|so)\b/i,
];
const DENIED = /\b(?:not|never|haven't|hasn't|didn't|don't|isn't|wasn't|aren't|cannot|can't|nothing|nobody|if|unless|until|before|whether|should)\b[^.!?]*\b(?:decid|decision|agreed|settled|go with|going with|stick)/i;
/** Where a sentence stops: "9.50" and "poii.example" do not end one. */
const SENTENCE_END = /[.!?]+(?=\s|$)/gm;
const MIN_CHARS = 15;
const MAX_CHARS = 1000;

/** The decision sentences of a stored meeting text, in order, each at its exact characters. */
export function decisionSentences(content: string): DecisionSentence[] {
  const out: DecisionSentence[] = [];
  for (const block of readingLayout(content).blocks) {
    if (block.type !== 'message') continue;
    for (const [start, end] of block.ranges) {
      let from = start;
      while (from < end) {
        SENTENCE_END.lastIndex = from;
        const stop = SENTENCE_END.exec(content);
        const to = Math.min(end, stop ? stop.index + stop[0].length : end);
        const raw = content.slice(from, to);
        const text = raw.trim();
        const startChar = from + raw.indexOf(text);
        from = to;
        const words = text.replaceAll('’', "'");
        if (text.length < MIN_CHARS || text.length > MAX_CHARS || words.endsWith('?')) continue;
        if (!WORDED.some(p => p.test(words)) || DENIED.test(words)) continue;
        out.push({ startChar, endChar: startChar + text.length, text, speaker: block.speaker });
      }
    }
  }
  return out;
}
