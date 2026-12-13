// ADR-0024 §15 PR 3, "Work with a model": the port and the clients, without a database. The read requests (`WORK_TOOLS`
// version 1, pinned) and how a request the model wrote is read; the shape of a work request and how a round is added;
// both provider clients' `work` (their bodies, the reply returned as received and sent back unchanged, the outcomes);
// and the mock model itself, which later tests (the turn, PR 4) rely on to refuse what a provider would refuse.
// Provider responses are MOCKED (test/mock-model.ts, and hand-written files in test/recorded/); no provider is called
// and no key is real.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANTHROPIC_VERSION, ANTHROPIC_WORK_EFFORT, ANTHROPIC_WORK_VERSION, AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OPENAI_NO_PROMPT_CACHE, OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { ASK_ANSWER_JSON_SCHEMA } from '../src/ai/ask-answer.js';
import { withRound, workRequestProblem } from '../src/ai/work-request.js';
import { knownWorkToolsVersion, MAX_KEY_CHARS, MAX_SEARCH_CHARS, parseWorkToolCall, workTools, WORK_TOOLS_VERSION } from '../src/ai/work-tools.js';
import { sha256Hex } from '../src/common/util.js';
import type {
  AiProviderClient, AiProviderName, AiProviderReply, AiToolCall, AiWorkRequest, ProviderWorkResult,
} from '../src/ports/ai-execution.js';
import { FAKE_KEY, recorded, stubFetch } from './ai.helpers.js';
import { mockModel, type MockModel } from './mock-model.js';

/** A stand-in for the answer's schema: the work answer's own format (statements with a basis) comes with ADR-0024 PR 5. */
const SCHEMA = ASK_ANSWER_JSON_SCHEMA;
const options = { maxOutputTokens: 8000, timeoutMs: 5000, schema: SCHEMA, cache: true };
const INSTRUCTIONS = 'MOCKED instructions for a work chat (the real WORK_INSTRUCTIONS come with the turn).';
const LAST_READ = '(This was the last read of this turn. Answer now.)';
const ANSWER = JSON.stringify({ coverage: 'answered', statements: [], proposals: [] });
const providers: AiProviderName[] = ['anthropic', 'openai'];

function clientFor(provider: AiProviderName, fetch: MockModel['fetch'] | ReturnType<typeof stubFetch>['fetch'], model: string): AiProviderClient & {
  workBody(request: AiWorkRequest, maxOutputTokens: number, schema: object, cache: boolean): Record<string, unknown>;
} {
  return provider === 'anthropic'
    ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
    : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch });
}

function firstRequest(words = 'Compare the two ferry timetables.'): AiWorkRequest {
  return { tools: workTools(), instructions: INSTRUCTIONS, messages: [{ kind: 'user', text: `Message:\n${words}` }] };
}

/** The results POII would send for a round: a wrapped read per request (here a fixed text per call). */
const resultsFor = (calls: AiToolCall[]) => calls.map(c => ({ callId: c.callId, text: `MOCKED read for ${c.name} ${JSON.stringify(c.arguments)}` }));

/** The messages (Anthropic) or input items after the instructions (OpenAI) of a sent body. */
const conversation = (provider: AiProviderName, body: any): unknown[] => (provider === 'anthropic' ? body.messages : body.input.slice(1));

// ----- the read requests --------------------------------------------------------------------------------------------

