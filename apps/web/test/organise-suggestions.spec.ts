import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { request, type APIRequestContext, type Locator } from '@playwright/test';
import { expect, test } from './security-guard';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';

// ADR-0021 §10 and test 10, against the real built API and web app: organising suggestions on screen. Until runs land
// (slices 3 to 5), the suggestions an AI answer would leave are written straight into the database under test, shaped
// as SuggestionsService.store writes them: an AI assistant actor suggested them, the owner asked. Everything after
// that goes through the pages: dashed and said in words, confirmed and rejected one by one and in bulk, on a source's
// page, the reading view, the review queue, Files and folders, the labels pages and All suggestions, also with
// JavaScript off; axe and 360 px on the new screens.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const MODEL = 'claude-haiku-5-5';

type PgClient = { connect(): Promise<void>; query<T = unknown>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>; end(): Promise<void> };

/** Runs SQL against the API's database under test: no API stores an AI's suggestions without an AI call. */
async function withDb<T>(run: (client: PgClient) => Promise<T>): Promise<T> {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to store what an AI answer would suggest');
  // pg is the API's dependency, not the web app's: load it from there instead of adding a dependency for one test.
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: databaseUrl! });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function post<T = { id: string }>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function getJson<T>(path: string): Promise<T> {
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const response = await api.get(path);
    expect(response.ok(), `${path}: ${response.status()}`).toBeTruthy();
    return (await response.json()) as T;
  } finally {
    await api.dispose();
  }
}

type Named = { id: string; name: string };
type Assignment = { label: { id: string; name: string }; madeBy: string; madeByActorId: string; state: string };
type Shared = { billing: Named; invoices: Named; platform: Named; infra: Named; secret: Named; assistantId: string };
type Seeded = Shared & {
  sourceId: string;
  title: string;
  ownerId: string;
  /** The name of the new tag suggested (not created yet). */
  newTag: string;
  /** The quotes the suggestions rest on, as the reading view shows them. */
  quotes: { billing: string; invoices: string };
};

let shared: Shared | null = null;

/** Labels, a project with a folder, a never-send project and the AI assistant, made once for the whole file. */
async function sharedSeed(): Promise<Shared> {
  if (shared) return shared;
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const billing = await post<Named>(api, '/v1/labels', { kind: 'tag', name: `billing-${runId}` });
    const invoices = await post<Named>(api, '/v1/labels', { kind: 'tag', name: `invoices-${runId}` });
    const platform = await post<Named>(api, '/v1/projects', { name: `Platform ${runId}`, neverSendDefault: false });
    const infra = await post<Named>(api, '/v1/folders', { projectId: platform.id, parentFolderId: null, name: `Infra ${runId}` });
    const secret = await post<Named>(api, '/v1/projects', { name: `Secret ${runId}`, neverSendDefault: true });
    const assistant = await post<{ id: string }>(api, '/v1/actors', { kind: 'ai_assistant', displayName: `Anthropic ${MODEL}` });
    shared = { billing, invoices, platform, infra, secret, assistantId: assistant.id };
    return shared;
  } finally {
    await api.dispose();
  }
}

/**
 * A pasted conversation with five suggestions an AI left on it, as an organising answer would be stored: the tag
 * billing on the source, the tag invoices on a passage, a new tag, a filing in Platform › Infra and a filing in the
 * never-send project Secret. Each with the model, its own estimate and the quote it rests on.
 */
