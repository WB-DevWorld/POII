import type { APIRequestContext } from '@playwright/test';
import type { RecordDetail, RecordSummary } from '@poii/contracts';
import { DRAFTS_DB, DRAFTS_STORE } from '../src/lib/offline-drafts';
import { expect, test } from './security-guard';

// "Save and confirm" beside "Save for review", in the Reader's "Mark this passage" and in "Write a record", against the
// real built API and web app. What happens when only the confirmation fails: test/save-and-confirm.test.ts. That someone
// who may not confirm is not offered it: test/people.signin.spec.ts.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
let made = 0;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** A source of its own for one test, and where one line of it is. */
async function seedLine(request: APIRequestContext) {
  const tag = `${Date.now().toString(36)}-${++made}`;
  const line = `We lock the depot at eight (${tag}).`;
  const content = `Depot hours ${tag}\n\n${line}\nThe keys hang by the door.\n`;
  const source = await post<{ id: string }>(request, '/v1/sources', { title: `Depot hours ${tag}`, kind: 'paste', content });
  const start = content.indexOf(line);
  return { sourceId: source.id, tag, line, start, end: start + line.length };
}

const quoting = async (request: APIRequestContext, sourceId: string) =>
  (await (await request.get(`${api}/v1/sources/${sourceId}/records`)).json()) as RecordSummary[];
const detail = async (request: APIRequestContext, id: string) => (await (await request.get(`${api}/v1/records/${id}`)).json()) as RecordDetail;

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('a passage marked in the Reader is saved and confirmed in one press, once', async ({ page, request }) => {
      const at = await seedLine(request);
      const title = `Lock-up at eight ${at.tag}`;
      const save = async () => {
        await page.goto(`/sources/${at.sourceId}/read?select=${at.start}-${at.end}&kind=decision#new-mark`);
        const form = page.getByTestId('new-mark-form');
        await expect(form.locator('button[type="submit"]')).toHaveText(['Save for review', 'Save and confirm']);
        await form.getByLabel('Short title').fill(title);
        await form.getByRole('button', { name: 'Save and confirm' }).click();
        // Back at the mark, with the notice the Confirm button gives (others may count as decided in this workspace).
        await expect(page).toHaveURL(new RegExp(`/sources/${at.sourceId}/read\\?mark=${ID}&notice=confirmed(-others)?#mark-${ID}$`));
      };
      await save();
      await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveAttribute('data-code', 'confirmed');
      const [record, ...rest] = await quoting(request, at.sourceId);
      expect(rest).toEqual([]);
      const { reviewState, approvals } = await detail(request, record!.id);
      expect(reviewState).toBe('confirmed');
      expect(approvals.map(a => a.antecedentRecordId)).toEqual([null]);

      // Sent again, as after a lost answer: the same record, confirmed once, and still a plain "Confirmed".
      await save();
      expect((await quoting(request, at.sourceId)).map(r => r.id)).toEqual([record!.id]);
      expect((await detail(request, record!.id)).approvals).toHaveLength(1);
    });

    test('a written record that replaces an earlier one is confirmed as its replacement', async ({ page, request }) => {
      const at = await seedLine(request);
      const old = await post<{ id: string }>(request, '/v1/records', {
        kind: 'decision', title: `Lock-up at nine ${at.tag}`, statementMode: 'quoted', statedRole: 'owner',
        evidence: [{ sourceId: at.sourceId, startChar: at.start, endChar: at.end }],
      });
      await post(request, `/v1/records/${old.id}/confirm`, {});
      await page.goto(`/sources/${at.sourceId}/read?panel=details&fold=write`);
      const form = page.getByTestId('candidate-form');
      const position = form.getByTestId('cand-position');
      if ((await position.getAttribute('open')) === null) await position.locator('summary').click();
      await form.locator('#cand-start').fill(String(at.start));
      await form.locator('#cand-end').fill(String(at.end));
      await form.locator('#cand-title').fill(`Lock-up at eight ${at.tag}`);
      await form.locator('#cand-kind').selectOption('decision');
      await form.locator('#cand-supersedes').selectOption(old.id);
      await expect(form.locator('button[type="submit"]')).toHaveText(['Save for review', 'Save and confirm']);
      await form.getByRole('button', { name: 'Save and confirm' }).click();
      // It names what it replaces, so nothing is asked about other decisions.
      await expect(page).toHaveURL(new RegExp(`/records/${ID}\\?notice=confirmed$`));
      await expect(page.getByTestId('approval-summary')).toContainText(`replacing Lock-up at nine ${at.tag}`);
      const record = await detail(request, new URL(page.url()).pathname.split('/').pop()!);
      expect(record.approvals.map(a => a.antecedentRecordId)).toEqual([old.id]);
      expect((await detail(request, old.id)).supersededByReviewState).toBe('confirmed');
    });
  });
}

test('"Save for review" stays the default: Enter in the title saves without confirming', async ({ page, request }) => {
  const at = await seedLine(request);
  await page.goto(`/sources/${at.sourceId}/read?select=${at.start}-${at.end}&kind=decision#new-mark`);
  await page.getByLabel('Short title').press('Enter');
  await expect(page).toHaveURL(/notice=marked/);
  expect((await quoting(request, at.sourceId)).map(r => r.reviewState)).toEqual(['candidate']);
});

test('pressed while offline, it confirms nothing: only the words are kept, and the person chooses again', async ({ page, context, request }) => {
  const at = await seedLine(request);
  const title = `Lock-up typed offline ${at.tag}`;
  await page.goto(`/sources/${at.sourceId}/read?select=${at.start}-${at.end}&kind=decision#new-mark`);
  const form = page.getByTestId('new-mark-form');
  await context.setOffline(true);
  await form.getByLabel('Short title').fill(title);
  await form.getByRole('button', { name: 'Save and confirm' }).click();
  await expect(form.getByTestId('draft-note')).toContainText('Not sent: this device is offline.');
  const kept = await page.evaluate(
    ({ name, store }) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction(store).objectStore(store).getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => { open.result.close(); resolve(all.result); };
        };
      }),
    { name: DRAFTS_DB, store: DRAFTS_STORE },
  );
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ fields: { title } });
  expect(JSON.stringify(kept), 'which button was pressed is not kept').not.toContain('confirm"');

  await context.setOffline(false);
  await page.reload();
  await expect(form.getByLabel('Short title')).toHaveValue(title);
  expect(await quoting(request, at.sourceId), 'nothing went on its own').toEqual([]);
  await form.getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);
  expect((await quoting(request, at.sourceId)).map(r => r.reviewState)).toEqual(['candidate']);
});