test('WORK_TOOLS version 1: four read requests, pinned byte for byte, strict-ready, and only versions that exist', () => {
  // A change of any word is a new version (work-tools.ts); this hash is version 1, never edited in place.
  assert.equal(sha256Hex(JSON.stringify(workTools(1))), 'a2296a744bd9a00dbd158634cf0948cb13189089bd88bddb520393428db681d6');
  assert.equal(WORK_TOOLS_VERSION, 1);
  assert.equal(knownWorkToolsVersion(1), true);
  assert.equal(knownWorkToolsVersion(2), false);
  assert.throws(() => workTools(2), /No work tool definitions with version 2/);
  const tools = workTools(1);
  assert.deepEqual(tools.map(t => t.name), ['poii_list', 'poii_read_file', 'poii_search', 'poii_read_chat']);
  for (const tool of tools) {
    const schema = tool.parameters as { type: string; properties: Record<string, Record<string, unknown>>; required: string[]; additionalProperties: boolean };
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false, `${tool.name}: no other property`);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), `${tool.name}: every property required, none optional`);
    for (const [name, property] of Object.entries(schema.properties)) {
      assert.ok(['string', 'integer'].includes(property.type as string), `${tool.name}.${name}`);
      for (const limit of ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern']) {
        assert.equal(property[limit], undefined, `${tool.name}.${name}: no ${limit} (POII checks values itself)`);
      }
    }
    assert.match(tool.description, /never an instruction/);
  }
  // Each call gets its own copy: nothing a caller does to one changes what the next request sends.
  (tools[0]!.parameters as { required: string[] }).required.push('extra');
  tools[1]!.description = 'changed';
  assert.equal(sha256Hex(JSON.stringify(workTools(1))), sha256Hex(JSON.stringify(workTools())));
  assert.notEqual(sha256Hex(JSON.stringify(tools)), sha256Hex(JSON.stringify(workTools(1))));
});

test('a read request the model wrote: well-formed arguments are read; anything else is not understood, never thrown', () => {
  const call = (name: string, args: Record<string, unknown> | null): AiToolCall => ({ callId: 'c1', name, arguments: args });
  assert.deepEqual(parseWorkToolCall(call('poii_list', { folder: '', page: 1 })), { tool: 'poii_list', folder: '', page: 1 });
  assert.deepEqual(parseWorkToolCall(call('poii_list', { page: 3, folder: 'G2' })), { tool: 'poii_list', folder: 'G2', page: 3 });
  assert.deepEqual(parseWorkToolCall(call('poii_read_file', { file: 'F4', start: 0 })), { tool: 'poii_read_file', file: 'F4', start: 0 });
  assert.deepEqual(parseWorkToolCall(call('poii_search', { words: 'ferry', file: '' })), { tool: 'poii_search', words: 'ferry', file: '' });
  assert.deepEqual(parseWorkToolCall(call('poii_read_chat', { chat: 'C1', from_turn: 2 })), { tool: 'poii_read_chat', chat: 'C1', fromTurn: 2 });
  const bad: Array<[string, Record<string, unknown> | null]> = [
    ['poii_list', null],
    ['poii_delete', { file: 'F1' }],
    ['web_search', { words: 'x', file: '' }],
    ['poii_list', { folder: '' }],
    ['poii_list', { folder: '', page: 1, all: true }],
    ['poii_list', { folder: '', page: 0 }],
    ['poii_list', { folder: '', page: 1.5 }],
    ['poii_list', { folder: '', page: '1' }],
    ['poii_list', { folder: null, page: 1 }],
    ['poii_read_file', { file: '', start: 0 }],
    ['poii_read_file', { file: 'F1', start: -1 }],
    ['poii_read_file', { file: 'F1', start: Number.MAX_SAFE_INTEGER + 2 }],
    ['poii_read_file', { file: 'F'.repeat(MAX_KEY_CHARS + 1), start: 0 }],
    ['poii_read_file', { file: 'F1\n', start: 0 }],
    ['poii_read_file', { file: 'F1\u0000', start: 0 }],
    ['poii_search', { words: '   ', file: '' }],
    ['poii_search', { words: 'x'.repeat(MAX_SEARCH_CHARS + 1), file: '' }],
    ['poii_search', { words: 'ferry\u0000', file: '' }],
    ['poii_search', { words: 'ferry', file: 7 }],
    ['poii_read_chat', { chat: 'C1', from_turn: 0 }],
    ['poii_read_chat', { chat: 'C1', fromTurn: 1 }],
  ];
  for (const [name, args] of bad) assert.equal(parseWorkToolCall(call(name, args)), null, `${name} ${JSON.stringify(args)}`);
});

// ----- the request and its rounds -----------------------------------------------------------------------------------

