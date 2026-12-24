// ADR-0029: a meeting as a source's text, in the conversation importer's layout (domain/conversation-import/render.ts):
// headers only POII writes, every spoken line quoted with "> ", so nothing said can forge a speaker. Pure. A recording
// grows by appending: earlier text never changes, so a passage marked in it re-anchors exactly.
import { quoteText, TIME_UNKNOWN } from '../conversation-import/render.js';
import type { Utterance } from './parse.js';

export const SPEAKER_UNKNOWN = 'Speaker not named';
/** What a recorded part without speech holds. */
export const NO_SPEECH = '[no speech heard]';

/** "0:03", "1:02:03". */
export function clock(offsetMs: number): string {
  const s = Math.floor(offsetMs / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export function meetingHeader(title: string, about: string): string {
  return `# ${title.replace(/[\s\p{Cc}]+/gu, ' ').trim()}\n\n${about}\n`;
}

/** One block. The place in the meeting stands with the speaker; a clock time only when the meeting's start is known. */
export function meetingBlock(index: number, said: Utterance, startedAt: string | null): string {
  const speaker = `${said.speaker ?? SPEAKER_UNKNOWN}${said.offsetMs === null ? '' : `, at ${clock(said.offsetMs)}`}`;
  const at = startedAt && said.offsetMs !== null ? new Date(Date.parse(startedAt) + said.offsetMs).toISOString() : TIME_UNKNOWN;
  return `\n### Message ${index} · user · ${speaker} · ${at}\n\n${quoteText(said.text)}\n`;
}

export function renderMeeting(title: string, about: string, utterances: Utterance[], startedAt: string | null): string {
  return meetingHeader(title, about) + utterances.map((u, i) => meetingBlock(i + 1, u, startedAt)).join('');
}
