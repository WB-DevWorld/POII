// OpenAI provider client for the AI-execution port (ADR-0007). Plain fetch, injected; no SDK.
// Request and response shapes: Responses API, POST https://api.openai.com/v1/responses with
// Authorization: Bearer; JSON answer constrained by text.format (type json_schema, strict). Response:
// { status: "completed" | "incomplete" | "failed", model, output: [{ type: "reasoning" } | { type: "message",
// content: [{ type: "output_text", text } | { type: "refusal", refusal }] }], incomplete_details: { reason },
// usage: { input_tokens, input_tokens_details: { cached_tokens, cache_write_tokens }, output_tokens } };
// errors: { error: { message, type, code } }. Confirmed against the OpenAI API reference on 2026-10-10; the cache
// fields and `prompt_cache_options` against the prompt caching guide and the API reference on 2026-12-03.
// `store: false` keeps the request out of OpenAI's stored responses.
//
// Prompt caching (ADR-0018 §5): OpenAI caches by default from GPT-5.6 on (`prompt_cache_options.mode` defaults to
// `implicit`) and bills a cache write at 1.25x the input price. A one-shot request opts out: `mode: "explicit"` with no
// `prompt_cache_breakpoint` anywhere, which OpenAI's guide says "does not use prompt caching or create cache writes".
// The first real OpenAI call checks it: its `cache_write_tokens` must be 0.
// ADR-0020 §6, `answer` (Ask POII): `input` begins with a `developer` message holding the system part, then the
// messages, in order; the answer's JSON schema as `text.format`, `store: false`; with `cache: true` no
// `prompt_cache_options`, so OpenAI's implicit caching applies (ADR-0018 §5) and the next turn of the chat reads what
// this one wrote. Not the top-level `instructions` (2026-12-06): from GPT-6.2 on, OpenAI places those after `input`,
// beyond every cache breakpoint, and bills them at the uncached price on every request. A `developer` message at the
// beginning of `input` is cacheable (prompt caching guide, read 2026-12-06).
// Usage: `input_tokens` is the whole input; `cached_tokens` (read) and `cache_write_tokens` (written) are parts of it.
// A response that does not say what it wrote is settled as if everything not read had been written (pricing.ts).
// This client is constructed only after disclosure has passed, and it is the only code that sends text.
import { z } from 'zod';
import { CANDIDATES_FORMAT } from '../ai/candidates.js';
import type {
  AiAnswerFormat, AiChatRequest, AiProviderClient, FetchLike, ProviderAnswerResult, ProviderCallResult, ReportedUsage,
} from '../ports/ai-execution.js';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

const ContentPart = z.object({ type: z.string(), text: z.string().optional(), refusal: z.string().optional() }).passthrough();
const OutputItem = z.object({ type: z.string(), content: z.array(ContentPart).optional() }).passthrough();

const ResponseObject = z.object({
  status: z.string().optional(),
  model: z.string().optional(),
  output: z.array(OutputItem),
  incomplete_details: z.object({ reason: z.string().optional() }).passthrough().nullable().optional(),
  error: z.object({ message: z.string().optional() }).passthrough().nullable().optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    input_tokens_details: z.object({
      cached_tokens: z.number().int().nonnegative().nullable().optional(),
      cache_write_tokens: z.number().int().nonnegative().nullable().optional(),
    }).passthrough().nullable().optional(),
    output_tokens: z.number().int().nonnegative(),
  }).passthrough().nullable().optional(),
}).passthrough();

/** ADR-0018 §5: the opt-out every one-shot request carries: explicit caching, and no breakpoint is ever placed. */
export const OPENAI_NO_PROMPT_CACHE = { mode: 'explicit' } as const;

/** With the opt-out above, a one-shot request never writes to OpenAI's prompt cache. */
export const OPENAI_ONE_SHOT_WRITES_CACHE = false;

const ErrorResponse = z.object({
  error: z.object({ type: z.string().nullable().optional(), code: z.string().nullable().optional(), message: z.string().optional() }).passthrough(),
}).passthrough();

/**
 * Error codes that mean the OpenAI organization has nothing left to pay with. `credit_balance_exhausted` (HTTP 429):
 * prepaid or subscription API credit used up (OpenAI docs, checked 2026-11-27). `insufficient_quota` (HTTP 429):
 * no credit or quota at all (seen live on 2026-10-26). Retrying cannot help; they are reported as `out_of_credit`.
 * Every other 429 (`rate_limit_exceeded` and the like) is a passing rate limit and stays `provider_error`.
 * POII never retries a provider call by itself: a person prepares a new preview and sends again.
 */
