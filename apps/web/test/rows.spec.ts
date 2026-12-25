import { request as apiRequest, type Locator, type Page } from '@playwright/test';
import {
  anchorResultTerms, assignmentMadeByTerms, assignmentStateTerms, changeKindTerms, evidenceRoleTerms, labelKindTerms, labelOf, lifecycleStatusTerms, markStateTerms,
  mentionTypeTerms, recordKindTerms, reviewStateTerms, sourceKindTerms, stalenessTerms, statedRoleTerms, statementModeTerms,
} from '../src/lib/labels';
import { READ_WHERE_SAID, leadsWithCode } from '../src/lib/rows';
import { screenSeed, type ScreenSeed } from './screens';
import { expect, test } from './security-guard';

// Not a registry (ADR-0023 §6), against the real built API and web app: every row of every list on the record, picture,
// label and rule pages leads with words that were said or a title, never with a kind, a state, an id or a code; kinds
// and states follow as tags that keep their codes (ADR-0014 §1); every page opens with one sentence and has one main
// action; an empty list says what to do first; a problem says what went wrong and what to do, with its code and request
// under "Technical details".

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;

/** Every word POII shows for a kind or a state: none of them may open a row. */
const TAKEN = [
  recordKindTerms, reviewStateTerms, lifecycleStatusTerms, markStateTerms, statedRoleTerms, statementModeTerms, evidenceRoleTerms, anchorResultTerms,
  changeKindTerms, stalenessTerms, labelKindTerms, mentionTypeTerms, sourceKindTerms, assignmentMadeByTerms, assignmentStateTerms,
].flatMap(terms => Object.values(terms).map(term => term.label)).concat(['On', 'Off', 'Archived', 'replaced', 'Check']);

type Lead = { text: string; inTag: boolean };

/**
 * What each row opens with: its first text that has a letter or a digit (a quotation mark alone is not words), and
 * whether that text sits in a tag or in anything that carries a code, inside the row.
 */
function leads(rows: Locator): Promise<Lead[]> {
  return rows.evaluateAll(elements =>
    elements.map(row => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        let inTag = false;
        for (let at = node.parentElement; at && at !== row; at = at.parentElement) {
          if (at.matches('.tag, [data-code]')) inTag = true;
        }
        return { text, inTag };
      }
      return { text: '', inTag: false };
    }),
  );
}

/** Every row of a list leads with words; the list has at least `atLeast` rows, so the check is never empty. */
async function expectRowsLeadWithWords(rows: Locator, list: string, atLeast = 1): Promise<Lead[]> {
  const found = await leads(rows);
  expect(found.length, `${list}: rows to check`).toBeGreaterThanOrEqual(atLeast);
  for (const lead of found) {
    expect(lead.inTag, `${list}: a row opens with a tag or a coded value: “${lead.text}”`).toBe(false);
    expect(leadsWithCode(lead.text, TAKEN), `${list}: a row opens with a kind, a state, an id or a code: “${lead.text}”`).toBe(false);
  }
  return found;
}

/** The page says what it is for in one sentence, in its opening. */
async function expectOneSentence(page: Page) {
  const purpose = page.getByTestId('page-purpose');
  await expect(purpose).toHaveCount(1);
  const text = ((await purpose.textContent()) ?? '').replace(/\s+/g, ' ').trim();
  expect(text, 'the opening ends as a sentence').toMatch(/[.!?]$/);
  expect(text.split(/(?<=[.!?])\s+(?=[\p{Lu}“])/u), `one sentence: ${text}`).toHaveLength(1);
}

/**
 * The page of a record list that holds a record: the list shows fifty at a time, newest first, and a full run makes
 * more than that, so the seed's rows may be on a later page. Follows "Next" until the row is there.
 */
async function gotoListPageWith(page: Page, url: string, recordId: string): Promise<Locator> {
  await page.goto(url);
  const row = page.locator(`[data-record-id="${recordId}"]`);
  for (let pages = 0; pages < 40 && (await row.count()) === 0; pages++) {
    const next = await page.getByRole('link', { name: 'Next', exact: true }).getAttribute('href', { timeout: 2_000 }).catch(() => null);
    expect(next, `${url}: the record is on none of the pages`).toBeTruthy();
    await page.goto(next!);
  }
  await expect(row).toHaveCount(1);
  return row;
}

let seed: ScreenSeed;
/** A confirmed open question and a label on a record, which the shared seed does not make. */
let questionTitle: string;

