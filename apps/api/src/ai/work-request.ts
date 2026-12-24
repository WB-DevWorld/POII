// ADR-0024 §2 and §11: the shape of a "Work with a model" request, provider-neutral, and how one round is added to it.
// Each round's request is the one before it, then the model's reply exactly as received, then one result per read
// request of that reply, in the order asked. Nothing earlier is edited or reordered, so each round reads from the
// provider's cache what the one before wrote, and the reasoning items in every reply stay valid: both providers check
// what came before a reasoning item when it is sent back (Anthropic: "Send each assistant turn back exactly as the API
// returned it"; "Put every update in a new message at the end", prefix checks on thinking blocks, read 2026-12-13,
// https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks. OpenAI: "changes to the
// history preceding a reasoning item can cause the API to drop that reasoning", reasoning guide, read 2026-12-13,
// https://developers.openai.com/api/docs/guides/reasoning).
//
// Building the messages of a turn (the person's message, the history in either form, the reads served, the fixed lines,
// the limits) is the turn's (ADR-0024 §15 PR 4). This file only keeps every request well formed; the clients refuse to
// send one that is not, before anything leaves POII.
import type {
  AiProviderName, AiProviderReply, AiToolResult, AiWorkMessage, AiWorkRequest, ProviderWorkResult,
} from '../ports/ai-execution.js';

/** The ids of the read requests in a reply, in the order asked; null when the reply cannot be read as one of this provider's. */
export type CallIdsOf = (reply: AiProviderReply) => string[] | null;

/**
 * Why a request cannot be sent, or null when it can. Messages alternate between the person's side (`user`, `results`) and
 * the model's (`assistant`, `reply`), start and end on the person's side; a reply that asks to read is followed by exactly
 * one result per request, in the order asked, and a reply that answers by the next message; every reply was written by
 * this provider and model. The reason names positions and kinds only, never text.
 */
export function workRequestProblem(
  request: AiWorkRequest, expect: { provider: AiProviderName; model: string; callIdsOf: CallIdsOf },
): string | null {
  const { messages } = request;
  if (!request.instructions) return 'the instructions are empty';
  if (!messages.length) return 'there are no messages';
  const side = (m: AiWorkMessage) => (m.kind === 'user' || m.kind === 'results' ? 'person' : 'model');
  if (side(messages[0]!) !== 'person' || messages[0]!.kind !== 'user') return 'the first message is not the person\'s';
  if (side(messages[messages.length - 1]!) !== 'person') return 'the last message is not on the person\'s side';
  let asked: string[] | null = null;
  for (const [index, message] of messages.entries()) {
    const at = `message ${index + 1}`;
    if (index > 0 && side(message) === side(messages[index - 1]!)) return `${at} does not alternate with the one before it`;
    if (asked && message.kind !== 'results') return `${at} does not answer the read requests of the reply before it`;
    switch (message.kind) {
      case 'user':
      case 'assistant':
        if (!message.text) return `${at} is empty`;
        break;
      case 'reply': {
        const reply = message.reply;
        if (reply.provider !== expect.provider || reply.model !== expect.model) {
          return `${at} is a reply of another provider or model, which cannot be sent back; the history must be sent plain`;
        }
        const ids = expect.callIdsOf(reply);
        if (!ids) return `${at} is not a reply this provider wrote`;
        asked = ids.length ? ids : null;
        break;
      }
      case 'results': {
        if (!asked) return `${at} holds results that no reply asked for`;
        const ids = message.results.map(r => r.callId);
        if (ids.length !== asked.length || ids.some((id, i) => id !== asked![i])) {
          return `${at} does not hold one result per read request, in the order asked`;
        }
        if (message.results.some(r => !r.text)) return `${at} holds an empty result`;
        if (message.note === '') return `${at} holds an empty note`;
        asked = null;
        break;
      }
    }
  }
  return null;
}

/**
 * A work request a client could not render (workRequestProblem): nothing was sent, so nothing is billed and the
 * reservation is released. The reason names positions and kinds, never text.
 */
export function workNotSent(error: unknown): ProviderWorkResult {
  const reason = error instanceof Error ? error.message : 'unknown';
  return {
    outcome: 'malformed', reply: null, toolCalls: [], text: null, errors: [`POII could not build this request (${reason}); nothing was sent.`],
    usage: null, httpStatus: null, notBilled: true, stoppedEarly: false,
  };
}

/**
 * The next round's request: this round's, then the reply as received, then the results in the order asked and POII's
 * note, if any. Throws when the reply did not ask to read or the results do not answer its requests one by one in order:
 * that is a fault in POII's own code, never in the model's reply.
 */
export function withRound(
  request: AiWorkRequest, round: Pick<ProviderWorkResult, 'reply' | 'toolCalls'>, results: AiToolResult[], note: string | null = null,
): AiWorkRequest {
  if (!round.reply || !round.toolCalls.length) throw new Error('Only a reply that asked to read is answered with results');
  const asked = round.toolCalls.map(c => c.callId);
  if (results.length !== asked.length || results.some((r, i) => r.callId !== asked[i])) {
    throw new Error('A round is answered with one result per read request, in the order asked');
  }
  return {
    tools: request.tools,
    instructions: request.instructions,
    messages: [...request.messages, { kind: 'reply', reply: round.reply }, { kind: 'results', results: [...results], note }],
  };
}
