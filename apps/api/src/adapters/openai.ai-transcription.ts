// ADR-0029: OpenAI file transcription. POST https://api.openai.com/v1/audio/transcriptions, multipart form (`file`,
// `model`), answer `{ text, languages, usage }` where usage is `{ type: 'duration', seconds }` or token counts. Read
// 2026-12-23 from developers.openai.com: the API reference "Create transcription", the speech-to-text guide (files up
// to 25 MB; `gpt-transcribe` for recorded speech, JSON only, no speaker names or times) and the deprecations page
// (every other transcription model shuts down on 2027-02-26). Not run against the real API yet.
import { z } from 'zod';
import type { FetchLike } from '../ports/ai-execution.js';
import type { TranscriptionPort, TranscriptionResult } from '../ports/ai-transcription.js';

export const OPENAI_TRANSCRIPTIONS_URL = 'https://api.openai.com/v1/audio/transcriptions';

const Answer = z.object({
  text: z.string(),
  usage: z.object({ type: z.string(), seconds: z.number().nonnegative().optional() }).passthrough().nullish(),
}).passthrough();
const Refusal = z.object({ error: z.object({ code: z.string().nullish() }).passthrough() }).passthrough();

export class OpenAiTranscription implements TranscriptionPort {
  readonly provider = 'openai' as const;

  constructor(private readonly options: { apiKey: string; model: string; fetch: FetchLike }) {}

  get model(): string {
    return this.options.model;
  }

  async transcribe(wav: Uint8Array, timeoutMs: number): Promise<TranscriptionResult> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'part.wav');
    form.set('model', this.options.model);
    form.set('response_format', 'json');
    let response: Response;
    let body: unknown;
    try {
      response = await this.options.fetch(OPENAI_TRANSCRIPTIONS_URL, {
        method: 'POST', headers: { authorization: `Bearer ${this.options.apiKey}` }, body: form, signal: AbortSignal.timeout(timeoutMs),
      });
      body = await response.json().catch(() => null);
    } catch (error) {
      return { ok: false, reason: error instanceof Error && error.name === 'TimeoutError' ? 'timed_out' : 'unreachable', notBilled: false };
    }
    if (!response.ok) {
      const refusal = Refusal.safeParse(body);
      const outOfCredit = refusal.success && refusal.data.error.code === 'insufficient_quota';
      return { ok: false, reason: outOfCredit ? 'out_of_credit' : response.status === 429 ? 'rate_limited' : 'refused', notBilled: refusal.success };
    }
    const answer = Answer.safeParse(body);
    if (!answer.success) return { ok: false, reason: 'malformed', notBilled: false };
    return { ok: true, text: answer.data.text, reportedSeconds: answer.data.usage?.seconds ?? null };
  }
}
