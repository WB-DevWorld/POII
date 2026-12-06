// Anthropic provider client for the AI-execution port (ADR-0007). Plain fetch, injected; no SDK.
// Request and response shapes: Messages API, POST https://api.anthropic.com/v1/messages with headers
// x-api-key and anthropic-version: 2023-06-01; JSON answer constrained by output_config.format
// (type json_schema). Response: { model, content: [{ type: "thinking" | "text", ... }], stop_reason,
// usage: { input_tokens, output_tokens, cache_creation_input_tokens?, cache_read_input_tokens? } };
// errors: { type: "error", error: { type, message } }. Confirmed against the Claude API docs on 2026-10-10.
// Usage (ADR-0018 §4, docs/ai-models.md, read 2026-12-03): `input_tokens` is the input NOT read from or written to the
// cache; `cache_creation_input_tokens` was written to it and `cache_read_input_tokens` read from it; the whole input is
// their sum. Each part is settled at its own price (pricing.ts).
//
// Deliberately not used: server-side refusal fallbacks (they would send the previewed text to a model other
// than the one previewed, at that model's price) and prompt caching for one-shot requests: they carry no
// `cache_control`, so Anthropic writes nothing to its cache (ADR-0018 §5).
// ADR-0020 §6, `answer` (Ask POII): `system`, then `messages` in order, the answer's JSON schema through the same
// `output_config`, and with `cache: true` one top-level `cache_control` (automatic caching, 5-minute lifetime): the
// cache covers the request up to its last message, so the next turn of the chat reads what this one wrote.
// The same `output_config` carries `effort: "medium"` (ANTHROPIC_ASK_EFFORT). `extract` sends no effort.
// This client is constructed only after disclosure has passed, and it is the only code that sends text.
import { z } from 'zod';
import { CANDIDATES_FORMAT } from '../ai/candidates.js';
import type {
  AiAnswerFormat, AiChatRequest, AiProviderClient, FetchLike, ProviderAnswerResult, ProviderCallResult, ReportedUsage,
} from '../ports/ai-execution.js';

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';

const MessageResponse = z.object({
  model: z.string().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()),
  stop_reason: z.string().nullable().optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    cache_creation_input_tokens: z.number().int().nonnegative().nullable().optional(),
    cache_read_input_tokens: z.number().int().nonnegative().nullable().optional(),
  }).passthrough().optional(),
}).passthrough();

const ErrorResponse = z.object({ error: z.object({ type: z.string().optional(), message: z.string().optional() }).passthrough() }).passthrough();

/** ADR-0018 §5: a one-shot request carries no `cache_control`, so it never writes to Anthropic's prompt cache. */
export const ANTHROPIC_ONE_SHOT_WRITES_CACHE = false;

/**
 * ADR-0020 §6 (2026-12-06): the effort of every Ask POII turn, in `output_config.effort`. On the current Claude models
 * thinking cannot be turned off, and its tokens count inside `max_tokens` with the answer's. Claude Sonnet 5.5 (the mid
 * tier) defaults to `high`, so its thinking could use up the output limit (8,000 by default): the turn is then
 * `truncated`, nothing is saved, and the call is still paid for. Anthropic's effort guide suggests `medium` or `low` to
 * start with for chat on Sonnet 5.5. `medium` is already the default of Claude Opus 5.5 and Claude Haiku 5.5 (the top
 * and small tiers), so for them nothing changes. The value is the same on every turn: a different top-level effort
 * between requests can invalidate the chat's cached beginning. Read on 2026-12-06:
 * https://platform.claude.com/docs/en/build-with-claude/effort.
 */
export const ANTHROPIC_ASK_EFFORT = 'medium';


export class AnthropicAiExecution implements AiProviderClient {
  readonly provider = 'anthropic' as const;

  constructor(
    private readonly options: { apiKey: string; model: string; fetch: FetchLike; url?: string },
  ) {}

  get model(): string {
    return this.options.model;
  }

  /**
   * The exact JSON body sent. Exposed so tests can prove the user message equals the preview. The answer's schema is the
   * task's (ADR-0021 §11): finding decisions' candidates unless another format is given.
   */
  requestBody(promptText: string, maxOutputTokens: number, format: AiAnswerFormat = CANDIDATES_FORMAT): Record<string, unknown> {
    return {
      model: this.options.model,
      max_tokens: maxOutputTokens,
      messages: [{ role: 'user', content: promptText }],
      output_config: { format: { type: 'json_schema', schema: format.schema } },
    };
  }

  /**
   * ADR-0020 §6: the exact JSON body of a chat turn. Exposed so tests can prove the system part and the messages equal the
   * preview, and that a cached request carries exactly one top-level `cache_control` and no other.
   */
  answerBody(request: AiChatRequest, maxOutputTokens: number, schema: object, cache: boolean): Record<string, unknown> {
    return {
      model: this.options.model,
      max_tokens: maxOutputTokens,
      system: request.system,
      messages: request.messages.map(m => ({ role: m.role, content: m.text })),
      output_config: { format: { type: 'json_schema', schema }, effort: ANTHROPIC_ASK_EFFORT },
      ...(cache ? { cache_control: { type: 'ephemeral' } } : {}),
    };
  }