async function seed(name: string, newTag = `Kubernetes-${name}-${runId}`): Promise<Seeded> {
  const s = await sharedSeed();
  const api = await request.newContext({ baseURL: apiUrl });
  const title = `Platform call ${name} ${runId}`;
  const billingQuote = 'We bill customers on the first of the month.';
  const invoicesQuote = 'The invoices go out from the billing service.';
  const content = `${title}\n\nOwner: ${billingQuote}\n\nAssistant: ${invoicesQuote}\n\nOwner: Kubernetes runs the billing service in the infra cluster.\n`;
  let sourceId: string;
  let ownerId: string;
  let workspaceId: string;
  try {
    sourceId = (await post(api, '/v1/sources', { title, kind: 'paste', content })).id;
    const me = (await (await api.get('/v1/me')).json()) as { actor: { id: string }; workspace: { id: string } };
    ownerId = me.actor.id;
    workspaceId = me.workspace.id;
  } finally {
    await api.dispose();
  }
  await withDb(async db => {
    const revision = (await db.query<{ id: string; content_text: string }>(
      'SELECT id, content_text FROM source_revision WHERE source_id = $1 ORDER BY revision_no DESC LIMIT 1', [sourceId],
    )).rows[0]!;
    const span = (quote: string) => {
      const start = revision.content_text.indexOf(quote);
      expect(start, `the revision holds “${quote}”`).toBeGreaterThanOrEqual(0);
      return { start, end: start + quote.length };
    };
    const billing = span(billingQuote);
    const invoices = span(invoicesQuote);
    const kube = span('Kubernetes runs the billing service in the infra cluster.');
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const ai = (minutes: number) => [MODEL, s.assistantId, ownerId, revision.id, new Date(Date.now() - minutes * 60_000).toISOString()];
    // An existing tag on the source, and another on a passage: label rows made by the AI, waiting.
    await db.query(
      `INSERT INTO label_assignment (id, workspace_id, label_id, target, source_id, target_key, made_by, ai_model, made_by_actor_id,
         requested_by_actor_id, evidence_revision_id, created_at, state, confidence, ai_provider, evidence_start_char, evidence_end_char)
       VALUES ($1, $2, $3, 'source', $4, $5, 'ai', $6, $7, $8, $9, $10, 'suggested', 0.82, 'anthropic', $11, $12)`,
      [randomUUID(), workspaceId, s.billing.id, sourceId, `source:${sourceId}`, ...ai(5), billing.start, billing.end],
    );
    await db.query(
      `INSERT INTO label_assignment (id, workspace_id, label_id, target, source_id, revision_id, start_char, end_char, target_key, passage_sha256,
         made_by, ai_model, made_by_actor_id, requested_by_actor_id, evidence_revision_id, created_at, state, confidence, ai_provider,
         evidence_start_char, evidence_end_char)
       VALUES ($1, $2, $3, 'passage', $4, $5, $6, $7, $8, $9, 'ai', $10, $11, $12, $13, $14, 'suggested', 0.64, 'anthropic', $6, $7)`,
      [randomUUID(), workspaceId, s.invoices.id, sourceId, revision.id, invoices.start, invoices.end,
        `passage:${revision.id}:${invoices.start}:${invoices.end}`, sha(invoicesQuote), ...ai(4)],
    );
    // A new tag, and two filings: what no label row can hold yet.
    const suggestion = (kind: 'new_label' | 'filing', extra: { labelName?: string; projectId?: string; folderId?: string }, key: string, minutes: number) =>
      db.query(
        `INSERT INTO organise_suggestion (id, workspace_id, kind, source_id, target, label_kind, label_name, project_id, folder_id, match_key,
           ai_model, made_by_actor_id, created_by_actor_id, evidence_revision_id, created_at, ai_provider, confidence,
           evidence_start_char, evidence_end_char)
         VALUES ($1, $2, $3, $4, 'source', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'anthropic', 0.74, $15, $16)`,
        [randomUUID(), workspaceId, kind, sourceId, extra.labelName ? 'tag' : null, extra.labelName ?? null, extra.projectId ?? null,
          extra.folderId ?? null, `${key}@source:${sourceId}`, ...ai(minutes), kube.start, kube.end],
      );
    await suggestion('new_label', { labelName: newTag }, `new:tag:${newTag.toLowerCase()}`, 3);
    await suggestion('filing', { folderId: s.infra.id }, `folder:${s.infra.id}`, 2);
    await suggestion('filing', { projectId: s.secret.id }, `project:${s.secret.id}`, 1);
  });
  return { ...s, sourceId, title, ownerId, newTag, quotes: { billing: billingQuote, invoices: invoicesQuote } };
}

/** "Organising run of 4 Dec 2026, 14:05 UTC, 1 source, finished": a seeded run as All suggestions names it. */
const RUN_WORDS = String.raw`[Oo]rganising run of \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC, 1 source, finished`;