test.beforeAll(async () => {
  seed = await screenSeed();
  const context = await apiRequest.newContext({ baseURL: api });
  try {
    const post = async (path: string, data: unknown) => {
      const response = await context.post(path, { data });
      expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
      return (await response.json()) as { id: string };
    };
    const source = (await (await context.get(`/v1/sources/${seed.sourceId}`)).json()) as { currentRevision: { contentText: string } };
    const asked = 'Should the depot open earlier on Tuesdays?';
    const startChar = source.currentRevision.contentText.indexOf(asked);
    questionTitle = `Does the depot open earlier on Tuesdays (${seed.runId})`;
    const question = await post('/v1/records', {
      kind: 'question', title: questionTitle, statedRole: 'owner', statementMode: 'quoted',
      evidence: [{ sourceId: seed.sourceId, startChar, endChar: startChar + asked.length }],
    });
    await post(`/v1/records/${question.id}/confirm`, {});
    await post('/v1/assignments', { labelId: seed.labelId, target: { recordId: seed.decisionId } });
  } finally {
    await context.dispose();
  }
});

test('the records list and the waiting list: the sentence first, then who said it and the day, then kind and state as tags; no id or version in a row', async ({ page }) => {
  await page.goto('/records');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  await expectOneSentence(page);
  // The one main action leads to what waits (the seed leaves suggestions waiting); adding a record is the quiet way.
  await expect(page.getByTestId('main-action')).toHaveText('Review what waits');
  await expect(page.getByTestId('main-action')).toHaveAttribute('href', '/records?reviewState=candidate');
  await expect(page.getByTestId('add-record')).toHaveAttribute('href', '/files');
  await expect(page.locator('main a.button:not(.secondary), main button:not(.secondary):not(.danger)'), 'one main action').toHaveText(['Review what waits']);
  // One row of chips with counts chooses the list; the one shown is marked.
  const chips = page.getByRole('navigation', { name: 'Which records' }).getByRole('link');
  await expect(chips).toHaveText([/^Waiting for review\s*\d+$/, /^Decided now\s*\d+$/, /^All\s*\d+$/]);
  await expect(page.getByTestId('records-chip-all')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('records-review'), 'the review is a filter of All').toHaveCount(1);

  await expectRowsLeadWithWords(page.getByTestId('records-list').locator('> li'), 'Records', 2);
  const row = await gotoListPageWith(page, '/records', seed.decisionId);
  await expectRowsLeadWithWords(page.getByTestId('records-list').locator('> li'), 'Records', 1);
  expect((await leads(row))[0]!.text).toBe(`Weekly delivery on Tuesdays (${seed.runId})`);
  await expect(row.getByTestId('record-row-title')).toHaveAttribute('href', `/records/${seed.decisionId}`);
  await expect(row.getByTestId('record-row-where')).toHaveText(/^(Said by .+|Who said it was not recorded) · Saved on \d{1,2} \w{3} \d{4}$/);
  // Serious gap 10 (ADR-0023 §6): the quote it came from right under the sentence, the way back to where it was said,
  // and the project its source is filed in.
  await expect(row.getByTestId('record-row-quote')).toHaveText('We keep the weekly delivery on Tuesdays.');
  await expect(row.getByTestId('record-row-read')).toHaveAttribute(
    'href', new RegExp(`^/sources/${seed.sourceId}/read\\?revision=[0-9a-f-]{36}&mark=${seed.decisionEvidenceId}#mark-${seed.decisionEvidenceId}$`),
  );
  await expect(row.getByTestId('record-row-project')).toContainText(`Deliveries ${seed.runId}`);
  // Kind, state and stage keep their codes, and come after the words. Who said it is in the line above; the role and
  // the mode are on the record's page, not in a list.
  await expect(row.getByTestId('record-kind')).toHaveAttribute('data-code', 'decision');
  await expect(row.getByTestId('review-state')).toHaveAttribute('data-code', 'confirmed');
  await expect(row.getByTestId('lifecycle-status')).toHaveAttribute('data-code', 'decided');
  await expect(row.getByTestId('stated-role')).toHaveCount(0);
  await expect(row.getByTestId('statement-mode')).toHaveCount(0);
  expect(await row.evaluate(el => {
    const title = el.querySelector('[data-testid="record-row-title"]')!;
    return Array.from(el.querySelectorAll('.tag')).every(tag => Boolean(title.compareDocumentPosition(tag) & Node.DOCUMENT_POSITION_FOLLOWING));
  }), 'every tag follows the sentence').toBe(true);
  const rowText = (await row.textContent()) ?? '';
  expect(rowText).not.toMatch(/\bversion \d/i);
  expect(rowText).not.toContain(seed.decisionId);

  await page.goto('/records?reviewState=candidate');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Waiting for review');
  await expectOneSentence(page);
  await expectRowsLeadWithWords(page.getByTestId('records-list').locator('> li'), 'Waiting for review');
  const waiting = await gotoListPageWith(page, '/records?reviewState=candidate', seed.candidateId);
  await expectRowsLeadWithWords(page.getByTestId('records-list').locator('> li'), 'Waiting for review');
  expect((await leads(waiting))[0]!.text).toBe(`Delivery notes name the driver (${seed.runId})`);
  await expect(waiting.getByTestId('stated-by')).toHaveText(`Said by Harbor Supply orders desk, weekend shift ${seed.runId}`);
  await expect(waiting.getByTestId('review-state')).toHaveAttribute('data-code', 'candidate');
  // A suggestion is reviewed by its words: the quote and the way back to where it was said (serious gap 10).
  await expect(waiting.getByTestId('record-row-quote')).toHaveText('Every delivery note lists the name of the driver.');
  await expect(waiting.getByTestId('record-row-read')).toHaveText(READ_WHERE_SAID);
  await expect(waiting.getByTestId('record-row-read')).toHaveAttribute('href', new RegExp(`^/sources/${seed.sourceId}/read\\?`));
  // The one main action of this list is on each card, with the quieter ways on beside it.
  await expect(waiting.getByTestId('row-confirm').getByRole('button', { name: 'Confirm' })).toBeVisible();
  await expect(waiting.getByTestId('row-edit')).toHaveAttribute('href', `/records/${seed.candidateId}?edit=1#edit`);
  await expect(waiting.getByTestId('row-open')).toHaveAttribute('href', `/records/${seed.candidateId}`);
  await expect(waiting.getByTestId('row-add-passage')).toHaveAttribute('href', `/files?addTo=${seed.candidateId}`);
  // A card here says its kind and that it awaits review, and its stage once somebody said it (nobody did for this
  // one), nothing more; the sentence is the card's heading.
  await expect(waiting.getByTestId('record-row-tags').locator('.tag')).toHaveText([labelOf(recordKindTerms, 'requirement'), labelOf(reviewStateTerms, 'candidate')]);
  await expect(waiting.getByTestId('record-row-tags').locator('[data-testid="stated-role"], [data-testid="statement-mode"]')).toHaveCount(0);
  await expect(waiting.getByRole('heading', { level: 2 })).toHaveText(`Delivery notes name the driver (${seed.runId})`);
  // No main action at the head of the waiting list, no review filter, and its chip is the one marked.
  await expect(page.getByTestId('main-action')).toHaveCount(0);
  await expect(page.getByTestId('records-review')).toHaveCount(0);
  await expect(page.getByTestId('records-chip-waiting')).toHaveAttribute('aria-current', 'page');
});

