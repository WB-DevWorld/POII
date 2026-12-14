import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceDetail } from '@poii/contracts';
import { expect, test } from './security-guard';

// ADR-0023 §8 through the import page: a conversations.json chosen there is sent to the API as its exact text, so the
// conversation brought in keeps its raw export, byte for byte, as it sat in the file. The file is spelled as a real
// export may spell it and JSON.stringify would not (indented, a character written as an escape), so a re-serialised
// copy could not pass. Against the real built API and web app (local-owner); every test fails on a CSP violation.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

test('a conversation brought in through the import page keeps its raw export, byte for byte', async ({ page, request }) => {
  const fixture = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  const id = randomUUID();
  const title = `Raw export kept ${runId}`;
  // A conversation of its own (a fresh id and title), so this run never meets one an earlier spec brought in.
  const spelled = JSON.stringify({ ...fixture[0], id, conversation_id: id, title, zz_not_read_by_poii: 'café' }, null, 3).replace('café', 'caf\\u00e9');
  const file = `[\n${spelled}\n]\n`;

  await page.goto('/imports');
  await page.getByTestId('import-file').setInputFiles({ name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(file, 'utf8') });
  await page.getByRole('checkbox', { name: `Select ${title}` }).check();
  await page.getByTestId('import-submit').click();
  const results = page.getByTestId('import-results');
  await expect(results).toBeVisible();
  const link = results.getByRole('link', { name: title });
  await expect(link).toBeVisible();
  // The result leads to the conversation in the Reader (/sources/<id>/read since #323).
  const href = (await link.getAttribute('href'))!;
  expect(href).toMatch(/^\/sources\/[^/?#]+\/read$/);
  const sourceId = href.split('/')[2]!;

  const detail = (await (await request.get(`${api}/v1/sources/${sourceId}`)).json()) as SourceDetail;
  expect(detail.rawExport.state).toBe('held');
  const original = await request.get(`${api}/v1/sources/${sourceId}/original`);
  expect(original.status()).toBe(200);
  const bytes = await original.body();
  expect(bytes.equals(Buffer.from(spelled, 'utf8')), 'the bytes of the file, not a re-serialised copy').toBe(true);
  expect(sha(bytes)).toBe(detail.rawExport.state === 'held' ? detail.rawExport.sha256 : '');
  expect(original.headers()['x-poii-sha256']).toBe(sha(spelled));
});
