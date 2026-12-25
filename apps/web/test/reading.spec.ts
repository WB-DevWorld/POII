import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ReadingView } from '@poii/contracts';
import { markdownSpans } from '../src/lib/markdown';
import { pageOf, readingPages } from '../src/lib/reading';
import { expect, test } from './security-guard';

// The reading view (ADR-0015 §3) against the real built API and web app, AI and peers off. Data is made through
// the API (local-owner), then read in the browser. Every test also fails on a Content-Security-Policy violation.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

function span(content: string, needle: string) {
  const startChar = content.indexOf(needle);
  if (startChar < 0) throw new Error(`not found: ${needle}`);
  return { startChar, endChar: startChar + needle.length };
}

async function record(request: APIRequestContext, sourceId: string, content: string, needle: string, kind: string, extra: Record<string, unknown> = {}) {
  return post(request, '/v1/records', {
    kind, title: `${needle} (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId, ...span(content, needle) }], ...extra,
  });
}

test('a document reads with its marks in place; a mark opens a card that says who said it, who confirmed it and what replaced it', async ({ page, request }) => {
  const content = [
    `# Storage plan ${runId}`,
    '',
    'We keep one region for now. Backups run nightly at 02:30.',
    '',
    'Costs are reviewed every month. <img src="https://example.invalid/x.png"> stays text.',
    '',
  ].join('\n');
  const source = await post(request, '/v1/sources', { title: `Reading ${runId}`, kind: 'paste', content });
  const region = await record(request, source.id, content, 'We keep one region for now.', 'decision');
  // Overlaps the decision: "one region for now. Backups run nightly at 02:30."
  const backups = await record(request, source.id, content, 'one region for now. Backups run nightly at 02:30.', 'requirement');
  const costs = await record(request, source.id, content, 'Costs are reviewed every month.', 'fact');
  await post(request, `/v1/records/${region.id}/confirm`, {}, 200);
  // A confirmed replacement makes the region decision "replaced".
  const successor = await post(request, `/v1/records/${region.id}/supersede`, {
    kind: 'decision', title: `Two regions from next year (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, ...span(content, 'Backups run nightly at 02:30.') }],
  });
  await post(request, `/v1/records/${successor.id}/confirm`, {}, 200);

  await page.goto(`/sources/${source.id}/read`);
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Reading ${runId}`);
  await expect(page.getByTestId('reader-lead')).toContainText('A document brought in on');
  await expect(page.getByTestId('reader-summary')).toContainText('4 marked passages');
  await expect(page.getByTestId('reading-text')).toContainText('<img src="https://example.invalid/x.png"> stays text.');

  // Every mark has its own label, overlapping marks included, with kind and state in words for assistive tech.
  const tags = page.getByTestId('mark-tag');
  await expect(tags).toHaveCount(4);
  await expect(page.getByRole('link', { name: new RegExp(`^Decision, replaced: We keep one region for now\\. \\(${runId}\\)$`) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`^Requirement, awaiting review: one region`) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`^Fact, awaiting review: Costs`) })).toBeVisible();
  // The highlighted text is exactly the quoted passage: the source text inside the mark; its label comes after it.
  const costsMark = page.locator(`mark[data-evidence="${costs.evidence[0].id}"]`);
  await expect(costsMark.getByTestId('mark-tag')).toHaveCount(0);
  await expect(page.locator(`[data-testid="mark-tag"][data-evidence="${costs.evidence[0].id}"]`)).toHaveText('Fact · awaiting review');
  const costsText = await costsMark.locator('[data-o]').allInnerTexts();
  expect(costsText.join('')).toBe('Costs are reviewed every month.');

  // Open the replaced decision.
  await page.getByRole('link', { name: /^Decision, replaced:/ }).click();
  const card = page.getByTestId('mark-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('mark-state')).toHaveText('Replaced');
  await expect(card.getByTestId('mark-state')).toHaveAttribute('data-code', 'replaced');
  await expect(card.getByTestId('mark-confirmed-by')).not.toHaveText('Not confirmed yet');
  await expect(card.getByTestId('mark-current')).toContainText(`Two regions from next year (${runId})`);
  await expect(card).toContainText('Also marked on this passage');

  // Next mark moves along the text; Close leaves the card.
  await card.getByRole('link', { name: 'Next mark' }).click();
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toContainText('one region for now. Backups run nightly');
  await expect(page.getByTestId('mark-card').getByTestId('mark-confirmed-by')).toHaveText('Not confirmed yet');
  await page.getByTestId('mark-close').click();
  await expect(page.getByTestId('mark-card')).toHaveCount(0);
  await expect(page.getByTestId('mark-list').getByRole('listitem')).toHaveCount(4);
  expect(backups.id).toBeTruthy();
});

