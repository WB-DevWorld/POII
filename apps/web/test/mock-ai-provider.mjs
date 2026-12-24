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
// that is not the answer format, which the API counts and then fails as `malformed`. An organising request (ADR-0021)
// gets one new tag for each sentence of a passage that starts with "Tag:", quoting it; a passage that says "Slow
// organising." makes that answer wait a few seconds, so a browser test can stop a run while it goes. A request whose
// key is not the test key is refused by throwing, which the adapter records as no answer: a real key never gets a real
// call through this file.
//
// A request of "Work with a model" (ADR-0024 §2: it carries read requests' definitions, `tools`; Anthropic only) is
// played as a model that reads: a message with an attached file is answered from it; otherwise the first step lists
// what it may read (`poii_list`), the next reads the first file listed that was not attached (`poii_read_file`), and the next answers, citing
// the read with a quote (basis `records`) and adding one statement of its own (basis `model`). A read that was not sent
// gets "Nothing covers this"; a question that says "keep reading" lists again at every step, so it stops at the limit.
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

/** The passages of an organising request (apps/api/src/ai/prompt.ts, organising version 1), each with its reference. */
function organisePassages(prompt) {
  const out = [];
  let current = null;
  for (const line of prompt.split('\n')) {
    const opened = /^<<<POII-DOCUMENT-[0-9a-f]{16} (P[0-9]+)[ >]/.exec(line);
    if (opened) {
      current = { ref: opened[1], text: '' };
      out.push(current);
    } else if (/^<<<END POII-DOCUMENT-/.test(line)) {
      current = null;
    } else if (current) {
      current.text += `${current.text ? '\n' : ''}${line}`;
    }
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

/** One new tag for each sentence "Tag: <name>." of a passage, for the whole source, quoting the sentence. */
function suggestionsOf(prompt) {
  const out = [];
  for (const passage of organisePassages(prompt)) {
    for (const match of passage.text.matchAll(/Tag: ([A-Za-z][A-Za-z0-9 -]{0,60}?)\./g)) {
      out.push({ ref: '', newKind: 'tag', newName: match[1], mentionType: '', on: 'source', passage: passage.ref, quote: match[0], confidence: 0.82 });
    }
  }
  return out;
}

const isOrganising = prompt => prompt.startsWith('You suggest how to organise one source');

function answer(provider, model, prompt, ask) {
  const asked = ask ? askAnswerOf(prompt) : null;
  const result = ask ? asked : isOrganising(prompt) ? { suggestions: suggestionsOf(prompt) } : { candidates: candidatesOf(documentOf(prompt)) };
  const text = ask && !asked ? 'This is not in the answer format.' : JSON.stringify(result);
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

/** The text of a message's content: a string, or its text and tool_result blocks joined. */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(block => (typeof block?.content === 'string' ? block.content : typeof block?.text === 'string' ? block.text : '')).join('\n');
}

/** The first read between POII's markers in a text, with its key and what a reader sees of it (after POII's line). */
function firstRead(text) {
  const match = /<<<POII-READ (R\d+) ([0-9a-f]+)>>>\n([\s\S]*?)\n<<<END POII-READ \1 \2>>>/.exec(text);
  if (!match) return null;
  const reader = match[3].split('\n\n').slice(1).join('\n\n');
  const decision = /Decision:[^.\n]*\.?/.exec(reader);
  const line = reader.split('\n').map(l => l.trim()).find(Boolean);
  const quote = decision?.[0] ?? line?.slice(0, 80) ?? '';
  return quote ? { key: match[1], quote } : null;
}

/** ADR-0024 §9: an answer of this mode, from one read; nothing read, nothing covered. */
function workAnswerText(read) {
  if (!read) return JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] });
  return JSON.stringify({
    coverage: 'answered',
    statements: [
      { text: `The file says: ${read.quote}`, basis: 'records', citations: [{ item: read.key, quote: read.quote }] },
      { text: 'Check the dates against the calendar before you rely on them.', basis: 'model', citations: [] },
    ],
    proposals: [],
  });
}

