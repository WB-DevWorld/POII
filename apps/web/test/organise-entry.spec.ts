import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { request as requests, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Where a person starts organising (ADR-0021 §2, §10) and the approvals that name organising (§8), with the real built
// API and web app. AI is on in a clean install of its own whose API answers the provider hosts with a MOCKED provider
// (clean-install.ts, `mockAi`; mock-ai-provider.mjs): fake keys, and no request ever reaches a real AI provider. The mock
// suggests one new tag for each sentence "Tag: <name>." of a passage. One request holds at most 400 characters of
// passages here (POII_AI_MAX_INPUT_CHARS), and every paragraph below about 300 with its line, so each paragraph is a
// part of its own.
//
// "Suggest labels and folders" is a dashed link of at least 44 px to the organising page, where ADR-0023 puts each
// place: the Reader for one source (and each item of the review walk, asking every time), Files and folders for a
// folder with the folders inside it, a project and "Not in a folder yet", and an import batch's page for what it
// brought in, N said. Before a list's link, how many of its sources have passages not organised yet (ADR-0021 §2,
// GET /v1/ai/organise/pending), as the run would take them: archived ones too, whatever Files and folders' "Which
// sources" filter shows; the review walk shows its batch's count. Nothing is sent until a person approves on the
// organising page. Then: "Ask once" for this source
// (an approval naming organising that later runs use until it ends, and Withdraw), and "Approve again with organising
// added" for an approval that does not name it, and "Check before it is sent" keeping organising when it replaces an
// approval of the source. The organising page itself: organise-page.spec.ts.
//
// The tests run in order on the one install.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
const label = `organise_entry_${runId}`;
let clean: CleanInstall | undefined;

const web = (path: string) => `${clean!.webUrl}${path}`;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${clean!.apiUrl}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function get(request: APIRequestContext, path: string) {
  const r = await request.get(`${clean!.apiUrl}${path}`);
  expect(r.status(), `${path}: ${await r.text()}`).toBe(200);
  return r.json();
}

type PgClient = { connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

/** SQL against the clean install's own database: an import batch without an export file to read. */
async function withCleanDb(run: (client: PgClient) => Promise<void>) {
  const target = new URL(process.env.DATABASE_URL!);
  target.pathname = `/poii_clean_${label}`;
  // pg is the API's dependency, not the web app's: load it from there.
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: target.toString() });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

/** A pasted source of one paragraph per tag, each a part of its own, so one request each. */
async function newSource(request: APIRequestContext, title: string, tags: string[], aiAllowed = true): Promise<string> {
  const content = tags
    .map(tag => `Tag: ${tag} ${runId}. The team talked about the plan for ${tag.toLowerCase()} and who writes the notes this week.` +
      ' The notes go to everyone on the list by Friday, the room is booked for the whole afternoon, and the next meeting is on Monday at nine.')
    .join('\n\n');
  return (await post(request, '/v1/sources', { title: `${title} ${runId}`, kind: 'paste', content, aiAllowed })).id as string;
}

type Seed = {
  projectId: string;
  folderId: string;
  innerId: string;
  /** In the folder; in the folder inside it; in both (counted once); in the folder, never send to AI; in no folder. */
  inFolder: string;
  inInner: string;
  inBoth: string;
  kept: string;
  unfiled: string;
  batchId: string;
};
let seed: Seed | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, label, { mockAi: true, env: () => ({ POII_AI_MAX_INPUT_CHARS: '400' }) });
  const request = await requests.newContext();
  try {
    const project = await post(request, '/v1/projects', { name: `Platform ${runId}`, neverSendDefault: false });
    const folder = await post(request, '/v1/folders', { projectId: project.id, parentFolderId: null, name: `Infra ${runId}` });
    const inner = await post(request, '/v1/folders', { projectId: project.id, parentFolderId: folder.id, name: `Clusters ${runId}` });
    const inFolder = await newSource(request, 'Infra call', ['Alpha']);
    const inInner = await newSource(request, 'Clusters call', ['Beta']);
    const inBoth = await newSource(request, 'Both call', ['Gamma']);
    const kept = await newSource(request, 'Kept call', ['Kept'], false);
    const unfiled = await newSource(request, 'Loose call', ['Delta']);
    await post(request, '/v1/filing', { sourceIds: [inFolder, inBoth, kept], folderId: folder.id }, 200);
    await post(request, '/v1/filing', { sourceIds: [inInner, inBoth], folderId: inner.id }, 200);

    // An import batch that brought in the loose source, as the import review queue walks it.
    const batchId = randomUUID();
    const me = await get(request, '/v1/me');
    await withCleanDb(async db => {
      await db.query(
        `INSERT INTO import_batch (id, workspace_id, created_by_actor_id, uploads, status) VALUES ($1, $2, $3, $4::jsonb, 'ready')`,
        [batchId, me.workspace.id, me.actor.id, JSON.stringify([{ uploadId: randomUUID(), fileName: `conversations-${runId}.json`, sha256: '0'.repeat(64), byteLength: 10 }])],
      );
      await db.query(
        `INSERT INTO import_item (id, batch_id, workspace_id, position, kind, title, char_length, preview, storage_key, existing_state, decision,
           import_status, source_id) VALUES ($1, $2, $3, 0, 'conversation', $4, 10, '', $5, 'new', 'bring_in', 'imported', $6)`,
        [randomUUID(), batchId, me.workspace.id, `Loose call ${runId}`, `organise-entry-test/${batchId}`, unfiled],
      );
    });
    seed = { projectId: project.id, folderId: folder.id, innerId: inner.id, inFolder, inInner, inBoth, kept, unfiled, batchId };
  } finally {
    await request.dispose();
  }
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

