// ADR-0029: transcripts other tools write (Teams, Zoom, Google Meet, Otter, Granola, Fellow), read into who said what
// and when. Pure. A name comes only from the file; a line without one belongs to the speaker before it, or to nobody.
import type { MeetingTranscriptFormat } from '@poii/contracts';
import { cleanText } from '../conversation-import/shared.js';

export interface Utterance {
  /** As the transcript names them; null when it names nobody. */
  speaker: string | null;
  /** From the start of the meeting; null when the transcript gives no time. */
  offsetMs: number | null;
  text: string;
}

export interface ParsedTranscript {
  format: MeetingTranscriptFormat;
  utterances: Utterance[];
}

/** Captions cut a sentence every few seconds; one speaker's consecutive cues are joined up to about this length. */
const JOIN_UP_TO_CHARS = 1200;

const TIMING = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s+-->\s+(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}(?:\s.*)?$/;
const NAME = String.raw`[\p{L}\p{N}][\p{L}\p{N}\p{M} .,'’()&@_-]{0,79}`;
const CLOCK = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})`;
/** "Dana Reed: text", optionally with a time before the name: "[00:01:23] Dana: text", "00:01:23 Dana: text". */
const NAMED_LINE = new RegExp(String.raw`^(?:[\[(]?${CLOCK}(?:\.\d+)?[\])]?\s+(?:-\s+)?)?(${NAME}):\s+(\S.*)$`, 'u');
/** A line holding only a name and a time, the words below it: "Dana Reed  0:03" (Otter), "[Dana Reed] 10:02:33" (Zoom). */
const NAME_AND_TIME = new RegExp(String.raw`^(?:\[(${NAME})\]|(${NAME}?))\s+[\[(]?${CLOCK}(?:\.\d+)?[\])]?$`, 'u');

const offset = (h: string | undefined, m: string, s: string, ms = '0') =>
  ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms.padEnd(3, '0'));

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };
// Tags out, then any angle bracket a broken tag left (so no tag can be put back together), then the entities. The text
// is plain from here on: it is never shown as HTML.
const plain = (text: string) => text.replace(/<[^<>]*>/g, '').replace(/[<>]/g, '').replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, e => ENTITIES[e]!);
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
const speakerName = (name: string | undefined) => (name ? oneLine(name).slice(0, 80) || null : null);

function joined(utterances: Utterance[]): Utterance[] {
  const out: Utterance[] = [];
  for (const u of utterances) {
    const text = oneLine(u.text);
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.speaker === u.speaker && last.text.length + text.length < JOIN_UP_TO_CHARS) last.text += ` ${text}`;
    else out.push({ ...u, text });
  }
  return out;
}

/** WebVTT and SRT: a timing line, then the words, up to a blank line. */
function cues(lines: string[]): Utterance[] {
  const out: Utterance[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = TIMING.exec(lines[i]!.trim());
    if (!t) continue;
    const at = offset(t[1], t[2]!, t[3]!, t[4]);
    let speaker: string | null = null;
    const words: string[] = [];
    const flush = () => {
      if (words.length) out.push({ speaker, offsetMs: at, text: words.splice(0).join(' ') });
    };
    while (i + 1 < lines.length && lines[i + 1]!.trim()) {
      const raw = lines[++i]!.trim();
      const voice = /^<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(raw);
      const text = plain(raw).trim();
      const named = voice ? null : new RegExp(`^(${NAME}):\\s+(\\S.*)$`, 'u').exec(text);
      if (voice || named) {
        flush();
        speaker = speakerName(voice ? plain(voice[1]!) : named![1]);
      }
      words.push(named ? named[2]! : text);
    }
    flush();
  }
  return out;
}

function speakerLines(lines: string[]): Utterance[] | null {
  const out: Utterance[] = [];
  let headers = 0;
  let clockStart: number | null = null;
  let current: Utterance | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const head = NAME_AND_TIME.exec(line);
    const named = head ? null : NAMED_LINE.exec(line);
    if (head) {
      let at = offset(head[3], head[4]!, head[5]!);
      // Zoom's saved captions give the time of day: counted from the first one.
      if (head[1]) at -= clockStart ??= at;
      current = { speaker: speakerName(head[1] ?? head[2]), offsetMs: Math.max(0, at), text: '' };
    } else if (named) {
      current = { speaker: speakerName(named[4]), offsetMs: named[2] ? offset(named[1], named[2], named[3]!) : null, text: named[5]! };
    } else {
      if (!current) out.push(current = { speaker: null, offsetMs: null, text: line });
      else current.text += ` ${line}`;
      continue;
    }
    headers++;
    out.push(current);
  }
  // One "Note: …" does not make a transcript with speakers.
  return headers >= 2 ? out : null;
}

/** Reads a transcript. A text in none of the known shapes keeps its paragraphs, said by nobody named. */
export function parseTranscript(content: string): ParsedTranscript {
  const text = cleanText(content.replace(/^\uFEFF/, ''));
  const lines = text.split('\n');
  const timed = joined(cues(lines));
  if (!timed.length && /^WEBVTT(?:\s|$)/.test(text)) return { format: 'webvtt', utterances: [] };
  if (timed.length) return { format: /^WEBVTT(?:\s|$)/.test(text) ? 'webvtt' : 'srt', utterances: timed };
  const named = speakerLines(lines);
  if (named) return { format: 'speaker_lines', utterances: joined(named) };
  return {
    format: 'plain',
    utterances: text.split(/\n[ \t]*\n/).map(p => ({ speaker: null, offsetMs: null, text: oneLine(p) })).filter(u => u.text),
  };
}
