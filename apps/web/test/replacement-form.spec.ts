import type { APIRequestContext, Page } from '@playwright/test';
import type { RecordDetail } from '@poii/contracts';
import { expect, test } from './security-guard';

// "Replace: …" (records/[id]/supersede), against the real built API and web app: the new words come first, then the
// passages, and the old record's other values wait in one closed fold that is sent as it stands.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
let made = 0;

async function post(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}
const detail = async (request: APIRequestContext, id: string) => (await (await request.get(`${api}/v1/records/${id}`)).json()) as RecordDetail;

const OLD = 'We pay the drivers weekly.';
const NEW = 'From May we pay the drivers monthly.';

/** A confirmed record with a value in every field, whose source also holds the words of the new decision. */
async function seedOld(request: APIRequestContext) {
  const tag = `${Date.now().toString(36)}-${++made}`;
  const content = `Pay notes ${tag}\n\n${OLD}\n${NEW}\n`;
  const source = await post(request, '/v1/sources', { title: `Pay notes ${tag}`, kind: 'paste', content });
  const speaker = await post(request, '/v1/actors', { kind: 'person', displayName: `Pay desk ${tag}`, details: {} });
  const at = (words: string) => ({ startChar: content.indexOf(words), endChar: content.indexOf(words) + words.length });
  const old = await post(request, '/v1/records', {
    kind: 'requirement', title: `Weekly pay ${tag}`, body: 'Paid on Fridays.', lifecycleStatus: 'implemented', statementMode: 'pasted',
    statedRole: 'third_party', statedByActorId: speaker.id, effectiveAt: '2026-03-04T16:02:00.000Z', effectiveAtStatus: 'known',
    observedAt: null, observedAtStatus: 'not_applicable', evidence: [{ sourceId: source.id, ...at(OLD) }],
  });
  await post(request, `/v1/records/${old.id}/confirm`, {});
  return { tag, sourceId: source.id as string, id: old.id as string, speakerId: speaker.id as string, added: at(NEW) };
}

const form = (page: Page) => page.getByTestId('supersede-form');
const save = (page: Page) => form(page).getByRole('button', { name: 'Save the replacement for review' }).click();

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('the new words lead; saved with the fold closed, every other value of the old record is kept', async ({ page, request }) => {
      const seed = await seedOld(request);
      await page.goto(`/records/${seed.id}/supersede`);
      const details = page.getByTestId('old-details');
      await expect(details).not.toHaveAttribute('open');
      await expect(page.locator('#sup-kind')).toBeHidden();
      await expect(page.locator('#sup-statedby')).toBeHidden();
      // Read in order: the title, the text, the passages, then the fold.
      const order = await form(page).evaluate(el =>
        ['#sup-title', '#sup-body', 'input[name="keepEvidence"]', '#sup-kind'].map(q => [...el.querySelectorAll('*')].indexOf(el.querySelector(q)!)));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order).not.toContain(-1);
      // The passages are the old record's own: said beside them, with where to add the new ones.
      await expect(page.getByTestId('old-quotes-only')).toContainText('Add the passage where the new words were said');

      await page.locator('#sup-title').fill(`Monthly pay ${seed.tag}`);
      await page.locator('#sup-body').fill('Paid on the last working day.');
      await form(page).getByText('Add another passage by position').click();
      await page.locator('#sup-source').selectOption(seed.sourceId);
      await page.locator('#sup-start').fill(String(seed.added.startChar));
      await page.locator('#sup-end').fill(String(seed.added.endChar));
      await save(page);
      await expect(page).toHaveURL(/\/records\/[0-9a-f-]{36}\?notice=superseding$/);
      const record = await detail(request, new URL(page.url()).pathname.split('/').pop()!);
      expect(record).toMatchObject({
        title: `Monthly pay ${seed.tag}`, body: 'Paid on the last working day.', supersedesRecordId: seed.id, reviewState: 'candidate',
        kind: 'requirement', lifecycleStatus: 'implemented', statementMode: 'pasted', statedRole: 'third_party', statedByActorId: seed.speakerId,
        effectiveAt: '2026-03-04T16:02:00.000Z', effectiveAtStatus: 'known', observedAtStatus: 'not_applicable',
      });
      expect(record.evidence.map(e => e.locator.excerpt).sort()).toEqual([NEW, OLD]);
    });
  });
}

test('a value the browser refuses inside a closed fold is shown, never a press that does nothing', async ({ page, request }) => {
  const seed = await seedOld(request);
  await page.goto(`/records/${seed.id}/supersede`);
  const details = page.getByTestId('old-details');
  await expect(details.locator(':required'), 'nothing in the fold is required').toHaveCount(0);
  // Half a date: the browser will not send the form with it.
  await details.locator('summary').first().click();
  await page.locator('#sup-effective-at').fill('');
  await page.locator('#sup-effective-at').focus();
  await page.keyboard.type('05');
  expect(await page.locator('#sup-effective-at').evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
  await details.locator('summary').first().click();
  await expect(details).not.toHaveAttribute('open');
  await save(page);
  await expect(page.locator('#sup-effective-at')).toBeFocused();
  await expect(page.locator('#sup-effective-at')).toBeInViewport();
  // Corrected, the fold closes again and the form goes.
  await page.locator('#sup-effective-at').fill('2026-05-01T00:00');
  await expect(page.locator('#sup-effective-at')).toBeHidden();
  await save(page);
  await expect(page).toHaveURL(/notice=superseding$/);

  // The same for a passage's position.
  await page.goto(`/records/${seed.id}/supersede`);
  const position = form(page).getByText('Add another passage by position');
  await position.click();
  await page.locator('#sup-start').fill('ten');
  await position.click();
  await save(page);
  await expect(page.locator('#sup-start')).toBeFocused();
});