const run = (page: Page) => page.getByTestId('organise-run');

/** A dashed link of at least 44 px, its words said, never the dash alone. */
async function expectButton(page: Page, testId: string, text: string | RegExp, href: string) {
  const link = page.getByTestId(testId);
  await expect(link).toHaveText(text);
  await expect(link).toHaveAttribute('href', href);
  const box = await link.evaluate(el => ({ style: getComputedStyle(el).borderTopStyle, height: el.getBoundingClientRect().height }));
  expect(box.style, `${testId}: dashed`).toBe('dashed');
  expect(box.height, `${testId}: at least 44 px high`).toBeGreaterThanOrEqual(43.5);
}

/** The N a list's link says: "… for these 4 sources", "… for the 1 source brought in". */
async function buttonCount(page: Page, testId: string): Promise<number> {
  const m = /for (?:this|these|the) ([\d,]+) sources?/.exec((await page.getByTestId(testId).textContent()) ?? '');
  expect(m, `${testId}: says how many sources`).toBeTruthy();
  return Number((m?.[1] ?? '').replace(/,/g, ''));
}

/**
 * A list's count (ADR-0021 §2), said before its link and describing it: what is still to do, marked never send and with
 * nothing new add up to the N of the link, which is the list the run takes.
 */
async function expectCount(page: Page, testId: string, counts: { sources: number; neverSend: number; nothingNew: number }) {
  const count = page.getByTestId(`${testId}-pending`);
  await expect(count).toHaveAttribute('data-sources', String(counts.sources));
  await expect(count).toHaveAttribute('data-never-send', String(counts.neverSend));
  await expect(count).toHaveAttribute('data-nothing-new', String(counts.nothingNew));
  expect(await buttonCount(page, testId), `${testId}: N is every source of the list`).toBe(counts.sources + counts.neverSend + counts.nothingNew);
  await expect(page.getByTestId(testId)).toHaveAttribute('aria-describedby', `${testId}-pending`);
  return count;
}

test('one source: the Reader and each item of the review walk, asking every time there; never for never-send', async ({ page }, testInfo) => {
  const d = seed!;
  await page.goto(web(`/sources/${d.inFolder}/read`));
  await expectButton(page, 'reader-organise', 'Suggest labels and folders', `/ai/organise?source=${d.inFolder}`);
  // Before it, whether this source has passages not organised yet (ADR-0021 §2), describing the link.
  const readerCount = page.getByTestId('reader-organise-pending');
  await expect(readerCount).toHaveText('This source has passages not organised yet.');
  await expect(readerCount).toHaveAttribute('data-sources', '1');
  await expect(readerCount).toHaveAttribute('data-nothing-new', '0');
  await expect(page.getByTestId('reader-organise')).toHaveAttribute('aria-describedby', 'reader-organise-pending');
  await expectNoSeriousAxeFindings(page, 'the Reader with “Suggest labels and folders”', testInfo);

  // The review walk: asking every time, for this item, in the review bar; the Reader's own link is not doubled there,
  // nor its count.
  await page.goto(web(`/sources/${d.unfiled}/read?review=${d.batchId}`));
  await expectButton(page, 'review-organise', 'Suggest labels and folders', `/ai/organise?source=${d.unfiled}&mode=every_request`);
  await expect(page.getByTestId('reader-organise')).toHaveCount(0);
  await expect(page.getByTestId('reader-organise-pending')).toHaveCount(0);
  // The review queue's count (ADR-0021 §2): the batch's, before the item's link, which it does not describe.
  const reviewCount = page.getByTestId('review-organise-pending');
  await expect(reviewCount).toHaveText('1 source brought in has passages not organised yet.');
  await expect(reviewCount).toHaveAttribute('data-sources', '1');
  expect(await page.getByTestId('review-organise').getAttribute('aria-describedby')).toBeNull();
  await expectNoSeriousAxeFindings(page, 'the review walk with “Suggest labels and folders”', testInfo);
  await page.getByTestId('review-organise').click();
  await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'every_request');
  await expect(page.getByRole('button', { name: 'Prepare preview', exact: true })).toBeVisible();

  // Never send to AI: no button for it, and no count.
  await page.goto(web(`/sources/${d.kept}/read`));
  await expect(page.getByTestId('reader-organise')).toHaveCount(0);
  await expect(page.getByTestId('reader-organise-pending')).toHaveCount(0);
});

