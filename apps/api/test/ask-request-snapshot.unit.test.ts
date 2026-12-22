// "From my records" (ADR-0020) and the one-shot tasks, byte for byte: the exact URL, headers (the key left out) and body
// that each provider client puts on the wire, pinned by sha256. Written before ADR-0024's "Work with a model" was added
// to the same clients (§15 PR 3), with the hashes taken from the clients as they were then, so that any change to what
// the first mode sends fails here (ADR-0024 §16: "the first mode and its requests, byte for byte"). A change that is meant
// is its own gated PR and updates these hashes with a reason. Provider responses are MOCKED; no provider is called.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { ASK_ANSWER_JSON_SCHEMA } from '../src/ai/ask-answer.js';
import { answerMessageText } from '../src/ai/ask-request.js';
import { ORGANISE_FORMAT } from '../src/ai/organise.js';
import { askSystem } from '../src/ai/prompt.js';
import { sha256Hex } from '../src/common/util.js';
import type { AiChatRequest, FetchLike } from '../src/ports/ai-execution.js';
import { FAKE_KEY } from './ai.helpers.js';

interface Wire { url: string; headers: Record<string, string>; body: string }

/** MOCKED fetch that keeps the raw bytes of every request and answers with a fixed body. */
function capture(answer: unknown) {
  const wires: Wire[] = [];
  const fetch: FetchLike = async (url, init) => {
    const headers = { ...(init.headers as Record<string, string>) };
    delete headers['x-api-key'];
    delete headers.authorization;
    wires.push({ url, headers, body: String(init.body) });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, wires };
}

/** One request's fingerprint: its URL, its headers in the order sent, and its body exactly as sent. */
const fingerprint = (wire: Wire): string => sha256Hex(`${wire.url}\n${JSON.stringify(Object.entries(wire.headers))}\n${wire.body}`);

const request: AiChatRequest = {
  system: askSystem(1),
  messages: [
    { role: 'user', text: 'Message:\nWhen does the ferry leave?' },
    { role: 'assistant', text: answerMessageText('The ferry leaves at 07:15. [M1]') },
    { role: 'user', text: 'Message:\nAnd on Sundays?' },
  ],
};
const ANSWER = JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] });
const anthropicOk = {
  id: 'msg_mocked', type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: ANSWER }], stop_reason: 'end_turn',
  usage: { input_tokens: 10, output_tokens: 5 },
};
const openaiOk = {
  id: 'resp_mocked', object: 'response', status: 'completed', model: 'gpt-test', store: false,
  output: [{ type: 'message', content: [{ type: 'output_text', text: ANSWER }] }],
  usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 5 },
};
const answerOptions = (cache: boolean) => ({ maxOutputTokens: 8000, timeoutMs: 5000, schema: ASK_ANSWER_JSON_SCHEMA, cache });

test('Anthropic, "From my records" and the one-shot tasks: the bytes on the wire are unchanged', async () => {
  const { fetch, wires } = capture(anthropicOk);
  const client = new AnthropicAiExecution({ apiKey: FAKE_KEY, model: 'claude-sonnet-5-5', fetch });
  await client.answer(request, answerOptions(true));
  await client.answer(request, answerOptions(false));
  await client.extract('A span of text.', { maxOutputTokens: 8000, timeoutMs: 5000 });
  await client.extract('A span of text.', { maxOutputTokens: 8000, timeoutMs: 5000, format: ORGANISE_FORMAT });
  assert.equal(wires.length, 4);
  for (const wire of wires) assert.equal(wire.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(wires.map(fingerprint), [
    'b121a1c5a15b15449c44cb7bc61aa49b5d98dc85816c3d4032c57d5895a1b583',
    '5d3ddd24ef8dd9aec0a3a3c2c3d09ff8aca54fa0499d3be5ee4e92acc3ff910a',
    '959aaf1ad01faaad59b035011c84477be1efb42ef6b8a817c228a20d887d11fe',
    '79c176c7973f83311db2448f633c459af96b70436cdf1c7fc5d52d75fe09051b',
  ]);
});

test('OpenAI, "From my records" and the one-shot tasks: the bytes on the wire are unchanged', async () => {
  const { fetch, wires } = capture(openaiOk);
  const client = new OpenAiAiExecution({ apiKey: FAKE_KEY, model: 'gpt-6.2-sol', fetch });
  await client.answer(request, answerOptions(true));
  await client.answer(request, answerOptions(false));
  await client.extract('A span of text.', { maxOutputTokens: 8000, timeoutMs: 5000 });
  await client.extract('A span of text.', { maxOutputTokens: 8000, timeoutMs: 5000, format: ORGANISE_FORMAT });
  assert.equal(wires.length, 4);
  assert.deepEqual(wires.map(fingerprint), [
    '7c427275140468b15c0c172d4a679256c668e025d80d724b50a3e90e156b158f',
    '9d41b7f14a8e085b96ec9f10495b18e1ae23fea491f6e3328ab2661ba23f6000',
    '96902de15e9b36b0075fabcf91569054a671567f99de685f5fdcdbc823693873',
    '2d144750a1b90a00ca5ad08da4fd10ca8967d1fcdf58cb17a31e646098dfaf03',
  ]);
});
