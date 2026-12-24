// ADR-0029: speech to text, behind a port like every provider. No adapter exists unless POII_AI_TRANSCRIPTION_PROVIDER
// names one: sound never leaves POII otherwise.
import type { AiProviderName } from './ai-execution.js';

export type TranscriptionResult =
  /** `reportedSeconds`: the length the provider says it billed, when it says one. */
  | { ok: true; text: string; reportedSeconds: number | null }
  /** `notBilled`: the provider refused the request, so its reservation is released; otherwise it stays counted. */
  | { ok: false; reason: 'timed_out' | 'unreachable' | 'refused' | 'rate_limited' | 'out_of_credit' | 'malformed'; notBilled: boolean };

export interface TranscriptionPort {
  readonly provider: AiProviderName;
  readonly model: string;
  /** One WAV file. Never throws for a provider's failure. */
  transcribe(wav: Uint8Array, timeoutMs: number): Promise<TranscriptionResult>;
}
