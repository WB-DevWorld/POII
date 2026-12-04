// MOCKED AI PROVIDER, for browser tests only. Loaded into a test API with `node --import <this file> dist/main.js`
// (clean-install.ts, `mockAi`), never by the product. It replaces globalThis.fetch for the two provider hosts only, so
// no request to Anthropic or OpenAI ever leaves the machine: every other address goes to the real fetch unchanged.
//
// It answers like the provider would (Messages API for Anthropic, Responses API for OpenAI, as the API's adapters read
// them): one "decision" candidate for each sentence of the sent document that starts with "Decision:", quoting it with
// its offsets, and a usage that grows with the length of what was sent. A request whose key is not the test key is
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

function answer(provider, model, prompt) {
  const text = JSON.stringify({ candidates: candidatesOf(documentOf(prompt)) });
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
  const prompt = provider === 'anthropic' ? String(body.messages?.[0]?.content ?? '') : String(body.input ?? '');
  return answer(provider, String(body.model ?? ''), prompt);
};