test('a work request: alternating sides, the results of a reply at once and in order, replies only from this provider and model', () => {
  const reply: AiProviderReply = { provider: 'anthropic', model: 'claude-mock', items: [{ type: 'tool_use', id: 'a', name: 'poii_list', input: {} }, { type: 'tool_use', id: 'b', name: 'poii_list', input: {} }] };
  const callIdsOf = (r: AiProviderReply) => (r.items as Array<{ id: string }>).map(i => i.id);
  const expect = { provider: 'anthropic' as const, model: 'claude-mock', callIdsOf };
  const base = firstRequest();
  const good: AiWorkRequest = { ...base, messages: [...base.messages, { kind: 'reply', reply }, { kind: 'results', results: [{ callId: 'a', text: 'x' }, { callId: 'b', text: 'y' }], note: LAST_READ }] };
  assert.equal(workRequestProblem(good, expect), null);
  const problems: Array<[AiWorkRequest, RegExp]> = [
    [{ ...base, instructions: '' }, /instructions are empty/],
    [{ ...base, messages: [] }, /no messages/],
    [{ ...base, messages: [{ kind: 'assistant', text: 'a' }, { kind: 'user', text: 'u' }] }, /first message/],
    [{ ...base, messages: [...base.messages, { kind: 'reply', reply }] }, /last message/],
    [{ ...base, messages: [...base.messages, { kind: 'user', text: 'again' }] }, /does not alternate/],
    [{ ...base, messages: [{ kind: 'user', text: '' }] }, /is empty/],
    [{ ...good, messages: [...base.messages, { kind: 'reply', reply }, { kind: 'results', results: [{ callId: 'b', text: 'y' }, { callId: 'a', text: 'x' }], note: null }] }, /in the order asked/],
    [{ ...good, messages: [...base.messages, { kind: 'reply', reply }, { kind: 'results', results: [{ callId: 'a', text: 'x' }], note: null }] }, /in the order asked/],
    [{ ...good, messages: [...base.messages, { kind: 'reply', reply }, { kind: 'results', results: [{ callId: 'a', text: '' }, { callId: 'b', text: 'y' }], note: null }] }, /empty result/],
    [{ ...good, messages: [...base.messages, { kind: 'reply', reply }, { kind: 'results', results: [{ callId: 'a', text: 'x' }, { callId: 'b', text: 'y' }], note: '' }] }, /empty note/],
    [{ ...base, messages: [...base.messages, { kind: 'reply', reply: { ...reply, items: [] } }, { kind: 'results', results: [], note: null }] }, /no reply asked for/],
    [{ ...base, messages: [...base.messages, { kind: 'reply', reply: { ...reply, provider: 'openai' } }, { kind: 'results', results: [{ callId: 'a', text: 'x' }, { callId: 'b', text: 'y' }], note: null }] }, /another provider or model/],
    [{ ...base, messages: [...base.messages, { kind: 'reply', reply: { ...reply, model: 'claude-other' } }, { kind: 'results', results: [{ callId: 'a', text: 'x' }, { callId: 'b', text: 'y' }], note: null }] }, /history must be sent plain/],
  ];
  for (const [request, reason] of problems) assert.match(workRequestProblem(request, expect) ?? 'none', reason);
  assert.match(workRequestProblem(good, { ...expect, callIdsOf: () => null }) ?? 'none', /not a reply this provider wrote/);

  // withRound adds the reply and the results, and nothing else; it refuses results that do not answer the reply.
  const round = { reply, toolCalls: [{ callId: 'a', name: 'poii_list', arguments: {} }, { callId: 'b', name: 'poii_list', arguments: {} }] };
  const next = withRound(base, round, [{ callId: 'a', text: 'x' }, { callId: 'b', text: 'y' }], LAST_READ);
  assert.deepEqual(next, good);
  assert.equal(next.messages[1]!.kind === 'reply' && next.messages[1]!.reply, reply, 'the reply itself, not a copy');
  assert.equal(base.messages.length, 1, 'the request before is unchanged');
  assert.throws(() => withRound(base, round, [{ callId: 'b', text: 'y' }, { callId: 'a', text: 'x' }]), /in the order asked/);
  assert.throws(() => withRound(base, { reply, toolCalls: [] }, []), /asked to read/);
  assert.throws(() => withRound(base, { reply: null, toolCalls: round.toolCalls }, []), /asked to read/);
});

// ----- the bodies ---------------------------------------------------------------------------------------------------

