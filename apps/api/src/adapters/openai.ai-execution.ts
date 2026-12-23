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
// ADR-0024 §2, §11, `work` ("Work with a model"), read 2026-12-13 from OpenAI's docs, signed out:
// - Function calling (https://developers.openai.com/api/docs/guides/function-calling): a definition is `type: "function"`,
//   `name`, `description`, `parameters`, `strict`; with `strict: true` every object has `additionalProperties: false` and
//   every property is required. The reply holds `function_call` items (`call_id`, `name`, `arguments` as a JSON string);
//   the next request appends the reply's output items to `input` ("Preserve model output for the next turn"), then one
//   `function_call_output` item (`call_id`, `output`) per call. "Any reasoning items returned in model responses with
//   tool calls must also be passed back with tool call outputs." `parallel_tool_calls` true lets one reply ask several.
// - Reasoning (https://developers.openai.com/api/docs/guides/reasoning): keep "every output item" "in their original
//   order and append new items"; on GPT-6.2 and later a changed history before a reasoning item drops that reasoning;
//   `max_output_tokens` includes reasoning; GPT-6.2 Astra and Sol reject turning reasoning off. Under `store: false`
//   reasoning items carry `encrypted_content`; that guide calls `include: ["reasoning.encrypted_content"]` legacy,
//   "still accepts" it and does not require it, while the API reference (responses create, read the same day) still
//   says it "enables reasoning items to be used in multi-turn conversations when using the Responses API statelessly".
//   It is sent: accepted under both readings.
// - Prompt caching (https://developers.openai.com/api/docs/guides/prompt-caching): the cached prefix holds the tool
//   definitions, developer messages and the conversation, function call outputs included; changing a definition breaks
//   reuse; top-level `instructions` sit after `input` on GPT-6.2 and later, uncached. So the instructions are the first,
//   `developer` message of `input`, as `answer` sends its system part (ADR-0024 §11).
// Not verified, and said so (ADR-0024 "Provider facts"; the rehearsal, test 13, proves them): that a `json_schema`
// `text.format` and function tools work in one request (no page read says so either way); that output items sent back
// with their ids under `store: false` are accepted; whether reasoning items are part of the cached prefix.
// This client is constructed only after disclosure has passed, and it is the only code that sends text.
import { z } from 'zod';
import { CANDIDATES_FORMAT } from '../ai/candidates.js';
import { workNotSent, workRequestProblem } from '../ai/work-request.js';
import type {
  AiAnswerFormat, AiChatRequest, AiProviderClient, AiProviderReply, AiToolCall, AiWorkMessage, AiWorkRequest, FetchLike,
  ProviderAnswerResult, ProviderCallResult, ProviderWorkResult, ReportedUsage,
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
    { failure: Failure } | { body: z.infer<typeof ResponseObject>; status: number; raw: unknown }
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
    // `raw` is the body as parsed from its bytes, before validation: a work round's reply is taken from it, so what goes
    // back to the provider is exactly what came, never a copy rebuilt by the validator.
    return { body: parsed.data, status: response.status, raw: json };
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

  /**
   * ADR-0024 §2, §11: the exact JSON body of one work round. Exposed so tests can prove that the definitions and the
   * instructions (the first, `developer` message of `input`, never the top-level `instructions`) are the same bytes in
   * every round, that each reply's output items go back exactly as received, that one `function_call_output` per call
   * follows them in the order asked, that it is never stored, and that a cached request opts out of nothing. Throws when
   * the request is not well formed (workRequestProblem); `work` then sends nothing.
   */
  workBody(request: AiWorkRequest, maxOutputTokens: number, schema: object, cache: boolean): Record<string, unknown> {
    const problem = workRequestProblem(request, { provider: this.provider, model: this.model, callIdsOf: openaiCallIds });
    if (problem) throw new Error(problem);
    return {
      model: this.options.model,
      input: [{ role: 'developer', content: request.instructions }, ...request.messages.flatMap(openaiInput)],
      tools: request.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: true })),
      tool_choice: 'auto',
      parallel_tool_calls: true,
      max_output_tokens: maxOutputTokens,
      store: false,
      include: ['reasoning.encrypted_content'],
      ...(cache ? {} : { prompt_cache_options: OPENAI_NO_PROMPT_CACHE }),
      text: { format: { type: 'json_schema', name: 'poii_work_answer', schema, strict: true } },
    };
  }

  /** ADR-0024 §2, §11: one round. The reply is returned as received, with its read requests or its answer. Never throws. */
  async work(
    request: AiWorkRequest, options: { maxOutputTokens: number; timeoutMs: number; schema: object; cache: boolean },
  ): Promise<ProviderWorkResult> {
    let payload: Record<string, unknown>;
    try {
      payload = this.workBody(request, options.maxOutputTokens, options.schema, options.cache);
    } catch (error) {
      return workNotSent(error);
    }
    const sent = await this.post(payload, options.timeoutMs, 'nothing was answered or read');
    if ('failure' in sent) return { ...sent.failure, reply: null, toolCalls: [], text: null };
    const { body, status, raw } = sent;
    const usage = body.usage ? openaiUsage(body.usage) : null;
    const reply: AiProviderReply = { provider: this.provider, model: this.model, items: (raw as { output: unknown[] }).output };
    const done = { reply, usage, httpStatus: status, notBilled: false };
    const parts = body.output.filter(item => item.type === 'message').flatMap(item => item.content ?? []);
    if (parts.some(part => part.type === 'refusal')) {
      return { ...done, outcome: 'refused', toolCalls: [], text: null, errors: ['OpenAI declined the request; nothing was answered or read.'], stoppedEarly: false };
    }
    if (body.status === 'failed') {
      return {
        ...done, outcome: 'provider_error', toolCalls: [], text: null,
        errors: [`OpenAI reported a failed response (${(body.error?.message ?? 'no detail').slice(0, 300)}).`], stoppedEarly: false,
      };
    }
    const text = parts.filter(part => part.type === 'output_text').map(part => part.text ?? '').join('');
    if (body.status === 'incomplete') {
      // A call cut off early may be incomplete: none of this reply's requests is answered.
      return {
        ...done, outcome: 'truncated', toolCalls: [], text,
        errors: [`OpenAI stopped early (${body.incomplete_details?.reason ?? 'incomplete'}); the answer may be incomplete.`], stoppedEarly: true,
      };
    }
    const calls = openaiToolCalls(reply.items);
    if (!calls) {
      return { ...done, outcome: 'malformed', toolCalls: [], text: null, errors: ['OpenAI returned read requests that cannot be answered; nothing more was sent.'], stoppedEarly: false };
    }
    if (calls.length) return { ...done, outcome: 'ok', toolCalls: calls, text: null, errors: [], stoppedEarly: body.status !== 'completed' };
    return { ...done, outcome: 'ok', toolCalls: [], text, errors: [], stoppedEarly: body.status !== 'completed' };
  }
}

