import { request, type Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { expectNoSeriousAxeFindings, SCREEN_SIZES, sizeOptions } from './screens';
import { untracedAgent, type ApiCaller } from './untraced-agent';

// Labels in the reading view (ADR-0015 §6, sketch 11), against the real built API and web app (local-owner, a
// person with authority): from 1920 px a topic pane under the folder pane lists the topics, tags and mentions on the
// source and on its passages, each leading to its label and its passage; "Label" in the selection bar opens "Label
// this passage", which takes a label from the list or makes a new tag in place, also without JavaScript.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function post<T = { id: string }>(api: ApiCaller, path: string, data: unknown): Promise<T> {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

const marked = 'We move the night shift to the east quay.';
const crane = 'The crane needs a new operator.';
const training = 'who trains the new operator?';
const depot = 'I will ask the depot.';
const content = [
  `Harbour plan (${runId})`,
  '',
  `Owner: ${marked}`,
  `Assistant: Noted. ${crane}`,
  `Owner: Open question: ${training}`,
  `Assistant: ${depot}`,
  '',
].join('\n');
const span = (text: string) => {
  const start = content.indexOf(text);
  return { start, end: start + text.length, param: `${start}-${start + text.length}` };
};

type Seed = {
  sourceId: string;
  revisionId: string;
  evidenceId: string;
  looseId: string;
  topic: { id: string; name: string };
  narrower: { id: string; name: string };
  craneTag: { id: string; name: string };
  trainingTag: { id: string; name: string };
  staffing: { id: string; name: string; synonym: string };
};

async function makeSeed(): Promise<Seed> {
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const source = await post<{ id: string; currentRevision: { id: string } }>(api, '/v1/sources', { title: `Harbour plan ${runId}`, kind: 'paste', content });
    const revisionId = source.currentRevision.id;
    const m = span(marked);
    await post(api, '/v1/records', {
      kind: 'decision', title: `Night shift on the east quay (${runId})`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar: m.start, endChar: m.end }],
    });
    const reading = (await (await api.get(`/v1/sources/${source.id}/reading`)).json()) as { marks: Array<{ evidenceId: string }> };
    // Filed in a folder, so the side column holds the folder pane too.
    const project = await post(api, '/v1/projects', { name: `Harbour ${runId}` });
    const folder = await post(api, '/v1/folders', { projectId: project.id, name: 'Plans' });
    await post(api, '/v1/filing', { sourceIds: [source.id], folderId: folder.id, home: true });

    const topicName = `Quays ${runId}`;
    const topic = await post(api, '/v1/labels', { kind: 'topic', name: topicName });
    const narrowerName = `East quay ${runId}`;
    const narrower = await post(api, '/v1/labels', { kind: 'topic', name: narrowerName, parentLabelId: topic.id });
    const craneName = `crane-${runId}`;
    const craneTag = await post(api, '/v1/labels', { kind: 'tag', name: craneName });
    const trainingName = `training-${runId}`;
    const trainingTag = await post(api, '/v1/labels', { kind: 'tag', name: trainingName });
    const staffingName = `Staffing ${runId}`;
    const synonym = `Rota ${runId}`;
    const staffing = await post(api, '/v1/labels', { kind: 'topic', name: staffingName, synonyms: [synonym] });
    const passage = (text: string) => ({ sourceId: source.id, revisionId, startChar: span(text).start, endChar: span(text).end });
    await post(api, '/v1/assignments', { labelId: topic.id, target: { sourceId: source.id } });
    // On the marked passage (the pane leads to the mark), and on a passage with no mark (the pane picks it).
    await post(api, '/v1/assignments', { labelId: narrower.id, target: passage(marked) });
    await post(api, '/v1/assignments', { labelId: craneTag.id, target: passage(crane) });

    // An agent's suggestion, waiting for a decision.
    const suggested = await post(api, '/v1/labels', { kind: 'tag', name: `suggested-${runId}` });
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    // The token stays out of the trace and the report (untraced-agent.ts).
    const agent = await untracedAgent(apiUrl, { name: `reader labels ${runId}`, scopes: ['read', 'propose'], expiresAt });
    try {
      const made = await post<{ state: string }>(agent, '/v1/assignments', { labelId: suggested.id, target: { sourceId: source.id } });
      expect(made.state).toBe('suggested');
    } finally {
      await agent.dispose();
    }

    // A source in no folder and no project, with a label: the side column holds the topic pane alone.
    const loose = await post(api, '/v1/sources', { title: `Loose harbour note ${runId}`, kind: 'paste', content: `A loose note on the quays (${runId}).` });
    await post(api, '/v1/assignments', { labelId: topic.id, target: { sourceId: loose.id } });

    return {
      sourceId: source.id, revisionId, evidenceId: reading.marks[0]!.evidenceId, looseId: loose.id,
      topic: { id: topic.id, name: topicName }, narrower: { id: narrower.id, name: narrowerName },
      craneTag: { id: craneTag.id, name: craneName }, trainingTag: { id: trainingTag.id, name: trainingName },
      staffing: { id: staffing.id, name: staffingName, synonym },
    };
  } finally {
    await api.dispose();
  }
}