/**
 * An organising run (ADR-0021 §9) that stored three of the five suggestions on `d`'s source: the billing label and the
 * new tag from its first request, the filing in Platform › Infra from its second; the other two were asked for one by
 * one. Written as the job keeps it, a finished `ai.organise_run` naming each request's preview id, and the suggestions
 * carry those preview ids, as AiService.storeOrganise stores them. No page starts a run until the organising page
 * lands. Returns the run's job id.
 */
async function seedRun(d: Seeded): Promise<string> {
  const jobId = randomUUID();
  const [first, second] = [randomUUID(), randomUUID()];
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  await withDb(async db => {
    const workspaceId = (await db.query<{ workspace_id: string }>('SELECT workspace_id FROM source WHERE id = $1', [d.sourceId])).rows[0]!.workspace_id;
    const marked = [
      await db.query(`UPDATE label_assignment SET ai_preview_id = $1 WHERE source_id = $2 AND label_id = $3 RETURNING id`, [first, d.sourceId, d.billing.id]),
      await db.query(`UPDATE organise_suggestion SET ai_preview_id = $1 WHERE source_id = $2 AND kind = 'new_label' RETURNING id`, [first, d.sourceId]),
      await db.query(`UPDATE organise_suggestion SET ai_preview_id = $1 WHERE source_id = $2 AND folder_id = $3 RETURNING id`, [second, d.sourceId, d.infra.id]),
    ];
    expect(marked.map(r => r.rows.length), 'one suggestion of each kind came from the run').toEqual([1, 1, 1]);
    const request = (part: number, previewId: string, suggestions: number) => ({
      part, previewId, status: 'sent', outcome: 'ok', costUsd: 0.0004, suggestions, dropped: {}, covered: 2,
    });
    const result = {
      v: 1, consentId: randomUUID(), runApproval: true, provider: 'anthropic', tier: 'small', model: MODEL, scope: 'new', stop: 'finished',
      stopDetails: null,
      sources: [{ sourceId: d.sourceId, outcome: 'sent', reason: null, parts: 2, requests: [request(1, first, 2), request(2, second, 1)], costUsd: 0.0008 }],
      neverSendAtStart: 0, counts: { sent: 1, reused: 0, nothing_new: 0, never_send: 0, failed: 0, not_sent: 0 }, requests: 2, costUsd: 0.0008,
      reusedSources: 0, estimatedCostUsd: 0.01,
    };
    await db.query(
      `INSERT INTO job (id, workspace_id, created_by_actor_id, kind, status, payload, progress, result, attempts, created_at, started_at,
         finished_at, updated_at)
       VALUES ($1, $2, $3, 'ai.organise_run', 'succeeded', '{}'::jsonb, $4::jsonb, $5::jsonb, 1, $6, $6, $6, $6)`,
      [jobId, workspaceId, d.ownerId, JSON.stringify({ done: 1, total: 1 }), JSON.stringify(result), at],
    );
  });
  return jobId;
}

/** One suggestion in a list, by a name only it carries. */
const one = (items: Locator, text: string) => items.filter({ hasText: text });

/** Every button in the suggestions is at least 44 px high, whatever the window. */
async function expectTargets(scope: Locator, what: string) {
  const heights = await scope.locator('button:visible').evaluateAll(els => els.map(e => e.getBoundingClientRect().height));
  expect(heights.length, `${what}: controls to press`).toBeGreaterThan(0);
  for (const h of heights) expect(h, `${what}: a control at least 44 px high`).toBeGreaterThanOrEqual(43.5);
}

async function expectDashed(item: Locator, what: string) {
  const style = await item.evaluate(el => getComputedStyle(el).borderTopStyle);
  expect(style, `${what}: dashed`).toBe('dashed');
}

