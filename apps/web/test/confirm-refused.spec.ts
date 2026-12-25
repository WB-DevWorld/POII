import type { APIRequestContext } from '@playwright/test';
import type { RecordDetail } from '@poii/contracts';
import { expect, test } from './security-guard';

// Confirming a replacement of a record that another one replaced meanwhile, against the real built API and web app: the
// refusal names the newer record, and "Replace that one instead" confirms with that one named.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
let made = 0;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}
const detail = async (request: APIRequestContext, id: string) => (await (await request.get(`${api}/v1/records/${id}`)).json()) as RecordDetail;

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('an earlier decision replaced meanwhile: which one replaced it, and replacing that one instead', async ({ page, request }) => {
      const tag = `${Date.now().toString(36)}-${++made}`;
      const lines = ['Gate opens at eight', 'Gate opens at nine', 'Gate opens at ten'].map(l => `${l} ${tag}.`);
      const content = lines.join('\n');
      const source = await post<{ id: string }>(request, '/v1/sources', { title: `Gate ${tag}`, kind: 'paste', content });
      const body = (n: number) => ({
        kind: 'decision', title: lines[n]!, body: '', lifecycleStatus: 'decided', statementMode: 'quoted', statedRole: 'owner', statedByActorId: null,
        effectiveAt: null, effectiveAtStatus: 'unknown', observedAt: null, observedAtStatus: 'unknown',
        evidence: [{ sourceId: source.id, startChar: content.indexOf(lines[n]!), endChar: content.indexOf(lines[n]!) + lines[n]!.length }],
      });
      const first = await post<RecordDetail>(request, '/v1/records', body(0));
      await post(request, `/v1/records/${first.id}/confirm`, {});
      const second = await post<RecordDetail>(request, `/v1/records/${first.id}/supersede`, body(1));
      const third = await post<RecordDetail>(request, `/v1/records/${first.id}/supersede`, body(2));
      await post(request, `/v1/records/${second.id}/confirm`, {});

      await page.goto(`/records/${third.id}`);
      const review = page.getByTestId('review-now');
      await review.getByRole('button', { name: 'Confirm', exact: true }).click();
      const problem = page.getByTestId('problem');
      await expect(problem).toHaveAttribute('data-code', 'already_replaced');
      await expect(page.getByTestId('problem-what')).toHaveText(`The earlier record was already replaced by “${lines[1]}”, so nothing was confirmed.`);
      expect((await detail(request, third.id)).reviewState).toBe('candidate');

      await problem.getByRole('link', { name: 'Replace that one instead' }).click();
      await expect(page).toHaveURL(new RegExp(`/records/${third.id}\\?instead=${second.id}#review-now$`));
      await expect(page.getByTestId('antecedent-preview').getByRole('link')).toHaveText(lines[1]!);
      await review.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page).toHaveURL(/notice=confirmed-replacing/);
      const now = await detail(request, third.id);
      expect(now.reviewState).toBe('confirmed');
      expect(now.approvals.map(a => a.antecedentRecordId)).toEqual([second.id]);
      expect(now.supersedes?.id).toBe(second.id);
    });
  });
}
