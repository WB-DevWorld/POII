// MOCKED AI PROVIDER, for browser tests only. Loaded into a test API with `node --import <this file> dist/main.js`
// (clean-install.ts, `mockAi`), never by the product. It replaces globalThis.fetch for the two provider hosts only, so
// no request to Anthropic or OpenAI ever leaves the machine: every other address goes to the real fetch unchanged.
//
// It answers like the provider would (Messages API for Anthropic, Responses API for OpenAI, as the API's adapters read
// them): one "decision" candidate for each sentence of the sent document that starts with "Decision:", quoting it with
// its offsets, and a usage that grows with the length of what was sent. An Ask POII request (ADR-0020 §6: a system part
// and messages) gets an answer in the Ask POII format: one statement for each item of the newest message, citing a
// "Decision:" sentence of it or its first line, and one proposal for each passage with a "Decision:" sentence; a
// question that says "nothing covers" gets `not_covered` and no statement, and one that says "broken format" gets text
// that is not the answer format, which the API counts and then fails as `malformed`. A request whose key is not the test key is
// refused by throwing, which the adapter records as no answer: a real key never gets a real call through this file.
const PROVIDER_HOSTS = ['https://api.anthropic.com/', 'https://api.openai.com/'];
export const TEST_AI_KEY = 'test-not-a-real-key';

const realFetch = globalThis.fetch.bind(globalThis);

const urlOf = input => (typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? ''));

/** The document between the prompt's markers (apps/api/src/ai/prompt.ts), exactly as sent. */
function documentOf(prompt) {
  const open = /^<<<(POII-DOCUMENT-[0-9a-f]{16})>>>$/m.exec(prompt);
  if (!open) return '';
  const start = open.index + open[0].length + 1;
  const end = prompt.indexOf(`\n<<<END ${open[1]}>>>`, start);
  return end === -1 ? '' : prompt.slice(start, end);
}

/** One decision for each sentence starting with "Decision:", quoted with its offsets in the document. */
function candidatesOf(document) {
  const out = [];
  for (const match of document.matchAll(/Decision:[^.\n]*\.?/g)) {
    const quote = match[0];
    out.push({
      kind: 'decision',
      title: quote.replace(/^Decision:\s*/, '').replace(/\.$/, '').slice(0, 120) || 'A decision',
      body: '',
      quote,
      startChar: match.index,
      endChar: match.index + quote.length,
    });
  }
  return out;
}

/** The items of an Ask POII message, between POII's item markers (apps/api/src/modules/chats/retrieval.ts wrapItem). */
function itemsOf(message) {
  const out = [];
  for (const match of message.matchAll(/<<<POII-ITEM (\S+) ([0-9a-f]{16})>>>\n([\s\S]*?)\n<<<END POII-ITEM \1 \2>>>/g)) {
    out.push({ key: match[1], text: match[3] });
  }
  return out;
}

/** An Ask POII answer (apps/api/src/ai/ask-answer.ts ASK_ANSWER_JSON_SCHEMA) for the newest message of a chat request. */
function askAnswerOf(message) {
  const heading = 'Message:\n';
  const words = message.slice(message.lastIndexOf(heading) + heading.length);
  if (/nothing covers/i.test(words)) return { coverage: 'not_covered', statements: [], proposals: [] };
  if (/broken format/i.test(words)) return null;
  const statements = [];
  const proposals = [];
  for (const item of itemsOf(message)) {
    const decision = /Decision:[^.\n]*\.?/.exec(item.text);
    // A record's title line ("Title: ...") holds its title; a passage's first line of text after its head.
    const title = /^Title: (.+)$/m.exec(item.text);
    const body = item.text.split('\n\n').slice(1).join('\n\n').split('\n').find(line => line.trim());
    const quote = decision?.[0] ?? title?.[1] ?? body?.trim().slice(0, 80) ?? '';
    if (!quote) continue;
    statements.push({ text: `POII found this in ${item.key}: ${quote}`, citations: [{ item: item.key, quote }] });
    if (decision && item.text.startsWith('Passage.')) {
      const name = decision[0].replace(/^Decision:\s*/, '').replace(/\.$/, '').slice(0, 120);
      proposals.push({ kind: 'decision', title: name, body: '', item: item.key, quote: decision[0] });
    }
  }
  return { coverage: statements.length ? 'answered' : 'not_covered', statements: statements.slice(0, 20), proposals: proposals.slice(0, 5) };
}

function answer(provider, model, prompt, ask) {
  const asked = ask ? askAnswerOf(prompt) : null;
  const text = ask && !asked ? 'This is not in the answer format.' : JSON.stringify(ask ? asked : { candidates: candidatesOf(documentOf(prompt)) });
  const inputTokens = Math.max(1, Math.ceil(prompt.length / 4));
  const outputTokens = Math.max(1, Math.ceil(text.length / 4));
  const body = provider === 'anthropic'
    ? {
      id: 'msg_mocked', type: 'message', role: 'assistant', model, stop_reason: 'end_turn',
      content: [{ type: 'text', text }],
      usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }
    : {
      id: 'resp_mocked', object: 'response', status: 'completed', model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: outputTokens },
    };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async function mockedProviderFetch(input, init) {
  const url = urlOf(input);
  if (!PROVIDER_HOSTS.some(host => url.startsWith(host))) return realFetch(input, init);
  const headers = new Headers(init?.headers);
  const key = headers.get('x-api-key') ?? (headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (key !== TEST_AI_KEY) throw new Error('mock-ai-provider: only the test key is answered; nothing was sent');
  const provider = url.startsWith('https://api.anthropic.com/') ? 'anthropic' : 'openai';
  const body = JSON.parse(String(init?.body ?? '{}'));
  // Ask POII sends a system part (Anthropic `system`; OpenAI a first `developer` message in `input`) and the chat's
  // messages; the newest is last. Finding decisions and organising send OpenAI one string as `input`.
  const ask = provider === 'anthropic' ? typeof body.system === 'string' : Array.isArray(body.input) && body.input[0]?.role === 'developer';
  const messages = provider === 'anthropic' ? body.messages ?? [] : Array.isArray(body.input) ? body.input : [];
  const prompt = ask
    ? String(messages[messages.length - 1]?.content ?? '')
    : provider === 'anthropic' ? String(body.messages?.[0]?.content ?? '') : String(body.input ?? '');
  return answer(provider, String(body.model ?? ''), prompt, ask);
};
