import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { exportKindTerms, importItemKindTerms, recordKindTerms, sourceKindTerms } from '../src/lib/labels';
import { makeZip } from './zip-writer';
import { expect, test } from './security-guard';

// "Not a registry" (ADR-0023 §6), against the real built API and web app: on the bring-in, export and housekeeping
// pages every row of a list leads with its title or the words that were said, never with a code, an id or a kind; what
// a thing is, is a plain-word tag after the title that keeps its code in `data-code`; ids and hashes sit under a closed
// "Technical details". One test per list.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** The words for what a thing is, and their codes: a row never starts with one of them. */
const KIND_WORDS = [sourceKindTerms, recordKindTerms, importItemKindTerms, exportKindTerms]
  .flatMap(terms => Object.entries(terms).flatMap(([code, term]) => [code, term.label]))
  .map(word => word.toLowerCase());

/** An id, a hash, a code written_like_this or a format name at the start of a text. */
const CODE_FIRST = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16,}|[a-z]+(?:_[a-z0-9]+)+\b|poii\.|sha-?256\b|id\b)/i;

type Lead = { text: string; inTag: boolean };

/**
 * What a row leads with: the first text a person sees, in reading order, with the rest of the text beside it in the
 * same element ("Backup made" and its date are one line). Text kept for screen readers only, and text inside a closed
 * disclosure, is not what the row leads with. Says, too, whether that text sits in a tag or carries a code.
 */
async function leadOf(row: Locator): Promise<Lead> {
  return row.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      const parent = node.parentElement;
      if (!text || !parent) continue;
      if (parent.closest('.visually-hidden, svg, script, style')) continue;
      const closed = parent.closest('details:not([open])');
      if (closed && !parent.closest('summary')) continue;
      const line = Array.from(parent.childNodes)
        .filter(child => child.nodeType === Node.TEXT_NODE)
        .map(child => child.textContent ?? '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      return { text: line || text, inTag: parent.closest('.tag, [data-code]') !== null };
    }
    return { text: '', inTag: false };
  });
}

/** Every row of a list leads with words, and the rows named in `titles` lead with exactly those words. */
async function expectRowsLeadWithWords(rows: Locator, what: string, titles: string[] = []) {
  const count = await rows.count();
  expect(count, `${what}: the list has rows`).toBeGreaterThan(0);
  const leads: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const lead = await leadOf(rows.nth(i));
    leads.push(lead.text);
    expect(lead.text, `${what}: row ${i + 1} says something`).not.toBe('');
    expect(lead.inTag, `${what}: row ${i + 1} starts with the tag "${lead.text}"`).toBe(false);
    expect(lead.text, `${what}: row ${i + 1} starts with a code or an id`).not.toMatch(CODE_FIRST);
    const lower = lead.text.toLowerCase();
    for (const kind of KIND_WORDS) {
      // "Document" alone is a kind; "Document retention plan" is a title a person wrote.
      expect(lower === kind || lower.startsWith(`${kind}:`) || lower.startsWith(`${kind} ·`), `${what}: row ${i + 1} starts with the kind "${kind}"`).toBe(false);
    }
  }
  for (const title of titles) expect(leads, `${what}: a row leads with "${title}"`).toContain(title);
}

/** The tags of a row keep their codes, and a code is never the word shown. */
async function expectTagsKeepCodes(row: Locator, what: string) {
  const tags = row.locator('.tag[data-code]');
  const count = await tags.count();
  expect(count, `${what}: the row says what it is in a tag`).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const code = (await tags.nth(i).getAttribute('data-code')) ?? '';
    const shown = (await tags.nth(i).innerText()).trim();
    expect(code, `${what}: the tag "${shown}" keeps its code`).not.toBe('');
    if (code.includes('_')) expect(shown, `${what}: the tag shows the code ${code}`).not.toContain(code);
  }
}

async function post(api: APIRequestContext, path: string, data: unknown) {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as Record<string, unknown> & { id: string };
}

type Seed = { openTitle: string; privateTitle: string; openDecision: string; privateDecision: string; project: string; openRecordId: string; privateRecordId: string };
let seeded: Promise<Seed> | undefined;

/**
 * Two sources of this run, each quoted by a confirmed decision: one in a project, one marked "Never send to AI" (so a
 * pack for an AI leaves it out and the agent instructions withhold its decision).
 */
