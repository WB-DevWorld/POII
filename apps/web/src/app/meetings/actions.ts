'use server';

import { redirect } from 'next/navigation';
import { MEETING_TRANSCRIPT_MAX_CHARS, type MeetingTranscriptResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import { isoFromInput } from '@/lib/format';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import { readTextUpload, uploadRefusal, uploadRefusalCode } from '@/lib/upload';

const refused = (message: string, code = 'invalid_input'): ActionState => ({ ok: false, problem: { code, message } });
const field = (fd: FormData, name: string) => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** ADR-0029: a transcript another tool made becomes a source, with its decision sentences proposed if asked. */
export async function importTranscriptAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let content = field(fd, 'content');
  let fileName: string | undefined;
  const file = fd.get('file');
  if (file && typeof file !== 'string' && file.size) {
    const reading = readTextUpload(new Uint8Array(await file.arrayBuffer()));
    if (!reading.ok) return refused(uploadRefusal(file.name, reading), uploadRefusalCode(reading));
    content = reading.text;
    fileName = file.name;
  }
  if (!content.trim()) return refused('Choose a transcript file or paste the transcript.');
  if (content.length > MEETING_TRANSCRIPT_MAX_CHARS) return refused('This transcript is too long to be one meeting. Bring it in as a document instead.');
  const title = field(fd, 'title') || fileName?.replace(/\.[^.]+$/, '');
  if (!title) return refused('Give the meeting a title.');
  const started = field(fd, 'startedAt');
  const startedAt = started ? isoFromInput(started) : null;
  if (started && !startedAt) return refused('The start time could not be read. Leave it empty if you do not know it.');
  let result: MeetingTranscriptResponse;
  try {
    result = await apiJson<MeetingTranscriptResponse>('/v1/meetings/transcripts', {
      method: 'POST',
      timeoutMs: API_LONG_TIMEOUT_MS,
      body: {
        title, content, ...(fileName ? { fileName } : {}), ...(startedAt ? { startedAt } : {}),
        aiAllowed: fd.get('neverSendToAi') !== 'on', proposeDecisions: fd.get('proposeDecisions') === 'on',
      },
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const notice = result.outcome === 'unchanged' ? 'deduplicated' : result.proposed ? 'meeting-proposed' : 'created-read';
  redirect(`/sources/${result.sourceId}/read?notice=${notice}`);
}
