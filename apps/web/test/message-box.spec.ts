import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { setTextSize } from './wcag';

// The message box (components/ai/MessageBox) is one part on Home, a new chat (/ask) and a chat. On a phone, Home and a
// chat dock it at the foot of the screen, at most 13.5 rem high: Send has to stay in view there, whatever the text
// size, and never sit under the box's own edge (the chat's box hid it once). This pins that, on a 412 px phone and on
// a 320 px phone with the text size doubled (where the box sits in the page: a doubled text size makes the window too
// low to dock it), in all three places.

const QUESTION = `When does the depot open on Saturdays? (${Date.now().toString(36)})`;

const SIZES = [
  { name: 'a 412 px phone', viewport: { width: 412, height: 915 }, text: 16 },
  { name: 'a 320 px phone with the text size doubled', viewport: { width: 320, height: 568 }, text: 32 },
] as const;

/** Send of the form is wholly on the screen (scrolled to, if the box is in the page) and nothing is drawn over it. */
async function sendInView(page: Page, formTestId: string, what: string) {
  const form = page.getByTestId(formTestId);
  const send = form.getByRole('button', { name: 'Send', exact: true });
  const docked = await form.evaluate(el => getComputedStyle(el.closest('section') ?? el).position === 'fixed');
  if (!docked) await send.scrollIntoViewIfNeeded();
  await expect(send, `${what}: Send is wholly on the screen`).toBeInViewport({ ratio: 1 });
  const free = await send.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [[0.5, 0.5], [0.2, 0.2], [0.8, 0.8]].every(([x, y]) => {
      const at = document.elementFromPoint(r.left + r.width * x!, r.top + r.height * y!);
      return !!at && (at === el || el.contains(at));
    });
  });
  expect(free, `${what}: nothing is drawn over Send`).toBe(true);
  // The field it sends is on the screen with it, and Send is 44 px or more.
  await expect(form.getByTestId('ask-message-field'), `${what}: the question field is on the screen`).toBeInViewport();
  const box = (await send.boundingBox())!;
  expect(Math.min(box.width, box.height), `${what}: Send is at least 44 px`).toBeGreaterThanOrEqual(44 - 0.5);
  return docked;
}

let chatPath = '';

test.beforeAll(async ({ browser }) => {
  // A chat of one's own, asked from Home (AI is off in this run: it is answered without AI).
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/home');
    const form = page.getByTestId('start-ask-form');
    await form.getByLabel('Your question').fill(QUESTION);
    await form.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}(\?[^#]*)?#turn-1$/, { timeout: 30_000 });
    chatPath = new URL(page.url()).pathname;
  } finally {
    await context.close();
  }
});

for (const size of SIZES) {
  test(`Send stays in view on ${size.name}: Home, a new chat and a chat`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: size.viewport, hasTouch: true });
    const page = await context.newPage();
    try {
      await setTextSize(page, size.text);
      await page.goto('/home');
      const homeDocked = await sendInView(page, 'start-ask-form', `Home on ${size.name}`);
      await page.goto('/ask');
      await sendInView(page, 'ask-start-form', `/ask on ${size.name}`);
      await page.goto(chatPath);
      const chatDocked = await sendInView(page, 'ask-message-form', `a chat on ${size.name}`);
      // At the usual text size the phone docks the box on Home and in a chat; doubled, the window is too low for that.
      expect([homeDocked, chatDocked]).toEqual(size.text === 16 ? [true, true] : [false, false]);
      if (chatDocked) {
        // The evidence as a sheet from the foot (84% of the screen, its top under the page's head row) lies over the docked box: the box
        // is not drawn and Tab skips it while the sheet is open, and it is back, Send in view, when the sheet closes.
        await page.getByTestId('ask-evidence-open').click();
        const sheet = page.getByTestId('ask-evidence');
        await expect(sheet).toBeVisible();
        const top = (await sheet.boundingBox())!.y;
        const head = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
        expect(top, "the sheet starts under the page's head row").toBeGreaterThanOrEqual(head.y + head.height - 0.5);
        await expect(page.getByTestId('ask-message')).toBeHidden();
        await page.goto(chatPath);
        await sendInView(page, 'ask-message-form', `a chat on ${size.name}, the sheet closed again`);
      }
    } finally {
      await context.close();
    }
  });
}
