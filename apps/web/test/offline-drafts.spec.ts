import type { APIRequestContext, BrowserContext, Page, Request } from '@playwright/test';
import { DRAFTS_DB, DRAFTS_STORE } from '../src/lib/offline-drafts';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// Typed drafts (ADR-0015 §10: "typed drafts stay on the device until they can be sent"), against the real built web
// app and API in Chromium. What a person typed into a form that could not be sent (the device offline, or POII out of
// reach) stays in the browser's IndexedDB, comes back on the same form with a note, and goes once it is sent. Nothing
// is sent on its own, never-send material is never kept, another person never sees it, sign-out clears it, and the
// draft of a deleted item goes. The rules one by one: test/offline-drafts.test.ts.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const WAIT = { timeout: 15_000 };
const PERSON = /^[0-9a-f]{32}$/;

type Kept = { key: string; person: string; item: string | null; fields: Record<string, string>; reason: string };

/** The drafts this browser keeps; empty when there is no database (reading it here never creates it). */
async function draftsOnDevice(page: Page): Promise<Kept[]> {
  return page.evaluate(
    async ({ name, store }) => {
      if (!(await indexedDB.databases()).some(db => db.name === name)) return [];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      try {
        if (!db.objectStoreNames.contains(store)) return [];
        return await new Promise<Kept[]>((resolve, reject) => {
          const all = db.transaction(store).objectStore(store).getAll();
          all.onsuccess = () => resolve(all.result as Kept[]);
          all.onerror = () => reject(all.error);
        });
      } finally {
        db.close();
      }
    },
    { name: DRAFTS_DB, store: DRAFTS_STORE },
  );
}

/** POII's IndexedDB databases, by name. */
async function databases(page: Page): Promise<string[]> {
  return page.evaluate(async () => (await indexedDB.databases()).map(db => db.name ?? '').filter(name => name.startsWith('poii')));
}

/** Everything in the browser's Cache Storage, as text: what the service worker keeps. */
async function cachedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    let out = '';
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) out += `${request.url}\n${await (await cache.match(request))!.text()}\n`;
    }
    return out;
  });
}

/** Every request the page makes, so a test can say none of them carried what was typed. */
function recordRequests(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', request => seen.push(request));
  return seen;
}
const carries = (requests: Request[], text: string) =>
  requests.filter(r => r.url().includes(text) || r.url().includes(encodeURIComponent(text)) || (r.postData() ?? '').includes(text));

/** Every server action fails as a lost connection would: the browser's fetch rejects. */
async function unreachable(context: BrowserContext, on: boolean) {
  if (!on) return context.unrouteAll({ behavior: 'wait' });
  await context.route('**/*', route => (route.request().method() === 'POST' && route.request().headers()['next-action'] ? route.abort('internetdisconnected') : route.fallback()));
}

async function post(request: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as { id: string };
}

/** A source of its own for one test, with a decision awaiting review that quotes one line of it. */
async function sourceWithDecision(request: APIRequestContext, title: string, line: string, { aiAllowed = true } = {}) {
  const content = `${title}\n\nOwner: ${line}\n`;
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content, aiAllowed });
  const startChar = content.indexOf(line);
  const record = await post(request, '/v1/records', {
    kind: 'decision',
    title: `Decided: ${title}`,
    lifecycleStatus: 'decided',
    statedRole: 'owner',
    statementMode: 'quoted',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
  });
  return { sourceId: source.id, recordId: record.id };
}