function seed(): Promise<Seed> {
  seeded ??= (async () => {
    const api = await request.newContext({ baseURL: apiUrl });
    try {
      const quote = async (title: string, line: string, aiAllowed: boolean) => {
        const content = `${title}\n\nOwner: ${line}\nAssistant: Noted.\n`;
        const source = await post(api, '/v1/sources', { title, kind: 'paste', content, aiAllowed });
        const startChar = content.indexOf(line);
        const record = await post(api, '/v1/records', {
          kind: 'decision', title: line, statementMode: 'quoted', statedRole: 'owner',
          evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
        });
        await post(api, `/v1/records/${record.id}/confirm`, {});
        return { sourceId: source.id, recordId: record.id };
      };
      const project = `Yard ${runId}`;
      const openTitle = `Depot handover ${runId}`;
      const privateTitle = `Pay review ${runId}`;
      const openDecision = `The depot opens at six on weekdays ${runId}.`;
      const privateDecision = `Pay is reviewed every April ${runId}.`;
      const open = await quote(openTitle, openDecision, true);
      const closed = await quote(privateTitle, privateDecision, false);
      const projectId = (await post(api, '/v1/projects', { name: project })).id;
      await post(api, '/v1/filing', { sourceIds: [open.sourceId], projectId, home: true });
      return { openTitle, privateTitle, openDecision, privateDecision, project, openRecordId: open.recordId, privateRecordId: closed.recordId };
    } finally {
      await api.dispose();
    }
  })();
  return seeded;
}

/** The fixture export with fresh ids and titles, so earlier runs do not make its conversations "Already in POII". */
function conversations(tag: string) {
  const all = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  return all.map((c, i) => ({ ...c, conversation_id: `words-${tag}-${runId}-${i}`, id: `words-${tag}-${runId}-${i}`, title: `${String(c.title)} ${runId}` }));
}

async function expectPurpose(page: Page) {
  // One sentence says what the page is for (ADR-0023 §6): it ends once.
  const purpose = (await page.getByTestId('page-purpose').innerText()).trim();
  expect(purpose.length, 'the page says what it is for').toBeGreaterThan(20);
  expect(purpose.match(/[.!?](?:\s|$)/g) ?? [], `one sentence: "${purpose}"`).toHaveLength(1);
}

test('Files: a row leads with the title, then the project, the date and how it came in, in words; its state is a tag', async ({ page }) => {
  const s = await seed();
  await page.goto('/files');
  await expectPurpose(page);
  await expectRowsLeadWithWords(page.getByTestId('files-row'), 'Files', [s.openTitle, s.privateTitle]);
  const row = page.getByTestId('files-row').filter({ has: page.getByRole('link', { name: s.openTitle, exact: true }) });
  // After the title, in small words: the project it belongs to, the day, and how it came in (New look gap A10; the
  // owner's prototype draws a file row so). The kind keeps its code; the row's state ("1 marked") is a tag.
  await expect(row.getByTestId('files-row-badge')).toHaveText('1 marked');
  await expect(row.getByTestId('files-kind')).not.toHaveClass(/\btag\b/);
  const text = (await row.innerText()).replace(/\s+/g, ' ');
  const at = [s.openTitle, s.project, String(new Date().getUTCFullYear()), sourceKindTerms.paste.label].map(part => text.indexOf(part));
  expect(at.every(i => i >= 0), `the row holds its title, project, date and kind: "${text}"`).toBe(true);
  expect([...at].sort((a, b) => a - b), `in that order: "${text}"`).toEqual(at);
  await expect(row.getByTestId('files-kind')).toHaveAttribute('data-code', 'paste');

  // The details pane: the title first, and the ids and hashes under a closed "Technical details".
  await row.getByTestId('files-details-link').click();
  const details = page.getByTestId('files-details');
  await expect(details.getByRole('heading', { name: s.openTitle })).toBeVisible();
  const technical = details.getByTestId('details-technical');
  await expect(technical).not.toHaveAttribute('open');
  await expect(technical.locator('summary')).toHaveText('Technical details');
  const sourceId = (await row.getAttribute('data-source')) ?? '';
  await technical.locator('summary').click();
  await expect(technical).toContainText(sourceId);
});

