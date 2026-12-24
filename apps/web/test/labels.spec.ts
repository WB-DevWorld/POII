import { readFileSync } from 'node:fs';
import { request, type APIRequestContext, type Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { untracedAgent, type ApiCaller } from './untraced-agent';

// Topics, tags and mentions (ADR-0015 §6), against the real built API and web app: a topic tree made on /labels, a
// filter that finds a synonym, a tag made a topic and moved, a merge that says what moves first, refusals in plain
// words, archiving, the SKOS download, an agent's suggestions confirmed and rejected (a rejected one does not come
// back), and the labels panel on a source's page.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

type Label = { id: string; name: string; kind: string; synonyms: string[]; mergedIntoLabelId: string | null; parentLabelId: string | null };

async function owner(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: apiUrl });
}

async function post<T = { id: string }>(api: ApiCaller, path: string, data: unknown): Promise<T> {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

/** A label of this run, by kind and exact name, as the API has it now. */
async function findLabel(kind: string, name: string): Promise<Label> {
  const api = await owner();
  try {
    const list = (await (await api.get(`/v1/labels?kind=${kind}&q=${encodeURIComponent(name)}&archived=true`)).json()) as Label[];
    const found = list.find(l => l.name === name);
    expect(found, `${kind} “${name}” exists`).toBeTruthy();
    return found!;
  } finally {
    await api.dispose();
  }
}

/** Opens one of the page's disclosures (New topic, New tag, New mention) and returns it. */
async function tool(page: Page, testId: string) {
  const box = page.getByTestId(testId);
  if ((await box.getAttribute('open')) === null) await box.locator('summary').click();
  await expect(box).toHaveAttribute('open', '');
  return box;
}

async function createTopic(page: Page, name: string, under?: string, synonyms?: string) {
  const box = await tool(page, 'new-topic');
  await box.getByLabel('Name').fill(name);
  if (under) await box.getByLabel('Under').selectOption({ label: under });
  if (synonyms) await box.getByLabel('Synonyms (optional, one per line)').fill(synonyms);
  await box.getByRole('button', { name: 'Create topic' }).click();
  await expect(page).toHaveURL(/notice=label-created/);
  await expect(page.getByTestId('topics').getByRole('link', { name, exact: true })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

const energy = `Energy ${runId}`;
const solar = `Solar ${runId}`;
const synonym = `Photovoltaic ${runId}`;
const promoted = `solar-panels ${runId}`;

test('a topic tree, a filter that finds a synonym, a tag made a topic and moved, and refusals in plain words', async ({ page }) => {
  await page.goto('/labels');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Topics and tags');

  await createTopic(page, energy);
  await expect(page.getByTestId('notice')).toHaveText('Label created.');
  await createTopic(page, solar, energy, `${synonym}\nPV ${runId}`);
  const [e, s] = [await findLabel('topic', energy), await findLabel('topic', solar)];
  expect(s.parentLabelId).toBe(e.id);
  expect(s.synonyms).toEqual([synonym, `PV ${runId}`]);
  // The tree: Solar nested under Energy, with its synonyms shown.
  const solarRow = page.locator(`#label-${e.id} #label-${s.id}`);
  await expect(solarRow).toBeVisible();
  await expect(solarRow.getByTestId('label-synonyms').first()).toHaveText(`Also: ${synonym}, PV ${runId}`);

  // The filter matches a synonym, ignoring capitals, and says where the topic sits.
  await page.getByLabel('Filter by name or synonym').fill(synonym.toLowerCase());
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(page).toHaveURL(new RegExp(`q=${encodeURIComponent(synonym.toLowerCase()).replace(/%20/g, '\\+')}`));
  await expect(page.getByTestId('labels-filtered')).toContainText('1 label matches');
  await expect(page.getByTestId('topics').getByTestId('label-row')).toHaveCount(1);
  await expect(page.getByTestId('topics').getByTestId('label-row')).toContainText(`Under ${energy}`);
  await page.getByTestId('labels-clear').click();

  // A tag, made a topic, then moved under Solar.
  const newTag = await tool(page, 'new-tag');
  await newTag.getByLabel('Name').fill(promoted);
  await newTag.getByRole('button', { name: 'Create tag' }).click();
  await expect(page).toHaveURL(/notice=label-created/);
  await expect(page.getByTestId('tags').getByRole('link', { name: promoted, exact: true })).toBeVisible();
  await page.getByRole('link', { name: `Change ${promoted}`, exact: true }).click();
  const panel = page.getByTestId('change-panel');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText(`Change “${promoted}”`);
  await panel.getByTestId('label-promote').getByRole('button', { name: 'Make it a topic' }).click();
  await expect(page).toHaveURL(/notice=label-promoted/);
  await expect(page.getByTestId('tags').getByRole('link', { name: promoted, exact: true })).toHaveCount(0);
  await expect(page.getByTestId('topics').getByRole('link', { name: promoted, exact: true })).toBeVisible();
  await panel.getByTestId('label-move').getByLabel('Under').selectOption({ label: `${energy} › ${solar}` });
  await panel.getByTestId('label-move').getByRole('button', { name: 'Move' }).click();
  await expect(page).toHaveURL(/notice=label-moved/);
  const p = await findLabel('topic', promoted);
  await expect(page.locator(`#label-${e.id} #label-${s.id} #label-${p.id}`)).toBeVisible();
  // A topic is never offered a place under itself or its own narrower topics.
  await page.goto(`/labels?change=${e.id}#change`);
  const under = page.getByTestId('label-move').getByLabel('Under');
  await expect(under.locator('option', { hasText: energy })).toHaveCount(0);

  // Rename, synonyms and description.
  const save = page.getByTestId('label-save');
  await save.getByLabel('Description', { exact: true }).fill('Where the power comes from.');
  await save.getByLabel('Synonyms (one per line)', { exact: true }).fill(`Power ${runId}`);
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/notice=label-saved/);
  expect((await findLabel('topic', energy)).synonyms).toEqual([`Power ${runId}`]);

  // Refusals in plain words: a name taken, and a topic merged into one of its own narrower topics.
  await createTopicExpectingProblem(page, energy);
  await expect(page.getByTestId('problem')).toHaveAttribute('data-code', 'label_name_taken');
  await expect(page.getByTestId('problem')).toContainText('A label of this kind with that name already exists');

  await page.goto(`/labels?change=${e.id}&into=${s.id}#merge`);
  await expect(page.getByTestId('merge-confirm')).toContainText(`Merge “${energy}” into “${solar}”?`);
  await page.getByTestId('merge-confirm').getByRole('button', { name: 'Merge', exact: true }).click();
  const problem = page.getByTestId('merge-confirm').getByTestId('problem');
  await expect(problem).toHaveAttribute('data-code', 'label_cycle');
  await expect(problem).toContainText('cannot sit under itself or under one of its own narrower topics');
  expect((await findLabel('topic', energy)).mergedIntoLabelId).toBeNull();
});

async function createTopicExpectingProblem(page: Page, name: string) {
  await page.goto('/labels');
  const box = await tool(page, 'new-topic');
  await box.getByLabel('Name').fill(name);
  await box.getByRole('button', { name: 'Create topic' }).click();
  await expect(box.getByTestId('problem')).toBeVisible();
}

test('merging two tags says what moves first; the old name becomes a synonym and the merged label leads on', async ({ page }) => {
  const api = await owner();
  const from = await post<Label>(api, '/v1/labels', { kind: 'tag', name: `pv ${runId}`, synonyms: [`panels ${runId}`] });
  const into = await post<Label>(api, '/v1/labels', { kind: 'tag', name: `PV modules ${runId}` });
  const source = await post(api, '/v1/sources', { title: `Roof survey ${runId}`, kind: 'paste', content: `Roof survey ${runId}\n\nThe roof faces south.\n` });
  await post(api, '/v1/assignments', { labelId: from.id, target: { sourceId: source.id } });
  await api.dispose();

  await page.goto('/labels');
  await page.getByRole('link', { name: `Change pv ${runId}`, exact: true }).click();
  const merge = page.getByTestId('label-merge');
  await merge.getByRole('combobox').selectOption({ label: `PV modules ${runId}` });
  await merge.getByRole('button', { name: 'Show what moves' }).click();
  await expect(page).toHaveURL(new RegExp(`change=${from.id}&into=${into.id}`));
  const confirm = page.getByTestId('merge-confirm');
  await expect(confirm).toContainText(`Everything “pv ${runId}” is on moves to “PV modules ${runId}”: 1 confirmed label.`);
  await expect(confirm.getByTestId('merge-synonyms')).toHaveText(`“pv ${runId}” and “panels ${runId}” become synonyms of “PV modules ${runId}”.`);
  await expect(confirm).toContainText('A merge cannot be undone.');
  // Nothing has changed yet.
  expect((await findLabel('tag', `pv ${runId}`)).mergedIntoLabelId).toBeNull();

  await confirm.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/labels/${into.id}\\?notice=label-merged$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`PV modules ${runId}`);
  await expect(page.getByTestId('label-synonyms')).toHaveText(`pv ${runId}, panels ${runId}`);
  await expect(page.getByTestId('on-sources')).toContainText(`Roof survey ${runId}`);

  // The merged label stays readable and leads to the one it went into.
  await page.goto(`/labels/${from.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`pv ${runId}`);
  await expect(page.getByTestId('label-merged')).toContainText(`“pv ${runId}” was merged into “PV modules ${runId}”`);
  await page.getByTestId('merged-into').click();
  await expect(page).toHaveURL(new RegExp(`/labels/${into.id}$`));
});

test('archiving hides a label from the lists; unarchiving brings it back', async ({ page }) => {
  const api = await owner();
  const tag = await post<Label>(api, '/v1/labels', { kind: 'tag', name: `old-habit ${runId}` });
  await api.dispose();
  await page.goto(`/labels?change=${tag.id}#change`);
  await page.getByTestId('label-archive').getByRole('button', { name: 'Archive' }).click();
  await expect(page).toHaveURL(/notice=label-archived/);
  await expect(page.getByTestId('tags').getByRole('link', { name: `old-habit ${runId}`, exact: true })).toHaveCount(0);
  await page.getByTestId('show-archived').click();
  const archived = page.getByTestId('archived');
  await expect(archived.getByRole('link', { name: `old-habit ${runId}`, exact: true })).toBeVisible();
  await archived.getByRole('link', { name: `Change old-habit ${runId}`, exact: true }).click();
  await page.getByTestId('label-archive').getByRole('button', { name: 'Unarchive' }).click();
  await expect(page).toHaveURL(/notice=label-unarchived/);
  await expect(page.getByTestId('tags').getByRole('link', { name: `old-habit ${runId}`, exact: true })).toBeVisible();
});

test('the topic tree downloads as SKOS, with names, synonyms and broader topics', async ({ page }) => {
  const [e, s] = [await findLabel('topic', energy), await findLabel('topic', solar)];
  await page.goto('/labels');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('skos-download').click()]);
  expect(download.suggestedFilename()).toBe('poii-topics.ttl');
  const turtle = readFileSync((await download.path())!, 'utf8');
  expect(turtle).toContain('@prefix skos: <http://www.w3.org/2004/02/skos/core#> .');
  expect(turtle).toContain(`<urn:poii:topic:${s.id}> a skos:Concept`);
  expect(turtle).toContain(`skos:prefLabel "${solar}"`);
  expect(turtle).toContain(`skos:altLabel "${synonym}"`);
  expect(turtle).toContain(`skos:broader <urn:poii:topic:${e.id}>`);
  expect(turtle).toContain(`skos:definition "Where the power comes from."`);
});

