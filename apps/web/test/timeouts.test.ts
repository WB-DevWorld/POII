import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as timeouts from '../src/lib/timeouts';
import { explainAiCode } from '../src/app/ai/logic';

// ADR-0015 §8, Cloudflare proxy: Cloudflare cuts a request whose answer has not started within 100 s. Every wait of
// the web server on the API stays well below that; only an upload part's transfer may take longer (it is not a wait).
const { API_LONG_TIMEOUT_MS, API_SESSION_CHECK_TIMEOUT_MS, API_TIMEOUT_MS, API_TRANSFER_TIMEOUT_MS, PROXY_ANSWER_LIMIT_MS } = timeouts;
const MARGIN_MS = 15_000;

test('every wait on the API ends well before Cloudflare gives up on the answer', () => {
  assert.equal(PROXY_ANSWER_LIMIT_MS, 100_000);
  for (const [name, ms] of Object.entries({ API_TIMEOUT_MS, API_LONG_TIMEOUT_MS, API_SESSION_CHECK_TIMEOUT_MS })) {
    assert.ok(ms + MARGIN_MS <= PROXY_ANSWER_LIMIT_MS, `${name} = ${ms} ms leaves less than ${MARGIN_MS} ms before the proxy's limit`);
  }
  assert.equal(API_LONG_TIMEOUT_MS, 80_000);
  assert.ok(API_SESSION_CHECK_TIMEOUT_MS + API_LONG_TIMEOUT_MS <= PROXY_ANSWER_LIMIT_MS, 'the proxy\'s session check and a long call together');
  assert.ok(API_TRANSFER_TIMEOUT_MS > 10 * 60_000, 'an 8 MiB part over a slow connection (100 kbit/s: 11 minutes) is not cut off');
});

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test('the server waits on the API only through these limits; the transfer limit only for upload parts', () => {
  const waits: Array<{ file: string; limit: string }> = [];
  for (const path of sources(SRC)) {
    const file = relative(SRC, path).replace(/\\/g, '/');
    const text = readFileSync(path, 'utf8');
    for (const pattern of [/timeoutMs:\s*([^,}\n]+)/g, /AbortSignal\.timeout\(([^\n]+?)\)(?:,|;)/g, /setTimeout\(\(\) => controller\.abort\(\), ([^)]+)\)/g]) {
      for (const match of text.matchAll(pattern)) waits.push({ file, limit: match[1]!.trim() });
    }
  }
  assert.ok(waits.length >= 12, `found ${waits.length} waits; the patterns may have stopped matching`);
  const allowed = new Set(['API_TIMEOUT_MS', 'API_LONG_TIMEOUT_MS', 'API_SESSION_CHECK_TIMEOUT_MS']);
  for (const { file, limit } of waits) {
    if (file === 'lib/api.ts' && /^(number\b|timeoutMs$)/.test(limit)) continue; // the parameter and its type; API_TIMEOUT_MS by default
    // Error reports go to GlitchTip in the background, never to the API, and no answer waits for them (ADR-0015 §8).
    if (file === 'lib/error-tracking.ts') {
      assert.equal(limit, 'REPORT_TIMEOUT_MS', file);
      continue;
    }
    if (file === 'lib/forward.ts') {
      assert.equal(limit, "method === 'PUT' ? API_TRANSFER_TIMEOUT_MS : API_LONG_TIMEOUT_MS", file);
      continue;
    }
    // ADR-0025 §9: a form sent without JavaScript brings its file in from the server, one upload part at a time (PUT).
    if (file === 'lib/file-bring-in.ts' && limit === 'API_TRANSFER_TIMEOUT_MS') {
      const text = readFileSync(join(SRC, file), 'utf8');
      const part = text.slice(text.indexOf('async function putPart('), text.indexOf('\n}\n', text.indexOf('async function putPart(')));
      assert.ok(part.includes("method: 'PUT'") && part.includes('AbortSignal.timeout(API_TRANSFER_TIMEOUT_MS)'), `${file}: the transfer limit only for a part`);
      assert.equal(text.split('API_TRANSFER_TIMEOUT_MS)').length - 1, 1, `${file}: the transfer limit once, for a part`);
      continue;
    }
    assert.ok(allowed.has(limit), `${file}: waits ${limit}; use API_TIMEOUT_MS or API_LONG_TIMEOUT_MS (lib/timeouts.ts)`);
  }
});

test('an AI execution the web stops waiting for is explained as sent and still running, never as "nothing was sent"', () => {
  const text = explainAiCode('api_timeout') ?? '';
  assert.match(text, /was sent/);
  assert.match(text, /80 seconds/);
  assert.match(text, /awaiting review/);
  assert.doesNotMatch(text, /Nothing was sent/);
});