test('lists: a folder counts the folders inside it once, a project, “Not in a folder yet” and an import batch, N said', async ({ page }, testInfo) => {
  const d = seed!;
  await page.goto(web(`/files?project=${d.projectId}&folder=${d.folderId}`));
  // Four: in the folder, in the folder inside it, in both (once) and the never-send one, which the run leaves out.
  await expectButton(page, 'files-organise', 'Suggest labels and folders for these 4 sources', `/ai/organise?from=folder%3A${d.folderId}`);
  // Before it, how many have passages not organised yet: the never-send one counted apart, as the run leaves it out,
  // and the folder inside counted too, which the list of this folder does not show.
  const folderCount = await expectCount(page, 'files-organise', { sources: 3, neverSend: 1, nothingNew: 0 });
  await expect(folderCount).toHaveText(
    '3 sources here have passages not organised yet. 1 marked never send to AI, left out. This counts the folders inside this one too.',
  );
  await expect(folderCount).not.toContainText(`Kept call ${runId}`);
  await expectNoSeriousAxeFindings(page, 'a folder with “Suggest labels and folders”', testInfo);
  await page.goto(web(`/files?project=${d.projectId}&folder=${d.innerId}`));
  await expectButton(page, 'files-organise', 'Suggest labels and folders for these 2 sources', `/ai/organise?from=folder%3A${d.innerId}`);
  await expect(await expectCount(page, 'files-organise', { sources: 2, neverSend: 0, nothingNew: 0 })).toHaveText(
    '2 sources here have passages not organised yet.',
  );
  // A title filter narrows the list but a run takes the whole place: no button and no count then.
  await page.goto(web(`/files?project=${d.projectId}&folder=${d.folderId}&q=Infra`));
  await expect(page.getByTestId('files-organise')).toHaveCount(0);
  await expect(page.getByTestId('files-organise-pending')).toHaveCount(0);

  await page.goto(web(`/files?project=${d.projectId}`));
  await expectButton(page, 'files-organise', 'Suggest labels and folders for these 4 sources', `/ai/organise?from=project%3A${d.projectId}`);
  await expect(await expectCount(page, 'files-organise', { sources: 3, neverSend: 1, nothingNew: 0 })).toContainText(
    'This counts what is filed in its folders too.',
  );
  await page.goto(web('/files?view=unfiled'));
  await expectButton(page, 'files-organise', /^Suggest labels and folders for (this 1 source|these \d+ sources)$/, '/ai/organise?from=view%3Aunfiled');
  const unfiled = page.getByTestId('files-organise-pending');
  await expectCount(page, 'files-organise', {
    sources: Number(await unfiled.getAttribute('data-sources')),
    neverSend: Number(await unfiled.getAttribute('data-never-send')),
    nothingNew: Number(await unfiled.getAttribute('data-nothing-new')),
  });

  await page.goto(web(`/imports/library/${d.batchId}`));
  await expectButton(page, 'batch-organise', 'Suggest labels and folders for the 1 source brought in', `/ai/organise?from=import_batch%3A${d.batchId}`);
  await expect(await expectCount(page, 'batch-organise', { sources: 1, neverSend: 0, nothingNew: 0 })).toHaveText(
    '1 source brought in has passages not organised yet.',
  );
  await expectNoSeriousAxeFindings(page, 'an import batch with “Suggest labels and folders”', testInfo);
  await page.getByTestId('batch-organise').click();
  await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', `import_batch:${d.batchId}`);
  await expect(page.getByTestId('organise-once-sources')).toHaveAttribute('data-count', '1');
});