test('a list leaves out "Stage not known" and "Never checked" until somebody keeps track of the record; its page always says where it stands', async ({ page, request }) => {
  const words = 'We keep the weekly delivery on Tuesdays.';
  const source = (await (await request.get(`${api}/v1/sources/${seed.sourceId}`)).json()) as { currentRevision: { contentText: string } };
  const startChar = source.currentRevision.contentText.indexOf(words);
  const made = await request.post(`${api}/v1/records`, {
    data: {
      kind: 'decision', title: `Tuesdays stay as they are (${seed.runId})`, statedRole: 'owner', statementMode: 'quoted',
      evidence: [{ sourceId: seed.sourceId, startChar, endChar: startChar + words.length }],
    },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  expect((await request.post(`${api}/v1/records/${id}/confirm`, { data: {} })).ok()).toBe(true);

  const lists = ['/records', '/records?current=true', '/records?current=true&kind=decision', `/picture?area=${seed.projectId}`];
  const row = page.locator(`main [data-record-id="${id}"]`).filter({ has: page.getByTestId('record-row-title') });
  for (const list of lists) {
    await page.goto(list);
    await expect(row, list).toHaveCount(1);
    await expect(row.locator('[data-testid="lifecycle-status"], [data-testid="staleness"]'), list).toHaveCount(0);
  }
  await page.goto(`/records/${id}`);
  await expect(page.locator('main').getByTestId('lifecycle-status').first()).toHaveText(labelOf(lifecycleStatusTerms, 'unknown'));
  await expect(page.getByTestId('time-observed')).toContainText(/not (known|applicable)/);

  // Once its stage is set, that nobody has checked it says something.
  expect((await request.post(`${api}/v1/records/${id}/status`, { data: { lifecycleStatus: 'implemented', observedAt: null, observedAtStatus: 'unknown' } })).ok()).toBe(true);
  for (const list of lists) {
    await page.goto(list);
    await expect(row.getByTestId('lifecycle-status'), list).toHaveAttribute('data-code', 'implemented');
    await expect(row.getByTestId('staleness'), list).toHaveCount(list === '/records' ? 0 : 1);
  }
  await expect(row.getByTestId('staleness')).toHaveText(labelOf(stalenessTerms, 'unknown'));
});

test('an empty list says what to do first', async ({ page }) => {
  // No record is a rejected open question that was seen in practice: the filters leave nothing.
  await page.goto('/records?kind=question&reviewState=rejected&lifecycleStatus=observed');
  const empty = page.getByTestId('records-empty');
  await expect(empty.getByRole('heading', { level: 2 })).toHaveText('No record matches these filters');
  await expect(empty.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute('href', '/records');
  await expect(page.getByTestId('records-list')).toHaveCount(0);

  await page.goto('/records?reviewState=candidate&kind=question&lifecycleStatus=observed');
  await expect(page.getByTestId('records-empty').getByRole('heading', { level: 2 })).toHaveText('Nothing that waits for review matches these filters');
  await expect(page.getByTestId('records-empty').getByRole('link', { name: 'Clear the filters' })).toHaveAttribute('href', '/records?reviewState=candidate');
});

test('the current picture: a decision is its sentence, the quote it came from and the way back; a change says what changed, in words', async ({ page }) => {
  await page.goto('/picture');
  await expectOneSentence(page);
  // The one main action, in the head: to what waits, with how many.
  await expect(page.getByTestId('main-action')).toHaveText(/^Review the (one|\d+) waiting$/);
  await expect(page.getByTestId('main-action')).toHaveAttribute('href', '/records?reviewState=candidate');
  await expect(page.locator('main a.button:not(.secondary), main button:not(.secondary):not(.danger)'), 'one main action').toHaveCount(1);
  const decided = page.getByTestId('picture-decided');
  await expectRowsLeadWithWords(decided.locator('li'), 'Decided now');
  // The page lists the 40 newest decisions (owner's page budget); the seed's, made early in the run, is found in its
  // project's area, where the groups are its folders.
  await page.goto(`/picture?area=${seed.projectId}`);
  const row = decided.locator(`[data-record-id="${seed.decisionId}"]`);
  expect((await leads(row))[0]!.text).toBe(`Weekly delivery on Tuesdays (${seed.runId})`);
  await expect(row.getByTestId('record-row-quote')).toHaveText('We keep the weekly delivery on Tuesdays.');
  await expect(row.getByTestId('record-row-read')).toHaveText(READ_WHERE_SAID);
  await expect(row.getByTestId('record-row-read')).toHaveAttribute(
    'href', new RegExp(`^/sources/${seed.sourceId}/read\\?revision=[0-9a-f-]{36}&mark=${seed.decisionEvidenceId}#mark-${seed.decisionEvidenceId}$`),
  );
  await expect(row.getByTestId('record-row-where')).toContainText(/Confirmed by .+ on \d{1,2} \w{3} \d{4}$/);
  await expect(row.getByTestId('lifecycle-status')).toHaveAttribute('data-code', 'decided');
  await expect(row.getByTestId('staleness')).toHaveAttribute('data-code', /^(observed|stale|unknown)$/);
  // Its folder is the heading of its group in the area, so the row does not repeat it.
  await expect(decided.getByTestId('picture-group').filter({ has: page.locator(`[data-record-id="${seed.decisionId}"]`) }).getByRole('heading', { level: 3 })).toContainText('Planning');

  await page.goto('/picture');

  await expectRowsLeadWithWords(page.getByTestId('picture-open').locator('li'), 'Still open');
  const question = page.getByTestId('picture-open').locator('li').filter({ hasText: questionTitle });
  expect((await leads(question))[0]!.text).toBe(questionTitle);
  // A confirmed question that is still open says so on the blue pair, not as "Confirmed".
  await expect(question.getByTestId('question-state')).toHaveAttribute('data-code', 'open');
  await expect(question.getByTestId('question-state')).toHaveText('Open');
  await expect(question.getByTestId('review-state')).toHaveCount(0);

  await expectRowsLeadWithWords(page.getByTestId('picture-waiting').locator('li'), 'Waiting for review');
  await expect(page.getByTestId('picture-waiting').locator('li').first().getByTestId('record-kind')).toHaveAttribute('data-code', /^(fact|requirement|decision|question)$/);

  const changed = page.getByTestId('picture-changed');
  const changes = await expectRowsLeadWithWords(changed.locator('li'), 'What changed', 2);
  expect(changes.map(c => c.text)).toContain(questionTitle);
  const confirmedQuestion = changed.locator('li').filter({ hasText: questionTitle }).filter({ has: page.locator('[data-code="confirm"]') });
  await expect(confirmedQuestion.getByTestId('change-row-what')).toHaveText(`${questionTitle} was confirmed`);
  await expect(confirmedQuestion.getByTestId('change-row-where')).toContainText(/^By .+ · \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC/);
  await expect(confirmedQuestion.getByTestId('change-kind')).toHaveText('Confirmed');
  expect(await confirmedQuestion.evaluate(el => {
    const what = el.querySelector('[data-testid="change-row-what"]')!;
    const kind = el.querySelector('[data-testid="change-kind"]')!;
    return Boolean(what.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), 'the kind of change follows the words').toBe(true);
  expect((await changed.textContent()) ?? '').not.toMatch(/\bversion \d/i);
});

test('a record: its sentence, the story, passages that lead with their words; ids, versions and codes under "Technical details"', async ({ page }) => {
  await page.goto(`/records/${seed.decisionId}`);
  await expect(page.getByTestId('record-title')).toHaveText(`Weekly delivery on Tuesdays (${seed.runId})`);
  await expectOneSentence(page);
  await expect(page.getByTestId('story-read').first()).toHaveText(READ_WHERE_SAID);

  const evidence = page.getByTestId('evidence-list').locator('> li');
  const found = await expectRowsLeadWithWords(evidence, 'Evidence');
  expect(found[0]!.text).toBe('We keep the weekly delivery on Tuesdays.');
  await expect(evidence.first().getByTestId('evidence-link')).toHaveText(new RegExp(`^Delivery planning ${seed.runId}, lines? \\d+`));
  await expect(evidence.first().getByTestId('evidence-role')).toHaveAttribute('data-code', 'primary');
  await expect(evidence.first().getByTestId('anchor-result')).toHaveAttribute('data-code', 'exact');
  await expectRowsLeadWithWords(page.getByTestId('story-timeline').locator('> li'), 'What happened to it', 2);

  // Outside "Technical details": no id, no version or revision number, no raw data of a version.
  const details = page.getByTestId('technical-details');
  await expect(details).not.toHaveAttribute('open', '');
  const outside = await page.locator('main').evaluate(main => {
    const copy = main.cloneNode(true) as HTMLElement;
    copy.querySelector('[data-testid="technical-details"]')?.remove();
    // Field values (hidden inputs, option values) are not words on the page.
    return copy.textContent ?? '';
  });
  expect(outside).not.toMatch(/\bversion \d/i);
  expect(outside).not.toMatch(/\brevision \d/i);
  expect(outside).not.toContain(seed.decisionId);
  expect(outside).not.toContain('"reviewState"');
  // Inside: everything support, scripts and agents read.
  await expect(details.locator('dl').first()).toContainText(seed.decisionId);
  await expect(details.getByTestId('evidence-technical')).toContainText(seed.decisionEvidenceId);
  await expect(details.getByTestId('evidence-technical')).toContainText(seed.sourceId);
  await expect(details.getByTestId('versions').locator('tbody tr td[data-code]')).toHaveCount(2);
  await details.locator('> summary').click();
  await expect(details.getByTestId('versions')).toBeVisible();
  await expect(details.getByTestId('versions').locator('tbody tr').last().locator('td').first()).toHaveText('1');

  // Writing a replacement: one sentence, one main action, the passages to keep lead with their words.
  await page.goto(`/records/${seed.decisionId}/supersede`);
  await expectOneSentence(page);
  await expect(page.locator('main a.button:not(.secondary), main button:not(.secondary):not(.danger)'), 'one main action').toHaveText(['Save the replacement for review']);
  const kept = page.getByTestId('supersede-form').locator('label.check').filter({ has: page.locator('input[name="keepEvidence"]') });
  const keptLead = await expectRowsLeadWithWords(kept, 'Evidence to keep');
  expect(keptLead[0]!.text).toContain('We keep the weekly delivery on Tuesdays.');
  await expect(kept.first().locator('[data-code="primary"]')).toHaveText('Main evidence');
});

test('topics and tags, a label and the rules: one sentence, one main action, rows that lead with a name or with the words', async ({ page }) => {
  await page.goto('/labels');
  await expectOneSentence(page);
  await expectRowsLeadWithWords(page.getByTestId('label-row'), 'Topics and tags', 3);
  // The main action opens the form it leads to, without scripts.
  await expect(page.getByTestId('new-topic')).not.toHaveAttribute('open', '');
  await page.getByTestId('main-action').click();
  await expect(page).toHaveURL(/\/labels\?new=topic#new-topic$/);
  await expect(page.getByTestId('new-topic')).toHaveAttribute('open', '');
  await expect(page.getByTestId('new-topic').getByLabel('Name')).toBeVisible();

  await page.goto(`/labels/${seed.labelId}`);
  await expectOneSentence(page);
  await expect(page.getByTestId('label-change-link')).toHaveText('Change this label');
  await expectRowsLeadWithWords(page.getByTestId('on-sources').getByTestId('on-item'), 'A label: sources');
  await expectRowsLeadWithWords(page.getByTestId('label-sources').getByTestId('carrying-source'), 'A label: sources that carry it');
  const onRecords = page.getByTestId('on-records').getByTestId('on-item');
  const record = await expectRowsLeadWithWords(onRecords, 'A label: records');
  expect(record[0]!.text).toBe(`Weekly delivery on Tuesdays (${seed.runId})`);
  await expect(onRecords.first().getByTestId('record-row-quote')).toHaveText('We keep the weekly delivery on Tuesdays.');
  await expect(onRecords.first().getByTestId('record-row-read')).toHaveAttribute('href', new RegExp(`mark=${seed.decisionEvidenceId}#mark-`));
  await expect(onRecords.first().getByTestId('record-kind')).toHaveAttribute('data-code', 'decision');
  await expect(onRecords.first().getByTestId('review-state')).toHaveAttribute('data-code', 'confirmed');

  // A passage leads with its own words, and names no version.
  await page.goto(`/labels/${seed.narrowerLabelId}`);
  const passages = page.getByTestId('on-passages').getByTestId('on-item');
  const passage = await expectRowsLeadWithWords(passages, 'A label: passages');
  expect(passage[0]!.text).toContain('We keep the weekly delivery on Tuesdays.');
  expect((await passages.first().textContent()) ?? '').not.toMatch(/\bversion \d/i);

  await page.goto('/rules');
  await expectOneSentence(page);
  await expect(page.getByTestId('main-action')).toHaveAttribute('href', '#new-rule');
  const rules = await expectRowsLeadWithWords(page.getByTestId('rule'), 'Rules');
  expect(rules.map(r => r.text)).toContain(`Delivery planning gets a tag (${seed.runId})`);
});

test('a problem says what went wrong and what to do; its code and request are under "Technical details", closed', async ({ page }) => {
  // A tag whose name is taken: something entered is wrong.
  await page.goto('/labels');
  const box = page.getByTestId('new-tag');
  await box.locator('summary').click();
  await box.getByLabel('Name').fill(`planning-${seed.runId}`);
  await box.getByRole('button', { name: 'Create tag' }).click();
  const problem = box.getByTestId('problem');
  await expect(problem).toHaveAttribute('data-code', 'label_name_taken');
  await expect(problem).toHaveAttribute('data-kind', 'input');
  await expect(problem.getByTestId('problem-what')).toContainText('Choose another name, or use the label that is there. Nothing was changed.');
  const details = problem.getByTestId('problem-details');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.getByText('label_name_taken', { exact: true })).toBeHidden();
  await details.locator('summary').click();
  await expect(details.getByText('label_name_taken', { exact: true })).toBeVisible();
  await expect(details.locator('dt')).toHaveText(['Code', 'Message', 'Request']);
  await expect(details.locator('dd').last()).toHaveText(/^[0-9a-f-]{36}$/);

  // An address POII does not have: what to do, and the status under "Technical details".
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  const card = page.getByTestId('not-found');
  await expect(card).toContainText('Check the address, or start again from one of these:');
  await expect(card.getByTestId('not-found-details')).not.toHaveAttribute('open', '');
  await expect(card.getByText('404 (not found)')).toBeHidden();
  await card.getByTestId('not-found-details').locator('summary').click();
  await expect(card.getByText('404 (not found)')).toBeVisible();
});
