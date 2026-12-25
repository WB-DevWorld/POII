import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { READING_HTML_BUDGET_BYTES, judge, kb } from '../scripts/page-weight';
import { RAW_PAGE_BYTES, STRUCTURE_MAX_BYTES, STRUCTURE_PAGE } from '../src/lib/raw-views';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';
import { targetFaults } from './wcag';

// The four views of an imported conversation's raw export in the Reader (ADR-0023 §8): Read, Structure, Raw and
// Side by side, as links (`?view=`) rendered on the server. Raw shows exactly the bytes POII holds, as text, a page at
// a time; Structure reads them as JSON, one part at a time, up to a size; Side by side puts Read and Raw next to each
// other. Against the real built API and web app (local-owner); every test fails on a CSP violation.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/** Imports one conversation of `fileText` (the exact text of a conversations.json) and returns its source's id. */
async function importText(request: APIRequestContext, fileText: string, conversationId: string, raw: 'held' | 'not_held' = 'held'): Promise<string> {
  const body = raw === 'held' ? { fileText } : { file: JSON.parse(fileText) as unknown };
  const r = await request.post(`${api}/v1/imports/conversations`, { data: { ...body, fileName: 'conversations.json', conversationIds: [conversationId] }, timeout: 120_000 });
  expect(r.status(), await r.text()).toBe(200);
  const [result] = (await r.json()).results as Array<{ outcome: string; sourceId: string; rawExport: string }>;
  expect(result!.outcome).toBe('created');
  expect(result!.rawExport).toBe(raw);
  return result!.sourceId;
}

/** The fixture's first ChatGPT conversation, with an id and title of its own, spelled as JSON.stringify would not. */
function smallExport() {
  const fixture = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  const id = randomUUID();
  const title = `Raw views ${runId}`;
  // Markup inside the export: shown as text, never run or rendered.
  const html = '<b>not bold</b><img src=x onerror="window.__rawRan=1"><script>window.__rawRan=1</script>';
  // Indented by one space: the export fits one page of Raw (RAW_PAGE_BYTES).
  const spelled = JSON.stringify({ ...fixture[0], id, conversation_id: id, title, zz_markup: html, zz_word: 'café' }, null, 1).replace('café', 'caf\\u00e9');
  return { id, title, html, spelled, fileText: `[\n${spelled}\n]\n` };
}

/** Plain made-up sentences, the same every run. */
function prose(seed: number) {
  const words = 'we keep one region for now and review the costs every month the backup runs nightly at half past two'.split(' ');
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  return (length: number) => {
    let text = '';
    while (text.length < length) text += `${text ? ' ' : ''}${Array.from({ length: 10 }, () => words[Math.floor(next() * words.length)]).join(' ')}.`;
    return text;
  };
}

/** A ChatGPT conversation of `messages` messages in one branch, as an export writes it. */
function longConversation(id: string, title: string, messages: number, length: number) {
  const say = prose(messages * 7 + length);
  const mapping: Record<string, unknown> = { 'node-0': { id: 'node-0', message: null, parent: null, children: ['node-1'] } };
  for (let i = 1; i <= messages; i++) {
    const role = i % 2 ? 'user' : 'assistant';
    mapping[`node-${i}`] = {
      id: `node-${i}`,
      message: {
        id: `node-${i}`, author: { role, name: null, metadata: {} }, create_time: 1772442840 + i * 60, update_time: null,
        content: { content_type: 'text', parts: [say(length)] }, status: 'finished_successfully', end_turn: role === 'assistant' ? true : null,
        weight: 1.0, metadata: {}, recipient: 'all', channel: null,
      },
      parent: `node-${i - 1}`,
      children: i < messages ? [`node-${i + 1}`] : [],
    };
  }
  return {
    title, create_time: 1772442840, update_time: 1772442840 + messages * 60, mapping, moderation_results: [], current_node: `node-${messages}`,
    plugin_ids: null, conversation_id: id, conversation_template_id: null, gizmo_id: null, is_archived: false, safe_urls: [], default_model_slug: 'gpt-4o', id,
  };
}