test('a source’s page: every suggestion dashed and said in words; a new tag created, a filing confirmed, a passage label rejected, one by one', async ({ page }, testInfo) => {
  const d = await seed('one');
  await page.goto(`/sources/${d.sourceId}#suggested`);
  const box = page.getByTestId('source-suggestions');
  await expect(box.getByRole('heading', { level: 3 })).toHaveText('Suggested · 5');
  const items = box.getByTestId('label-suggestion');
  await expect(items).toHaveCount(5);
  for (const i of [0, 4]) await expectDashed(items.nth(i), 'a suggestion');

  // Said in words, never by the dash alone: who suggested it, the model, its own estimate, who asked, and why.
  const billing = one(items, d.billing.name);
  await expect(billing.getByTestId('suggestion-by')).toContainText('Suggested by AI');
  await expect(billing.getByTestId('suggestion-model')).toContainText('Claude Haiku 5.5');
  await expect(billing.getByTestId('suggestion-estimate')).toContainText('the AI’s own estimate: 82%');
  await expect(billing.getByTestId('suggestion-asked')).toContainText('asked for by');
  await expect(billing.getByTestId('suggestion-why')).toHaveText(`Why: “${d.quotes.billing}”`);
  await expect(billing).toContainText('On this source');
  const invoices = one(items, d.invoices.name);
  await expect(invoices).toContainText(`On the passage “${d.quotes.invoices}”`);
  await expect(invoices.getByTestId('suggestion-go')).toHaveAttribute('href', new RegExp(`^/sources/${d.sourceId}/read\\?`));
  const kube = one(items, d.newTag);
  await expect(kube).toContainText(`New tag: ${d.newTag} (not created yet; confirming creates it)`);
  // Filings sit under "Where it is filed", each with "File it here"; a never-send project says so first.
  const filing = box.locator('[data-group="filing"]');
  await expect(filing.getByRole('heading', { level: 4 })).toHaveText('Where it is filed');
  await expect(filing.getByTestId('filed-now')).toHaveText('Not in a folder yet.');
  await expect(one(items, `Infra ${runId}`)).toContainText(`Filing: Platform ${runId} › Infra ${runId}`);
  await expect(one(items, `Secret ${runId}`).getByTestId('suggestion-never-send')).toHaveText('Filing here marks this source never send to AI.');
  await expect(box.getByTestId('suggestions-bulk').getByRole('button')).toHaveText(['Confirm all 5', 'Reject all 5']);
  await expectTargets(box, 'a source’s suggestions');
  await expectNoSeriousAxeFindings(page, 'a source with organising suggestions', testInfo);

  await kube.getByRole('button', { name: /^Create tag and confirm/ }).click();
  await expect(page).toHaveURL(/notice=suggestion-label-created#labels$/);
  await expect(page.getByTestId('labels-on-source').getByRole('link', { name: d.newTag, exact: true })).toBeVisible();
  await expect(items).toHaveCount(4);

  await one(items, `Infra ${runId}`).getByRole('button', { name: /^File it here/ }).click();
  await expect(page).toHaveURL(/notice=suggestion-filed#labels$/);
  await expect(filing.getByTestId('filed-now')).toHaveText(`Filed now in Platform ${runId} › Infra ${runId}.`);

  await invoices.getByRole('button', { name: /^Reject/ }).click();
  await expect(page).toHaveURL(/notice=suggestion-rejected#labels$/);
  await expect(items).toHaveCount(2);
  await expect(page.getByTestId('labels-rejected')).toContainText(d.invoices.name);

  // Attribution apart from approval: the AI suggested it, the owner confirmed it, each on a line of its own.
  await page.goto(`/suggestions?source=${d.sourceId}&state=confirmed`);
  // Three: the new tag (created), the label it led to (made by the AI, confirmed by the owner) and the filing.
  const done = page.getByTestId('all-suggestions').getByTestId('suggestion');
  await expect(done).toHaveCount(3);
  const created = done.filter({ hasText: `New tag: ${d.newTag}` });
  await expect(created).toContainText(`(created: ${d.newTag})`);
  await expect(created.getByTestId('suggestion-by')).toContainText('Suggested by AI');
  await expect(created.getByTestId('suggestion-decided')).toContainText('Confirmed by');
  await expect(created.getByRole('button')).toHaveCount(0);
  expect(await created.evaluate(el => getComputedStyle(el).borderTopStyle), 'a decided suggestion is solid').toBe('solid');
  // The API says the same: made by the AI assistant, decided by the owner.
  const confirmed = await getJson<{ items: Array<Assignment & { decidedByActorId: string | null }> }>(
    `/v1/suggestions?sourceId=${d.sourceId}&kind=label&state=confirmed`,
  );
  const made = confirmed.items.find(a => a.label.name === d.newTag);
  expect(made, 'the new tag is on the source').toBeTruthy();
  expect(made!.madeBy).toBe('ai');
  expect(made!.madeByActorId).toBe(d.assistantId);
  expect(made!.decidedByActorId).toBe(d.ownerId);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('All suggestions: filtered to one source, ticked ones confirmed (one files it never-send), then every one shown rejected', async ({ page }) => {
    const d = await seed('two');
    await page.goto(`/suggestions?source=${d.sourceId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('All suggestions');
    await expect(page.getByTestId('suggestions-chips')).toContainText(d.title);
    const list = page.getByTestId('all-suggestions');
    const items = list.getByTestId('suggestion');
    await expect(items).toHaveCount(5);
    await expect(page.locator('#list-title')).toHaveText('Suggested · 5');

    await one(items, d.billing.name).getByRole('checkbox').check();
    await one(items, `Secret ${runId}`).getByRole('checkbox').check();
    await list.getByRole('button', { name: 'Confirm selected' }).click();
    await expect(page).toHaveURL(new RegExp(`/suggestions\\?source=${d.sourceId}&notice=suggestions-never-send#list$`));
    await expect(page.getByTestId('notice')).toHaveAttribute('data-notice', 'suggestions-never-send');
    await expect(items).toHaveCount(3);
    const source = await getJson<{ aiAllowed: boolean }>(`/v1/sources/${d.sourceId}`);
    expect(source.aiAllowed, 'filed in a never-send project, the source is never sent to AI').toBe(false);

    // Nothing ticked: "Confirm selected" says so in words, and nothing changes.
    await list.getByRole('button', { name: 'Confirm selected' }).click();
    await expect(page.getByText('Tick at least one suggestion first.')).toBeVisible();
    await page.goto(`/suggestions?source=${d.sourceId}`);
    await expect(items).toHaveCount(3);

    await list.getByRole('button', { name: 'Reject all 3 shown' }).click();
    await expect(page).toHaveURL(new RegExp(`/suggestions\\?source=${d.sourceId}&notice=suggestions-rejected#list$`));
    await expect(items).toHaveCount(0);
    await expect(page.getByTestId('suggestions-empty')).toBeVisible();

    // The filter by state, as a form that works without JavaScript.
    await page.getByLabel('Show').selectOption('rejected');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`state=rejected`));
    await expect(items).toHaveCount(3);
    await expect(page.locator('#list-title')).toHaveText('Rejected · 3');
  });

  test('All suggestions by organising run: each one names its run; the filter keeps it through Show and a decision; “Show every run” takes it off', async ({ page }) => {
    const d = await seed('run-a');
    const jobId = await seedRun(d);
    await page.goto(`/suggestions?source=${d.sourceId}`);
    const list = page.getByTestId('all-suggestions');
    const items = list.getByTestId('suggestion');
    await expect(items).toHaveCount(5);
    // The three the run stored name it, as a link to its suggestions; the two asked for one by one name no run.
    await expect(list.getByTestId('suggestion-run')).toHaveCount(3);
    for (const name of [d.billing.name, d.newTag, `Infra ${runId}`]) {
      const line = one(items, name).getByTestId('suggestion-run');
      await expect(line, name).toHaveAttribute('data-run', jobId);
      await expect(line, name).toHaveText(new RegExp(`^From the ${RUN_WORDS}$`));
      await expect(line.getByRole('link'), name).toHaveAttribute('href', `/suggestions?run=${jobId}`);
    }
    for (const name of [d.invoices.name, `Secret ${runId}`]) await expect(one(items, name).getByTestId('suggestion-run'), name).toHaveCount(0);

    // The run's own suggestions: the chip names the run, and the filter shows it chosen.
    await one(items, d.billing.name).getByTestId('suggestion-run').getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/suggestions\\?run=${jobId}$`));
    const chip = page.getByTestId('suggestions-chip-run');
    await expect(chip).toContainText(new RegExp(`Run: ${RUN_WORDS}`));
    await expect(page.getByTestId('suggestions-run')).toHaveValue(jobId);
    await expect(items).toHaveCount(3);
    await expect(page.locator('#list-title')).toHaveText('Suggested · 3');

    // Show, as a form without JavaScript, keeps the run: its one filing.
    await page.getByLabel('Kind').selectOption('filing');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]run=${jobId}(&|$)`));
    await expect(page).toHaveURL(/[?&]kind=filing(&|$)/);
    await expect(items).toHaveCount(1);
    await expect(items).toContainText(`Infra ${runId}`);

    // A decision comes back to the run's suggestions.
    await page.goto(`/suggestions?run=${jobId}`);
    await one(items, d.billing.name).getByRole('checkbox').check();
    await list.getByRole('button', { name: 'Confirm selected' }).click();
    await expect(page).toHaveURL(new RegExp(`/suggestions\\?run=${jobId}&notice=suggestions-confirmed#list$`));
    await expect(items).toHaveCount(2);
    await expect(chip).toContainText(new RegExp(`Run: ${RUN_WORDS}`));

    // "Show every run" takes only the run off.
    await chip.getByRole('link', { name: 'Show every run' }).click();
    await expect(page).toHaveURL(/\/suggestions$/);
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId('suggestions-run')).toHaveValue('');

    // A run that cannot be loaded (gone, or another person's) stays the filter, said so, and Show keeps it.
    const unknown = randomUUID();
    await page.goto(`/suggestions?run=${unknown}`);
    await expect(chip).toContainText('Run: a run that could not be loaded');
    await expect(page.getByTestId('suggestions-run')).toHaveValue(unknown);
    await expect(page.getByTestId('suggestions-empty')).toBeVisible();
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]run=${unknown}(&|$)`));
    await expect(chip).toContainText('Run: a run that could not be loaded');
  });

  test('a source’s page: Confirm and Reject work without JavaScript', async ({ page }) => {
    const d = await seed('three');
    await page.goto(`/sources/${d.sourceId}/read?panel=details&fold=labels`);
    const items = page.getByTestId('source-suggestions').getByTestId('label-suggestion');
    await one(items, d.billing.name).getByRole('button', { name: /^Confirm/ }).click();
    await expect(page).toHaveURL(/notice=suggestion-confirmed#labels$/);
    await one(items, d.newTag).getByRole('button', { name: /^Reject/ }).click();
    await expect(page).toHaveURL(/notice=suggestion-rejected#labels$/);
    await expect(items).toHaveCount(3);
  });
});

test('the labels pages: new labels grouped by name and created together; a label’s waiting suggestions confirmed in bulk', async ({ page }, testInfo) => {
  const together = `Terraform-${runId}`;
  const a = await seed('four-a', together);
  const b = await seed('four-b', together);
  await page.goto('/labels');
  const section = page.getByTestId('new-labels');
  const group = section.getByTestId('new-label-group').filter({ hasText: `${a.newTag} (tag)` });
  await expect(group).toHaveCount(1);
  await expectDashed(group, 'a new label suggested');
  await expect(group).toContainText('Suggested by AI on 2 sources');
  await expectNoSeriousAxeFindings(page, 'Topics and tags with new labels suggested', testInfo);
  await group.getByRole('button', { name: /^Create and confirm all 2/ }).click();
  await expect(page).toHaveURL(/\/labels\?notice=suggestions-confirmed#new-labels$/);
  await expect(page.getByTestId('tags').getByRole('link', { name: a.newTag, exact: true })).toBeVisible();
  for (const d of [a, b]) {
    const on = await getJson<Assignment[]>(`/v1/assignments?sourceId=${d.sourceId}&limit=500`);
    expect(on.filter(x => x.state === 'confirmed' && x.madeBy === 'ai' && x.label.name === together), `the new tag is on ${d.title}`).toHaveLength(1);
  }

  // A label's page: the AI's suggestions of it, with ticks and bulk Confirm and Reject.
  await page.goto(`/labels/${a.invoices.id}`);
  const waiting = page.getByTestId('label-waiting');
  const items = waiting.getByTestId('suggestion');
  await expect(items.filter({ hasText: a.title })).toHaveCount(1);
  await expect(items.filter({ hasText: b.title })).toHaveCount(1);
  await expectNoSeriousAxeFindings(page, 'a label with suggestions waiting', testInfo);
  await items.filter({ hasText: a.title }).getByRole('checkbox').check();
  await items.filter({ hasText: b.title }).getByRole('checkbox').check();
  await waiting.getByRole('button', { name: 'Confirm selected' }).click();
  await expect(page).toHaveURL(new RegExp(`/labels/${a.invoices.id}\\?notice=suggestions-confirmed#waiting$`));
  await expect(items.filter({ hasText: a.title })).toHaveCount(0);
  await expect(items.filter({ hasText: b.title })).toHaveCount(0);
  for (const d of [a, b]) {
    const on = await getJson<Assignment[]>(`/v1/assignments?sourceId=${d.sourceId}&limit=500`);
    const invoices = on.find(x => x.label.id === a.invoices.id)!;
    expect(invoices.state, `invoices confirmed on ${d.title}`).toBe('confirmed');
    expect(invoices.madeBy, 'still made by the AI').toBe('ai');
  }
});