let seeded: Promise<Seed> | undefined;
const seed = () => (seeded ??= makeSeed());

type Assignment = { label: { id: string }; target: string; revisionId: string | null; startChar: number | null; endChar: number | null; state: string };
async function assignmentsOn(sourceId: string): Promise<Assignment[]> {
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    return (await (await api.get(`/v1/assignments?sourceId=${sourceId}`)).json()) as Assignment[];
  } finally {
    await api.dispose();
  }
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

const pane = (page: Page) => page.getByTestId('reader-topics');
const entry = (page: Page, labelId: string) => pane(page).locator(`[data-testid="reader-topic"][data-label="${labelId}"]`);

test.describe('at 1920 px', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test('the topic pane lists the topic on the source and the labels on its passages, under the folder pane, with working links', async ({ page }, testInfo) => {
    const d = await seed();
    const read = `/sources/${d.sourceId}/read`;
    await page.goto(read);
    const side = page.getByTestId('reader-side');
    await expect(side.getByTestId('reader-place')).toBeVisible();
    await expect(side.getByTestId('reader-topics')).toBeVisible();
    await expect(pane(page).getByRole('heading', { level: 2 })).toHaveText('Topics and tags');

    // One column beside the text: the folder pane first, the topic pane under it; the text keeps its measure.
    const [placeBox, topicsBox, textBox] = await Promise.all([
      page.getByTestId('reader-place').boundingBox(), pane(page).boundingBox(), page.getByTestId('reading-text').boundingBox(),
    ]);
    expect(topicsBox!.y).toBeGreaterThan(placeBox!.y);
    expect(Math.abs(topicsBox!.x - placeBox!.x)).toBeLessThanOrEqual(1);
    expect(topicsBox!.x + topicsBox!.width).toBeLessThanOrEqual(textBox!.x);

    // Grouped by kind: the topics (on the source, and the narrower one on the marked passage), then the tags.
    const groups = pane(page).getByTestId('reader-topic-group');
    await expect(groups.first()).toHaveAttribute('data-label-kind', 'topic');
    await expect(pane(page).locator('[data-label-kind="tag"]')).toBeVisible();
    const topic = entry(page, d.topic.id);
    await expect(topic.getByTestId('reader-topic-source')).toHaveText('On this source');
    await expect(topic.getByTestId('reader-topic-passage')).toHaveCount(0);
    const narrower = entry(page, d.narrower.id);
    await expect(narrower.getByTestId('reader-topic-source')).toHaveCount(0);
    const onMark = narrower.getByTestId('reader-topic-passage');
    await expect(onMark).toHaveText(`On a passage: “${marked}”`);
    // A mark covers it: the link is the mark's own anchor.
    await expect(onMark).toHaveAttribute('href', `${read}?mark=${d.evidenceId}#mark-${d.evidenceId}`);
    const onText = entry(page, d.craneTag.id).getByTestId('reader-topic-passage');
    await expect(onText).toHaveText(`On a passage: “${crane}”`);
    // No mark on it: the link picks the passage, as the label's own page does.
    await expect(onText).toHaveAttribute('href', `${read}?select=${span(crane).param}#new-mark`);
    const waiting = page.getByTestId('reader-topics-waiting');
    await expect(waiting).toHaveText('1 suggestion waiting');
    // The labels are in the Reader's own Details now (ADR-0023 §5), fold "Labels".
    await expect(waiting).toHaveAttribute('href', `/sources/${d.sourceId}/read?panel=details&fold=labels#labels`);
    await expectNoSeriousAxeFindings(page, 'the reading view with its topic pane at 1920 px', testInfo);

    // Each label leads to its page; each passage to its place in the text.
    await topic.getByRole('link', { name: d.topic.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/labels/${d.topic.id}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(d.topic.name);
    await page.goto(read);
    await onMark.click();
    await expect(page.getByTestId('mark-card').locator('blockquote')).toHaveText(marked);
    await page.goto(read);
    await onText.click();
    await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(crane);
    await page.goto(read);
    await waiting.click();
    await expect(page).toHaveURL(new RegExp(`/sources/${d.sourceId}/read\\?panel=details&fold=labels#labels$`));
    await expect(page.getByTestId('source-labels').getByTestId('label-suggestion')).toHaveCount(1);
  });

  test('a source in no folder or project, with a label: the column holds the topic pane alone, still beside the text', async ({ page }) => {
    const d = await seed();
    await page.goto(`/sources/${d.looseId}/read`);
    await expect(page.getByTestId('reader-crumbs')).toContainText('Files and folders › Not in a folder yet › ');
    await expect(page.getByTestId('reader-place')).toHaveCount(0);
    await expect(entry(page, d.topic.id).getByTestId('reader-topic-source')).toHaveText('On this source');
    const [topicsBox, textBox] = await Promise.all([pane(page).boundingBox(), page.getByTestId('reading-text').boundingBox()]);
    expect(topicsBox!.x + topicsBox!.width).toBeLessThanOrEqual(textBox!.x);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(scroll, 'no sideways scroll').toBeLessThanOrEqual(0);
  });

  test('select words, press "Label", choose an existing tag: it is on that passage, and the pane shows it', async ({ page }) => {
    const d = await seed();
    await page.goto(`/sources/${d.sourceId}/read`);
    await expect(page.getByTestId('reader')).toBeVisible();
    await selectText(page, training);
    const bar = page.getByTestId('select-to-mark');
    await expect(bar).toBeVisible();
    await bar.getByRole('link', { name: 'Label', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`select=${span(training).param}&label=1#new-label$`));
    const card = page.getByTestId('new-label');
    await expect(card.getByRole('heading', { level: 2 })).toHaveText('Label this passage');
    await expect(card.locator('blockquote')).toHaveText(training);
    await expect(page.getByTestId('new-mark')).toHaveCount(0);
    // The list offers the 100 most used labels; any other is added by typing its name, which is what this does.

    await card.getByLabel('Topic, tag or mention').fill(d.trainingTag.name);
    await card.getByRole('button', { name: 'Add label' }).click();
    await expect(page).toHaveURL(/notice=passage-labelled#reader-head$/);
    await expect(page.getByTestId('notice')).toHaveText('Label added to the passage. The source itself did not change.');
    await expect(page.getByTestId('new-label')).toHaveCount(0);
    await expect(entry(page, d.trainingTag.id).getByTestId('reader-topic-passage')).toHaveText(`On a passage: “${training}”`);

    const on = (await assignmentsOn(d.sourceId)).filter(a => a.label.id === d.trainingTag.id);
    expect(on).toEqual([
      expect.objectContaining({ target: 'passage', revisionId: d.revisionId, startChar: span(training).start, endChar: span(training).end, state: 'confirmed' }),
    ]);
  });

  test('a new tag made in place; a name that matches nothing and a passage outside the text are refused in plain words', async ({ page }) => {
    const d = await seed();
    const name = `depot-${runId}`;
    await page.goto(`/sources/${d.sourceId}/read`);
    await expect(page.getByTestId('reader')).toBeVisible();
    await selectText(page, depot);
    await page.getByTestId('select-to-mark').getByRole('link', { name: 'Label', exact: true }).click();
    const card = page.getByTestId('new-label');
    await expect(card.locator('blockquote')).toHaveText(depot);

    await card.getByLabel('Topic, tag or mention').fill(`nothing-like-it-${runId}`);
    await card.getByRole('button', { name: 'Add label' }).click();
    await expect(card.getByTestId('problem')).toContainText(`No label is called “nothing-like-it-${runId}”`);

    // A passage that is not in this version (the form changed under it): the API's refusal, in plain words.
    await page.locator('[data-testid="new-label-form"] input[name="startChar"]').evaluate((el, at) => {
      (el as HTMLInputElement).value = String(at);
    }, content.length + 1);
    await page.locator('[data-testid="new-label-form"] input[name="endChar"]').evaluate((el, at) => {
      (el as HTMLInputElement).value = String(at);
    }, content.length + 5);
    await card.getByLabel('Topic, tag or mention').fill(d.trainingTag.name);
    await card.getByRole('button', { name: 'Add label' }).click();
    const problem = card.getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'passage_out_of_range');
    await expect(problem).toContainText('That passage is not in this version of the source.');

    await page.reload();
    await page.getByTestId('new-label').getByLabel('Topic, tag or mention').fill(name);
    await page.getByTestId('new-label').getByRole('button', { name: 'Create as a new tag' }).click();
    await expect(page).toHaveURL(/notice=tag-created-passage-labelled#reader-head$/);
    await expect(page.getByTestId('notice')).toHaveText('New tag created and added to the passage. The source itself did not change.');
    const made = pane(page).getByTestId('reader-topic').filter({ has: page.getByRole('link', { name, exact: true }) });
    await expect(made.getByTestId('reader-topic-passage')).toHaveText(`On a passage: “${depot}”`);
    const tags = (await assignmentsOn(d.sourceId)).filter(a => a.target === 'passage' && a.startChar === span(depot).start);
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatchObject({ endChar: span(depot).end, state: 'confirmed' });
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('"Label this passage" works from the address alone, by a synonym, and keeps the marks filter', async ({ page }) => {
    const d = await seed();
    const read = `/sources/${d.sourceId}/read`;
    await page.goto(`${read}?show=decision&select=${span(crane).param}&label=1#new-label`);
    const card = page.getByTestId('new-label');
    await expect(card.locator('blockquote')).toHaveText(crane);
    await expect(card.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', `${read}?show=decision`);
    await card.getByLabel('Topic, tag or mention').fill(d.staffing.synonym.toUpperCase());
    await card.getByRole('button', { name: 'Add label' }).click();
    await expect(page).toHaveURL(new RegExp(`${read}\\?show=decision&notice=passage-labelled#reader-head$`));
    await expect(page.getByTestId('notice')).toHaveText('Label added to the passage. The source itself did not change.');
    const on = (await assignmentsOn(d.sourceId)).filter(a => a.label.id === d.staffing.id);
    expect(on).toEqual([expect.objectContaining({ target: 'passage', startChar: span(crane).start, endChar: span(crane).end, state: 'confirmed' })]);
  });
});

test.describe('below 1920 px', () => {
  test('the side column is hidden; the label card still opens, as a sheet on a phone', async ({ page }) => {
    const d = await seed();
    const read = `/sources/${d.sourceId}/read`;
    for (const width of [1919, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(read);
      await expect(page.getByTestId('reader-topics'), `${width} px`).toBeHidden();
      await expect(page.getByTestId('reader-place'), `${width} px`).toBeHidden();
    }
    // A phone: the card is a bottom sheet on the foot of the screen (there is no menu bar there any more, ADR-0023
    // §2); the menu button in the top bar is clear of it, above it (WCAG 2.4.11; measured without its entry animation).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${read}?select=${span(depot).param}&label=1#new-label`);
    const card = page.getByTestId('new-label');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('reader-topics')).toBeHidden();
    // The card is in the Reader's panel, and the panel is the sheet (the New look: one panel of three parts).
    const box = (await page.getByTestId('reader-panel').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390.5);
    expect(Math.abs(box.y + box.height - 844)).toBeLessThanOrEqual(1.5);
    const menuButton = (await page.getByTestId('menu-open').boundingBox())!;
    expect(menuButton.y + menuButton.height, 'the menu button is above the sheet').toBeLessThanOrEqual(box.y);
    expect(menuButton.y, 'the menu button is in the window').toBeGreaterThanOrEqual(0);
  });
});

// The open card is a sheet over the page below 1200 px, so it is not one of SCREEN_PAGES (whose check wants the
// page's heading uncovered). Here: no sideways scroll, the card inside the window, 44 px controls on touch screens,
// and no serious axe finding, at the narrow sizes, 200% zoom and 1920 px.
const CARD_SIZES = [
  '320×568 phone portrait', '568×320 phone landscape', '390×844 phone portrait', '1280×720 at 200% zoom', '1920×1080 at 200% zoom', '1920×1080 desktop',
];
for (const size of SCREEN_SIZES.filter(s => CARD_SIZES.includes(s.name))) {
  test.describe(`the "Label this passage" card at ${size.name}`, () => {
    test.use(sizeOptions(size));

    test(`lays out at ${size.name}`, async ({ page }, testInfo) => {
      const d = await seed();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`/sources/${d.sourceId}/read?select=${span(training).param}&label=1#new-label`);
      const card = page.getByTestId('new-label');
      await expect(card.locator('blockquote')).toHaveText(training);
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll, 'no sideways scroll').toBeLessThanOrEqual(widths.client);
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(-0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(widths.client + 0.5);
      if (size.touch) {
        for (const control of [
          card.getByRole('button', { name: 'Add label' }),
          card.getByRole('button', { name: 'Create as a new tag' }),
          card.getByLabel('Topic, tag or mention'),
          card.getByRole('link', { name: 'Cancel' }),
        ]) {
          expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
      }
      await expectNoSeriousAxeFindings(page, `the "Label this passage" card at ${size.name}`, testInfo);
    });
  });
}