test('an imported conversation reads as messages, and on a phone a mark opens as a sheet at the bottom', async ({ page, request }) => {
  const file = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8'));
  const imported = await request.post(`${api}/v1/imports/conversations`, {
    data: { file, fileName: 'conversations.json', conversationIds: ['c0ffee00-0000-4000-8000-00000000c001'] },
  });
  expect(imported.status()).toBe(200);
  const sourceId: string = (await imported.json()).results[0].sourceId;
  const reading = await (await request.get(`${api}/v1/sources/${sourceId}/reading`)).json();
  const firstMessage = reading.layout.blocks.find((b: { type: string }) => b.type === 'message');
  const [s0, e0] = firstMessage.ranges[0];
  const needle = (reading.revision.contentText as string).slice(s0, Math.min(e0, s0 + 30));
  // The import is the same source on every run (re-importing changes nothing), so this run's mark is found by its id.
  const asked = await record(request, sourceId, reading.revision.contentText, needle, 'question');
  const tag = `[data-testid="mark-tag"][data-evidence="${asked.evidence[0].id}"]`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/sources/${sourceId}/read`);
  await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
  const messages = page.getByTestId('message');
  expect(await messages.count()).toBeGreaterThanOrEqual(2);
  await expect(messages.first()).toHaveAttribute('data-role', 'user');
  await expect(messages.first().locator(tag)).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await messages.first().locator(tag).click();
  await expect(page.getByTestId('mark-card')).toBeVisible();
  // The panel, open at "This passage", is the sheet.
  const card = page.getByTestId('reader-panel');
  expect(await card.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  // The sheet slides up for 120 ms; measure once it has settled.
  await card.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const box = (await card.boundingBox())!;
  // It sits on the foot of the screen (there is no menu bar there any more, ADR-0023 §2) and never covers the way to
  // the menu (WCAG 2.4.11): the page opened at the mark, further down; back at its top, the menu button in the top
  // bar is in sight, above the sheet.
  expect(Math.abs(box.y + box.height - 844), 'the sheet sits on the foot of the screen').toBeLessThanOrEqual(1.5);
  await page.evaluate(() => window.scrollTo(0, 0));
  const menuButton = (await page.getByTestId('menu-open').boundingBox())!;
  expect(menuButton.y, 'the menu button is in the window').toBeGreaterThanOrEqual(0);
  expect(menuButton.y + menuButton.height, 'the menu button is above the sheet').toBeLessThanOrEqual((await card.boundingBox())!.y);
});

test('acting from a mark: confirm, reject and set the stage, each returning to the same mark with what changed', async ({ page, request }) => {
  const content = `Act probe ${runId}\nWe will archive logs after 90 days. Retention reviews happen yearly. Old exports are deleted.\n`;
  const source = await post(request, '/v1/sources', { title: `Act ${runId}`, kind: 'paste', content });
  const archive = await record(request, source.id, content, 'We will archive logs after 90 days.', 'decision');
  const yearly = await record(request, source.id, content, 'Retention reviews happen yearly.', 'requirement');
  const exportsDeleted = await record(request, source.id, content, 'Old exports are deleted.', 'fact');

  await page.goto(`/sources/${source.id}/read?mark=${archive.evidence[0].id}`);
  const card = page.getByTestId('mark-card');
  await card.getByTestId('mark-confirm').locator('summary', { hasText: 'Add a note' }).click();
  await card.getByTestId('mark-confirm').getByLabel('Note (optional)').fill('Agreed in the review.');
  await card.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`mark=${archive.evidence[0].id}.*notice=confirmed`));
  await expect(page.getByText('Confirmed. Your name and the time were recorded with it.')).toBeVisible();
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
  await expect(page.getByTestId('mark-card').getByTestId('mark-confirmed-by')).not.toHaveText('Not confirmed yet');

  // Mark as done.
  await page.getByTestId('mark-card').getByTestId('mark-stage').getByRole('button', { name: 'Mark as done' }).click();
  await expect(page).toHaveURL(/notice=status/);
  await expect(page.getByTestId('mark-card').getByTestId('mark-stage').locator('[data-code="implemented"]')).toHaveText('Implemented');

  // Reject another, with a reason.
  await page.goto(`/sources/${source.id}/read?mark=${yearly.evidence[0].id}`);
  await page.getByTestId('mark-card').locator('summary', { hasText: 'Reject' }).click();
  await page.getByTestId('mark-reject').getByLabel('Why it is rejected').fill('Not what we agreed.');
  await page.getByTestId('mark-reject').getByRole('button', { name: 'Reject' }).click();
  await expect(page).toHaveURL(/notice=rejected/);
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Rejected');
  await expect(page.getByTestId('mark-card').getByTestId('mark-actions')).toHaveCount(0);
  expect(exportsDeleted.id).toBeTruthy();
});

test('replacing an earlier decision from the reading view: find it, pick it, say why; it stops being current', async ({ page, request }) => {
  const oldText = `Old plan ${runId}\nDeploys happen on Tuesdays.\n`;
  const oldSource = await post(request, '/v1/sources', { title: `Old plan ${runId}`, kind: 'paste', content: oldText });
  const earlier = await record(request, oldSource.id, oldText, 'Deploys happen on Tuesdays.', 'decision');
  await post(request, `/v1/records/${earlier.id}/confirm`, {}, 200);

  const content = `Meeting ${runId}\nFrom now on deploys happen on Thursdays.\n`;
  const source = await post(request, '/v1/sources', { title: `Meeting ${runId}`, kind: 'paste', content });
  const later = await record(request, source.id, content, 'From now on deploys happen on Thursdays.', 'decision');

  await page.goto(`/sources/${source.id}/read?mark=${later.evidence[0].id}`);
  // The question is in sight before the plain Confirm, not in a fold (first-use findings, ADR-0015 step 9).
  const choice = page.getByTestId('mark-replace');
  await expect(choice.getByRole('heading', { name: 'Does it replace an earlier decision?' })).toBeVisible();
  // The shared test database holds many decisions in force; with more than a few, the list is narrowed by words.
  // The search form is named like its field, so ask for the field by its role.
  const find = choice.getByRole('searchbox', { name: 'Find the earlier decision' });
  if (await find.count()) {
    await find.fill(`Tuesdays (${runId})`);
    await choice.getByRole('button', { name: 'Find' }).click();
  }
  const form = page.getByTestId('mark-replace-form');
  await form.getByRole('radio', { name: new RegExp(`^Deploys happen on Tuesdays\\. \\(${runId}\\)`) }).check();
  await form.getByLabel('Why it replaces it (optional)').fill('The team moved deploys.');
  await form.getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
  await expect(page).toHaveURL(/notice=confirmed-replacing/);
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
  await expect(page.getByTestId('mark-card').getByTestId('mark-replaces')).toHaveText(`Deploys happen on Tuesdays. (${runId})`);

  const current = await (await request.get(`${api}/v1/decisions/current`)).json();
  const ids = current.map((d: { record: { id: string } }) => d.record.id);
  expect(ids).toContain(later.id);
  expect(ids).not.toContain(earlier.id);
});

test('marking from selected text saves a suggestion quoting exactly that passage, and shows it in place', async ({ page, request }) => {
  const content = `Select probe ${runId}\nThe cache is cleared every night. Nobody reads the old reports any more.\n`;
  const source = await post(request, '/v1/sources', { title: `Select ${runId}`, kind: 'paste', content });
  await page.goto(`/sources/${source.id}/read`);
  await expect(page.getByTestId('reader')).toBeVisible();
  const needle = 'The cache is cleared every night.';
  await page.locator('#reading-text').evaluate((root, text) => {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = el.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
  const bar = page.getByTestId('select-to-mark');
  await expect(bar).toBeVisible();
  await bar.getByRole('link', { name: 'Decision' }).click();
  const form = page.getByTestId('new-mark');
  await expect(form.locator('blockquote')).toHaveText(needle);
  await expect(form.getByLabel('Short title')).toHaveValue(needle);
  await form.getByLabel('Who said it').selectOption('owner');
  await form.getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);
  const card = page.getByTestId('mark-card');
  await expect(card.getByTestId('mark-state')).toHaveText('Awaiting review');
  await expect(card.locator('blockquote')).toHaveText(needle);

  const reading = await (await request.get(`${api}/v1/sources/${source.id}/reading`)).json();
  expect(reading.marks).toHaveLength(1);
  expect(content.slice(reading.marks[0].startChar, reading.marks[0].endChar)).toBe(needle);
  expect(reading.marks[0].record.statedRole).toBe('owner');
});

/** A conversation in the importer's layout ("### Message N · role · speaker · time"), which reads as messages. */
function conversation(title: string, messages: Array<[role: 'user' | 'assistant', text: string]>): string {
  const lines = [`# ${title}`, ''];
  messages.forEach(([role, text], i) => {
    lines.push(`### Message ${i + 1} · ${role} · ${role === 'user' ? 'Sam' : 'Assistant'} · time unknown`, '', `> ${text}`, '');
  });
  return lines.join('\n');
}

/** Selects `needle` in the reading text as a person would, by a DOM selection inside one `data-o` piece. */
async function selectText(page: Page, needle: string) {
  await page.locator('#reading-text').evaluate((root, text) => {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = el.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
}

/** Six messages: 1 and 5 get marks, so 2 to 4 fold together and 6 stays alone. */
const foldProbe = (title: string) =>
  conversation(title, [
    ['user', `We keep one region for now (${title}).`],
    ['assistant', 'Noted. One region keeps the costs down.'],
    ['user', 'Unrelated: lunch is at noon on Fridays.'],
    ['assistant', 'The weather is fine today.'],
    ['user', 'Backups run nightly at 02:30.'],
    ['assistant', 'Understood, nightly it is.'],
  ]);

test('a conversation folds each run of messages without marks into one control; a folded message opens, and a selection in it still marks', async ({ page, request }) => {
  const title = `Fold ${runId}`;
  const content = foldProbe(title);
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content });
  await record(request, source.id, content, `We keep one region for now (${title}).`, 'decision');
  await record(request, source.id, content, 'Backups run nightly at 02:30.', 'fact');

  await page.goto(`/sources/${source.id}/read`);
  await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
  // Every message is in the page; messages 2 to 4 are folded together, message 6 alone is not folded.
  const messages = page.getByTestId('message');
  await expect(messages).toHaveCount(6);
  const fold = page.getByTestId('fold');
  await expect(fold).toHaveCount(1);
  await expect(fold.getByTestId('message')).toHaveCount(3);
  const summary = fold.locator('summary');
  await expect(summary).toHaveText('Show 3 messages without marks', { useInnerText: true });
  const lunch = messages.filter({ hasText: 'lunch is at noon' });
  await expect(lunch).toBeHidden();
  await expect(messages.filter({ hasText: 'Understood, nightly it is.' })).toBeVisible();

  // A quiet control: a ghost pill (the New look, steps 3 to 5), at least 44 px high, inside the column of messages.
  const box = (await summary.boundingBox())!;
  const messageBox = (await messages.first().boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeLessThanOrEqual(messageBox.width + 1);
  expect(await summary.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe('solid');

  // It opens in place, and then offers to fold them again.
  await summary.click();
  await expect(lunch).toBeVisible();
  await expect(summary).toHaveText('Hide 3 messages without marks', { useInnerText: true });

  // The passage being marked (?select=) is never folded: message 4 holds it, so only messages 2 and 3 fold.
  const weather = 'The weather is fine today.';
  const at = content.indexOf(weather);
  await page.goto(`/sources/${source.id}/read?select=${at}-${at + weather.length}`);
  await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(weather);
  await expect(page.getByTestId('fold')).toHaveCount(1);
  await expect(page.getByTestId('fold').locator('summary')).toHaveText('Show 2 messages without marks', { useInnerText: true });
  await expect(messages.filter({ hasText: weather })).toBeVisible();

  // Select words inside an opened fold: the offsets map back to the raw text, and the mark lands in place.
  await page.goto(`/sources/${source.id}/read`);
  await expect(page.getByTestId('reader')).toBeVisible();
  await page.getByTestId('fold').locator('summary').click();
  const needle = 'lunch is at noon on Fridays.';
  await selectText(page, needle);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Fact' }).click();
  await expect(page).toHaveURL(/select=\d+-\d+/);
  await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(needle);
  // Message 3 holds the passage now: messages 2 and 4 are each alone, so nothing is folded.
  await expect(page.getByTestId('fold')).toHaveCount(0);
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);
  await expect(page.getByTestId('mark-card').locator('blockquote')).toHaveText(needle);
  await expect(page.getByTestId('fold')).toHaveCount(0);

  const reading = await (await request.get(`${api}/v1/sources/${source.id}/reading`)).json();
  const saved = reading.marks.filter((m: { startChar: number; endChar: number }) => content.slice(m.startChar, m.endChar) === needle);
  expect(saved).toHaveLength(1);
});

test('a passage that waits for review has a note under its paragraph that says so and leads to its card; a confirmed one has none', async ({ page, request }) => {
  const content = `Notes probe ${runId}\n\nWe keep one region for now. The office is in Graz.\n\nWe deploy on Thursdays.\n`;
  const source = await post(request, '/v1/sources', { title: `Notes ${runId}`, kind: 'paste', content });
  const region = await record(request, source.id, content, 'We keep one region for now.', 'decision');
  await record(request, source.id, content, 'The office is in Graz.', 'fact');
  const deploy = await record(request, source.id, content, 'We deploy on Thursdays.', 'question');

  await page.goto(`/sources/${source.id}/read`);
  const notes = page.getByTestId('waiting-note');
  await expect(notes).toHaveText(['2 passages here wait for your review.Review it', 'Marked as an open question. It waits for your review.Review it']);
  // The state is said once: by the note. The tag's name still says both.
  const tag = page.locator(`[data-testid="mark-tag"][data-evidence="${deploy.evidence[0].id}"]`);
  await expect(tag).toHaveText('Open question · awaiting review');
  await expect(tag.getByText('awaiting review')).toBeHidden();
  await expect(tag).toHaveAccessibleName(/^Open question, awaiting review: /);

  await notes.last().getByRole('link', { name: /^Review it/ }).click();
  await expect(page).toHaveURL(new RegExp(`mark=${deploy.evidence[0].id}#mark-`));
  await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
  await expect(notes, 'confirmed: nothing waits there any more').toHaveCount(1);
  await expect(tag.getByText('confirmed')).toBeVisible();
  // With one of the two left out by a filter, the note speaks of the other.
  await page.goto(`/sources/${source.id}/read?show=decision`);
  await expect(notes).toHaveText('Marked as a decision. It waits for your review.Review it');
  await expect(notes.getByRole('link')).toHaveAttribute('href', new RegExp(`mark=${region.evidence[0].id}`));
});

test('the counts in the header filter the marks: the list narrows, other marks go quiet in the text, and no text is hidden', async ({ page, request }) => {
  const content = [
    `Filter probe ${runId}`,
    'We keep one region for now. The office is in Graz. We deploy on Thursdays. Who owns the backups?',
    '',
  ].join('\n');
  const source = await post(request, '/v1/sources', { title: `Filter ${runId}`, kind: 'paste', content });
  const region = await record(request, source.id, content, 'We keep one region for now.', 'decision');
  await record(request, source.id, content, 'The office is in Graz.', 'fact');
  const thursdays = await record(request, source.id, content, 'We deploy on Thursdays.', 'decision');
  await record(request, source.id, content, 'Who owns the backups?', 'question');
  await post(request, `/v1/records/${region.id}/confirm`, {}, 200);

  await page.goto(`/sources/${source.id}/read`);
  const counts = page.getByTestId('reader-counts');
  const filter = (name: string) => counts.getByRole('link', { name, exact: true });
  await expect(counts.getByRole('link')).toHaveCount(5);
  for (const name of ['All marks 4', 'Decisions 2', 'Facts 1', 'Open questions 1', 'Awaiting review 3']) {
    await expect(filter(name)).toBeVisible();
  }
  await expect(filter('All marks 4')).toHaveAttribute('aria-current', 'true');
  await expect(counts.locator('[aria-current]')).toHaveCount(1);
  await expect(page.locator('[data-dimmed]')).toHaveCount(0);

  // Decisions only: the list narrows; the fact and the question stay in the text, quiet.
  await filter('Decisions 2').click();
  await expect(page).toHaveURL(/\?show=decision$/);
  await expect(filter('Decisions 2')).toHaveAttribute('aria-current', 'true');
  await expect(counts.locator('[aria-current]')).toHaveCount(1);
  const list = page.getByTestId('mark-list');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).not.toContainText('Graz');
  await expect(page.locator('#marks-list-title')).toHaveText('Decisions: 2 of 4 marked passages');
  await expect(page.getByTestId('mark-tag')).toHaveCount(4);
  await expect(page.locator('mark[data-kind="fact"]')).toHaveAttribute('data-dimmed', 'true');
  await expect(page.locator('mark[data-kind="question"]')).toHaveAttribute('data-dimmed', 'true');
  await expect(page.locator('mark[data-kind="decision"][data-dimmed]')).toHaveCount(0);
  await expect(page.locator('mark[data-kind="fact"]')).toBeVisible();
  // No text is hidden: the shown pieces put together are the whole source, line breaks aside.
  expect((await page.locator('#reading-text [data-o]').allTextContents()).join('')).toBe(content.replace(/\n/g, ''));
  // The text keeps its own colour; only the tint and the line go quiet.
  const [factColour, plainColour] = await page.evaluate(() => [
    getComputedStyle(document.querySelector('mark[data-kind="fact"] > [data-o]')!).color,
    getComputedStyle(document.querySelector('#reading-text span[data-o]:not(mark span)')!).color,
  ]);
  expect(factColour).toBe(plainColour);

  // The filter stays while reading a mark, and Next moves through the decisions only.
  await list.getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`\\?show=decision&mark=${region.evidence[0].id}#mark-`));
  await page.getByTestId('mark-card').getByRole('link', { name: 'Next mark' }).click();
  await expect(page).toHaveURL(new RegExp(`show=decision&mark=${thursdays.evidence[0].id}`));
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toContainText('We deploy on Thursdays.');
  await page.getByTestId('mark-close').click();
  await expect(page).toHaveURL(/\?show=decision$/);

  // Awaiting review: the confirmed decision goes quiet.
  await filter('Awaiting review 3').click();
  await expect(page).toHaveURL(/\?show=waiting$/);
  await expect(filter('Awaiting review 3')).toHaveAttribute('aria-current', 'true');
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(page.locator(`mark[data-evidence="${region.evidence[0].id}"]`)).toHaveAttribute('data-dimmed', 'true');
  await expect(page.locator('mark[data-dimmed]')).toHaveCount(1);

  // Acting on a mark comes back with the filter still in use: confirm the open question while reviewing.
  await list.getByRole('link', { name: /Who owns the backups\?/ }).click();
  await page.getByTestId('mark-card').getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/&show=waiting&notice=confirmed#mark-/);
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
  await expect(filter('Awaiting review 2')).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('mark-close').click();
  await expect(page).toHaveURL(/\?show=waiting$/);
  await expect(list.getByRole('listitem')).toHaveCount(2);

  // All marks again; an unknown filter shows every mark too.
  await filter('All marks 4').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read$`));
  await expect(list.getByRole('listitem')).toHaveCount(4);
  await expect(page.locator('[data-dimmed]')).toHaveCount(0);
  await page.goto(`/sources/${source.id}/read?show=everything`);
  await expect(filter('All marks 4')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('mark-list').getByRole('listitem')).toHaveCount(4);
});

test.describe('without JavaScript', () => {
  // A fold opening with JavaScript off is in no-script.spec.ts; here, the filters and acting under one.
  test.use({ javaScriptEnabled: false });

  test('the filters are plain links, and confirming a mark keeps the filter in use', async ({ page, request }) => {
    const content = `Filter, no script ${runId}\nWe keep one region for now. Backups run nightly at 02:30.\n`;
    const source = await post(request, '/v1/sources', { title: `Filter, no script ${runId}`, kind: 'paste', content });
    await record(request, source.id, content, 'We keep one region for now.', 'decision');
    const backups = await record(request, source.id, content, 'Backups run nightly at 02:30.', 'fact');

    await page.goto(`/sources/${source.id}/read`);
    const counts = page.getByTestId('reader-counts');
    await counts.getByRole('link', { name: 'Facts 1', exact: true }).click();
    await expect(page).toHaveURL(/\?show=fact$/);
    await expect(counts.getByRole('link', { name: 'Facts 1', exact: true })).toHaveAttribute('aria-current', 'true');
    const list = page.getByTestId('mark-list');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(page.locator('mark[data-kind="decision"]')).toHaveAttribute('data-dimmed', 'true');

    await list.getByRole('link').first().click();
    await expect(page).toHaveURL(new RegExp(`\\?show=fact&mark=${backups.evidence[0].id}#mark-`));
    await page.getByTestId('mark-card').getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`mark=${backups.evidence[0].id}&show=fact&notice=confirmed#mark-`));
    await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
    await expect(counts.getByRole('link', { name: 'Facts 1', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('mark[data-kind="decision"]')).toHaveAttribute('data-dimmed', 'true');
  });
});