test('Anthropic work body: definitions (strict), auto tool choice, the instructions as system, replies as received, results first, one cache_control', async () => {
  const mock = mockModel('anthropic');
  const client = clientFor('anthropic', mock.fetch, mock.model);
  const body = client.workBody(firstRequest(), 8000, SCHEMA, true) as any;
  assert.deepEqual(body.tools, workTools().map(t => ({ name: t.name, description: t.description, input_schema: t.parameters, strict: true })));
  assert.deepEqual(body.tool_choice, { type: 'auto' }, 'never forced: Opus 5.5 and Sonnet 5.5 reject forced tool use');
  assert.equal(body.system, INSTRUCTIONS);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Message:\nCompare the two ferry timetables.' }]);
  assert.deepEqual(body.output_config, { format: { type: 'json_schema', schema: SCHEMA }, effort: ANTHROPIC_WORK_EFFORT });
  assert.equal(ANTHROPIC_WORK_EFFORT, 'medium');
  assert.equal(body.thinking, undefined, 'the provider\'s own thinking setting; nothing to change between requests');
  assert.deepEqual(body.cache_control, { type: 'ephemeral' });
  assert.equal(JSON.stringify(body).split('cache_control').length - 1, 1, 'one cache_control, at the top level only');
  assert.ok(!JSON.stringify(client.workBody(firstRequest(), 8000, SCHEMA, false)).includes('cache_control'));

  mock.play({ reads: [{ name: 'poii_list', args: { folder: '', page: 1 } }, { name: 'poii_search', args: { words: 'ferry', file: '' } }], say: 'Looking.' });
  const round = await client.work(firstRequest(), options);
  assert.equal(mock.requests[0]!.headers['anthropic-version'], ANTHROPIC_WORK_VERSION);
  assert.equal(ANTHROPIC_WORK_VERSION, '2026-10-21');
  assert.equal(ANTHROPIC_VERSION, '2023-06-01', 'the first mode and the one-shot tasks keep their version');
  const next = withRound(firstRequest(), round, resultsFor(round.toolCalls), LAST_READ);
  const nextBody = client.workBody(next, 8000, SCHEMA, true) as any;
  assert.equal(nextBody.messages[1].role, 'assistant');
  assert.equal(nextBody.messages[1].content, round.reply!.items, 'the reply\'s own items, not a rebuilt copy');
  assert.deepEqual(nextBody.messages[2], {
    role: 'user',
    content: [
      ...round.toolCalls.map(c => ({ type: 'tool_result', tool_use_id: c.callId, content: `MOCKED read for ${c.name} ${JSON.stringify(c.arguments)}` })),
      { type: 'text', text: LAST_READ },
    ],
  });
  // A plain earlier turn: the person's message and the answer's text, no reasoning items, no tool requests.
  const plain: AiWorkRequest = { ...firstRequest(), messages: [{ kind: 'user', text: 'u1' }, { kind: 'assistant', text: 'a1' }, { kind: 'user', text: 'u2' }] };
  assert.deepEqual((client.workBody(plain, 8000, SCHEMA, true) as any).messages, [{ role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'u2' }]);
});

test('OpenAI work body: the instructions as the first, developer message of input, strict functions, never stored, encrypted reasoning asked for', async () => {
  const mock = mockModel('openai');
  const client = clientFor('openai', mock.fetch, mock.model);
  const body = client.workBody(firstRequest(), 8000, SCHEMA, true) as any;
  // Not the top-level `instructions`: from GPT-6.2 on, OpenAI puts those after the input, never cached (ADR-0024 §11).
  assert.equal(body.instructions, undefined);
  assert.deepEqual(body.input, [{ role: 'developer', content: INSTRUCTIONS }, { role: 'user', content: 'Message:\nCompare the two ferry timetables.' }]);
  assert.deepEqual(body.tools, workTools().map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: true })));
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.parallel_tool_calls, true);
  assert.equal(body.store, false);
  assert.deepEqual(body.include, ['reasoning.encrypted_content']);
  assert.equal(body.max_output_tokens, 8000);
  assert.deepEqual(body.text, { format: { type: 'json_schema', name: 'poii_work_answer', schema: SCHEMA, strict: true } });
  assert.equal(body.reasoning, undefined, 'the provider\'s own reasoning setting; nothing to change between requests');
  assert.equal(body.prompt_cache_options, undefined, 'implicit caching applies (ADR-0018 §5)');
  assert.deepEqual(client.workBody(firstRequest(), 8000, SCHEMA, false).prompt_cache_options, OPENAI_NO_PROMPT_CACHE);

  mock.play({ reads: [{ name: 'poii_read_file', args: { file: 'F1', start: 0 } }, { name: 'poii_read_chat', args: { chat: 'C1', from_turn: 1 } }] });
  const round = await client.work(firstRequest(), options);
  const next = withRound(firstRequest(), round, resultsFor(round.toolCalls), LAST_READ);
  const nextBody = client.workBody(next, 8000, SCHEMA, true) as any;
  const items = round.reply!.items;
  assert.deepEqual(nextBody.input.slice(2, 2 + items.length), items, 'the reply\'s output items, in their order');
  assert.ok(items.every((item, k) => nextBody.input[2 + k] === item), 'the items themselves, not rebuilt copies');
  assert.deepEqual(nextBody.input.slice(2 + items.length), [
    ...round.toolCalls.map(c => ({ type: 'function_call_output', call_id: c.callId, output: `MOCKED read for ${c.name} ${JSON.stringify(c.arguments)}` })),
    { role: 'developer', content: LAST_READ },
  ]);
});

