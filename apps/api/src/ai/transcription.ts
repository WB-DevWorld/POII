// ADR-0029: what transcribing costs, and the only code that sends sound to a provider. The cost is reserved in the same
// ledger (`ai_usage`) and under the same caps as every other AI call, before anything is sent. A part is 16 kHz mono
// 16-bit WAV, so its length, and with it its price, is known exactly from its bytes. The ledger rows of one recording
// carry the meeting's id as `preview_id` (a recording has no preview), which is also how its length is limited.
import { and, eq, sql } from 'drizzle-orm';
import { MEETING_AUDIO_MAX_PART_SECONDS, MEETING_AUDIO_SAMPLE_RATE } from '@poii/contracts';
import { OpenAiTranscription } from '../adapters/openai.ai-transcription.js';
import { audit } from '../common/audit.js';
import { AppError, badRequest, conflict } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { newId, sha256Hex } from '../common/util.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import { aiUsage } from '../db/schema/index.js';
import type { AiProviderName, FetchLike } from '../ports/ai-execution.js';
import type { TranscriptionPort } from '../ports/ai-transcription.js';
import { capsInForce, lockProvider, reserve, settle } from './caps.js';
import { microToUsd } from './pricing.js';

/** The date the prices below were read. */
export const TRANSCRIPTION_PRICE_VERSION = 'transcription-2026-12-23';
/** Micro-USD per second. gpt-transcribe: USD 0.0045 a minute (https://developers.openai.com/api/docs/models/gpt-transcribe). */
const PRICES: Record<AiProviderName, Record<string, number>> = { openai: { 'gpt-transcribe': 75 }, anthropic: {} };

export const transcriptionPrice = (provider: AiProviderName, model: string): number | null => PRICES[provider][model] ?? null;

/** The configured provider, or why there is none. */
export function createTranscription(settings: Settings, fetch: FetchLike = globalThis.fetch): TranscriptionPort | null {
  return transcriptionOff(settings) === null
    ? new OpenAiTranscription({ apiKey: settings.ai.openai.apiKey!, model: settings.ai.transcription.model, fetch })
    : null;
}

/** Why recordings cannot be transcribed, in plain words; null when they can. */
export function transcriptionOff(settings: Settings): string | null {
  const { provider, model } = settings.ai.transcription;
  if (provider === null) return 'No provider has been chosen to turn recordings into text.';
  if (!settings.aiEnabled) return 'AI is switched off.';
  if (!settings.ai[provider].apiKey) return 'The provider chosen for recordings has no key.';
  if (transcriptionPrice(provider, model) === null) return 'The model chosen for recordings has no known price, so its cost could not be limited.';
  return null;
}

/** Seconds of a part, refusing anything but 16 kHz mono 16-bit PCM WAV with one data chunk to the end of the file. */
export function wavSeconds(wav: Buffer): number {
  const bad = () => badRequest('unsupported_audio', 'A recorded part must be a 16 kHz mono 16-bit WAV file');
  if (wav.length <= 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 16) !== 'WAVEfmt ') throw bad();
  if (wav.readUInt32LE(16) !== 16 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1
    || wav.readUInt32LE(24) !== MEETING_AUDIO_SAMPLE_RATE || wav.readUInt16LE(34) !== 16) throw bad();
  if (wav.toString('latin1', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44) throw bad();
  const seconds = Math.ceil((wav.length - 44) / (MEETING_AUDIO_SAMPLE_RATE * 2));
  if (seconds > MEETING_AUDIO_MAX_PART_SECONDS) throw badRequest('audio_part_too_long', `A recorded part is at most ${MEETING_AUDIO_MAX_PART_SECONDS} seconds`);
  return seconds;
}

const FAILURES = {
  timed_out: 'The provider did not answer in time.',
  unreachable: 'The provider could not be reached.',
  refused: 'The provider refused this part.',
  rate_limited: 'The provider is limiting requests; try again in a minute.',
  out_of_credit: 'The provider account has no credit left.',
  malformed: 'The provider answered with something POII cannot read.',
} as const;

/** Reserves, sends, settles. Throws 409 cap_reached before anything is sent, or 502 transcription_failed. */
export async function transcribePart(
  db: Db, settings: Settings, port: TranscriptionPort, ctx: RequestContext, meetingId: string, wav: Buffer,
): Promise<{ text: string; costUsd: number }> {
  const seconds = wavSeconds(wav);
  const price = transcriptionPrice(port.provider, port.model)!;
  const usageId = newId();
  const now = new Date();
  await db.orm.transaction(async tx => {
    await lockProvider(tx, port.provider);
    const so = (await tx.select({
      micro: sql<string>`coalesce(sum(coalesce(${aiUsage.actualMicroUsd}, ${aiUsage.reservedMicroUsd})), 0)`,
    }).from(aiUsage).where(and(eq(aiUsage.workspaceId, ctx.workspace.id), eq(aiUsage.previewId, meetingId))))[0];
    const { maxMinutes } = settings.ai.transcription;
    if (Number(so?.micro ?? 0) + seconds * price > maxMinutes * 60 * price) {
      throw conflict('recording_too_long', `One recording is at most ${maxMinutes} minutes; nothing more was sent. What was heard so far is kept.`, { maxMinutes });
    }
    await reserve(tx, {
      id: usageId, workspaceId: ctx.workspace.id, actorId: ctx.actor.id, provider: port.provider, model: port.model, now,
      previewId: meetingId, promptSha256: sha256Hex(wav), estimateMicro: seconds * price,
      caps: (await capsInForce(tx, settings, ctx.workspace.id))[port.provider], priceVersion: TRANSCRIPTION_PRICE_VERSION,
      task: 'transcribe', tier: 'small', consent: null,
    });
  }, { isolationLevel: 'read committed' });
  const result = await port.transcribe(wav, settings.ai.transcription.timeoutMs);
  // The longer of POII's count and the provider's: the ledger never says less than the bill.
  const actualMicro = result.ok ? Math.max(seconds, Math.ceil(result.reportedSeconds ?? 0)) * price : result.notBilled ? 0 : seconds * price;
  await db.orm.transaction(async tx => {
    await settle(tx, usageId, {
      actualMicro, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outcome: result.ok ? 'ok' : result.reason,
    });
    await audit(tx, ctx, 'ai.transcribed', 'meeting', meetingId, {
      provider: port.provider, model: port.model, seconds, outcome: result.ok ? 'ok' : result.reason, costUsd: microToUsd(actualMicro),
    });
  });
  if (!result.ok) throw new AppError(502, 'transcription_failed', `${FAILURES[result.reason]} The part was not added.`, { reason: result.reason });
  return { text: result.text, costUsd: microToUsd(actualMicro) };
}