test('a folder’s run: the estimate names the list and what it leaves out, and approving starts one run over it', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000); // one run of three sources
  const d = seed!;
  await test.step('the list page shows what the run takes and leaves out, before anything is sent', async () => {
    await page.goto(web(`/files?project=${d.projectId}&folder=${d.folderId}`));
    await expect(page.getByTestId('files-organise-pending')).toHaveAttribute('data-sources', '3');
    await page.getByTestId('files-organise').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Organise with AI' })).toBeVisible();
    await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', `folder:${d.folderId}`);
    await expect(page.getByTestId('organise-list')).toContainText(`Platform ${runId} › Infra ${runId}`);
    // Runs only: never "Ask every time" for a list.
    await expect(page.locator('[data-testid="organise-ask-mode"][data-mode="every_request"]')).toHaveCount(0);
    const sources = page.getByTestId('organise-once-sources');
    await expect(sources).toHaveAttribute('data-count', '3');
    await expect(sources).toContainText('3 sources in this run');
    await expect(sources).toContainText('1 marked never send to AI, left out');
    await expect(page.getByTestId('organise-once-requests')).toHaveText(/^3 /);
    // Only a run of one source can be approved for longer than its run.
    await expect(page.getByTestId('organise-once-approval')).toHaveCount(0);
    expect((await get(request, '/v1/suggestions?state=suggested&limit=1')).total, 'nothing sent yet').toBe(0);
    await expectNoSeriousAxeFindings(page, 'organising a folder, the run’s approval', testInfo);
  });

  await test.step('approving starts one run over the list; it ends with its suggestions waiting for a person', async () => {
    await page.getByRole('button', { name: 'Approve and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get('from')).toBe(`folder:${d.folderId}`);
    await expect(run(page)).toHaveAttribute('data-phase', 'ended', { timeout: 60_000 });
    await expect(run(page)).toHaveAttribute('data-stop', 'finished');
    await expect(page.getByTestId('organise-run-source')).toHaveCount(3);
    await expect(page.getByTestId('organise-run-suggestions')).toHaveAttribute('data-stored', '3');
    await expect(page.getByRole('link', { name: 'Organise this list again' })).toHaveAttribute('href', `/ai/organise?from=folder%3A${d.folderId}`);
    expect((await get(request, '/v1/suggestions?state=suggested&limit=1')).total, 'every suggestion waits for a person').toBe(3);
  });

  await test.step('the folder’s count then has nothing left to organise: the three run move to “nothing new”', async () => {
    await page.goto(web(`/files?project=${d.projectId}&folder=${d.folderId}`));
    await expectButton(page, 'files-organise', 'Suggest labels and folders for these 4 sources', `/ai/organise?from=folder%3A${d.folderId}`);
    await expect(await expectCount(page, 'files-organise', { sources: 0, neverSend: 1, nothingNew: 3 })).toHaveText(
      'No source here has passages not organised yet. 3 with nothing new; 1 marked never send to AI, left out. This counts the folders inside this one too.',
    );
    // And in the Reader, a source the run organised has nothing new; the button stays, to ask for everything again.
    await page.goto(web(`/sources/${d.inFolder}/read`));
    const readerCount = page.getByTestId('reader-organise-pending');
    await expect(readerCount).toHaveText('This source has nothing new to organise. Everything in it was organised before, or it has no text.');
    await expect(readerCount).toHaveAttribute('data-sources', '0');
    await expect(readerCount).toHaveAttribute('data-nothing-new', '1');
    await expectButton(page, 'reader-organise', 'Suggest labels and folders', `/ai/organise?source=${d.inFolder}`);
  });
});

test('“Which sources” in Files and folders: the count and N still take archived sources, as the run does, and say so', async ({ page, request }) => {
  const project = await post(request, '/v1/projects', { name: `Archive ${runId}`, neverSendDefault: false });
  const folder = await post(request, '/v1/folders', { projectId: project.id, parentFolderId: null, name: `Put away ${runId}` });
  const inUse = await newSource(request, 'Archive in use', ['Tau']);
  const putAway = await newSource(request, 'Archive put away', ['Upsilon']);
  const loose = await newSource(request, 'Archive loose', ['Phi']);
  await post(request, '/v1/filing', { sourceIds: [inUse, putAway], folderId: folder.id }, 200);
  for (const id of [putAway, loose]) {
    const r = await request.patch(`${clean!.apiUrl}/v1/sources/${id}`, { data: { archived: true } });
    expect(r.ok(), `archiving: ${r.status()} ${await r.text()}`).toBe(true);
  }
  const here = `/files?project=${project.id}&folder=${folder.id}`;

  // "Active only": the list shows one row, the count and the run take both, and the count says so.
  await page.goto(web(`${here}&archived=active`));
  await expect(page.getByTestId('files-row')).toHaveCount(1);
  await expectButton(page, 'files-organise', 'Suggest labels and folders for these 2 sources', `/ai/organise?from=folder%3A${folder.id}`);
  await expect(await expectCount(page, 'files-organise', { sources: 2, neverSend: 0, nothingNew: 0 })).toHaveText(
    '2 sources here have passages not organised yet. It counts archived sources too, as a run takes them; the list below shows active ones only.',
  );
  await page.getByTestId('files-organise').click();
  await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', `folder:${folder.id}`);
  await expect(page.getByTestId('organise-once-sources'), 'the run takes the archived source too').toHaveAttribute('data-count', '2');

  // "Archived only": the same count, the other way round.
  await page.goto(web(`${here}&archived=archived`));
  await expect(page.getByTestId('files-row')).toHaveCount(1);
  await expect(await expectCount(page, 'files-organise', { sources: 2, neverSend: 0, nothingNew: 0 })).toContainText(
    'It counts sources in use too, as a run takes them; the list below shows archived ones only.',
  );
  // Both shown: nothing to add.
  await page.goto(web(here));
  await expect(await expectCount(page, 'files-organise', { sources: 2, neverSend: 0, nothingNew: 0 })).toHaveText(
    '2 sources here have passages not organised yet.',
  );

  // "Not in a folder yet": N is the same with "Active only" as without it, the archived loose source included.
  await page.goto(web('/files?view=unfiled'));
  const all = await buttonCount(page, 'files-organise');
  await page.goto(web('/files?view=unfiled&archived=active'));
  expect(await buttonCount(page, 'files-organise'), '“Active only” does not narrow what the run takes').toBe(all);
  await expect(page.getByTestId('files-organise-pending')).toContainText('It counts archived sources too, as a run takes them');
  await page.getByTestId('files-organise').click();
  await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', 'view:unfiled');
});