test('offline, what was typed into a new source stays on this device, comes back on the same form, and goes once the person sends it', async ({ page, context }) => {
  const title = `Typed offline ${Date.now()}`;
  // Unique text too: POII answers a source with the same content as an earlier one with that one.
  const text = `We agreed to keep the reports in the shared folder (${title}).`;
  const requests = recordRequests(page);
  await page.goto('/sources/new');
  await context.setOffline(true);
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Paste text or Markdown').fill(text);
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page.getByTestId('offline-banner')).toContainText('Not sent');
  await expect(page.getByTestId('draft-note')).toHaveText(/^Not sent: this device is offline\. What you typed is kept on this device until you send it\./);
  const kept = await draftsOnDevice(page);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ key: 'source-new', item: null, fields: { title, content: text }, reason: 'not_sent' });
  expect(kept[0]!.person).toMatch(PERSON);
  // Never seen by the service worker or kept with the offline copies.
  expect(await cachedText(page)).not.toContain(title);

  await context.setOffline(false);
  await page.reload();
  await expect(page.getByTestId('draft-note')).toContainText('Not sent yet: what you typed here earlier is kept on this device until you send it.');
  await expect(page.getByLabel('Title')).toHaveValue(title);
  await expect(page.getByLabel('Paste text or Markdown')).toHaveValue(text);
  // Back online, nothing went on its own, and no address ever carried what was typed.
  expect(carries(requests, title)).toEqual([]);

  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=/);
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  // The one request that carried it is the person's own send, in its body, never in an address.
  const sent = carries(requests, title);
  expect(sent.length).toBeGreaterThan(0);
  for (const request of sent) {
    expect(request.method()).toBe('POST');
    expect(request.url()).not.toContain(encodeURIComponent(title));
  }
});

test('POII out of reach: the form says POII did not confirm it and stays as it was; the draft comes back folded open, and goes once sent', async ({ page, context, request }) => {
  const { recordId } = await sourceWithDecision(request, `Drafts out of reach ${Date.now()}`, 'We keep one region for now.');
  const title = 'One region, reviewed every month';
  const body = 'Typed while POII could not be reached.';
  await page.goto(`/records/${recordId}?edit=1`);
  const edit = page.getByRole('form', { name: 'Edit record' });
  await edit.getByLabel('Title').fill(title);
  await edit.getByLabel('Text (optional)').fill(body);
  await edit.getByLabel('Stage').selectOption('implemented');
  await edit.getByLabel('Change note (optional)').fill('Reworded');
  await unreachable(context, true);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByTestId('draft-note')).toHaveText(/^Not confirmed: POII did not answer, so this may or may not have been saved\. What you typed is kept on this device: check before you send it again\./);
  // The form stayed as it was, choices included; no error page.
  await expect(edit.getByLabel('Title')).toHaveValue(title);
  await expect(edit.getByLabel('Stage')).toHaveValue('implemented');
  await expect(page.getByTestId('page-error')).toHaveCount(0);
  const kept = await draftsOnDevice(page);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ key: `record-edit:${recordId}`, item: `record:${recordId}`, fields: { title, body, note: 'Reworded' }, reason: 'unconfirmed' });

  // Typing on brings the kept draft up to date.
  await edit.getByLabel('Change note (optional)').fill('Reworded twice');
  await expect.poll(async () => (await draftsOnDevice(page))[0]?.fields.note, WAIT).toBe('Reworded twice');

  await unreachable(context, false);
  // Later, on the same form: the Edit section opens by itself to show it.
  await page.goto(`/records/${recordId}`);
  await expect(edit.getByTestId('draft-note')).toContainText('Kept on this device: POII did not confirm that what you typed here was saved. Check before you send it again.');
  await expect(edit.getByLabel('Title')).toBeVisible();
  await expect(edit.getByLabel('Title')).toHaveValue(title);
  await expect(edit.getByLabel('Text (optional)')).toHaveValue(body);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(/notice=edited/);
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  await expect(page.getByTestId('draft-note')).toHaveCount(0);
});

test('a kept draft can be removed from the device by the person', async ({ page, context, request }) => {
  const { recordId } = await sourceWithDecision(request, `Drafts removed ${Date.now()}`, 'We review the costs monthly.');
  await page.goto(`/records/${recordId}`);
  const reject = page.getByRole('form', { name: 'Reject record' });
  await context.setOffline(true);
  await reject.getByLabel('Reason').fill('Not what was agreed');
  await reject.getByRole('button', { name: 'Reject' }).click();
  await expect(reject.getByTestId('draft-note')).toHaveAttribute('data-kept', 'kept');
  await context.setOffline(false);
  await reject.getByTestId('draft-remove').click();
  await expect(reject.getByTestId('draft-note')).toHaveText('Removed from this device.');
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  await page.reload();
  await expect(reject.getByTestId('draft-note')).toHaveCount(0);
  await expect(reject.getByLabel('Reason')).toHaveValue('');
});