export const OPENAI_OUT_OF_CREDIT_CODES: ReadonlySet<string> = new Set(['credit_balance_exhausted', 'insufficient_quota']);


export class OpenAiAiExecution implements AiProviderClient {
  readonly provider = 'openai' as const;

  constructor(
    private readonly options: { apiKey: string; model: string; fetch: FetchLike; url?: string },
  ) {}

  get model(): string {
    return this.options.model;
  }

  /**
   * The exact JSON body sent. Exposed so tests can prove the input equals the preview. The answer's schema is the task's
   * (ADR-0021 §11): finding decisions' candidates (`poii_candidates`) unless another format is given.
   */
  requestBody(promptText: string, maxOutputTokens: number, format: AiAnswerFormat = CANDIDATES_FORMAT): Record<string, unknown> {
    return {
      model: this.options.model,
      input: promptText,
      max_output_tokens: maxOutputTokens,
      store: false,
      prompt_cache_options: OPENAI_NO_PROMPT_CACHE,
      text: { format: { type: 'json_schema', name: format.name, schema: format.schema, strict: true } },
    };
  }

  /**
   * ADR-0020 §6: the exact JSON body of a chat turn. Exposed so tests can prove the system part (the first, `developer`
   * message) and the messages equal the preview, that it is never stored (`store: false`) and that a cached request opts
   * out of nothing.
   */
  answerBody(request: AiChatRequest, maxOutputTokens: number, schema: object, cache: boolean): Record<string, unknown> {
    return {
      model: this.options.model,
      input: [
        { role: 'developer', content: request.system },
        ...request.messages.map(m => ({ role: m.role, content: m.text })),
      ],
      max_output_tokens: maxOutputTokens,
      store: false,
      ...(cache ? {} : { prompt_cache_options: OPENAI_NO_PROMPT_CACHE }),
      text: { format: { type: 'json_schema', name: 'poii_answer', schema, strict: true } },
    };
  }