type Consent = {
  id: string; mode: string; state: string; endReason: string | null; ceilingUsd: number | null; expiresAt: string; replacesConsentId: string | null;
  subject: { kind: string; id: string | null }; tasks: Array<{ task: string; tier: string }>;
};

async function consents(request: APIRequestContext): Promise<Consent[]> {
  return (await get(request, '/v1/ai/consents')).consents as Consent[];
}

/** An approval to ask once for one source that names only finding decisions, as one given before organising existed. */
async function findOnlyApproval(request: APIRequestContext, sourceId: string): Promise<Consent> {
  return post(request, '/v1/ai/consents', {
    mode: 'once', subject: { kind: 'source', id: sourceId }, provider: 'anthropic', tasks: [{ task: 'find_decisions', tier: 'mid' }], ceilingUsd: 2,
  });
}

test('Ask once for this source: the approval names organising, the run starts under it, a later run uses it, and Withdraw ends it', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000); // two runs
  const sourceId = await newSource(request, 'Organise source approval', ['Lambda', 'Mu']);
  let consentId = '';

  await test.step('Ask once approves this run unless this source is chosen; then the approval’s own limit is $1.00', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}&mode=once`));
    await expect(page.getByTestId('organise-once')).toHaveAttribute('data-approval', 'run');
    await expect(page.getByTestId('organise-once-subject')).toHaveAttribute('data-code', 'run');
    await page.locator('#once-approval').selectOption('source');
    await page.getByRole('button', { name: 'Show this choice', exact: true }).click();
    await expect(page).toHaveURL(/[?&]approval=source/, { timeout: 30_000 });
    await expect(page.getByTestId('organise-once')).toHaveAttribute('data-approval', 'source');
    await expect(page.getByTestId('organise-once-subject')).toHaveAttribute('data-code', 'source');
    await expect(page.getByTestId('organise-once-subject')).toContainText('This source');
    await expect(page.locator('#once-ceiling')).toHaveValue('1.00');
    await expect(page.getByTestId('organise-approve-form')).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'Ask once for this source', testInfo);
  });

  await test.step('approving gives an approval for this source naming organising, and starts the run under it', async () => {
    await page.getByRole('button', { name: 'Approve for this source and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    await expect(run(page)).toHaveAttribute('data-phase', 'ended', { timeout: 45_000 });
    await expect(run(page)).toHaveAttribute('data-stop', 'finished');
    await expect(page.getByTestId('organise-run-approval')).toHaveAttribute('data-run-approval', 'false');
    const job = await get(request, `/v1/jobs/${new URL(page.url()).searchParams.get('run')}`);
    consentId = job.result.consentId;
    const approval = (await consents(request)).find(c => c.id === consentId)!;
    expect(approval).toMatchObject({ mode: 'once', state: 'in_force', ceilingUsd: 1, subject: { kind: 'source', id: sourceId } });
    expect(approval.tasks).toEqual([expect.objectContaining({ task: 'organise', tier: 'small' })]);
  });

  await test.step('the page then starts with the approval’s line, and a later run starts under it without asking', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'once');
    const line = page.getByTestId('organise-consent-line');
    await expect(line).toHaveAttribute('data-consent', consentId);
    await expect(page.getByTestId('organise-under-once')).toContainText('This source');
    await expect(page.getByTestId('organise-again-offers')).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'organising under an approval for this source', testInfo);
    await page.locator('#standing-scope').selectOption('all');
    await page.getByTestId('organise-start-form').getByRole('button', { name: 'Start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    await expect(run(page)).toHaveAttribute('data-phase', 'ended', { timeout: 45_000 });
    await expect(run(page)).toHaveAttribute('data-stop', 'finished');
    const job = await get(request, `/v1/jobs/${new URL(page.url()).searchParams.get('run')}`);
    expect(job.result.consentId).toBe(consentId);
    expect((await consents(request)).find(c => c.id === consentId)?.state, 'an approval for a source does not end with a run').toBe('in_force');
  });

  await test.step('Withdraw on the organising page ends it at once; the page asks every time again', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await page.getByTestId('organise-withdraw-form').getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/ai/organise\\?source=${sourceId}&withdrawn=`), { timeout: 30_000 });
    await expect(page.getByTestId('organise-withdrawn')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'every_request');
    expect((await consents(request)).find(c => c.id === consentId)?.endReason).toBe('withdrawn');
  });
});