test('nothing typed about never-send material is kept: a never-send source, and a new source marked "Never send to AI"', async ({ page, context, request }) => {
  const { sourceId } = await sourceWithDecision(request, `Drafts never-send ${Date.now()}`, 'Salaries stay private.', { aiAllowed: false });
  await page.goto(`/sources/${sourceId}/read?panel=details`);
  await page.getByTestId('details-versions-fold').locator('summary').first().click();
  await page.getByTestId('details-add-version').locator('summary').click();
  const revision = page.getByRole('form', { name: 'Add revision' });
  await context.setOffline(true);
  await revision.getByLabel('New content').fill('A new version of the private text');
  await revision.getByRole('button', { name: 'Add revision' }).click();
  await expect(revision.getByTestId('draft-note')).toHaveAttribute('data-kept', 'never_send');
  await expect(revision.getByTestId('draft-note')).toContainText('not kept on this device, because it is never sent to AI');
  await expect(revision.getByLabel('New content')).toHaveValue('A new version of the private text');
  expect(await draftsOnDevice(page)).toEqual([]);
  await context.setOffline(false);

  await page.goto('/sources/new');
  await context.setOffline(true);
  await page.getByLabel('Title').fill('Private notes');
  await page.getByLabel('Paste text or Markdown').fill('Not for any AI.');
  await page.getByLabel('Never send to AI').check();
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page.getByTestId('draft-note')).toHaveAttribute('data-kept', 'never_send');
  expect(await draftsOnDevice(page)).toEqual([]);
  await context.setOffline(false);
});

test("drafts are one person's: another person's go before anything is shown", async ({ page }) => {
  await page.goto('/home');
  // A draft kept on this device for someone else (another person key), in the store's own format.
  await page.evaluate(
    ({ name, store }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(store, { keyPath: 'key' });
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const fields = { title: 'Someone else typed this', content: 'Theirs' };
          const write = db.transaction(store, 'readwrite');
          write.objectStore(store).put({ v: 1, key: 'source-new', person: 'c'.repeat(32), item: null, fields, savedAt: Date.now(), bytes: 60, reason: 'not_sent' });
          write.oncomplete = () => {
            db.close();
            resolve();
          };
          write.onerror = () => reject(write.error);
        };
      }),
    { name: DRAFTS_DB, store: DRAFTS_STORE },
  );
  await page.goto('/sources/new');
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  await expect(page.getByLabel('Title')).toHaveValue('');
  await expect(page.getByTestId('draft-note')).toHaveCount(0);
});

test("a draft goes when its item is deleted: at once when deleted here, and when POII next loads when deleted elsewhere", async ({ page, context, request }) => {
  const keepNote = async (recordId: string) => {
    await page.goto(`/records/${recordId}`);
    const stage = page.getByRole('form', { name: 'Change stage' });
    await context.setOffline(true);
    await stage.getByLabel('Note (optional)').fill('Built last week');
    await stage.getByRole('button', { name: 'Set stage' }).click();
    await expect(stage.getByTestId('draft-note')).toHaveAttribute('data-kept', 'kept');
    await context.setOffline(false);
    expect((await draftsOnDevice(page)).map(d => d.key)).toContain(`record-stage:${recordId}`);
  };

  // Here: the deletion leads to a page that checks at once.
  const here = await sourceWithDecision(request, `Drafts deleted here ${Date.now()}`, 'We drop the old region.');
  await keepNote(here.recordId);
  await page.goto(`/records/${here.recordId}`);
  await page.getByText('Delete this record', { exact: true }).click();
  await page.getByLabel('Yes, delete this record').check();
  await page.getByRole('button', { name: 'Delete record' }).click();
  await expect(page).toHaveURL(/\/records\?notice=deleted/);
  await expect.poll(async () => (await draftsOnDevice(page)).map(d => d.key), WAIT).not.toContain(`record-stage:${here.recordId}`);

  // Elsewhere: the next time POII loads.
  const elsewhere = await sourceWithDecision(request, `Drafts deleted elsewhere ${Date.now()}`, 'We drop the second region.');
  await keepNote(elsewhere.recordId);
  expect((await request.delete(`${api}/v1/records/${elsewhere.recordId}`)).ok()).toBe(true);
  await page.goto('/home');
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
});