  /** Posts one body; the provider's response object and HTTP status, or a failure that says why there is none. */
  private async post(body: Record<string, unknown>, timeoutMs: number, nothing: string): Promise<
    { failure: Failure } | { body: z.infer<typeof ResponseObject>; status: number }
  > {
    let response: Response;
    try {
      response = await this.options.fetch(this.options.url ?? OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      return { failure: failure('network_error', `OpenAI ${reason}; it is unknown whether the request was processed.`, null, false) };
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
      const code = err.success ? err.data.error.code ?? null : null;
      if (err.success && code && OPENAI_OUT_OF_CREDIT_CODES.has(code)) {
        return {
          failure: failure('out_of_credit',
            `OpenAI has no API credit left for this organization (${code}); nothing was generated or charged. `
            + 'AI extraction with OpenAI works again once credit is added or the next billing cycle brings new credit. '
            + 'The manual path keeps working meanwhile.',
            response.status, true),
        };
      }
      const detail = err.success ? `${err.data.error.type ?? 'error'}${code ? ` ${code}` : ''}: ${(err.data.error.message ?? '').slice(0, 300)}` : 'no error body';
      if (err.success && response.status === 429) {
        return {
          failure: failure('provider_error',
            `OpenAI is limiting the request rate (${detail}); nothing was charged. Prepare a new preview and send it again in a minute.`,
            response.status, true),
        };
      }
      // A non-2xx answer carrying the provider's error envelope (4xx, 5xx, 529 overloaded) means the request was
      // rejected without a billed generation: the reservation is released. Without an envelope (a proxy page,
      // say) it is unknown whether the provider processed it, so the reservation stays counted.
      return { failure: failure('provider_error', `OpenAI answered ${response.status} (${detail}).`, response.status, err.success) };
    }
    const parsed = ResponseObject.safeParse(json);
    if (!parsed.success) {
      return { failure: failure('malformed', `OpenAI returned a response that is not a Responses API object; ${nothing}.`, response.status, false) };
    }
    return { body: parsed.data, status: response.status };
  }

  async extract(promptText: string, options: { maxOutputTokens: number; timeoutMs: number; format?: AiAnswerFormat }): Promise<ProviderCallResult> {
    const format = options.format ?? CANDIDATES_FORMAT;
    const sent = await this.post(this.requestBody(promptText, options.maxOutputTokens, format), options.timeoutMs, 'no candidates were created');
    if ('failure' in sent) return { ...sent.failure, candidates: [] };
    const { body, status } = sent;
    const usage = body.usage ? openaiUsage(body.usage) : null;
    const parts = body.output.filter(item => item.type === 'message').flatMap(item => item.content ?? []);
    if (parts.some(part => part.type === 'refusal')) {
      return { outcome: 'refused', candidates: [], errors: ['OpenAI declined the request; no candidates were created.'], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    if (body.status === 'failed') {
      return { outcome: 'provider_error', candidates: [], errors: [`OpenAI reported a failed response (${(body.error?.message ?? 'no detail').slice(0, 300)}).`], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    const text = parts.filter(part => part.type === 'output_text').map(part => part.text ?? '').join('');
    const result = format.parse(text);
    if (body.status === 'incomplete') {
      return {
        outcome: result.malformed ? 'truncated' : 'ok',
        candidates: result.candidates,
        suggestions: result.suggestions,
        errors: [`OpenAI stopped early (${body.incomplete_details?.reason ?? 'incomplete'}); the answer may be incomplete.`, ...result.errors],
        usage, httpStatus: status, notBilled: false, stoppedEarly: true,
      };
    }
    // ADR-0018 §6: only a `completed` response is a complete answer; any other status, or none, is never stored for reuse.
    return {
      outcome: result.malformed ? 'malformed' : 'ok', candidates: result.candidates, suggestions: result.suggestions, errors: result.errors, usage,
      httpStatus: status, notBilled: false, stoppedEarly: body.status !== 'completed',
    };
  }

  /** ADR-0020 §6: one chat turn. The text is returned as the model wrote it; the caller parses and checks it. Never throws. */
  async answer(
    request: AiChatRequest, options: { maxOutputTokens: number; timeoutMs: number; schema: object; cache: boolean },
  ): Promise<ProviderAnswerResult> {
    const sent = await this.post(this.answerBody(request, options.maxOutputTokens, options.schema, options.cache), options.timeoutMs, 'nothing was answered');
    if ('failure' in sent) return { ...sent.failure, text: null };
    const { body, status } = sent;
    const usage = body.usage ? openaiUsage(body.usage) : null;
    const parts = body.output.filter(item => item.type === 'message').flatMap(item => item.content ?? []);
    if (parts.some(part => part.type === 'refusal')) {
      return { outcome: 'refused', text: null, errors: ['OpenAI declined the request; nothing was answered.'], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    if (body.status === 'failed') {
      return { outcome: 'provider_error', text: null, errors: [`OpenAI reported a failed response (${(body.error?.message ?? 'no detail').slice(0, 300)}).`], usage, httpStatus: status, notBilled: false, stoppedEarly: false };
    }
    const text = parts.filter(part => part.type === 'output_text').map(part => part.text ?? '').join('');
    if (body.status === 'incomplete') {
      return {
        outcome: 'truncated', text, errors: [`OpenAI stopped early (${body.incomplete_details?.reason ?? 'incomplete'}); the answer may be incomplete.`],
        usage, httpStatus: status, notBilled: false, stoppedEarly: true,
      };
    }
    return { outcome: 'ok', text, errors: [], usage, httpStatus: status, notBilled: false, stoppedEarly: body.status !== 'completed' };
  }
}

/**
 * OpenAI reports the whole input with its cached parts. When `cache_write_tokens` is missing, how much was written is
 * unknown: it stays null and everything not read is settled at the write price.
 */
export function openaiUsage(usage: {
  input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number | null; cache_write_tokens?: number | null } | null;
}): ReportedUsage {
  const details = usage.input_tokens_details ?? null;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: details?.cached_tokens ?? 0,
    cacheWriteTokens: details?.cache_write_tokens ?? null,
  };
}

/** A call that produced no answer: the parts both results share. */
type Failure = Omit<ProviderCallResult, 'candidates'>;

function failure(outcome: ProviderCallResult['outcome'], message: string, httpStatus: number | null, notBilled: boolean): Failure {
  return { outcome, errors: [message], usage: null, httpStatus, notBilled, stoppedEarly: false };
}