test('a long conversation is paged by size: a message longer than a page goes on over pages, and a mark or a passage on a later page opens that page', async ({ page, request }) => {
  test.setTimeout(120_000);
  const words = 'we keep one region for now and review the costs every month while the backup runs nightly at two'.split(' ');
  const say = (length: number, seed: number) => {
    let text = '';
    for (let i = seed; text.length < length; i += 7) text += `${text ? ' ' : ''}${words[i % words.length]}${i % 11 === 0 ? '.' : ''}`;
    return text;
  };
  const title = `Pages ${runId}`;
  const archive = `The archive moves to cold storage in March (${runId}).`;
  const final = `The final decision stays open (${runId}).`;
  const content = conversation(title, [
    ...Array.from({ length: 6 }, (_, i) => [i % 2 ? 'assistant' : 'user', say(12_000, i)] as ['user' | 'assistant', string]),
    ['assistant', `${say(40_000, 7)} ${archive} ${say(30_000, 8)}`],
    ['user', `Last of all. ${final}`],
  ]);
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content });
  const decision = await record(request, source.id, content, final, 'decision');
  const evidence = decision.evidence[0].id;

  // The pages as the reading view makes them (lib/reading.ts), from what the API sends it.
  const reading: ReadingView = await (await request.get(`${api}/v1/sources/${source.id}/reading`)).json();
  const pages = readingPages(reading.layout.blocks, content, reading.marks, markdownSpans(content));
  expect(pages.length).toBeGreaterThanOrEqual(5);
  const long = pages.flatMap((p, i) => p.parts.filter(part => part.at === 7).map(part => ({ page: i + 1, part })));
  expect(long.length, 'the long message is cut into parts').toBeGreaterThanOrEqual(3);
  const pager = page.getByRole('navigation', { name: 'Pages of this source' });

  await page.goto(`/sources/${source.id}/read`);
  await expect(pager).toContainText(`Page 1 of ${pages.length}`);
  await pager.getByRole('link', { name: 'Next page' }).click();
  await expect(page).toHaveURL(new RegExp(`/read\\?page=2$`));
  await expect(pager).toContainText(`Page 2 of ${pages.length}`);
  await pager.getByRole('link', { name: 'Previous page' }).click();
  await expect(pager).toContainText(`Page 1 of ${pages.length}`);

  // The list of marks pages with the text: on the first page it leads to the page holding the mark, which lists it;
  // the mark opens in view, quoting exactly its passage.
  const markPage = pageOf(pages, content.indexOf(final));
  expect(markPage).toBe(pages.length);
  await expect(page.getByTestId('mark-list')).toHaveCount(0);
  await expect(page.getByTestId('marks')).toContainText('None on this page.');
  await page.getByTestId('mark-pages').getByRole('link', { name: `Page ${markPage} · 1 mark`, exact: true }).click();
  await expect(pager).toContainText(`Page ${markPage} of ${pages.length}`);
  await expect(page.getByTestId('mark-pages')).toHaveCount(0);
  await page.getByTestId('mark-list').getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`mark=${evidence}#mark-${evidence}$`));
  await expect(pager).toContainText(`Page ${markPage} of ${pages.length}`);
  await expect(page.locator(`#mark-${evidence}`)).toBeInViewport();
  await expect(page.locator(`mark[data-evidence="${evidence}"] [data-o]`)).toHaveText(final);
  await expect(page.getByTestId('mark-card').locator('blockquote')).toHaveText(final);

  // A passage in the middle of the long message (?select=, as a label's page links it) opens the page with that part.
  const at = content.indexOf(archive);
  const holding = long.find(({ part }) => part.block.ranges.some(([a, b]) => a <= at && at + archive.length <= b))!;
  expect(holding, 'the passage is within one part').toBeTruthy();
  await page.goto(`/sources/${source.id}/read?select=${at}-${at + archive.length}`);
  await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(archive);
  await expect(pager).toContainText(`Page ${holding.page} of ${pages.length}`);
  const message = page.getByTestId('message').filter({ hasText: archive });
  await expect(message).toHaveCount(1);
  // Each part says where the rest of the message is; the speaker line is on every part.
  if (holding.part.continued) await expect(message).toContainText('Continued from the previous page');
  if (holding.part.continues) await expect(message).toContainText('Continues on the next page');
  await expect(message.locator('header')).toContainText('Assistant');
  // Only this page's part is in the page: the text shown is exactly the part's slices.
  expect((await message.locator('[data-o]').allTextContents()).join('')).toBe(holding.part.block.ranges.map(([a, b]) => content.slice(a, b)).join(''));

  // Selecting words on a later page marks exactly them: the offsets are the raw text's.
  await page.goto(`/sources/${source.id}/read?page=${holding.page}`);
  await selectText(page, archive);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Decision' }).click();
  await expect(page).toHaveURL(new RegExp(`page=${holding.page}&select=${at}-${at + archive.length}&kind=decision#new-mark$`));
  await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(archive);
  await expect(pager).toContainText(`Page ${holding.page} of ${pages.length}`);
});
