// ADR-0024 §14: the mock model for "Work with a model". A MOCKED provider, injected as the clients' fetch (nothing patches
// the global fetch, no provider is called, no key is real), that plays a model asking POII to read: each request is
// answered by the next step of a script (ask to read, answer, refuse, stop at the limit, fail), or by a step a function
// picks from what the request holds, so a test can make it "obey" text inside a read.
//
// It speaks each provider's wire format as read from their documentation on 2026-12-13 (Anthropic Messages API tool use
// and thinking; OpenAI Responses API function calling and reasoning) and checks every request as strictly as those pages
// say the provider does, or more strictly:
// - the definitions and the instructions are the same as in the chat's first request;
// - every reply it gave goes back complete and unchanged, its reasoning items included (Anthropic: a modified thinking
//   block is "rejected with a 400 error"; OpenAI: reasoning items "must also be passed back with tool call outputs");
// - what comes before a reply is what came before it when it was given (the prefix check of Anthropic's current models;
//   OpenAI drops the reasoning instead, without an error: the mock fails the request either way, so a test sees it);
// - each reply that asked to read is followed at once by one result per request, in the order asked;
// - nothing claims to be a reply the mock never gave.
// A request that breaks a rule is answered with the provider's 400 error envelope and recorded in `violations`. Every
// request is kept byte for byte in `requests`, so a test can search all of them (for never-send text, say).
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/common/util.js';
import type { AiProviderName, FetchLike } from '../src/ports/ai-execution.js';

/** One read request the mock asks for. `args` as a string is sent as the raw arguments (OpenAI) to test a bad one. */
export interface MockRead {
  name: string;
  args: Record<string, unknown> | string;
}

export type MockStep =
  | { reads: MockRead[]; say?: string }
  | { answer: string }
  | { refuse: true }
  | { cutOff: true }
  | { error: { status: number; body: unknown } }
  | ((seen: MockSeen) => MockStep);

/** What a step function sees: which request this is, the results it ended with (none in a first round), and its body. */
export interface MockSeen {
  request: number;
  results: Array<{ callId: string; text: string }>;
  body: any;
}

export interface MockRequest {
  url: string;
  headers: Record<string, string>;
  /** The body exactly as sent. */
  raw: string;
  body: any;
}

interface Given {
  /** The reply's items as given (each serialised once, so a later comparison is with what left the mock). */
  items: unknown[];
  canonical: string[];
  /** The ids of its read requests, in order. */
  calls: string[];
  /** sha256 of what came before it: the definitions, the instructions and every earlier message or item. */
  prefix: string;
}

const sha = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);