test('an agent’s suggestions: one confirmed and one rejected on the source page, one confirmed on the label page; a rejected one does not come back', async ({ page }) => {
  const api = await owner();
  const content = `Supplier call ${runId}\n\nOwner: We pay the invoice by the end of the month.\nAssistant: Noted.\n`;
  const source = await post(api, '/v1/sources', { title: `Supplier call ${runId}`, kind: 'paste', content });
  const line = 'We pay the invoice by the end of the month.';
  const startChar = content.indexOf(line);
  const record = await post(api, '/v1/records', {
    kind: 'decision', title: `Invoices paid by month end (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
  });
  const invoices = await post<Label>(api, '/v1/labels', { kind: 'tag', name: `invoices-${runId}` });
  const draft = await post<Label>(api, '/v1/labels', { kind: 'tag', name: `draft-${runId}` });
  const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  await api.dispose();

  // The token stays out of the trace and the report (untraced-agent.ts).
  const agent = await untracedAgent(apiUrl, { name: `labels agent ${runId}`, scopes: ['read', 'propose'], expiresAt });
  try {
    for (const labelId of [invoices.id, draft.id]) {
      const made = await post<{ state: string; madeBy: string }>(agent, '/v1/assignments', { labelId, target: { sourceId: source.id } });
      expect(made).toMatchObject({ state: 'suggested', madeBy: 'agent' });
    }
    await post(agent, '/v1/assignments', { labelId: invoices.id, target: { recordId: record.id } });
    // An agent only suggests: deciding is refused.
    const list = (await (await agent.get(`/v1/assignments?sourceId=${source.id}`)).json()) as Array<{ id: string }>;
    const refused = await agent.patch(`/v1/assignments/${list[0]!.id}`, { data: { state: 'confirmed' } });
    expect(refused.status()).toBe(403);

    await page.goto(`/sources/${source.id}#labels`);
    const panel = page.getByTestId('source-labels');
    await expect(panel.getByTestId('label-suggestion')).toHaveCount(2);
    await expect(panel.getByTestId('label-suggestion').first()).toContainText('Suggested by an agent');
    await panel.getByTestId('label-suggestion').filter({ hasText: `invoices-${runId}` }).getByRole('button', { name: 'Confirm' }).click();
    await expect(page).toHaveURL(/notice=suggestion-confirmed#labels$/);
    await expect(panel.getByTestId('labels-on-source').getByRole('link', { name: `invoices-${runId}`, exact: true })).toBeVisible();
    await panel.getByTestId('label-suggestion').filter({ hasText: `draft-${runId}` }).getByRole('button', { name: 'Reject' }).click();
    await expect(page).toHaveURL(/notice=suggestion-rejected#labels$/);
    await expect(panel.getByTestId('label-suggestion')).toHaveCount(0);
    await expect(panel.getByTestId('labels-rejected')).toContainText(`draft-${runId}`);

    // The rejected suggestion does not come back.
    const again = await agent.post('/v1/assignments', { data: { labelId: draft.id, target: { sourceId: source.id } } });
    expect(again.status()).toBe(409);
    expect((await again.json()).error).toBe('suggestion_rejected');

    // On the label's page: the source it is on, the record's suggestion confirmed there, and the source that carries it.
    await page.goto(`/labels/${invoices.id}`);
    await expect(page.getByTestId('on-sources')).toContainText(`Supplier call ${runId}`);
    const waiting = page.getByTestId('label-waiting');
    await expect(waiting.getByTestId('suggestion')).toHaveCount(1);
    await expect(waiting.getByTestId('suggestion')).toContainText(`Invoices paid by month end (${runId})`);
    await waiting.getByRole('button', { name: 'Confirm' }).click();
    await expect(page).toHaveURL(new RegExp(`/labels/${invoices.id}\\?notice=suggestion-confirmed#waiting$`));
    await expect(page.getByTestId('on-records')).toContainText(`Invoices paid by month end (${runId})`);
    await expect(page.getByTestId('label-sources').getByTestId('carrying-source')).toHaveText([new RegExp(`Supplier call ${runId}`)]);
  } finally {
    await agent.dispose();
  }
});

test('the source page: add a label by a synonym, make a new tag in place, take one off; a passage opens the reading view at it', async ({ page }) => {
  const api = await owner();
  const line = 'The compost heap goes behind the shed.';
  const content = `Garden notes ${runId}\n\n${line}\nWater the beds on Sundays.\n`;
  const source = await post<{ id: string; currentRevision: { id: string } }>(api, '/v1/sources', { title: `Garden notes ${runId}`, kind: 'paste', content });
  const garden = await post<Label>(api, '/v1/labels', { kind: 'topic', name: `Garden ${runId}`, synonyms: [`Allotment ${runId}`] });
  const startChar = content.indexOf(line);
  await post(api, '/v1/assignments', {
    labelId: garden.id, target: { sourceId: source.id, revisionId: source.currentRevision.id, startChar, endChar: startChar + line.length },
  });
  await api.dispose();

  await page.goto(`/sources/${source.id}/read?panel=details&fold=labels`);
  const panel = page.getByTestId('source-labels');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Labels');
  await expect(panel.getByText('No label on this source yet.')).toBeVisible();
  const passages = panel.getByTestId('labels-on-passages');
  await expect(passages.getByTestId('passage-link')).toHaveText(`“${line}”`);
  await expect(passages.getByRole('link', { name: `Garden ${runId}`, exact: true })).toBeVisible();

  // An existing label, chosen by its synonym in other capitals.
  const add = panel.getByTestId('add-label');
  await expect(page.locator('#add-label-choices option[value="Garden ' + runId + '"]')).toHaveCount(1);
  await page.locator('#add-label-input').fill(`allotment ${runId}`);
  await add.getByRole('button', { name: 'Add label' }).click();
  await expect(page).toHaveURL(/notice=label-added#labels$/);
  await expect(panel.getByTestId('labels-on-source').getByRole('link', { name: `Garden ${runId}`, exact: true })).toBeVisible();

  // A new tag, made in place.
  await page.locator('#add-label-input').fill(`compost-${runId}`);
  await add.getByRole('button', { name: 'Create as a new tag' }).click();
  await expect(page).toHaveURL(/notice=tag-created-added#labels$/);
  const compost = panel.getByTestId('labels-on-source').getByTestId('source-label').filter({ hasText: `compost-${runId}` });
  await expect(compost).toContainText('Tag');

  // A name that matches nothing is refused in plain words.
  await page.locator('#add-label-input').fill(`nothing-like-it-${runId}`);
  await add.getByRole('button', { name: 'Add label' }).click();
  await expect(add.getByTestId('problem')).toContainText(`No label is called “nothing-like-it-${runId}”`);

  // Take the tag off again.
  await compost.getByRole('button', { name: `Take off “compost-${runId}”` }).click();
  await expect(page).toHaveURL(/notice=label-removed#labels$/);
  await expect(panel.getByTestId('labels-on-source').getByTestId('source-label')).toHaveCount(1);

  // The passage opens the reading view with that passage picked.
  await passages.getByTestId('passage-link').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?revision=${source.currentRevision.id}&select=${startChar}-${startChar + line.length}#new-mark$`));
  await expect(page.getByTestId('new-mark')).toContainText(line);
});