test('Files and folders: each source says how many wait, the details list them, and “File it here” files it', async ({ page }, testInfo) => {
  const d = await seed('five');
  await page.goto(`/files?q=${encodeURIComponent(d.title)}`);
  const row = page.locator(`[data-testid="files-row"][data-source="${d.sourceId}"]`);
  const count = row.getByTestId('files-row-suggestions');
  await expect(count).toHaveText('5 suggestions waiting');
  await expectDashed(count, '“5 suggestions waiting”');
  await count.click();
  await expect(page).toHaveURL(new RegExp(`item=${d.sourceId}#details-suggested$`));
  const details = page.getByTestId('details-suggestions');
  await expect(details.getByRole('heading', { level: 3 })).toHaveText('Suggested · 5');
  await expect(details.locator('[data-group="filing"] h4')).toHaveText('Where to file it');
  await expectNoSeriousAxeFindings(page, 'Files with an item’s suggestions', testInfo);
  await one(details.getByTestId('suggestion'), `Infra ${runId}`).getByRole('button', { name: /^File it here/ }).click();
  await expect(page).toHaveURL(new RegExp(`item=${d.sourceId}&notice=suggestion-filed#details-suggested$`));
  await expect(page.getByTestId('details-where')).toContainText(`Infra ${runId}`);

  // The folder links to the suggestions waiting there.
  await page.goto(`/files?folder=${d.infra.id}`);
  const here = page.getByTestId('files-suggestions-here');
  await expect(here).toContainText('for labels and folders waiting here');
  await expect(here).toHaveAttribute('href', `/suggestions?where=folder%3A${d.infra.id}`);
});