test('an approval that does not name organising: the page offers to approve again with it added, which replaces it', async ({ page, request }, testInfo) => {
  const sourceId = await newSource(request, 'Organise again', ['Nu']);
  const old = await findOnlyApproval(request, sourceId);

  await test.step('AI spending: the approval’s card offers to approve it again with organising added', async () => {
    await page.goto(web('/settings/ai'));
    const card = page.locator(`[data-testid="ai-approval"][data-consent="${old.id}"]`);
    await expect(card.getByTestId('ai-approval-organise-again')).toHaveAttribute('href', `/settings/ai/approvals/${old.id}#organise-again`);
    await expect(page.locator('[data-testid="ai-approval"][data-state="in_force"]').getByTestId('ai-approval-organise-again')).toHaveCount(1);
  });

  await test.step('the organising page says the approval does not cover organising, with the way to add it', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'every_request');
    const offer = page.getByTestId('organise-again-offer');
    await expect(offer).toHaveAttribute('data-consent', old.id);
    await expect(offer).toContainText('not organising, so it does not cover organising');
    await expectNoSeriousAxeFindings(page, 'organising with an approval that does not name it', testInfo);
    await offer.getByRole('link', { name: 'Approve again with organising added' }).click();
  });

  await test.step('the approval’s page: the same terms, organising’s model, and no password for an approval to ask once', async () => {
    await expect(page).toHaveURL(new RegExp(`/settings/ai/approvals/${old.id}\\?back=.+#organise-again$`));
    const section = page.getByTestId('organise-again');
    await expect(section.getByRole('heading', { name: 'Approve again with organising added' })).toBeVisible();
    await expect(page.getByTestId('organise-again-terms')).toContainText('Finding decisions');
    await expect(page.getByTestId('organise-again-limit')).toContainText('$2.00, counted again from nothing');
    await expect(page.locator('#organise-again-tier')).toHaveValue('small');
    await expect(page.locator('#organise-again-current')).toHaveCount(0);
    await expect(section.getByRole('link', { name: 'Back to organising' })).toHaveAttribute('href', `/ai/organise?source=${sourceId}`);
    await expectNoSeriousAxeFindings(page, 'An AI approval, approve again with organising added', testInfo);
  });

  await test.step('approving again goes back to organising, under a new approval with the same terms plus organising', async () => {
    await page.getByTestId('organise-again-form').getByRole('button', { name: 'Approve again with organising added', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/ai/organise\\?source=${sourceId}&approved=again#approved-again$`), { timeout: 30_000 });
    await expect(page.getByTestId('organise-approved-again')).toBeVisible();
    await expect(page.getByTestId('organise-again-offers')).toHaveCount(0);
    const line = page.getByTestId('organise-consent-line');
    await expect(line).toContainText('Organising');
    const list = await consents(request);
    const added = list.find(c => c.replacesConsentId === old.id)!;
    expect(added).toMatchObject({ mode: 'once', state: 'in_force', ceilingUsd: 2, expiresAt: old.expiresAt, subject: { kind: 'source', id: sourceId } });
    expect(added.tasks.map(t => `${t.task}:${t.tier}`)).toEqual(['find_decisions:mid', 'organise:small']);
    await expect(line).toHaveAttribute('data-consent', added.id);
    expect(list.find(c => c.id === old.id)).toMatchObject({ state: 'ended', endReason: 'replaced' });
  });
});

