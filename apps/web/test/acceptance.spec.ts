import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ReadingView, RecordDetail } from '@poii/contracts';
import { expect, test } from './security-guard';

// Release-one acceptance, the reading view (ADR-0015, the paragraph after the Targets table; step 9 of its order),
// against the real built API and web app, AI and peers off. One test per claim that had no direct browser test;
// docs/release-one-status.md maps every claim to its evidence. Data is made through the API (local-owner).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post<T = any>(request: APIRequestContext, path: string, body: unknown, status = 201): Promise<T> {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function get<T = any>(request: APIRequestContext, path: string): Promise<T> {
  const r = await request.get(`${api}${path}`);
  expect(r.status(), `${path}: ${await r.text()}`).toBe(200);
  return r.json();
}

function span(content: string, needle: string) {
  const startChar = content.indexOf(needle);
  if (startChar < 0) throw new Error(`not found: ${needle}`);
  return { startChar, endChar: startChar + needle.length };
}

async function quote(request: APIRequestContext, sourceId: string, content: string, needle: string, kind: string, title = `${needle.replace(/\s+/g, ' ').slice(0, 50)} (${runId})`) {
  return post<RecordDetail>(request, '/v1/records', {
    kind, title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(content, needle) }],
  });
}

/** The text of the open card's quote, exactly as the page holds it (no whitespace folding). */
const quoted = (page: Page) => page.getByTestId('mark-card').locator('blockquote').evaluate(el => el.textContent ?? '');

test('the reading view: every mark opens its exact passage', async ({ page, request }) => {
  test.setTimeout(180_000);
  // A document: overlapping marks, a passage over two lines, markup and an astral character kept as text, and a long
  // middle so that the last marks sit on a later page.
  const filler = Array.from({ length: 700 }, (_, i) => `Paragraph ${i + 1} of the middle, about the harbour timetable and nothing that is marked here at all.`).join('\n\n');
  const passages = {
    region: 'We keep one region for now.',
    overlap: 'one region for now. Backups run nightly at 02:30.',
    lines: 'Costs are reviewed every month\nand reported to the board.',
    markup: 'The <b>bold</b> plan ships with **two** regions 🚀 next year.',
    late: 'From March the archive moves to cold storage.',
    last: `The final decision stays open (${runId}).`,
  };
  const content = [
    `# Exact passages ${runId}`, '',
    'We keep one region for now. Backups run nightly at 02:30.', '',
    passages.lines, '',
    passages.markup, '',
    filler, '',
    passages.late, '',
    `Last of all. ${passages.last}`, '',
  ].join('\n');
  expect(content).toContain(passages.region);
  expect(content).toContain(passages.overlap);
  const source = await post(request, '/v1/sources', { title: `Exact passages ${runId}`, kind: 'paste', content });
  const made = new Map<string, { needle: string; title: string }>();
  for (const [key, needle] of Object.entries(passages)) {
    const kind = key === 'lines' ? 'fact' : key === 'overlap' ? 'requirement' : key === 'last' ? 'question' : 'decision';
    const r = await quote(request, source.id, content, needle, kind);
    made.set(r.evidence[0]!.id, { needle, title: r.title });
  }
  const region = [...made.entries()].find(([, m]) => m.needle === passages.region)![0];
  const regionRecord = (await get<ReadingView>(request, `/v1/sources/${source.id}/reading`)).marks.find(m => m.evidenceId === region)!.recordId;
  await post(request, `/v1/records/${regionRecord}/confirm`, {}, 200);

  // An imported conversation: marks inside two messages.
  const file = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8'));
  const imported = await post(request, '/v1/imports/conversations', {
    file, fileName: 'conversations.json', conversationIds: ['c0ffee00-0000-4000-8000-00000000c001'],
  }, 200);
  const conversationId: string = imported.results[0].sourceId;
  const conversation = await get<ReadingView>(request, `/v1/sources/${conversationId}/reading`);
  const text = conversation.revision.contentText;
  const messages = conversation.layout.blocks.filter(b => b.type === 'message');
  expect(messages.length).toBeGreaterThanOrEqual(2);
  for (const message of [messages[0]!, messages[messages.length - 1]!]) {
    const [s, e] = message.ranges[0]!;
    const needle = text.slice(s, Math.min(e, s + 40));
    // The same source on every run (re-importing changes nothing), so each run's marks are known by their ids.
    const r = await quote(request, conversationId, text, needle, 'question', `In the conversation: ${needle.replace(/\s+/g, ' ').slice(0, 30)} (${runId})`);
    made.set(r.evidence[0]!.id, { needle, title: r.title });
  }

  // Every mark of this run, opened as the list of marks and next/previous open it: the card quotes exactly its
  // passage, under its own title, and the mark is in the text shown.
  const reading = await get<ReadingView>(request, `/v1/sources/${source.id}/reading`);
  const marks = [
    ...reading.marks.map(m => ({ ...m, sourceId: source.id, content })),
    ...(await get<ReadingView>(request, `/v1/sources/${conversationId}/reading`)).marks.filter(m => made.has(m.evidenceId)).map(m => ({ ...m, sourceId: conversationId, content: text })),
  ];
  expect(marks.map(m => m.evidenceId).sort()).toEqual([...made.keys()].sort());
  for (const mark of marks) {
    const { needle, title } = made.get(mark.evidenceId)!;
    expect(mark.content.slice(mark.startChar, mark.endChar), title).toBe(needle);
    await page.goto(`/sources/${mark.sourceId}/read?mark=${mark.evidenceId}#mark-${mark.evidenceId}`);
    await expect(page.getByTestId('mark-card'), title).toBeVisible();
    await expect(page.getByTestId('mark-card').locator('#mark-card-title'), title).toHaveText(title);
    expect(await quoted(page), title).toBe(needle);
    await expect(page.locator(`[data-testid="mark-tag"][data-evidence="${mark.evidenceId}"]`), `${title}: marked in the text shown`).toHaveCount(1);
  }

  // The last marks are on a later page, and opening one from the first page goes there.
  const last = marks.find(m => made.get(m.evidenceId)!.needle === passages.last)!;
  await page.goto(`/sources/${source.id}/read`);
  const pager = page.getByRole('navigation', { name: 'Pages of this source' });
  await expect(pager).toContainText('Page 1 of');
  await page.goto(`/sources/${source.id}/read?mark=${last.evidenceId}#mark-${last.evidenceId}`);
  await expect(pager).not.toContainText('Page 1 of');
  await expect(page.locator(`#mark-${last.evidenceId}`)).toBeInViewport();
  expect(await quoted(page)).toBe(passages.last);
});