test('Import conversations: a row leads with the conversation title; its state is a tag', async ({ page }) => {
  const fresh = conversations('few');
  await page.goto('/imports');
  await expectPurpose(page);
  await page.getByTestId('import-file').setInputFiles({ name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fresh)) });
  const rows = page.getByTestId('import-conversation');
  await expect(rows).toHaveCount(fresh.length);
  await expectRowsLeadWithWords(rows, 'Import conversations', fresh.map(c => c.title));
  for (let i = 0; i < fresh.length; i += 1) await expectTagsKeepCodes(rows.nth(i), 'Import conversations');
  // The origin keys of the export are there for a program, closed, and not in any row.
  const technical = page.getByTestId('import-technical');
  await expect(technical).not.toHaveAttribute('open');
  for (const c of fresh) await expect(page.getByTestId('import-list')).not.toContainText(c.id);
});

test('Import library: an upload and its items lead with a file name or a title, never an id', async ({ page }) => {
  test.setTimeout(180_000);
  const fresh = conversations('lib');
  const zip = makeZip([
    { name: 'conversations.json', data: JSON.stringify(fresh), deflate: true },
    { name: `notes/Rota ${runId}.md`, data: `# Rota ${runId}\n\nThe early shift starts at six.\n` },
  ]);
  await page.goto('/imports/library/new');
  await expectPurpose(page);
  await page.getByLabel('Choose the export, or the files').setInputFiles({ name: `words-${runId}.zip`, mimeType: 'application/zip', buffer: zip });
  await page.getByTestId('upload-start').click();
  await expect(page).toHaveURL(/\/imports\/library\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByTestId('batch-summary')).toContainText('2 conversations', { timeout: 60_000 });
  const batchId = page.url().split('/').pop() ?? '';
  await expectPurpose(page);

  const items = page.getByTestId('item');
  await expect(items).toHaveCount(3);
  await expectRowsLeadWithWords(items, 'Items of an upload', fresh.map(c => c.title));
  for (let i = 0; i < 3; i += 1) {
    await expectTagsKeepCodes(items.nth(i), 'Items of an upload');
    await expect(items.nth(i).getByTestId('item-kind')).toHaveAttribute('data-code', /^(conversation|document)$/);
  }
  const technical = page.getByTestId('batch-technical');
  await expect(technical).not.toHaveAttribute('open');
  await expect(page.getByTestId('items')).not.toContainText(batchId);
  await technical.locator('summary').click();
  await expect(technical).toContainText(batchId);

  await page.goto('/imports/library');
  await expectPurpose(page);
  await expectRowsLeadWithWords(page.getByTestId('batch-row'), 'Import library');
  // An upload leads with its name in words, the assistant and the day; its file names follow on the small line.
  const row = page.locator(`[data-testid="batch-row"][data-batch-id="${batchId}"]`);
  expect((await leadOf(row)).text).toMatch(/^ChatGPT export of \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  await expect(row.getByTestId('batch-files')).toContainText(`words-${runId}.zip`);
  await expectTagsKeepCodes(row, 'Import library');
  await expect(row.locator('.tag[data-code]').first()).toHaveAttribute('data-code', 'ready');
  await expect(row.getByTestId('batch-technical')).not.toHaveAttribute('open');
});

test('Export: an earlier export leads with its title or what it holds; a pack lists its sources by title', async ({ page }) => {
  const s = await seed();
  const api = await request.newContext({ baseURL: apiUrl });
  const title = `Handover for the depot team ${runId}`;
  let titledId = '';
  let untitledId = '';
  try {
    const recordIds = [s.openRecordId, s.privateRecordId];
    titledId = String((await post(api, '/v1/exports/context-pack', { destination: 'ai', recordIds, title })).exportRunId);
    untitledId = String((await post(api, '/v1/exports/context-pack', { destination: 'person', recordIds })).exportRunId);
  } finally {
    await api.dispose();
  }

  await page.goto('/export');
  await expectPurpose(page);
  const runs = page.getByTestId('export-run');
  await expectRowsLeadWithWords(runs, 'Earlier exports', [title]);
  const titled = page.locator(`[data-testid="export-run"][data-export-id="${titledId}"]`);
  const untitled = page.locator(`[data-testid="export-run"][data-export-id="${untitledId}"]`);
  expect((await leadOf(titled)).text).toBe(title);
  expect((await leadOf(untitled)).text).toBe('2 records for a person');
  for (const row of [titled, untitled]) {
    await expectTagsKeepCodes(row, 'Earlier exports');
    await expect(row.locator('.tag[data-code]')).toHaveAttribute('data-code', 'context_pack');
    await expect(row.locator('.tag[data-code]')).toHaveText('Context pack');
    await expect(row.getByTestId('export-run-technical')).not.toHaveAttribute('open');
  }
  // The id is under "Technical details" only.
  const shown = (await titled.evaluate(element => {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('details').forEach(d => d.remove());
    return copy.textContent ?? '';
  }));
  expect(shown).not.toContain(titledId);

  // What is in the pack for an AI: the open source is included by its title; the never-send one is left out, and the
  // pack withholds its title, so its row says that in words instead of showing an id.
  await titled.getByRole('link', { name: /^Show what is in it/ }).click();
  const manifest = page.getByTestId('manifest');
  await expect(manifest).toBeVisible();
  await expectRowsLeadWithWords(manifest.getByTestId('manifest-source'), 'What a pack holds');
  await expect(manifest.getByTestId('manifest-included').getByTestId('manifest-source')).toContainText([s.openTitle]);
  const leftOut = manifest.getByTestId('manifest-excluded').getByTestId('manifest-source');
  await expect(leftOut).toHaveCount(1);
  expect((await leadOf(leftOut)).text).toMatch(/^A source marked .Never send to AI. \(its title is withheld\)$/);
  await expect(manifest).not.toContainText(s.privateTitle);
  await expect(leftOut.locator('.tag[data-code]')).toHaveAttribute('data-code', 'never_send_to_ai');
  await expect(leftOut.locator('.tag[data-code]')).toHaveText('Never sent to AI');
  await expect(manifest.getByTestId('pack-technical')).not.toHaveAttribute('open');
});

test('Agent instructions: a withheld record leads with its title; why, is a tag', async ({ page }) => {
  const s = await seed();
  await page.goto('/export/agent-instructions');
  await expectPurpose(page);
  await page.getByRole('button', { name: 'Export agent instructions' }).click();
  const made = page.getByTestId('agent-instructions');
  await expect(made).toBeVisible();
  const withheld = made.getByTestId('withheld-record');
  await expectRowsLeadWithWords(withheld, 'Withheld records', [s.privateDecision]);
  const row = withheld.filter({ hasText: s.privateDecision });
  await expectTagsKeepCodes(row, 'Withheld records');
  await expect(row.locator('.tag[data-code="decision"]')).toHaveText('Decision');
  await expect(row.locator('.tag[data-code="never_send_to_ai"]')).toHaveText('Never sent to AI');
  // The hash is there, closed.
  const technical = made.getByTestId('technical-details');
  await expect(technical).not.toHaveAttribute('open');
  await expect(technical.getByTestId('agent-instructions-hash')).toHaveText(/^[0-9a-f]{64}$/);
});

test('Backup: a row leads with when the backup was made; its id and hashes are under Technical details', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/backup');
  await expectPurpose(page);
  await page.getByRole('button', { name: 'Make a backup', exact: true }).click();
  await page.waitForURL(/\/backup\?job=[0-9a-f-]{36}$/);
  const job = page.getByTestId('backup-job');
  await expect(job).toHaveAttribute('data-status', 'succeeded', { timeout: 60_000 });
  const backupId = (await job.getAttribute('data-backup-id')) ?? '';
  const rows = page.getByTestId('backup-row');
  await expectRowsLeadWithWords(rows, 'Backups');
  const row = page.locator(`[data-testid="backup-row"][data-backup-id="${backupId}"]`);
  expect((await leadOf(row)).text).toMatch(/^Backup made \S/);
  const technical = row.getByTestId('backup-technical');
  await expect(technical).not.toHaveAttribute('open');
  const shown = await row.evaluate(element => {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('details').forEach(d => d.remove());
    return copy.textContent ?? '';
  });
  expect(shown).not.toContain(backupId);
  expect(shown).not.toMatch(/[0-9a-f]{32,}/);
  await technical.locator('summary').click();
  await expect(technical).toContainText(backupId);
});

test('the glossary and the paste page open with one sentence', async ({ page }) => {
  for (const path of ['/glossary', '/sources/new']) {
    await page.goto(path);
    await expectPurpose(page);
  }
});
