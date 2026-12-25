import type { APIRequestContext } from '@playwright/test';
import type { RecordDetail } from '@poii/contracts';
import { expect, test } from './security-guard';

// Records that replaced one another, against the real built API and web app: a decision replaced while a person was
// choosing what it replaces, and a chain longer than the API names in one answer.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
let made = 0;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}
const detail = async (request: APIRequestContext, id: string) => (await (await request.get(`${api}/v1/records/${id}`)).json()) as RecordDetail;

/** A source with one line for each decision, and the body of the decision that quotes line `n`. */
async function lines(request: APIRequestContext, count: number, tag: string) {
  const said = Array.from({ length: count }, (_, n) => `Market day plan ${n + 1} ${tag}.`);
  const content = said.join('\n');
  const source = await post<{ id: string }>(request, '/v1/sources', { title: `Market ${tag}`, kind: 'paste', content });
  const body = (n: number) => ({
    kind: 'decision', title: said[n]!, body: '', lifecycleStatus: 'decided', statementMode: 'quoted', statedRole: 'owner', statedByActorId: null,
    effectiveAt: null, effectiveAtStatus: 'unknown', observedAt: null, observedAtStatus: 'unknown',
    evidence: [{ sourceId: source.id, startChar: content.indexOf(said[n]!), endChar: content.indexOf(said[n]!) + said[n]!.length }],
  });
  return { said, body };
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('"Choose which", refused because something replaced this decision meanwhile: says so on the suggestion it wrote', async ({ page, request }) => {
      const { said, body } = await lines(request, 3, `${Date.now().toString(36)}-${++made}`);
      const earlier = await post<RecordDetail>(request, '/v1/records', body(0));
      await post(request, `/v1/records/${earlier.id}/confirm`, {});
      const mine = await post<RecordDetail>(request, '/v1/records', body(1));
      await post(request, `/v1/records/${mine.id}/confirm`, {});

      await page.goto(`/records/${mine.id}?replace=${encodeURIComponent(said[0]!)}`);
      const form = page.getByRole('form', { name: 'Confirm as replacing an earlier decision' });
      await form.getByRole('radio', { name: said[0]! }).check();

      const newer = await post<RecordDetail>(request, `/v1/records/${mine.id}/supersede`, body(2));
      await post(request, `/v1/records/${newer.id}/confirm`, {});

      await form.getByRole('button', { name: 'Confirm as replacing it' }).click();
      await expect(page).toHaveURL(/\/records\/[0-9a-f-]{36}\?notice=saved-replaced-meanwhile$/);
      await expect(page.getByTestId('notice')).toContainText('Nothing was confirmed: the decision you started from was replaced by another one meanwhile.');
      const written = await detail(request, new URL(page.url()).pathname.split('/').at(-1)!);
      expect(written.reviewState).toBe('candidate');
      expect((await detail(request, earlier.id)).supersededBy.filter(r => r.reviewState === 'confirmed'), 'the earlier decision still counts').toEqual([]);
    });
  });
}

test('a decision that replaced more than the API names in one answer says that there are more', async ({ page, request }) => {
  const count = 23;
  const { said, body } = await lines(request, count, `${Date.now().toString(36)}-long`);
  let last = await post<RecordDetail>(request, '/v1/records', body(0));
  await post(request, `/v1/records/${last.id}/confirm`, {});
  for (let n = 1; n < count; n++) {
    const next = await post<RecordDetail>(request, `/v1/records/${last.id}/supersede`, body(n));
    await post(request, `/v1/records/${next.id}/confirm`, {});
    last = next;
  }
  await page.goto('/picture');
  await expect(page.getByTestId('picture-replaced').filter({ hasText: said[count - 2]! })).toContainText('and at least 20 earlier decisions.');
  await page.goto('/records?kind=decision&current=true');
  await expect(page.getByText('And older ones: the last record named here leads on to them.')).toHaveCount(1);
});