test('the reading view: the topic pane lists them from 1920 px, the header leads to them below; the review queue confirms all for one conversation', async ({ page }, testInfo) => {
  const d = await seed('six');
  const read = `/sources/${d.sourceId}/read`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(read);
  const link = page.getByTestId('reader-suggested');
  await expect(link).toHaveText('5 suggestions for labels and folders waiting');
  // The suggestions are in the Reader's own Details now (ADR-0023 §5), fold "Labels".
  await expect(link).toHaveAttribute('href', `/sources/${d.sourceId}/read?panel=details&fold=labels#suggested`);
  await expect(page.getByTestId('reader-suggestions')).toBeHidden();

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(read);
  await expect(link).toBeHidden();
  const pane = page.getByTestId('reader-suggestions');
  await expect(pane.getByRole('heading', { level: 3 })).toHaveText('Suggested · 5');
  await expect(page.getByTestId('reader-topics-waiting')).toHaveText('5 suggestions waiting');
  await expectNoSeriousAxeFindings(page, 'the reading view with suggestions in its topic pane', testInfo);
  await one(pane.getByTestId('suggestion'), d.billing.name).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page).toHaveURL(new RegExp(`${read}\\?notice=suggestion-confirmed#reader-topics$`));
  await expect(pane.getByTestId('suggestion')).toHaveCount(4);

  // The import review queue: the conversation's suggestions in the bar, and "Confirm all N for this conversation".
  const batchId = randomUUID();
  await withDb(async db => {
    const me = (await db.query<{ workspace_id: string; created_by_actor_id: string }>('SELECT workspace_id, created_by_actor_id FROM source WHERE id = $1', [d.sourceId])).rows[0]!;
    // One upload, as every batch the API makes has (`uploadIds` takes 1 to 100): the import library lists a batch by
    // its files' names, and a batch with none would be a link without a name there.
    const uploads = [{ uploadId: randomUUID(), fileName: 'organise-suggestions-test.json', sha256: '0'.repeat(64), byteLength: 10 }];
    await db.query(
      `INSERT INTO import_batch (id, workspace_id, created_by_actor_id, uploads, status) VALUES ($1, $2, $3, $4::jsonb, 'ready')`,
      [batchId, me.workspace_id, me.created_by_actor_id, JSON.stringify(uploads)],
    );
    await db.query(
      `INSERT INTO import_item (id, batch_id, workspace_id, position, kind, title, char_length, preview, storage_key, existing_state, decision,
         import_status, source_id) VALUES ($1, $2, $3, 0, 'conversation', $4, 10, '', $5, 'new', 'bring_in', 'imported', $6)`,
      [randomUUID(), batchId, me.workspace_id, d.title, `organise-test/${batchId}`, d.sourceId],
    );
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${read}?review=${batchId}`);
  const bar = page.getByTestId('review-bar');
  await expect(bar.getByTestId('review-suggestions').locator('summary')).toHaveText('4 suggestions for labels and folders on this conversation');
  await expect(page.getByTestId('reader-suggested')).toHaveCount(0);
  await bar.getByTestId('review-suggestions').locator('summary').click();
  await expectNoSeriousAxeFindings(page, 'the review queue with suggestions', testInfo);
  await bar.getByRole('button', { name: 'Confirm all 4 for this conversation' }).click();
  // One of them files it in the never-send project, so the notice is a warning that says so.
  await expect(page).toHaveURL(new RegExp(`${read}\\?review=${batchId}&notice=suggestions-never-send#review-bar$`));
  await expect(bar.getByTestId('review-suggestions')).toHaveCount(0);
  await expect(bar.getByRole('button', { name: /Done reviewing|Done with this one/ })).toBeVisible();
});

test('at 360 px the new screens fit: All suggestions, a source’s suggestions, the new labels and an item’s details', async ({ page }, testInfo) => {
  const d = await seed('seven');
  // Axe needs JavaScript, so All suggestions with some waiting is checked here, wide, before the narrow checks.
  await page.goto(`/suggestions?source=${d.sourceId}`);
  await expectNoSeriousAxeFindings(page, 'All suggestions, one source', testInfo);
  await page.setViewportSize({ width: 360, height: 740 });
  const check = async (path: string, what: string, scope: string) => {
    await page.goto(path);
    await expectSoundLayout(page, what);
    await expectTargets(page.getByTestId(scope), what);
  };
  await check(`/suggestions?source=${d.sourceId}`, 'All suggestions at 360 px', 'all-suggestions');
  await check(`/sources/${d.sourceId}/read?panel=details&fold=labels`, 'a source’s suggestions at 360 px', 'source-suggestions');
  await check('/labels', 'new labels suggested at 360 px', 'new-labels');
  await check(`/files?item=${d.sourceId}`, 'an item’s suggestions at 360 px', 'details-suggestions');
});

test('All suggestions by organising run: axe on one run’s suggestions and on rows naming their run; at 360 px they fit', async ({ page }, testInfo) => {
  const d = await seed('run-b');
  const jobId = await seedRun(d);
  await page.goto(`/suggestions?run=${jobId}`);
  await expect(page.getByTestId('all-suggestions').getByTestId('suggestion')).toHaveCount(3);
  await expect(page.getByTestId('suggestions-chip-run')).toContainText(new RegExp(`Run: ${RUN_WORDS}`));
  await expectNoSeriousAxeFindings(page, 'All suggestions of one organising run', testInfo);
  await page.goto(`/suggestions?source=${d.sourceId}`);
  await expect(page.getByTestId('suggestion-run')).toHaveCount(3);
  await expectNoSeriousAxeFindings(page, 'All suggestions, each naming the run it came from', testInfo);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/suggestions?run=${jobId}`);
  await expectSoundLayout(page, 'All suggestions of one run at 360 px');
  await expectTargets(page.getByTestId('all-suggestions'), 'All suggestions of one run at 360 px');
  // The run a suggestion names is a link that stands on its own: a 44 px target around its words.
  const heights = await page.getByTestId('suggestion-run').getByRole('link').evaluateAll(els => els.map(e => e.getBoundingClientRect().height));
  expect(heights).toHaveLength(3);
  for (const h of heights) expect(h, 'the run’s link is at least 44 px high').toBeGreaterThanOrEqual(43.5);
});