test('after signing out no draft stays on the device', async ({ page, context, baseURL }) => {
  // Under local-owner nobody signs in; a session cookie makes the menu offer "Sign out", and its action is the real one
  // (offline.spec.ts does the same).
  await context.addCookies([{ name: 'poii_session', value: 'drafts-spec', url: baseURL! }]);
  await page.goto('/sources/new');
  await context.setOffline(true);
  await page.getByLabel('Title').fill('Typed before signing out');
  await page.getByLabel('Paste text or Markdown').fill('Kept until it can be sent.');
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page.getByTestId('draft-note')).toHaveAttribute('data-kept', 'kept');
  await context.setOffline(false);
  expect(await databases(page)).toContain(DRAFTS_DB);

  await openPersonMenu(page); // Sign out is under the person's name
  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/signin\?signedOut=1$/);
  await expect.poll(() => databases(page), WAIT).toEqual([]);
});

test('without JavaScript the forms with drafts post as before, and nothing is kept', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  const title = `Posted without JavaScript ${Date.now()}`;
  await page.goto('/sources/new');
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Paste text or Markdown').fill(`Plain form, no script (${title}).`);
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await context.close();
});

/** Every server action reaches POII and is stored, but its answer never comes back, as when the connection drops mid-reply. */
async function answerLost(context: BrowserContext, on: boolean) {
  if (!on) return context.unrouteAll({ behavior: 'wait' });
  await context.route('**/*', async route => {
    if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) return route.fallback();
    await route.fetch(); // POII receives and stores it.
    await route.abort('internetdisconnected'); // The browser never hears back.
  });
}

async function sourcesTitled(request: APIRequestContext, title: string): Promise<string[]> {
  const response = await request.get(`${api}/v1/sources?limit=200&archived=all`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { id: string; title: string }[];
  return body.filter(s => s.title === title).map(s => s.id);
}

test('the answer is lost after POII stored a new source: the draft is kept, and sending it again saves no second source (quality audit EA-005)', async ({ page, context, request }) => {
  const title = `Answer lost ${Date.now()}`;
  const text = `We agreed the answer can be lost after the save (${title}).`;
  await page.goto('/sources/new');
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Paste text or Markdown').fill(text);
  await answerLost(context, true);
  await page.getByRole('button', { name: 'Save source' }).click();
  // The page cannot know the save arrived, so it keeps what was typed and says it could not reach POII.
  await expect(page.getByTestId('draft-note')).toContainText('POII did not answer');
  expect(await draftsOnDevice(page)).toHaveLength(1);
  // POII has it all the same.
  const stored = await sourcesTitled(request, title);
  expect(stored).toHaveLength(1);

  await answerLost(context, false);
  await page.getByRole('button', { name: 'Save source' }).click();
  // POII answers the same text with the source it already has: one source, opened, and the draft goes.
  await expect(page).toHaveURL(new RegExp(`/sources/${stored[0]}/read\\?notice=`));
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  expect(await sourcesTitled(request, title)).toEqual(stored);
});

test('the answer is lost after POII stored a record edit: sending it again adds no second version (quality audit EA-005)', async ({ page, context, request }) => {
  const { recordId } = await sourceWithDecision(request, `Edit answer lost ${Date.now()}`, 'We keep two regions.');
  const versions = async () => ((await (await request.get(`${api}/v1/records/${recordId}`)).json()) as { versions: unknown[] }).versions.length;
  const before = await versions();
  await page.goto(`/records/${recordId}?edit=1`);
  const edit = page.getByRole('form', { name: 'Edit record' });
  await edit.getByLabel('Title').fill('Two regions, reviewed each quarter');
  await answerLost(context, true);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByTestId('draft-note')).toContainText('POII did not answer');
  expect(await versions()).toBe(before + 1);

  await answerLost(context, false);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(/notice=/);
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  expect(await versions()).toBe(before + 1);
});