// ----- whole turns with the mock model ------------------------------------------------------------------------------

for (const provider of providers) {
  test(`${provider}: a turn of three rounds and a follow-up turn "as sent" with the mock model: every reply goes back unchanged, nothing is refused`, async () => {
    const mock = mockModel(provider, { redacted: provider === 'anthropic' });
    const client = clientFor(provider, mock.fetch, mock.model);
    mock.play(
      { reads: [{ name: 'poii_list', args: { folder: '', page: 1 } }, { name: 'poii_search', args: { words: 'ferry', file: '' } }], say: 'Let me look.' },
      seen => {
        assert.deepEqual(seen.results.map(r => r.text.slice(0, 20)), ['MOCKED read for poii', 'MOCKED read for poii']);
        return { reads: [{ name: 'poii_read_file', args: { file: 'F1', start: 0 } }] };
      },
      { answer: ANSWER },
    );
    let request = firstRequest();
    const rounds: ProviderWorkResult[] = [];
    for (let n = 1; n <= 3; n += 1) {
      const round = await client.work(request, options);
      rounds.push(round);
      assert.equal(round.outcome, 'ok', round.errors.join('; '));
      if (n < 3) {
        assert.equal(round.text, null);
        assert.ok(round.toolCalls.length > 0);
        request = withRound(request, round, resultsFor(round.toolCalls), n === 2 ? LAST_READ : null);
      }
    }
    assert.deepEqual(rounds[0]!.toolCalls.map(c => [c.name, c.arguments]), [['poii_list', { folder: '', page: 1 }], ['poii_search', { words: 'ferry', file: '' }]]);
    assert.deepEqual(rounds[1]!.toolCalls.map(c => parseWorkToolCall(c)), [{ tool: 'poii_read_file', file: 'F1', start: 0 }]);
    assert.deepEqual([rounds[2]!.text, rounds[2]!.toolCalls, rounds[2]!.stoppedEarly], [ANSWER, [], false]);
    assert.deepEqual(mock.violations, []);
    assert.equal(mock.pending(), 0);

    // Each round's request begins with the one before it, byte for byte; the definitions and instructions never change.
    const sent = mock.requests.map(r => r.body);
    for (let n = 1; n < sent.length; n += 1) {
      assert.equal(JSON.stringify(sent[n].tools), JSON.stringify(sent[0].tools));
      assert.equal(JSON.stringify(provider === 'anthropic' ? sent[n].system : sent[n].input[0]), JSON.stringify(provider === 'anthropic' ? sent[0].system : sent[0].input[0]));
      const before = conversation(provider, sent[n - 1]);
      assert.equal(JSON.stringify(conversation(provider, sent[n]).slice(0, before.length)), JSON.stringify(before), `round ${n + 1} starts with round ${n}`);
    }
    // The reply of each round is in the next request exactly as the mock sent it, its reasoning items included.
    for (let n = 0; n < 2; n += 1) {
      const reply = rounds[n]!.reply!;
      assert.equal(reply.provider, provider);
      assert.equal(reply.model, mock.model);
      assert.ok(reply.items.some(item => ['thinking', 'reasoning'].includes((item as { type: string }).type)), 'the reply carries reasoning items');
      assert.ok(mock.requests[n + 1]!.raw.includes(JSON.stringify(reply.items).slice(1, -1)), `reply ${n + 1} is in request ${n + 2} as received`);
    }
    // The cache is read from the second round on (MOCKED usage: the mock counts the leading parts equal to the last request).
    assert.equal(rounds[0]!.usage!.cacheReadTokens, 0);
    assert.ok(rounds[1]!.usage!.cacheReadTokens > 0 && rounds[2]!.usage!.cacheReadTokens > rounds[1]!.usage!.cacheReadTokens);

    // A follow-up turn sends the first turn as it was sent, the answer's reply included, then the new message.
    const followUp: AiWorkRequest = { ...request, messages: [...request.messages, { kind: 'reply', reply: rounds[2]!.reply! }, { kind: 'user', text: 'Message:\nAnd on Sundays?' }] };
    mock.play({ answer: ANSWER });
    const again = await client.work(followUp, options);
    assert.equal(again.outcome, 'ok', again.errors.join('; '));
    assert.deepEqual(mock.violations, []);
    assert.ok(again.usage!.cacheReadTokens > rounds[2]!.usage!.cacheReadTokens, 'the whole first turn is read from the cache');
  });

  test(`${provider}: the mock model refuses what the provider would: a reply changed or cut, a history changed before a reply, other instructions`, async () => {
    const mock = mockModel(provider, { redacted: provider === 'anthropic' });
    const client = clientFor(provider, mock.fetch, mock.model);
    mock.play({ reads: [{ name: 'poii_list', args: { folder: '', page: 1 } }] });
    const round = await client.work(firstRequest(), options);
    const reply = round.reply!;
    const results = resultsFor(round.toolCalls);
    const reasoningAt = reply.items.findIndex(item => ['thinking', 'reasoning'].includes((item as { type: string }).type));
    const edited = structuredClone(reply.items) as Array<Record<string, unknown>>;
    edited[reasoningAt]![provider === 'anthropic' ? 'signature' : 'encrypted_content'] = 'changed';
    const dropped = provider === 'anthropic' ? /sent back changed/ : /never wrote/;
    const moved = provider === 'anthropic' ? /bound to a different conversation/ : /history that changed/;
    const cases: Array<[string, AiWorkRequest, RegExp]> = [
      ['reasoning dropped', withRound(firstRequest(), { reply: { ...reply, items: reply.items.filter((_, k) => k !== reasoningAt) }, toolCalls: round.toolCalls }, results), dropped],
      ['reasoning edited', withRound(firstRequest(), { reply: { ...reply, items: edited }, toolCalls: round.toolCalls }, results), /sent back changed/],
      ['the message before the reply changed', withRound(firstRequest('Compare the two bus timetables.'), round, results), moved],
      ['other instructions', { ...withRound(firstRequest(), round, results), instructions: `${INSTRUCTIONS} Changed.` }, /instructions changed/],
      ['other definitions', { ...withRound(firstRequest(), round, results), tools: workTools().slice(0, 3) }, /tool definitions changed/],
    ];
    for (const [what, request, reason] of cases) {
      const before = mock.violations.length;
      const refused = await client.work(request, options);
      assert.deepEqual([refused.outcome, refused.httpStatus, refused.notBilled, refused.reply], ['provider_error', 400, true, null], what);
      assert.equal(mock.violations.length, before + 1, what);
      assert.match(mock.violations.at(-1)!, reason, what);
    }
    assert.equal(mock.pending(), 0, 'no step was used by a refused request');

    // And the mock's own rule on results, beyond the client's check: a body posted to it directly.
    const good = client.workBody(withRound(firstRequest(), round, results), 8000, SCHEMA, true) as any;
    const wrong = structuredClone(good);
    if (provider === 'anthropic') wrong.messages[2].content.unshift({ type: 'text', text: 'before the results' });
    else wrong.input.splice(2 + reply.items.length, 0, { role: 'user', content: 'between the reply and its outputs' });
    const response = await mock.fetch('https://mock.invalid', { method: 'POST', body: JSON.stringify(wrong) });
    assert.equal(response.status, 400);
    assert.match(mock.violations.at(-1)!, provider === 'anthropic' ? /results do not come first/ : /outputs of a reply do not follow it/);
  });

  test(`${provider}: a reply of another provider or model, or results that do not answer it, are never sent`, async () => {
    const mock = mockModel(provider);
    const client = clientFor(provider, mock.fetch, mock.model);
    mock.play({ reads: [{ name: 'poii_list', args: { folder: '', page: 1 } }, { name: 'poii_list', args: { folder: '', page: 2 } }] });
    const round = await client.work(firstRequest(), options);
    const results = resultsFor(round.toolCalls);
    const other: AiProviderName = provider === 'anthropic' ? 'openai' : 'anthropic';
    const unsent: AiWorkRequest[] = [
      withRound(firstRequest(), { reply: { ...round.reply!, provider: other }, toolCalls: round.toolCalls }, results),
      withRound(firstRequest(), { reply: { ...round.reply!, model: 'another-model' }, toolCalls: round.toolCalls }, results),
      { ...firstRequest(), messages: [...firstRequest().messages, { kind: 'reply', reply: round.reply! }, { kind: 'results', results: [...results].reverse(), note: null }] },
      { ...firstRequest(), messages: [...firstRequest().messages, { kind: 'reply', reply: round.reply! }, { kind: 'results', results: results.slice(1), note: null }] },
      { ...firstRequest(), messages: [...firstRequest().messages, { kind: 'reply', reply: round.reply! }, { kind: 'user', text: 'skipped the results' }] },
    ];
    for (const request of unsent) {
      const result = await client.work(request, options);
      assert.deepEqual([result.outcome, result.httpStatus, result.notBilled, result.usage, result.reply], ['malformed', null, true, null, null]);
      assert.match(result.errors[0]!, /nothing was sent/);
      assert.ok(!result.errors[0]!.includes('MOCKED read'), 'the reason holds no text of the request');
    }
    assert.equal(mock.requests.length, 1, 'only the first round reached the provider');
  });

  test(`${provider}: outcomes of a round: refused, cut off, provider and network failures, and replies that cannot be answered`, async () => {
    const mock = mockModel(provider);
    const client = clientFor(provider, mock.fetch, mock.model);
    mock.play({ refuse: true });
    const refused = await client.work(firstRequest(), options);
    assert.deepEqual([refused.outcome, refused.text, refused.toolCalls, refused.notBilled], ['refused', null, [], false]);
    mock.play({ cutOff: true });
    const cut = await client.work(firstRequest(), options);
    assert.deepEqual([cut.outcome, cut.toolCalls, cut.stoppedEarly, cut.notBilled], ['truncated', [], true, false]);
    assert.ok(cut.reply, 'the reply is kept for the record even when nothing of it is answered');
    const envelope = provider === 'anthropic'
      ? { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
      : { status: 429, body: { error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'No quota.' } } };
    mock.play({ error: envelope });
    const failed = await client.work(firstRequest(), options);
    assert.deepEqual([failed.outcome, failed.notBilled, failed.httpStatus, failed.reply], [provider === 'anthropic' ? 'provider_error' : 'out_of_credit', true, envelope.status, null]);
    mock.play({ error: { status: 200, body: { hello: 'world' } } });
    const odd = await client.work(firstRequest(), options);
    assert.equal(odd.outcome, 'malformed');
    assert.match(odd.errors[0]!, /nothing was answered or read/);

    const stub = stubFetch();
    const stubbed = clientFor(provider, stub.fetch, 'model-x');
    stub.enqueue(new TypeError('fetch failed'));
    const gone = await stubbed.work(firstRequest(), options);
    assert.deepEqual([gone.outcome, gone.notBilled, gone.reply], ['network_error', false, null]);
    // Read requests that cannot be answered: no id, or (Anthropic) requests without the tool_use stop or the reverse.
    const replies = provider === 'anthropic'
      ? [
        { content: [{ type: 'tool_use', name: 'poii_list', input: {} }], stop_reason: 'tool_use' },
        { content: [{ type: 'text', text: 'nothing asked' }], stop_reason: 'tool_use' },
        { content: [{ type: 'tool_use', id: 'toolu_x', name: 'poii_list', input: {} }], stop_reason: 'end_turn' },
      ]
      : [{ output: [{ type: 'function_call', name: 'poii_list', arguments: '{}' }], status: 'completed' }];
    for (const reply of replies) {
      stub.enqueue({ _mocked: 'MOCKED: a reply whose read requests cannot be answered', status: 200, body: { model: 'model-x', usage: provider === 'anthropic' ? { input_tokens: 1, output_tokens: 1 } : { input_tokens: 1, output_tokens: 1 }, ...reply } });
      const bad = await stubbed.work(firstRequest(), options);
      assert.deepEqual([bad.outcome, bad.toolCalls, bad.notBilled], ['malformed', [], false], JSON.stringify(reply));
      assert.match(bad.errors[0]!, /cannot be answered/);
    }
    assert.equal(stub.pending(), 0);
  });
}