  /** Posts one body; the provider's message and HTTP status, or a failure that says why there is none. */
  private async post(body: Record<string, unknown>, timeoutMs: number, nothing: string): Promise<
    { failure: Failure } | { message: z.infer<typeof MessageResponse>; status: number }
  > {
    let response: Response;
    try {
      response = await this.options.fetch(this.options.url ?? ANTHROPIC_MESSAGES_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.options.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      return { failure: failure('network_error', `Anthropic ${reason}; it is unknown whether the request was processed.`, null, false) };
    }
    const raw = await response.text().catch(() => '');
    let json: unknown = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    if (!response.ok) {
      const err = ErrorResponse.safeParse(json);
      const detail = err.success ? `${err.data.error.type ?? 'error'}: ${(err.data.error.message ?? '').slice(0, 300)}` : 'no error body';
      // A non-2xx answer carrying the provider's error envelope (4xx, 5xx, 529 overloaded) means the request was
      // rejected without a billed generation: the reservation is released. Without an envelope (a proxy page,
      // say) it is unknown whether the provider processed it, so the reservation stays counted.
      return { failure: failure('provider_error', `Anthropic answered ${response.status} (${detail}).`, response.status, err.success) };
    }
    const parsed = MessageResponse.safeParse(json);
    if (!parsed.success) {
      return { failure: failure('malformed', `Anthropic returned a response that is not a Messages API message; ${nothing}.`, response.status, false) };
    }
    return { message: parsed.data, status: response.status };
  }

  async extract(promptText: string, options: { maxOutputTokens: number; timeoutMs: number; format?: AiAnswerFormat }): Promise<ProviderCallResult> {
    const format = options.format ?? CANDIDATES_FORMAT;
    const sent = await this.post(this.requestBody(promptText, options.maxOutputTokens, format), options.timeoutMs, 'no candidates were created');
    if ('failure' in sent) return { ...sent.failure, candidates: [] };
    const { message, status } = sent;
    const usage = message.usage ? anthropicUsage(message.usage) : null;
    const text = message.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    if (message.stop_reason === 'refusal') {
      return { outcome: 'refused', candidates: [], errors: ['Anthropic declined the request; no candidates were created.'], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    const result = format.parse(text);
    if (message.stop_reason === 'max_tokens') {
      return {
        outcome: result.malformed ? 'truncated' : 'ok',
        candidates: result.candidates,
        suggestions: result.suggestions,
        errors: ['Anthropic stopped at the output limit; the answer may be incomplete.', ...result.errors],
        usage, httpStatus: status, notBilled: false, stoppedEarly: true,
      };
    }
    return {
      outcome: result.malformed ? 'malformed' : 'ok',
      candidates: result.candidates,
      suggestions: result.suggestions,
      errors: result.errors,
      // ADR-0018 §6: only an answer that ended on its own is complete (end_turn, or a stop sequence); any other stop
      // reason, or none, is never stored for reuse.
      usage, httpStatus: status, notBilled: false,
      stoppedEarly: message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence',
    };
  }

  /** ADR-0020 §6: one chat turn. The text is returned as the model wrote it; the caller parses and checks it. Never throws. */
  async answer(
    request: AiChatRequest, options: { maxOutputTokens: number; timeoutMs: number; schema: object; cache: boolean },
  ): Promise<ProviderAnswerResult> {
    const body = this.answerBody(request, options.maxOutputTokens, options.schema, options.cache);
    const sent = await this.post(body, options.timeoutMs, 'nothing was answered');
    if ('failure' in sent) return { ...sent.failure, text: null };
    const { message, status } = sent;
    const usage = message.usage ? anthropicUsage(message.usage) : null;
    const text = message.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    if (message.stop_reason === 'refusal') {
      return { outcome: 'refused', text: null, errors: ['Anthropic declined the request; nothing was answered.'], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    if (message.stop_reason === 'max_tokens') {
      return {
        outcome: 'truncated', text, errors: ['Anthropic stopped at the output limit; the answer may be incomplete.'],
        usage, httpStatus: status, notBilled: false, stoppedEarly: true,
      };
    }
    return {
      outcome: 'ok', text, errors: [], usage, httpStatus: status, notBilled: false,
      stoppedEarly: message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence',
    };
  }
}

/**
 * Anthropic reports the three parts of the input separately, so its split is always known: a missing cache field is
 * zero. Every cache write is settled at the 5-minute price, the only lifetime POII may ask for.
 */
export function anthropicUsage(usage: {
  input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null;
}): ReportedUsage {
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  return { inputTokens: usage.input_tokens + cacheWriteTokens + cacheReadTokens, outputTokens: usage.output_tokens, cacheReadTokens, cacheWriteTokens };
}

/** A call that produced no answer: the parts both results share. */
type Failure = Omit<ProviderCallResult, 'candidates'>;

function failure(outcome: ProviderCallResult['outcome'], message: string, httpStatus: number | null, notBilled: boolean): Failure {
  return { outcome, errors: [message], usage: null, httpStatus, notBilled, stoppedEarly: false };
}