test('the answer is lost after POII stored a marked passage: sending it again makes no second record (quality audit EA-005)', async ({ page, context, request }) => {
  const run = Date.now();
  const title = `Mark answer lost ${run}`;
  const line = `We keep the mark-lost ${run} notes for a year.`;
  const content = `${title}\n\nOwner: ${line}\n`;
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
  const start = content.indexOf(line);
  const marks = async () => {
    const reading = (await (await request.get(`${api}/v1/sources/${source.id}/reading`)).json()) as { marks: { evidenceId: string; recordId: string }[] };
    return reading.marks.map(m => ({ evidenceId: m.evidenceId, recordId: m.recordId }));
  };
  const recordTitle = `Notes kept a year ${run}`;
  await page.goto(`/sources/${source.id}/read?select=${start}-${start + line.length}#new-mark`);
  const card = page.getByTestId('new-mark');
  await card.getByLabel('Short title').fill(recordTitle);
  await answerLost(context, true);
  await card.getByRole('button', { name: 'Save for review' }).click();
  await expect(card.getByTestId('draft-note')).toContainText('POII did not answer');
  await expect.poll(marks, WAIT).toHaveLength(1); // POII stored it.
  const [stored] = await marks();
  if (!stored) throw new Error('POII stored no mark');

  await answerLost(context, false);
  await page.reload();
  const again = page.getByTestId('new-mark');
  await expect(again.getByLabel('Short title')).toHaveValue(recordTitle); // the draft came back
  await again.getByRole('button', { name: 'Save for review' }).click();
  // POII answers the second send with the record the first one made, and the page opens its mark. However the clock
  // stood between the two sends: the retry key has no time window in it (lib/retry-key.ts; retry-key.test.ts covers
  // two sends on either side of a 10-minute mark, and a mark made again 10 minutes later).
  await expect(page).toHaveURL(new RegExp(`[?&]mark=${stored.evidenceId}&notice=marked`));
  await expect.poll(() => draftsOnDevice(page), WAIT).toEqual([]);
  expect(await marks()).toEqual([stored]);
});

for (const undo of ['rejected', 'deleted'] as const) {
  test(`a passage marked, its record ${undo}, then marked again the same way: a new record is made (quality audit EA-005)`, async ({ page, request }) => {
    const run = Date.now();
    const title = `Mark again ${undo} ${run}`;
    const line = `We keep the mark-again ${run} notes for a year.`;
    const content = `${title}\n\nOwner: ${line}\n`;
    const source = await post(request, '/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
    const start = content.indexOf(line);
    const recordTitle = `Notes kept a year ${run}`;
    const candidates = async () => {
      const list = (await (await request.get(`${api}/v1/records?reviewState=candidate&limit=100`)).json()) as { id: string; title: string }[] | { items: { id: string; title: string }[] };
      return (Array.isArray(list) ? list : list.items).filter(r => r.title === recordTitle).map(r => r.id);
    };
    const mark = async () => {
      await page.goto(`/sources/${source.id}/read?select=${start}-${start + line.length}#new-mark`);
      const card = page.getByTestId('new-mark');
      await card.getByLabel('Short title').fill(recordTitle);
      await card.getByRole('button', { name: 'Save for review' }).click();
      await expect(page).toHaveURL(/notice=marked/);
    };
    await mark();
    const [first] = await candidates();
    expect(first).toBeTruthy();
    const done = undo === 'rejected'
      ? await request.post(`${api}/v1/records/${first}/reject`, { data: { reason: 'Not a decision.' } })
      : await request.delete(`${api}/v1/records/${first}`);
    expect(done.ok()).toBe(true);
    expect(await candidates()).toEqual([]);

    await mark();
    const again = await candidates();
    expect(again).toHaveLength(1);
    expect(again[0]).not.toBe(first);
  });
}