test('Check before it is sent: approving this source for finding decisions keeps what its approval names for organising', async ({ page, request }) => {
  const sourceId = await newSource(request, 'Organise kept', ['Sigma']);
  const old: Consent = await post(request, '/v1/ai/consents', {
    mode: 'once', subject: { kind: 'source', id: sourceId }, provider: 'anthropic', tasks: [{ task: 'organise', tier: 'small' }], ceilingUsd: 1,
  });
  await page.goto(web(`/ai/check/${sourceId}?mode=once`));
  await expect(page.getByTestId('ai-approve-keeps-other')).toContainText('Organising');
  const form = page.getByTestId('ai-run-form');
  await expect(form).toHaveAttribute('data-intent', 'approve');
  await form.getByRole('button', { name: 'Approve and find decisions', exact: true }).click();
  await expect(page.getByTestId('ai-result')).toBeVisible({ timeout: 30_000 });
  const list = await consents(request);
  const added = list.find(c => c.replacesConsentId === old.id)!;
  expect(added, 'the new approval replaces the one that named organising').toBeTruthy();
  const named = added.tasks.map(t => `${t.task}:${t.tier}`);
  expect(named).toContain('organise:small');
  expect(named.some(t => t.startsWith('find_decisions:'))).toBe(true);
  expect(list.find(c => c.id === old.id)).toMatchObject({ state: 'ended', endReason: 'replaced' });
});

/** A context without JavaScript, at a phone's width, against the clean install. */
async function phoneWithoutScript(browser: Browser) {
  return browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
}

/** Without JavaScript nothing refreshes the run's page: "Check again" until the run has ended. */
async function untilEnded(page: Page) {
  await expect.poll(async () => {
    const check = page.getByTestId('organise-run-check');
    if (await check.count()) await check.click();
    return run(page).getAttribute('data-phase');
  }, { timeout: 60_000, intervals: [1_000] }).toBe('ended');
}