/** One message of a work request, as items of `input`. A reply's output items go back as they came, in their order. */
function openaiInput(message: AiWorkMessage): unknown[] {
  switch (message.kind) {
    case 'user':
      return [{ role: 'user', content: message.text }];
    case 'assistant':
      return [{ role: 'assistant', content: message.text }];
    case 'reply':
      return message.reply.items;
    case 'results':
      // POII's note is POII's own words, so it goes as a `developer` message, after the outputs it is about.
      return [
        ...message.results.map(r => ({ type: 'function_call_output', call_id: r.callId, output: r.text })),
        ...(message.note !== null ? [{ role: 'developer', content: message.note }] : []),
      ];
  }
}

/**
 * The read requests of a reply's output items, in order: each `function_call` item's `call_id`, `name` and `arguments`
 * (a JSON string, parsed; null when it is not a JSON object). Null when an item cannot be answered (no call id or name).
 */
export function openaiToolCalls(items: unknown[]): AiToolCall[] | null {
  const calls: AiToolCall[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'function_call') continue;
    const { call_id: callId, name, arguments: raw } = item as { call_id?: unknown; name?: unknown; arguments?: unknown };
    if (typeof callId !== 'string' || !callId || typeof name !== 'string') return null;
    let args: unknown = null;
    try {
      args = typeof raw === 'string' ? JSON.parse(raw) : null;
    } catch {
      args = null;
    }
    calls.push({ callId, name, arguments: args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : null });
  }
  return calls;
}

const openaiCallIds = (reply: AiProviderReply): string[] | null => {
  if (!Array.isArray(reply.items)) return null;
  return openaiToolCalls(reply.items)?.map(c => c.callId) ?? null;
};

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