export function mockModel(provider: AiProviderName, options: { model?: string; redacted?: boolean } = {}) {
  const model = options.model ?? (provider === 'anthropic' ? 'claude-mock' : 'gpt-mock');
  const steps: MockStep[] = [];
  const requests: MockRequest[] = [];
  const violations: string[] = [];
  const given = new Map<string, Given>();
  let first: { tools: string; system: string } | null = null;
  let previous: string[] = [];
  let serial = 0;

  const refuse = (reason: string): Response => {
    violations.push(reason);
    const body = provider === 'anthropic'
      ? { type: 'error', error: { type: 'invalid_request_error', message: `MOCKED: ${reason}` } }
      : { error: { type: 'invalid_request_error', code: null, message: `MOCKED: ${reason}` } };
    return new Response(JSON.stringify(body), { status: 400, headers: { 'content-type': 'application/json' } });
  };

  /** The request as a list of units in order: the definitions, the instructions, then each message or input item. */
  function units(body: any): { tools: unknown; system: unknown; list: unknown[] } {
    if (provider === 'anthropic') return { tools: body.tools, system: body.system, list: body.messages ?? [] };
    const input: unknown[] = Array.isArray(body.input) ? body.input : [];
    return { tools: body.tools, system: input[0], list: input.slice(1) };
  }

  /** Every rule above; the first broken one, or null. */
  function check(body: any): string | null {
    const { tools, system, list } = units(body);
    const now = { tools: canonicalJson(tools), system: canonicalJson(system) };
    if (!first) first = now;
    else if (now.tools !== first.tools) return 'the tool definitions changed within the chat';
    else if (now.system !== first.system) return 'the instructions changed within the chat';
    const prefixOf = (end: number) => sha({ tools, system, before: list.slice(0, end) });
    if (provider === 'anthropic') {
      for (const [i, message] of (list as any[]).entries()) {
        if (message?.role !== 'assistant' || typeof message.content === 'string') continue;
        const ids = (message.content as any[]).map(b => (b?.type === 'tool_use' ? b.id : null));
        const reply = [...given.values()].find(g => canonicalJson(g.items) === canonicalJson(message.content))
          ?? null;
        if (!reply) {
          const known = ids.some(id => id && [...given.values()].some(g => g.calls.includes(id)));
          return known ? 'a reply was sent back changed (a block edited, dropped or moved)' : 'an assistant message holds content blocks the model never wrote';
        }
        if (prefixOf(i) !== reply.prefix) return 'a thinking block is bound to a different conversation (something before it changed)';
        if (reply.calls.length) {
          const next = list[i + 1] as any;
          if (next?.role !== 'user' || !Array.isArray(next.content)) return 'the results of a reply do not follow it at once';
          const head = (next.content as any[]).slice(0, reply.calls.length);
          if (head.length !== reply.calls.length || head.some((b, k) => b?.type !== 'tool_result' || b.tool_use_id !== reply.calls[k])) {
            return 'the results do not come first, one per read request, in the order asked';
          }
          if ((next.content as any[]).slice(reply.calls.length).some(b => b?.type === 'tool_result')) return 'more results than read requests';
        }
      }
      return null;
    }
    // OpenAI: a reply is a run of output items; find each by its first item's id.
    const items = list as any[];
    for (let i = 0; i < items.length; i += 1) {
      const id = items[i]?.id;
      if (typeof id !== 'string' || !id.includes('_mock_')) {
        if (items[i]?.type === 'function_call' || items[i]?.type === 'reasoning') return 'an output item the model never wrote';
        continue;
      }
      const reply = [...given.values()].find(g => (g.items[0] as any)?.id === id);
      if (!reply) return 'an output item the model never wrote, or a reply sent back without its first item';
      const run = items.slice(i, i + reply.items.length).map(item => canonicalJson(item));
      if (run.length !== reply.canonical.length || run.some((c, k) => c !== reply.canonical[k])) {
        return 'a reply was sent back changed (an item edited, dropped or moved)';
      }
      if (prefixOf(i) !== reply.prefix) return 'a reasoning item follows a history that changed since it was given';
      const after = items.slice(i + reply.items.length, i + reply.items.length + reply.calls.length);
      if (after.length !== reply.calls.length || after.some((o, k) => o?.type !== 'function_call_output' || o.call_id !== reply.calls[k])) {
        return 'the outputs of a reply do not follow it at once, one per call, in the order asked';
      }
      i += reply.items.length - 1;
    }
    return null;
  }

  /** The results a request ended with: the last user message's tool results, or the trailing function call outputs. */
  function resultsOf(body: any): MockSeen['results'] {
    if (provider === 'anthropic') {
      const last = (body.messages ?? []).at(-1);
      if (!Array.isArray(last?.content)) return [];
      return (last.content as any[]).filter(b => b?.type === 'tool_result').map(b => ({ callId: b.tool_use_id, text: String(b.content ?? '') }));
    }
    const input: any[] = body.input ?? [];
    let end = input.length;
    while (end > 0 && input[end - 1]?.role === 'developer') end -= 1;
    let start = end;
    while (start > 0 && input[start - 1]?.type === 'function_call_output') start -= 1;
    return input.slice(start, end).map(o => ({ callId: o.call_id, text: String(o.output) }));
  }

  /** The provider's response for one step, and the reply it gives (remembered with its prefix). */
  function respond(step: Exclude<MockStep, (seen: MockSeen) => MockStep>, body: any, cache: boolean): Response {
    if ('error' in step) return new Response(JSON.stringify(step.error.body), { status: step.error.status, headers: { 'content-type': 'application/json' } });
    serial += 1;
    const n = serial;
    const { tools, system, list } = units(body);
    const prefix = sha({ tools, system, before: list });
    const calls: string[] = [];
    let items: unknown[];
    let ending: string;
    let outTokens = 20;
    if (provider === 'anthropic') {
      const thinking: unknown[] = [{ type: 'thinking', thinking: '', signature: `MOCKED-signature-${n}-${prefix.slice(0, 24)}` }];
      if (options.redacted) thinking.push({ type: 'redacted_thinking', data: `MOCKED-redacted-${n}` });
      if ('reads' in step) {
        items = [...thinking, ...(step.say ? [{ type: 'text', text: step.say }] : []), ...step.reads.map((read, k) => {
          const id = `toolu_mock_${n}_${k + 1}`;
          calls.push(id);
          return { type: 'tool_use', id, name: read.name, input: typeof read.args === 'string' ? { raw: read.args } : read.args };
        })];
        ending = 'tool_use';
        outTokens += 40 * step.reads.length;
      } else if ('answer' in step) {
        items = [...thinking, { type: 'text', text: step.answer }];
        ending = 'end_turn';
        outTokens += tokens(step.answer);
      } else if ('refuse' in step) {
        items = [];
        ending = 'refusal';
      } else {
        items = [...thinking, { type: 'text', text: '{"statements": [' }];
        ending = 'max_tokens';
      }
    } else {
      const reasoning = { id: `rs_mock_${n}`, type: 'reasoning', summary: [], encrypted_content: `MOCKED-encrypted-${n}-${prefix.slice(0, 24)}` };
      const message = (content: unknown[]) => ({ id: `msg_mock_${n}`, type: 'message', status: 'completed', role: 'assistant', content });
      if ('reads' in step) {
        items = [reasoning, ...(step.say ? [message([{ type: 'output_text', annotations: [], text: step.say }])] : []), ...step.reads.map((read, k) => {
          const callId = `call_mock_${n}_${k + 1}`;
          calls.push(callId);
          return {
            id: `fc_mock_${n}_${k + 1}`, type: 'function_call', status: 'completed', call_id: callId, name: read.name,
            arguments: typeof read.args === 'string' ? read.args : JSON.stringify(read.args),
          };
        })];
        ending = 'completed';
        outTokens += 40 * step.reads.length;
      } else if ('answer' in step) {
        items = [reasoning, message([{ type: 'output_text', annotations: [], text: step.answer }])];
        ending = 'completed';
        outTokens += tokens(step.answer);
      } else if ('refuse' in step) {
        items = [reasoning, message([{ type: 'refusal', refusal: 'MOCKED refusal.' }])];
        ending = 'completed';
      } else {
        items = [reasoning];
        ending = 'incomplete';
      }
    }
    // Each reply is serialised once and parsed back, so what is remembered is exactly what the client receives.
    const sent = JSON.parse(JSON.stringify(items)) as unknown[];
    given.set(`reply-${n}`, { items: sent, canonical: sent.map(item => canonicalJson(item)), calls, prefix });

    // Usage: the cache is read for the leading units equal to the previous request's, and written for the rest.
    const now = [canonicalJson(tools), canonicalJson(system), ...list.map(item => canonicalJson(item))];
    let same = 0;
    while (same < now.length && same < previous.length && now[same] === previous[same]) same += 1;
    const total = Math.ceil(now.join('').length / 4);
    const read = cache ? Math.ceil(now.slice(0, same).join('').length / 4) : 0;
    const write = cache ? total - read : 0;
    previous = now;
    const response = provider === 'anthropic'
      ? {
        id: `msg_mock_${n}`, type: 'message', role: 'assistant', model, content: sent, stop_reason: ending, stop_sequence: null,
        usage: { input_tokens: total - read - write, output_tokens: outTokens, cache_creation_input_tokens: write, cache_read_input_tokens: read },
      }
      : {
        id: `resp_mock_${n}`, object: 'response', status: ending, model, store: false, output: sent, error: null,
        incomplete_details: ending === 'incomplete' ? { reason: 'max_output_tokens' } : null,
        usage: { input_tokens: total, input_tokens_details: { cached_tokens: read, cache_write_tokens: write }, output_tokens: outTokens },
      };
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  }

  const fetch: FetchLike = async (url, init) => {
    const raw = String(init.body);
    const body = JSON.parse(raw);
    requests.push({ url, headers: { ...(init.headers as Record<string, string>) }, raw, body });
    const broken = check(body);
    if (broken) return refuse(broken);
    let step = steps.shift();
    if (!step) throw new Error('Unexpected provider call: the mock model has no step left');
    while (typeof step === 'function') step = step({ request: requests.length, results: resultsOf(body), body });
    const cache = provider === 'anthropic' ? body.cache_control !== undefined : body.prompt_cache_options === undefined;
    return respond(step, body, cache);
  };

  return {
    provider,
    model,
    fetch,
    requests,
    violations,
    play: (...more: MockStep[]) => { steps.push(...more); },
    pending: () => steps.length,
  };
}

export type MockModel = ReturnType<typeof mockModel>;