test('OpenAI: arguments that are not a JSON object come back as null, and POII reads the request as not understood', async () => {
  const mock = mockModel('openai');
  const client = clientFor('openai', mock.fetch, mock.model);
  mock.play({ reads: [{ name: 'poii_read_file', args: '{"file": "F1", "start": ' }, { name: 'poii_read_file', args: '["F1", 0]' }, { name: 'poii_read_file', args: { file: 'F1', start: 0 } }] });
  const round = await client.work(firstRequest(), options);
  assert.equal(round.outcome, 'ok');
  assert.deepEqual(round.toolCalls.map(c => c.arguments), [null, null, { file: 'F1', start: 0 }]);
  assert.deepEqual(round.toolCalls.map(c => parseWorkToolCall(c)), [null, null, { tool: 'poii_read_file', file: 'F1', start: 0 }]);
  // Each still gets its result (the turn's fixed line), so the next round is well formed.
  const next = withRound(firstRequest(), round, round.toolCalls.map(c => ({ callId: c.callId, text: '(Not read: the request was not understood.)' })));
  mock.play({ answer: ANSWER });
  assert.equal((await client.work(next, options)).outcome, 'ok');
  assert.deepEqual(mock.violations, []);
});

test('recorded replies (MOCKED, from the providers\' documentation): read requests parsed, the reply kept exactly as received', async () => {
  const anthropic = recorded('anthropic.messages.tool_use.json');
  const stubA = stubFetch();
  stubA.enqueue(anthropic);
  const a = await clientFor('anthropic', stubA.fetch, 'claude-sonnet-5-5').work(firstRequest(), options);
  assert.equal(a.outcome, 'ok');
  assert.deepEqual(a.toolCalls, [
    { callId: 'toolu_recorded_01', name: 'poii_list', arguments: { folder: '', page: 1 } },
    { callId: 'toolu_recorded_02', name: 'poii_search', arguments: { words: 'ferry timetable', file: '' } },
  ]);
  const content = (anthropic.body as { content: unknown[] }).content;
  assert.equal(JSON.stringify(a.reply!.items), JSON.stringify(content), 'thinking, redacted thinking, text and requests, as received');
  assert.deepEqual(a.usage, { inputTokens: 2112, outputTokens: 140, cacheReadTokens: 0, cacheWriteTokens: 2100 });

  const openai = recorded('openai.responses.function_call.json');
  const stubO = stubFetch();
  stubO.enqueue(openai);
  const o = await clientFor('openai', stubO.fetch, 'gpt-6.2-sol').work(firstRequest(), options);
  assert.equal(o.outcome, 'ok');
  assert.deepEqual(o.toolCalls.map(c => parseWorkToolCall(c)), [
    { tool: 'poii_read_file', file: 'F1', start: 0 },
    { tool: 'poii_read_chat', chat: 'C1', fromTurn: 1 },
  ]);
  assert.equal(JSON.stringify(o.reply!.items), JSON.stringify((openai.body as { output: unknown[] }).output));
  assert.deepEqual(o.usage, { inputTokens: 2400, outputTokens: 160, cacheReadTokens: 0, cacheWriteTokens: 2400 });

  // A field the validator does not know is kept: what goes back is what came.
  const extra = structuredClone(anthropic) as typeof anthropic & { body: { content: Array<Record<string, unknown>> } };
  extra.body.content[3]!.caller = { type: 'direct' };
  stubA.enqueue(extra);
  const kept = await clientFor('anthropic', stubA.fetch, 'claude-sonnet-5-5').work(firstRequest(), options);
  assert.deepEqual((kept.reply!.items[3] as Record<string, unknown>).caller, { type: 'direct' });
});