test('the reading view: actions in place keep history', async ({ page, request }) => {
  test.setTimeout(120_000);
  const oldText = `Old plan ${runId}\nDeploys happen on Tuesdays.\n`;
  const oldSource = await post(request, '/v1/sources', { title: `History old plan ${runId}`, kind: 'paste', content: oldText });
  const earlier = await quote(request, oldSource.id, oldText, 'Deploys happen on Tuesdays.', 'decision', `Deploys on Tuesdays (${runId})`);
  await post(request, `/v1/records/${earlier.id}/confirm`, { note: 'the first plan' }, 200);
  const earlierBefore = await get<RecordDetail>(request, `/v1/records/${earlier.id}`);

  const content = `History probe ${runId}\nFrom now on deploys happen on Thursdays. Releases are tagged by the bot. Old branches are kept forever.\n`;
  const source = await post(request, '/v1/sources', { title: `History ${runId}`, kind: 'paste', content });
  const later = await quote(request, source.id, content, 'From now on deploys happen on Thursdays.', 'decision');
  const tagged = await quote(request, source.id, content, 'Releases are tagged by the bot.', 'requirement');
  const kept = await quote(request, source.id, content, 'Old branches are kept forever.', 'fact');
  const card = page.getByTestId('mark-card');

  // Confirm with a note, then set the stage: two steps on one record.
  await page.goto(`/sources/${source.id}/read?mark=${tagged.evidence[0]!.id}`);
  await card.getByTestId('mark-confirm').locator('summary', { hasText: 'Add a note' }).click();
  await card.getByTestId('mark-confirm').getByLabel('Note (optional)').fill('Agreed in the review.');
  await card.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/notice=confirmed/);
  await page.getByTestId('mark-card').getByTestId('mark-stage').getByRole('button', { name: 'Mark as done' }).click();
  await expect(page).toHaveURL(/notice=status/);

  // Reject another, with a reason.
  await page.goto(`/sources/${source.id}/read?mark=${kept.evidence[0]!.id}`);
  await card.locator('summary', { hasText: 'Reject' }).click();
  await page.getByTestId('mark-reject').getByLabel('Why it is rejected').fill('Not what we agreed.');
  await page.getByTestId('mark-reject').getByRole('button', { name: 'Reject' }).click();
  await expect(page).toHaveURL(/notice=rejected/);

  // Confirm the third as replacing the earlier decision.
  await page.goto(`/sources/${source.id}/read?mark=${later.evidence[0]!.id}`);
  // The question is in sight before the plain Confirm, not in a fold. The shared test database holds many decisions in
  // force; with more than a few, the list is narrowed by words.
  const choice = page.getByTestId('mark-replace');
  const find = choice.getByRole('searchbox', { name: 'Find the earlier decision' });
  if (await find.count()) {
    await find.fill(`Tuesdays (${runId})`);
    await choice.getByRole('button', { name: 'Find' }).click();
  }
  const form = page.getByTestId('mark-replace-form');
  await form.getByRole('radio', { name: new RegExp(`^Deploys on Tuesdays \\(${runId}\\)`) }).check();
  await form.getByLabel('Why it replaces it (optional)').fill('The team moved deploys.');
  await form.getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
  await expect(page).toHaveURL(/notice=confirmed-replacing/);

  // Each action is a new step in the record's history; the steps before it stay as they were.
  const tag = await get<RecordDetail>(request, `/v1/records/${tagged.id}`);
  expect(tag.versions.map(v => v.changeKind)).toEqual(['create', 'confirm', 'status']);
  expect(tag.versions[0]!.snapshot).toEqual(tagged.versions[0]!.snapshot);
  expect(tag.versions[0]!.snapshot).toMatchObject({ reviewState: 'candidate', lifecycleStatus: 'unknown' });
  expect(tag.versions[1]!.note).toBe('Agreed in the review.');
  expect(tag.approvals.map(a => a.note)).toEqual(['Agreed in the review.']);
  expect([tag.reviewState, tag.lifecycleStatus]).toEqual(['confirmed', 'implemented']);

  const rejected = await get<RecordDetail>(request, `/v1/records/${kept.id}`);
  expect(rejected.versions.map(v => v.changeKind)).toEqual(['create', 'reject']);
  expect(rejected.versions[0]!.snapshot).toEqual(kept.versions[0]!.snapshot);
  expect([rejected.reviewState, rejected.rejectionReason]).toEqual(['rejected', 'Not what we agreed.']);

  const replacing = await get<RecordDetail>(request, `/v1/records/${later.id}`);
  expect(replacing.versions.map(v => v.changeKind)).toEqual(['create', 'confirm']);
  expect(replacing.approvals.map(a => [a.antecedentRecordId, a.note])).toEqual([[earlier.id, 'The team moved deploys.']]);
  // The decision it replaced keeps its whole history: nothing of it is rewritten, it only stops being current.
  const replaced = await get<RecordDetail>(request, `/v1/records/${earlier.id}`);
  expect(replaced.versions).toEqual(earlierBefore.versions);
  expect(replaced.approvals).toEqual(earlierBefore.approvals);
  expect([replaced.reviewState, replaced.title, replaced.body]).toEqual([earlierBefore.reviewState, earlierBefore.title, earlierBefore.body]);
  const current = (await get<Array<{ record: { id: string } }>>(request, '/v1/decisions/current')).map(d => d.record.id);
  expect(current).toContain(later.id);
  expect(current).not.toContain(earlier.id);

  // The record's own page shows the same history, newest first.
  await page.goto(`/sources/${source.id}/read?mark=${tagged.evidence[0]!.id}`);
  await page.getByTestId('mark-card').getByTestId('mark-open-record').click();
  await expect(page).toHaveURL(new RegExp(`/records/${tagged.id}$`));
  await expect(page.getByTestId('versions').locator('tbody tr td[data-code]')).toHaveCount(3);
  expect(await page.getByTestId('versions').locator('tbody tr td[data-code]').evaluateAll(cells => cells.map(c => c.getAttribute('data-code')))).toEqual(['status', 'confirm', 'create']);
});