test('without JavaScript, on a 360 px phone: every button is a link, and a batch’s run starts from its page', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const d = seed!;
  const context = await phoneWithoutScript(browser);
  const page = await context.newPage();
  try {
    await page.goto(web(`/sources/${d.inBoth}/read`));
    await expectSoundLayout(page, 'the Reader with “Suggest labels and folders” on a phone');
    await page.getByTestId('reader-organise').click();
    await expect(page).toHaveURL(new RegExp(`/ai/organise\\?source=${d.inBoth}$`));

    await page.goto(web(`/sources/${d.unfiled}/read?review=${d.batchId}`));
    await expectSoundLayout(page, 'the review walk with “Suggest labels and folders” on a phone');
    await expect(page.getByTestId('review-organise')).toHaveAttribute('href', `/ai/organise?source=${d.unfiled}&mode=every_request`);

    await page.goto(web(`/files?project=${d.projectId}`));
    await expectSoundLayout(page, 'a project with “Suggest labels and folders” on a phone');
    await page.getByTestId('files-organise').click();
    await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', `project:${d.projectId}`);
    await expectSoundLayout(page, 'organising a project on a phone');

    // The batch's source has not been organised yet: one run over what the batch brought in, approved without script.
    await page.goto(web(`/imports/library/${d.batchId}`));
    await expect(page.getByTestId('batch-organise-pending')).toHaveText('1 source brought in has passages not organised yet.');
    await expectSoundLayout(page, 'an import batch with “Suggest labels and folders” on a phone');
    await page.getByTestId('batch-organise').click();
    await expect(page.getByTestId('organise-list')).toHaveAttribute('data-from', `import_batch:${d.batchId}`);
    await expect(page.getByTestId('organise-once-sources')).toHaveAttribute('data-count', '1');
    await expectSoundLayout(page, 'organising an import batch on a phone');
    await page.getByRole('button', { name: 'Approve and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    await untilEnded(page);
    await expect(page.getByTestId('organise-run-suggestions')).toHaveAttribute('data-stored', '1');
    await expectSoundLayout(page, 'a batch’s organising run on a phone');

    // Then the batch's count, on its page and in the review walk, has nothing left to organise.
    await page.goto(web(`/imports/library/${d.batchId}`));
    await expect(page.getByTestId('batch-organise-pending')).toHaveText('No source brought in has passages not organised yet. 1 with nothing new.');
    await page.goto(web(`/sources/${d.unfiled}/read?review=${d.batchId}`));
    await expect(page.getByTestId('review-organise-pending')).toHaveAttribute('data-nothing-new', '1');
    await expect(page.getByTestId('review-organise-pending')).toHaveAttribute('data-sources', '0');
    await expectSoundLayout(page, 'the review walk with its batch’s count on a phone');
  } finally {
    await context.close();
  }

  // axe runs as a script in the page: the same pages at the same width, with JavaScript.
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const withScript = await phone.newPage();
  try {
    for (const [path, what] of [
      [`/sources/${d.inBoth}/read`, 'the Reader with “Suggest labels and folders” on a phone'],
      [`/files?project=${d.projectId}&folder=${d.folderId}`, 'a folder with “Suggest labels and folders” on a phone'],
      [`/ai/organise?from=folder:${d.folderId}`, 'organising a folder on a phone'],
      [`/imports/library/${d.batchId}`, 'an import batch with “Suggest labels and folders” on a phone'],
      [`/sources/${d.unfiled}/read?review=${d.batchId}`, 'the review walk on a phone'],
    ] as const) {
      await withScript.goto(web(path));
      await expectNoSeriousAxeFindings(withScript, what, testInfo);
    }
  } finally {
    await phone.close();
  }
});

test('without JavaScript, on a 360 px phone: approving this source and its line, Withdraw, and approving again with organising added', async ({ browser, request }, testInfo) => {
  test.setTimeout(240_000); // two journeys without JavaScript, and axe on four screens
  const approved = await newSource(request, 'Organise no script source', ['Omicron']);
  const again = await newSource(request, 'Organise no script again', ['Pi']);
  const old = await findOnlyApproval(request, again);
  const context = await phoneWithoutScript(browser);
  const page = await context.newPage();
  // axe runs as a script in the page: the same screens at the same width, with JavaScript.
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const withScript = await phone.newPage();
  try {
    // Ask once for this source: approve and start, then the approval's line, then Withdraw.
    await page.goto(web(`/ai/organise?source=${approved}&mode=once&approval=source`));
    await expectSoundLayout(page, 'Ask once for this source on a phone');
    await page.getByRole('button', { name: 'Approve for this source and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    await untilEnded(page);
    await page.goto(web(`/ai/organise?source=${approved}`));
    await expect(page.getByTestId('organise-under-once')).toBeVisible();
    await expectSoundLayout(page, 'organising under an approval for this source on a phone');
    await page.getByTestId('organise-withdraw-form').getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page.getByTestId('organise-withdrawn')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('organise-under-once')).toHaveCount(0);

    // Approve again with organising added: the offer, the approval's page, and back.
    await page.goto(web(`/ai/organise?source=${again}`));
    await expect(page.getByTestId('organise-again-offer')).toHaveAttribute('data-consent', old.id);
    await expectSoundLayout(page, 'organising with an approval that does not name it, on a phone');
    await page.getByTestId('organise-again-offer').getByRole('link', { name: 'Approve again with organising added' }).click();
    await expect(page.getByTestId('organise-again-form')).toBeVisible();
    await expectSoundLayout(page, 'approve again with organising added on a phone');
    await page.getByTestId('organise-again-form').getByRole('button', { name: 'Approve again with organising added', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/ai/organise\\?source=${again}&approved=again#approved-again$`), { timeout: 30_000 });
    await expect(page.getByTestId('organise-approved-again')).toBeVisible();
    await expect(page.getByTestId('organise-under-once')).toBeVisible();

    await withScript.goto(web(`/ai/organise?source=${approved}&mode=once&approval=source&scope=all`));
    await expect(withScript.getByTestId('organise-approve-source-form')).toBeVisible();
    await expectNoSeriousAxeFindings(withScript, 'Ask once for this source on a phone', testInfo);
    await withScript.goto(web(`/ai/organise?source=${again}`));
    await expect(withScript.getByTestId('organise-under-once')).toBeVisible();
    await expectNoSeriousAxeFindings(withScript, 'organising under an approval for this source on a phone', testInfo);
    const another = await newSource(request, 'Organise phone again', ['Rho']);
    const find = await findOnlyApproval(request, another);
    await withScript.goto(web(`/ai/organise?source=${another}`));
    await expect(withScript.getByTestId('organise-again-offer')).toBeVisible();
    await expectNoSeriousAxeFindings(withScript, 'organising with an approval that does not name it, on a phone', testInfo);
    await withScript.goto(web(`/settings/ai/approvals/${find.id}?back=${encodeURIComponent(`/ai/organise?source=${another}`)}`));
    await expect(withScript.getByTestId('organise-again-form')).toBeVisible();
    await expectNoSeriousAxeFindings(withScript, 'approve again with organising added on a phone', testInfo);
  } finally {
    await context.close();
    await phone.close();
  }
});

test('with AI off (the suite’s own install): no count and no button', async ({ page }) => {
  const api = await requests.newContext({ baseURL: `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}` });
  try {
    expect((await (await api.get('/v1/me')).json()).aiEnabled, 'the suite’s own install runs with AI off').toBe(false);
    const r = await api.post('/v1/sources', {
      data: { title: `Loose with AI off ${runId}`, kind: 'paste', content: `Notes ${runId}\n\nNobody asked AI about this one.\n` },
    });
    expect(r.status(), await r.text()).toBe(201);
  } finally {
    await api.dispose();
  }
  await page.goto('/files?view=unfiled');
  await expect(page.getByTestId('files-list')).toBeVisible();
  await expect(page.getByTestId('files-organise-pending')).toHaveCount(0);
  await expect(page.getByTestId('files-organise')).toHaveCount(0);
});