/** One step of a work request, played (see the head of this file). Anthropic's Messages API with tools. */
function workReply(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages[messages.length - 1] ?? { role: 'user', content: '' };
  // The question of this turn: the newest user message that is the person's text, not results.
  const question = [...messages].reverse().find(m => m.role === 'user' && typeof m.content === 'string');
  // The person's own words: what follows POII's "Message:" heading, never the files attached before it (their heading
  // and POII's line in each say "Attached").
  const text = contentText(question?.content ?? '');
  const heading = 'Message:\n';
  const words = text.includes(heading) ? text.slice(text.lastIndexOf(heading) + heading.length) : text;
  const steps = messages.filter(m => m.role === 'assistant' && Array.isArray(m.content) && m.content.some(b => b?.type === 'tool_use')).length;
  const use = (name, input) => ({ stop: 'tool_use', content: [{ type: 'tool_use', id: `toolu_mock_${steps + 1}_${name}`, name, input }] });
  let played;
  if (typeof last.content === 'string') {
    const attached = firstRead(contentText(last.content));
    played = /nothing covers/i.test(words)
      ? { stop: 'end_turn', content: [{ type: 'text', text: workAnswerText(null) }] }
      : attached && /attached/i.test(words)
        ? { stop: 'end_turn', content: [{ type: 'text', text: workAnswerText(attached) }] }
        : use('poii_list', { folder: '', page: 1 });
  } else {
    const results = contentText(last.content);
    // The first file listed that is not one the person attached (that one was sent with the message already).
    const attachedKeys = new Set([...messages.map(m => contentText(m.content)).join('\n').matchAll(/Attached file (F\d+)/g)].map(m => m[1]));
    const listed = [...results.matchAll(/^(F\d+) · .+ · file · /gm)].find(m => !attachedKeys.has(m[1]));
    const read = firstRead(results);
    if (/keep reading/i.test(words)) played = use('poii_list', { folder: '', page: 1 });
    else if (read) played = { stop: 'end_turn', content: [{ type: 'text', text: workAnswerText(read) }] };
    else if (listed) played = use('poii_read_file', { file: listed[1], start: 0 });
    else played = { stop: 'end_turn', content: [{ type: 'text', text: workAnswerText(null) }] };
  }
  const sent = JSON.stringify(body).length;
  const out = JSON.stringify(played.content).length;
  return new Response(JSON.stringify({
    id: 'msg_mocked_work', type: 'message', role: 'assistant', model: String(body.model ?? ''), stop_reason: played.stop, content: played.content,
    usage: { input_tokens: Math.max(1, Math.ceil(sent / 4)), output_tokens: Math.max(1, Math.ceil(out / 4)), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async function mockedProviderFetch(input, init) {
  const url = urlOf(input);
  if (!PROVIDER_HOSTS.some(host => url.startsWith(host))) return realFetch(input, init);
  const headers = new Headers(init?.headers);
  const key = headers.get('x-api-key') ?? (headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (key !== TEST_AI_KEY) throw new Error('mock-ai-provider: only the test key is answered; nothing was sent');
  const provider = url.startsWith('https://api.anthropic.com/') ? 'anthropic' : 'openai';
  // Turning a recording into text (ADR-0029): every part is heard as the same two sentences.
  if (url === 'https://api.openai.com/v1/audio/transcriptions') {
    if (!(init?.body instanceof FormData) || !(init.body.get('file') instanceof Blob)) throw new Error('mock-ai-provider: no audio file was sent');
    return Response.json({ text: 'Good morning everyone. We decided to keep the lantern festival in May.', usage: { type: 'duration', seconds: 1 } });
  }
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (provider === 'anthropic' && Array.isArray(body.tools) && body.tools.length) return workReply(body);
  // Ask POII sends a system part (Anthropic `system`; OpenAI a first `developer` message in `input`) and the chat's
  // messages; the newest is last. Finding decisions and organising send OpenAI one string as `input`.
  const ask = provider === 'anthropic' ? typeof body.system === 'string' : Array.isArray(body.input) && body.input[0]?.role === 'developer';
  const messages = provider === 'anthropic' ? body.messages ?? [] : Array.isArray(body.input) ? body.input : [];
  const prompt = ask
    ? String(messages[messages.length - 1]?.content ?? '')
    : provider === 'anthropic' ? String(body.messages?.[0]?.content ?? '') : String(body.input ?? '');
  if (!ask && isOrganising(prompt) && prompt.includes('Slow organising.')) await new Promise(resolve => setTimeout(resolve, 4000));
  return answer(provider, String(body.model ?? ''), prompt, ask);
};