const views = (page: Page) => page.getByRole('navigation', { name: 'Ways to read this conversation' });
const viewLink = (page: Page, name: string) => views(page).getByRole('link', { name, exact: true });

async function original(request: APIRequestContext, sourceId: string) {
  const r = await request.get(`${api}/v1/sources/${sourceId}/original`);
  expect(r.status()).toBe(200);
  return r.body();
}

test('a held raw export reads four ways: Read as before, Raw byte for byte as text, Structure as a tree, and Side by side', async ({ page, request }) => {
  const small = smallExport();
  const sourceId = await importText(request, small.fileText, small.id);
  const bytes = await original(request, sourceId);
  expect(bytes.toString('utf8'), 'the API holds the bytes as they sat in the file').toBe(small.spelled);

  // Read: the Reader as it was, with the four views offered and Read open.
  await page.goto(`/sources/${sourceId}/read`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`ChatGPT · ${small.title}`);
  await expect(page.getByTestId('reading-text')).toBeVisible();
  await expect(views(page).getByRole('link')).toHaveText(['Read', 'Structure', 'Raw', 'Side by side']);
  await expect(viewLink(page, 'Read')).toHaveAttribute('aria-current', 'true');
  await expect(viewLink(page, 'Raw')).toHaveAttribute('data-code', 'raw');
  await expect(page.getByTestId('raw-export-state')).toHaveAttribute('data-code', 'held');
  await expect(page.getByTestId('raw-export-state')).toContainText('Raw export held');
  await expect(page.getByTestId('raw-view')).toHaveCount(0);
  // What the importer wrote above the messages is folded, its text still in the page; nothing shows it opened.
  const preamble = page.getByTestId('import-preamble');
  await expect(preamble).not.toHaveAttribute('open');
  await expect(preamble).toContainText('Imported conversation. Provider: ChatGPT.');
  await preamble.locator('summary').click();
  await expect(preamble.getByText('Imported conversation. Provider: ChatGPT.')).toBeVisible();

  // Raw: exactly the bytes, as text. Nothing in them is rendered or run.
  await viewLink(page, 'Raw').click();
  await expect(page).toHaveURL(/[?&]view=raw\b/);
  await expect(viewLink(page, 'Raw')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('reading-text'), 'Raw is shown in place of the readable text').toHaveCount(0);
  const raw = page.getByTestId('raw-text');
  expect(await raw.textContent(), 'Raw is the bytes POII holds, as text').toBe(small.spelled);
  await expect(raw).toContainText('caf\\u00e9');
  await expect(raw, 'the markup as the export spells it, inside a JSON string').toContainText(JSON.stringify(small.html));
  await expect(page.getByTestId('raw-view').locator('b, img, script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __rawRan?: number }).__rawRan), 'nothing in the raw export ran').toBeUndefined();
  await expect(page.getByTestId('raw-where')).toHaveText(`Bytes 1 to ${bytes.byteLength.toLocaleString('en-GB')} of ${bytes.byteLength.toLocaleString('en-GB')}`);
  await expect(page.getByRole('navigation', { name: 'Pages of the raw export' }), 'one page: no pager').toHaveCount(0);
  await page.getByTestId('raw-technical').locator('summary').click();
  await expect(page.getByTestId('raw-sha')).toHaveText(sha(bytes));
  await expect(page.getByTestId('raw-made-by')).toHaveText('poii.conversation-import, version 1');
  // The Reader's panel (this passage, the marks and the details) stays beside it.
  await expect(page.getByRole('complementary', { name: 'This source: the passage, the marks and the details' })).toBeVisible();

  // Structure: the fields of the conversation, as the export writes them; a part opens; a text has its escapes read.
  await viewLink(page, 'Structure').click();
  await expect(page).toHaveURL(/[?&]view=structure\b/);
  const tree = page.getByTestId('structure-tree');
  await expect(page.getByTestId('structure-part')).toContainText('Fields');
  const top = tree.locator(':scope > li');
  expect(await top.count()).toBe(Object.keys(JSON.parse(small.spelled) as object).length);
  await expect(top.first()).toContainText('title');
  await expect(top.first()).toContainText(small.title);
  await expect(tree.locator(':scope > li', { hasText: 'zz_word' })).toContainText('“café”');
  // Markup weighs more in the page than it has characters, so a row shows the start of it; opened, it is all there.
  const markup = tree.locator(':scope > li', { hasText: 'zz_markup' });
  await expect(markup.locator('samp')).toContainText(small.html.slice(0, 40));
  await markup.getByRole('link', { name: `All ${small.html.length} characters` }).click();
  await expect(page.getByTestId('structure-value')).toHaveText(small.html);
  await expect(page.getByTestId('structure-view').locator('b, img, script')).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Where this part is in the raw export' }).getByRole('link', { name: 'Top' }).click();
  // Structure names a list's values "Item n" in <b>; the export's own <b> is never one.
  await expect(page.getByTestId('structure-view').locator('img, script')).toHaveCount(0);
  await expect(page.getByTestId('structure-view').locator('b', { hasText: /^not bold$/ })).toHaveCount(0);
  const mapping = tree.locator(':scope > li', { hasText: /^mapping/ });
  await expect(mapping.locator('[data-code="object"]').first()).toHaveText('Fields');
  await mapping.getByRole('link', { name: 'Open mapping' }).click();
  await expect(page).toHaveURL(/[?&]at=%2Fmapping\b/);
  const crumbs = page.getByRole('navigation', { name: 'Where this part is in the raw export' });
  await expect(crumbs.getByRole('listitem')).toHaveText(['Top', '› mapping']);
  await expect(crumbs.locator('[aria-current="true"]')).toHaveText('mapping');
  await crumbs.getByRole('link', { name: 'Top' }).click();
  await expect(page).not.toHaveURL(/[?&]at=/);
  // A path that is not in the raw export says so.
  await page.goto(`/sources/${sourceId}/read?view=structure&at=${encodeURIComponent('/no/such/part')}`);
  await expect(page.getByTestId('structure-no-part')).toBeVisible();

  // Side by side: the readable text and Raw next to each other on a wide screen, one after the other on a phone.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sources/${sourceId}/read`);
  await viewLink(page, 'Side by side').click();
  await expect(page).toHaveURL(/[?&]view=side_by_side\b/);
  const text = page.getByTestId('reading-text');
  const rawView = page.getByTestId('raw-view');
  await expect(text).toBeVisible();
  await expect(rawView).toBeVisible();
  expect(await page.getByTestId('raw-text').textContent()).toBe(small.spelled);
  const [t, r] = [(await text.boundingBox())!, (await rawView.boundingBox())!];
  expect(r.x, 'Raw sits to the right of the text').toBeGreaterThanOrEqual(t.x + t.width - 1);
  expect(Math.abs(r.y - t.y), 'side by side, level').toBeLessThan(5);
  await page.setViewportSize({ width: 390, height: 844 });
  const [t2, r2] = [(await text.boundingBox())!, (await rawView.boundingBox())!];
  expect(r2.y, 'on a phone Raw comes after the text').toBeGreaterThanOrEqual(t2.y + t2.height - 1);

  // Back to Read.
  await page.setViewportSize({ width: 1440, height: 900 });
  await viewLink(page, 'Read').click();
  await expect(page).not.toHaveURL(/view=/);
  await expect(page.getByTestId('reading-text')).toBeVisible();
  await expect(page.getByTestId('raw-view')).toHaveCount(0);
});

test('a long raw export: Raw a page at a time, the pages together exactly the original; Structure a page of values at a time; each within the reading budget', async ({ page, request }) => {
  test.setTimeout(180_000);
  const id = randomUUID();
  const title = `Raw views, long ${runId}`;
  const messages = 160;
  const spelled = JSON.stringify(longConversation(id, title, messages, 600), null, 2);
  const sourceId = await importText(request, `[${spelled}]`, id);
  const bytes = await original(request, sourceId);
  expect(bytes.toString('utf8')).toBe(spelled);
  const pages = Math.ceil(bytes.byteLength / RAW_PAGE_BYTES);
  expect(pages, 'several pages').toBeGreaterThan(5);

  const weigh = async (path: string, what: string) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    const html = (await response!.body()).length;
    const verdict = judge(what, html, READING_HTML_BUDGET_BYTES);
    console.log(`${what}: ${kb(html)} KB of HTML (budget ${kb(READING_HTML_BUDGET_BYTES)} KB)`);
    expect(verdict.ok, verdict.message).toBe(true);
  };

  // Every page of Raw, by its Next page link: together exactly the original, each page within the budget.
  await weigh(`/sources/${sourceId}/read?view=raw`, 'Raw, page 1');
  let joined = '';
  for (let n = 1; n <= pages; n++) {
    await expect(page.getByTestId('raw-where')).toContainText(`page ${n} of ${pages}`);
    const shown = page.getByTestId('raw-text');
    expect(Number(await shown.getAttribute('data-start')), `page ${n} starts where the one before ended`).toBe(Buffer.byteLength(joined));
    joined += (await shown.textContent()) ?? '';
    const pager = page.getByRole('navigation', { name: 'Pages of the raw export' });
    await expect(pager).toContainText(`Page ${n} of ${pages}`);
    if (n < pages) await pager.getByRole('link', { name: 'Next page' }).click();
    else await expect(pager.getByRole('link', { name: 'Next page' })).toHaveCount(0);
  }
  expect(joined === spelled, 'the pages of Raw together are the original, byte for byte').toBe(true);
  await page.getByRole('navigation', { name: 'Pages of the raw export' }).getByRole('link', { name: 'Previous page' }).click();
  await expect(page.getByTestId('raw-where')).toContainText(`page ${pages - 1} of ${pages}`);

  // Side by side: the text paged smaller (SIDE_TEXT_WEIGHT), so the two together keep to the budget. It keeps the raw
  // page when the readable copy turns its own page, and the other way round.
  await weigh(`/sources/${sourceId}/read?view=side_by_side`, 'Side by side, page 1');
  await page.goto(`/sources/${sourceId}/read?view=side_by_side&rawpage=3`);
  await expect(page.getByTestId('raw-where')).toContainText(`page 3 of ${pages}`);
  const readingPager = page.getByRole('navigation', { name: 'Pages of this source' });
  if (await readingPager.count()) {
    await readingPager.getByRole('link', { name: 'Next page' }).click();
    await expect(page).toHaveURL(/view=side_by_side/);
    await expect(page.getByTestId('raw-where')).toContainText(`page 3 of ${pages}`);
    await expect(readingPager).toContainText('Page 2 of');
    await page.getByRole('navigation', { name: 'Pages of the raw export' }).getByRole('link', { name: 'Next page' }).click();
    await expect(readingPager).toContainText('Page 2 of');
    await expect(page.getByTestId('raw-where')).toContainText(`page 4 of ${pages}`);
  }

  // Structure: the conversation's fields, then the mapping a hundred values at a time, each page within the budget.
  await weigh(`/sources/${sourceId}/read?view=structure`, 'Structure, the top');
  await weigh(`/sources/${sourceId}/read?view=structure&at=%2Fmapping`, 'Structure, the mapping');
  await expect(page.getByTestId('structure-part')).toContainText(`Fields · ${messages + 1}`);
  await expect(page.getByTestId('structure-tree').locator(':scope > li')).toHaveCount(STRUCTURE_PAGE);
  const values = page.getByRole('navigation', { name: 'Values of this part' });
  await expect(values).toContainText(`1 to ${STRUCTURE_PAGE} of ${messages + 1}`);
  await values.getByRole('link', { name: 'Next values' }).click();
  await expect(values).toContainText(`${STRUCTURE_PAGE + 1} to ${Math.min(2 * STRUCTURE_PAGE, messages + 1)} of ${messages + 1}`);
  await expect(page.getByTestId('structure-tree').locator(':scope > li').first()).toContainText(`node-${STRUCTURE_PAGE}`);
  // A part deeper down: a message's text, opened on its own, and the way to the same place in Raw.
  await page.goto(`/sources/${sourceId}/read?view=structure&at=${encodeURIComponent('/mapping/node-150/message/content/parts/0')}`);
  await expect(page.getByTestId('structure-part')).toContainText('Text');
  const part = (JSON.parse(spelled) as { mapping: Record<string, { message: { content: { parts: string[] } } }> }).mapping['node-150']!.message.content.parts[0]!;
  await expect(page.getByTestId('structure-value')).toHaveText(part);
  await page.getByTestId('structure-part').getByRole('link', { name: 'See it in Raw' }).click();
  await expect(page).toHaveURL(/[?&]view=raw\b/);
  await expect(page.getByTestId('raw-text')).toContainText(part.slice(0, 40));
});

test('the heaviest parts Structure lists keep to the reading budget, and a name too long for an address is read in Raw', async ({ page, request }) => {
  const id = randomUUID();
  const conversation = longConversation(id, `Raw views, heavy ${runId}`, 2, 10) as Record<string, unknown>;
  // Names and texts that weigh most in a page: three bytes a character, and quotation marks HTML spells in six.
  const name = (i: number) => `${i}${'日'.repeat(12)}`;
  const inner = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [name(i), '日"'.repeat(1000)]));
  const deep = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [name(i), i % 2 ? '日"'.repeat(1000) : inner]));
  conversation.zz_heavy = { [name(0)]: deep };
  conversation.zz_far = { ['p'.repeat(140)]: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i}""""""""`, '"'.repeat(1000)])) };
  conversation.zz_text = '"日'.repeat(30_000);
  conversation['k'.repeat(5000)] = { inside: 1 };
  const sourceId = await importText(request, `[${JSON.stringify(conversation)}]`, id);
  for (const at of ['', '/zz_heavy', `/zz_heavy/${name(0)}`, `/zz_far/${'p'.repeat(140)}`, '/zz_text']) {
    const response = await page.goto(`/sources/${sourceId}/read?view=structure&at=${encodeURIComponent(at)}`);
    const html = (await response!.body()).length;
    console.log(`Structure, ${at || 'the top'}: ${kb(html)} KB of HTML`);
    expect.soft(judge(at, html, READING_HTML_BUDGET_BYTES).ok, `${at}: ${kb(html)} KB`).toBe(true);
  }
  await page.goto(`/sources/${sourceId}/read?view=structure`);
  const long = page.getByTestId('structure-tree').locator(':scope > li', { hasText: /^kkk/ });
  await expect(long.locator('code').first()).toHaveText(`${'k'.repeat(80)}…`);
  await long.getByRole('link', { name: 'Read it in Raw' }).first().click();
  await expect(page).toHaveURL(/[?&]view=raw\b/);
});

test('past its size limit Structure says so in a sentence and leads to Raw, which still reads it a page at a time', async ({ page, request }) => {
  test.setTimeout(180_000);
  const id = randomUUID();
  const title = `Raw views, past the limit ${runId}`;
  const conversation = longConversation(id, title, 2, 10);
  // One long message makes the raw export larger than Structure draws.
  const node = (conversation.mapping['node-2'] as { message: { content: { parts: string[] } } }).message;
  node.content.parts = [prose(7)(STRUCTURE_MAX_BYTES + 64 * 1024)];
  const spelled = JSON.stringify(conversation);
  const sourceId = await importText(request, `[${spelled}]`, id);

  await page.goto(`/sources/${sourceId}/read?view=structure`);
  const sentence = page.getByTestId('structure-too-large');
  await expect(sentence).toContainText(`Structure draws the tree of a raw export up to ${STRUCTURE_MAX_BYTES / 1024 / 1024} MB`);
  await expect(page.getByTestId('structure-tree')).toHaveCount(0);
  await sentence.getByRole('link', { name: 'Raw' }).click();
  await expect(page).toHaveURL(/[?&]view=raw\b/);
  await expect(page.getByTestId('raw-text')).toContainText(`"title":"${title}"`);
  expect(Number(await page.getByTestId('raw-text').getAttribute('data-end'))).toBeLessThanOrEqual(RAW_PAGE_BYTES);
});

test('an imported conversation whose raw export is not held says so, and reads only as Read', async ({ page, request }) => {
  const small = smallExport();
  // Sent as parsed JSON, the file's bytes never reach POII: nothing to hold.
  const sourceId = await importText(request, small.fileText, small.id, 'not_held');
  await page.goto(`/sources/${sourceId}/read?view=raw`);
  await expect(page.getByTestId('raw-export-state')).toHaveAttribute('data-code', 'not_held');
  await expect(page.getByTestId('raw-export-state')).toContainText('Raw export not held');
  await expect(views(page)).toHaveCount(0);
  await expect(page.getByTestId('reading-text'), 'Read, whatever the address asks for').toBeVisible();
  await expect(page.getByTestId('raw-view')).toHaveCount(0);

  // A source that is not an imported conversation says nothing of raw exports.
  const r = await request.post(`${api}/v1/sources`, { data: { title: `Pasted ${runId}`, kind: 'paste', content: `A pasted note ${runId}.` } });
  const pasted = (await r.json()) as { id: string };
  await page.goto(`/sources/${pasted.id}/read?view=structure`);
  await expect(page.getByTestId('raw-export-state')).toHaveCount(0);
  await expect(views(page)).toHaveCount(0);
  await expect(page.getByTestId('reading-text')).toBeVisible();
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the views, the pages of Raw and the parts of Structure all work as links and native disclosures', async ({ page, request }) => {
    const id = randomUUID();
    const spelled = JSON.stringify(longConversation(id, `Raw views, no script ${runId}`, 40, 500), null, 1);
    const sourceId = await importText(request, `[${spelled}]`, id);

    for (const [name, view] of [['Raw', 'raw'], ['Structure', 'structure'], ['Side by side', 'side_by_side'], ['Read', 'read']] as const) {
      await page.goto(`/sources/${sourceId}/read${view === 'read' ? '?view=raw' : ''}`);
      await viewLink(page, name).click();
      if (view === 'read') await expect(page).not.toHaveURL(/view=/);
      else await expect(page).toHaveURL(new RegExp(`[?&]view=${view}\\b`));
      // The page arrived whole: nothing waits for a script to show it.
      await expect(page.locator('[hidden][id^="S:"]'), `${name}: no part waits for a script`).toHaveCount(0);
      await expect(viewLink(page, name)).toHaveAttribute('aria-current', 'true');
    }

    await page.goto(`/sources/${sourceId}/read?view=raw`);
    await page.getByRole('navigation', { name: 'Pages of the raw export' }).getByRole('link', { name: 'Next page' }).click();
    await expect(page.getByTestId('raw-where')).toContainText('page 2 of');

    await page.goto(`/sources/${sourceId}/read?view=structure`);
    const mapping = page.getByTestId('structure-tree').locator(':scope > li', { hasText: /^mapping/ });
    // A part drawn here is a native disclosure: open at the first level, its own parts closed until pressed.
    const node = mapping.locator('details').nth(1);
    await expect(node).not.toHaveAttribute('open');
    await node.locator('summary').first().click();
    await expect(node).toHaveAttribute('open');
    await expect(node.getByRole('link', { name: /^Open / }).first()).toBeVisible();
    await mapping.getByRole('link', { name: 'Open mapping' }).click();
    await expect(page.getByRole('navigation', { name: 'Where this part is in the raw export' }).locator('[aria-current="true"]')).toHaveText('mapping');
  });
});

test('each view holds together on a phone and a desktop: nothing scrolls sideways or overlaps, targets are large enough, no serious axe finding', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000);
  const id = randomUUID();
  // Written on one long line, as a ChatGPT export is: Raw must wrap it, never scroll sideways.
  const spelled = JSON.stringify(longConversation(id, `Raw views, layout ${runId}`, 30, 400));
  const sourceId = await importText(request, `[${spelled}]`, id);
  for (const size of [{ width: 320, height: 568 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    for (const view of ['raw', 'structure', 'side_by_side']) {
      const what = `${view} at ${size.width} px`;
      await page.goto(`/sources/${sourceId}/read?view=${view}`);
      await expectSoundLayout(page, what);
      const { faults } = await targetFaults(page);
      expect(faults, `${what}: targets`).toEqual([]);
      await expectNoSeriousAxeFindings(page, what, testInfo);
    }
  }
});
