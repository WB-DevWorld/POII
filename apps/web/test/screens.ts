// Shared helpers for the screen checks (ADR-0015 §7 and its Targets table: accessibility and screen sizes):
// - SCREEN_PAGES: every page the browser suite can reach. A new screen adds itself here in one line, and from then on
//   a11y.spec.ts runs axe on it and screens.spec.ts lays it out at every size.
// - SCREEN_SIZES: 320, 390, 768, 1024, 1440 and 2560 px wide, in portrait and landscape, 200% zoom, and 1920 px.
// - expectNoSeriousAxeFindings / expectSoundLayout: the assertions. No pixel baselines, so fonts that render
//   differently on Linux CI never fail a run. expectSoundLayout measures boxes instead: no sideways scroll, and no
//   control or heading cut or overlapping, on the whole page (measureInBrowser). Both openScreen and the measurement
//   wait for the page's fonts first (fonts-ready.ts), so a page is judged in POII's own fonts on every machine.
// - screenSeed(): a small fictional workspace made through the API once per Playwright worker (the promise lives in
//   this module), so pages that need an id (a source, a record) have one. CI runs one worker for every spec file, so
//   specs that run earlier add sources after the seed: never assume the seed's source is on the first page of a
//   paged list such as Files and folders (50 a page); page to it, as keyboard.spec.ts does.
// - SCREENS_ONLY: set it to a regular expression, and only the pages whose name it matches are walked, by every spec
//   that walks SCREEN_PAGES (to check new screens at every size without walking all of them). Unset, as in CI: all.
// - Two pages of "Work with a model" (`mockModel`) need AI on and a model's answer, so they open on a clean install with
//   the MOCKED model instead (work-screens.ts, its `workSeed` in `seed.work`); the rest on the suite's own servers (AI off).
import AxeBuilder from '@axe-core/playwright';
import { request, type Page, type TestInfo } from '@playwright/test';
import { DEVICE_WIDTHS } from '../src/lib/navigation';
import { fontsReady } from './fonts-ready';
import { expect } from './security-guard';
import { bringInFile, tenPagePdf } from './files-api';
import { untracedAgent } from './untraced-agent';

const apiUrl = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;

export type ScreenSeed = {
  runId: string;
  /** A word that occurs only in this run's source, for search. */
  word: string;
  sourceId: string;
  sourceTitle: string;
  /** A confirmed decision quoting the source. */
  decisionId: string;
  /** The passage that decision quotes: `?mark=` opens its card (a bottom or side sheet on smaller screens). */
  decisionEvidenceId: string;
  /** A requirement awaiting review quoting the source. */
  candidateId: string;
  /**
   * A summary that shares a paragraph with the source and is linked to it ("comes from"). The source itself has a
   * copy saved with other line endings, so it also shows recognition's "same as" suggestion waiting.
   */
  linkedSourceId: string;
  /** A topic on the source, with a narrower topic on one of its passages (ADR-0015 §6). */
  labelId: string;
  narrowerLabelId: string;
  /** A rule that adds a tag to the source. */
  ruleId: string;
  /** A conversation long enough to page by size: its second message runs over pages, its one mark is on the last. */
  longSourceId: string;
  /**
   * That mark: a decision awaiting review while the decision above counts, so its card and its record page ask "Does it
   * replace an earlier decision?" before the plain Confirm (first-use findings, ADR-0015 step 9).
   */
  longDecisionId: string;
  longDecisionEvidenceId: string;
  /** An archived project with a folder and a source filed only there: Files and folders keeps it to browse. */
  archivedProjectId: string;
  /** The project the source is filed in, with its folder: its own page (ADR-0023 §4). */
  projectId: string;
  /** The source's revision and the decision's passage in it ("start-end"), for "Ask about this passage". */
  revisionId: string;
  decisionSelect: string;
  /** An Ask POII chat about the source (ADR-0020 §9), its first question answered without AI. */
  chatId: string;
  /** ADR-0025: a ten-page PDF brought in, read in part (pages 3 and 7 are pictures), filed in the project's folder. */
  fileSourceId: string;
  /** A passage on its page 5 ("start-end"), picked: the Reader names its place. */
  fileSelect: string;
  /** The job that refused a recording brought in as a file: the page that waits on it says so. */
  refusedJobId: string;
  /** The clean install with the MOCKED model and its chat of "Work with a model", where a spec took it (work-screens.ts). */
  work?: WorkScreenSeed | null;
};

/**
 * ADR-0024 §13: a chat of "Work with a model" on a clean install with the MOCKED model (work-screens.ts): its web
 * address, and its question waiting under "Ask every time" for the check of step `roundNo`.
 */
export type WorkScreenSeed = { webUrl: string; chatId: string; turnNo: number; roundNo: number };

/**
 * `menu: false`: a page shown without the app's menu (sign-in), checked for that instead. `mockModel`: a page that needs AI
 * on and a model's answer, opened on the install with the MOCKED model (work-screens.ts): its path is a whole address.
 */
export type ScreenPage = { name: string; path: string | ((seed: ScreenSeed) => string); menu?: false; mockModel?: true };

/** A page of the install with the MOCKED model, by its chat; a spec that walks it takes `workSeed` from work-screens.ts. */
function onWorkInstall(seed: ScreenSeed, path: (work: WorkScreenSeed) => string): string {
  if (!seed.work) throw new Error('This page needs the install with the mocked model: give the seed `work` from work-screens.ts (workSeed).');
  return `${seed.work.webUrl}${path(seed.work)}`;
}

/** Every page the suite can reach. Add a page in one line: `{ name, path }`, the path a string or built from the seed. */
const ALL_SCREEN_PAGES: ScreenPage[] = [
  { name: 'Home', path: '/' },
  { name: 'Home from the menu', path: '/home' },
  { name: 'Files and folders', path: '/files' },
  { name: 'A saved view', path: '/files?view=waiting' },
  { name: 'Details of an item', path: s => `/files?item=${s.sourceId}` },
  { name: 'An archived project', path: s => `/files?project=${s.archivedProjectId}` },
  { name: 'A project', path: s => `/projects/${s.projectId}` },
  { name: 'A project, its files and folders', path: s => `/projects/${s.projectId}?section=files` },
  { name: 'A project, its records', path: s => `/projects/${s.projectId}?section=records` },
  { name: 'A project, its timeline', path: s => `/projects/${s.projectId}?section=timeline` },
  { name: 'A project, its connections', path: s => `/projects/${s.projectId}?section=connections` },
  { name: 'Sources', path: '/sources' },
  { name: 'Add a source', path: '/sources/new' },
  { name: 'A source', path: s => `/sources/${s.sourceId}` },
  { name: 'A source with links, finding another', path: s => `/sources/${s.linkedSourceId}?linkq=${s.word}` },
  { name: 'Linking two sources', path: s => `/sources/${s.linkedSourceId}?linkTo=${s.sourceId}` },
  // From 1920 px, the topic pane under the folder pane, or alone. The "Label this passage" card: reader-labels.spec.ts.
  { name: 'Reading a source', path: s => `/sources/${s.sourceId}/read` },
  { name: 'Reading a source in no folder, with labels', path: s => `/sources/${s.linkedSourceId}/read` },
  // A mark's card open: a bottom sheet on a phone, a side sheet on a tablet or a phone on its side. The checks see
  // that it never covers the page's title (on a 568×320 phone it once did, as a bottom sheet).
  { name: 'Reading a source, a mark open', path: s => `/sources/${s.sourceId}/read?mark=${s.decisionEvidenceId}` },
  // ADR-0023 §5, groundwork for the one Reader: opened at a passage given by characters (as every evidence link gives
  // it to the details page today), and with its read-only details panel open. Without the `#span` and
  // `#reader-details` a link carries, so the page is measured from its top like every other; reader-passage.spec.ts
  // and reader-details.spec.ts follow the anchors.
  { name: 'Reading a source at a passage', path: s => `/sources/${s.sourceId}/read?start=${s.decisionSelect.split('-')[0]}&end=${s.decisionSelect.split('-')[1]}` },
  { name: 'Reading a source, the details panel open', path: s => `/sources/${s.sourceId}/read?details=1` },
  { name: 'Reading a source, writing a record', path: s => `/sources/${s.sourceId}/read?panel=details&fold=write` },
  { name: 'Reading a source, its labels', path: s => `/sources/${s.linkedSourceId}/read?panel=details&fold=labels` },
  { name: 'Reading a long source at a passage on a later page', path: s => `/sources/${s.longSourceId}/read?start=30000&end=30200` },
  { name: 'Reading a long source, a page in the middle', path: s => `/sources/${s.longSourceId}/read?page=2` },
  { name: 'Reading a source, a decision awaiting review open', path: s => `/sources/${s.longSourceId}/read?mark=${s.longDecisionEvidenceId}` },
  // ADR-0023 §8: the page that asks first, for a source with no raw export (nothing to offer); readable-copy.spec.ts
  // opens it with an offer, at a phone's width.
  { name: 'A new readable copy, nothing to make', path: s => `/sources/${s.sourceId}/readable-copy` },
  // ADR-0025: a file that is not text. Its Reader by page (two pages with no text among them), at a passage picked on
  // a page, with the Details panel open; its source page, with the file's new version as the revision form; and the
  // page that waits on a bring-in, here for a job that refused the file and for no job at all. "Add a source" with
  // its file field is "Add a source" above.
  { name: 'A file read in part, in the Reader', path: s => `/sources/${s.fileSourceId}/read` },
  { name: 'A file in the Reader, a passage on a page picked', path: s => `/sources/${s.fileSourceId}/read?select=${s.fileSelect}` },
  { name: 'A file in the Reader, the details panel open', path: s => `/sources/${s.fileSourceId}/read?details=1` },
  { name: 'A file, its source page', path: s => `/sources/${s.fileSourceId}` },
  { name: 'A file brought in, refused by its job', path: s => `/sources/new/file/${s.refusedJobId}` },
  { name: 'A file brought in, no such job', path: `/sources/new/file/${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}` },
  { name: 'Check before it is sent', path: s => `/ai/check/${s.sourceId}` },
  // Ask POII (ADR-0020 §9). With AI off (as here) the preview says why nothing can be sent, and nothing was sent for the
  // chat's question; ask.spec.ts opens them with answers, with AI on through the mocked provider.
  { name: 'Ask POII', path: '/ask' },
  { name: 'Ask POII about a passage of a source', path: s => `/ask?source=${s.sourceId}&revision=${s.revisionId}&select=${s.decisionSelect}` },
  { name: 'Ask POII, every chat', path: '/ask?all=1' },
  { name: 'An Ask POII chat', path: s => `/ask/${s.chatId}` },
  { name: 'A chat question, before sending', path: s => `/ask/${s.chatId}/turns/1/preview` },
  { name: 'A chat question, what was sent', path: s => `/ask/${s.chatId}/turns/1/sent` },
  // ADR-0021 §10: with AI off (as here) the page says so; organise-page.spec.ts opens every state with AI on (mocked).
  { name: 'Organising with AI', path: s => `/ai/organise?source=${s.sourceId}` },
  { name: 'An organising run', path: s => `/ai/organise?source=${s.sourceId}&run=${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}` },
  // ADR-0024 §13, "Work with a model": the page that changes what a chat may read, and the round check of "Ask every
  // time" (its question waits after a step whose reply asked to read). This mode is offered only with AI on, and the
  // check needs a model's answer, so both open on the install with the MOCKED model (work-screens.ts), as
  // ask-work.spec.ts reaches them.
  { name: 'What the model may read in a chat', path: s => onWorkInstall(s, w => `/ask/${w.chatId}/scope`), mockModel: true },
  { name: 'What the model asks to read', path: s => onWorkInstall(s, w => `/ask/${w.chatId}/turns/${w.turnNo}/rounds/${w.roundNo}`), mockModel: true },
  { name: 'Waiting for review', path: '/records?reviewState=candidate' },
  { name: 'All records', path: '/records' },
  { name: 'A confirmed record', path: s => `/records/${s.decisionId}` },
  { name: 'A record awaiting review', path: s => `/records/${s.candidateId}` },
  { name: 'A decision awaiting review', path: s => `/records/${s.longDecisionId}` },
  { name: 'Replace a record', path: s => `/records/${s.decisionId}/supersede` },
  { name: 'Current decisions', path: '/records?kind=decision&current=true' },
  { name: 'The current picture', path: '/picture' },
  { name: 'Search', path: s => `/search?q=${s.word}` },
  // The search page before a search, and after one that finds nothing: each says what to do next (ADR-0023 §6).
  { name: 'Search, nothing typed', path: '/search' },
  { name: 'Search, nothing found', path: s => `/search?q=nothingholds${s.runId}` },
  // The front door for bringing things in: it leads to the three ways below, which keep their addresses.
  { name: 'Bring in', path: '/bring-in' },
  { name: 'Import', path: '/imports' },
  { name: 'Import library', path: '/imports/library' },
  { name: 'Bring in an export or files', path: '/imports/library/new' },
  { name: 'Export', path: '/export' },
  { name: 'Export agent instructions', path: '/export/agent-instructions' },
  { name: 'Backup', path: '/backup' },
  { name: 'Tokens', path: '/tokens' },
  { name: 'Topics and tags', path: '/labels' },
  { name: 'Changing a label', path: s => `/labels?change=${s.labelId}#change` },
  { name: 'Merging a label', path: s => `/labels?change=${s.narrowerLabelId}&into=${s.labelId}#merge` },
  { name: 'A label', path: s => `/labels/${s.labelId}` },
  // ADR-0021 §10: every organising suggestion waiting, with bulk Confirm and Reject (organise-suggestions.spec.ts fills it).
  { name: 'All suggestions', path: '/suggestions' },
  { name: 'Rules', path: '/rules' },
  { name: 'Undoing a rule', path: s => `/rules?undo=${s.ruleId}#confirm-${s.ruleId}` },
  { name: 'Glossary', path: '/glossary' },
  { name: 'Account', path: '/account' },
  // Under local-owner (as here) there is no password: the page that says so. With one: password.signin.spec.ts.
  { name: 'Change password', path: '/account/password' },
  // ADR-0009 Amendment 2. Under local-owner (as here) the page that says there is no sign-in to add a step to;
  // second-step.signin.spec.ts checks every state of both pages with sign-in on, at sizes too.
  { name: 'Second step', path: '/account/second-step' },
  { name: 'Settings', path: '/settings' },
  { name: 'People', path: '/settings/people' },
  // ADR-0015 §11: the limits and what was spent. Under local-owner (as here) the owner gets the "needs sign-in" note.
  { name: 'AI spending', path: '/settings/ai' },
  // ADR-0019: one approval and what was sent. With AI off (as here) neither exists, so these are their "not found"
  // pages; ai-consent.spec.ts opens both with content, with AI on through the mocked provider.
  { name: 'An AI approval', path: `/settings/ai/approvals/${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}` },
  { name: 'What was sent', path: `/ai/sent/${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}` },
  // ADR-0015 §13: the assistants that use the connector. Under local-owner (as here) the connector is off, so this is the
  // page that says so; connector-settings.signin.spec.ts checks it with the connector on, its lists filled, at sizes too.
  { name: 'Assistants', path: '/settings/connector' },
  { name: 'Sign in', path: '/signin', menu: false },
  { name: 'Sign in, second step', path: '/signin/second-step', menu: false },
  // What POII is, for someone who is not signed in (lib/public-page.ts; about.spec.ts checks the rest of it).
  { name: 'What POII is', path: '/about', menu: false },
  // What the service worker shows when POII cannot be reached (ADR-0015 §10): kept on the device, so no menu.
  { name: 'The offline page', path: '/offline', menu: false },
  // The copies a device keeps for reading offline, as the service worker fetches them (offline.spec.ts): no menu either.
  { name: 'An offline copy of a source', path: s => `/offline/source/${s.sourceId}`, menu: false },
  { name: 'An offline copy of a record', path: s => `/offline/record/${s.decisionId}`, menu: false },
  // Under local-owner every invitation is refused (invitations need local-signin): the refusal page, without a menu.
  { name: 'An invitation link', path: `/invitations/poii_inv_${'S'.repeat(43)}`, menu: false },
  // A reset link that does not work, and the page after one that did. The form itself: password.signin.spec.ts.
  { name: 'A password reset link', path: `/reset-password/poii_rst_${'S'.repeat(43)}`, menu: false },
  { name: 'Password set', path: '/reset-password/done', menu: false },
  // Shared links (ADR-0016 slice 2): the owner's list, and a guest's page for a link that does not exist (no menu).
  { name: 'Shared links', path: '/sharing' },
  { name: 'A shared page', path: `/s/poii_shr_${'S'.repeat(43)}`, menu: false },
  { name: 'Page not found', path: '/no-such-page' },
];

const only = process.env.SCREENS_ONLY ? new RegExp(process.env.SCREENS_ONLY) : null;
export const SCREEN_PAGES: ScreenPage[] = only ? ALL_SCREEN_PAGES.filter(page => only.test(page.name)) : ALL_SCREEN_PAGES;

/**
 * SCREEN_PAGES that open on the suite's own servers (AI off), and those that open on the install with the MOCKED model
 * (`mockModel`, work-screens.ts). A walk of every page walks both: the second with `workSeed` in its seed.
 */
export const SCREEN_PAGES_AI_OFF: ScreenPage[] = SCREEN_PAGES.filter(p => !p.mockModel);
export const SCREEN_PAGES_MOCK_MODEL: ScreenPage[] = SCREEN_PAGES.filter(p => p.mockModel);

export const pathOf = (page: ScreenPage, seed: ScreenSeed) => (typeof page.path === 'string' ? page.path : page.path(seed));

/**
 * Opens a page. Pages arrive whole, in one piece of HTML (no route has a loading.tsx; see no-script.spec.ts), so
 * the document's load event means the content is there. Its fonts can still be on their way then (font-display:
 * swap), so this also waits for them, for at most FONTS_TIMEOUT_MS (fonts-ready.ts).
 */
export async function openScreen(page: Page, path: string, what = path) {
  const response = await page.goto(path);
  expect(response?.status() ?? 0, `${what}: answered without a server error`).toBeLessThan(500);
  await fontsReady(page, what);
}

export type ScreenSize = { name: string; width: number; height: number; deviceScaleFactor?: number; touch?: boolean };

/**
 * The widths of the Targets table, each in both orientations, 200% zoom, and 1920×1080, the narrowest window that
 * lays the reading view out in three columns (its folder and topic panes from 120em). Zooming a 1280×720 or 1920×1080
 * window to 200% gives a 640×360 or 960×540 CSS-pixel viewport at twice the pixel density: the same layout as real
 * browser zoom, which Playwright cannot set directly. (320 px wide is also 1280 px at 400%, WCAG 1.4.10.)
 */
export const SCREEN_SIZES: ScreenSize[] = [
  { name: '320×568 phone portrait', width: 320, height: 568, touch: true },
  { name: '568×320 phone landscape', width: 568, height: 320, touch: true },
  { name: '390×844 phone portrait', width: 390, height: 844, touch: true },
  { name: '844×390 phone landscape', width: 844, height: 390, touch: true },
  { name: '768×1024 tablet portrait', width: 768, height: 1024, touch: true },
  { name: '1024×768 tablet landscape', width: 1024, height: 768, touch: true },
  { name: '1024×1366 large tablet portrait', width: 1024, height: 1366, touch: true },
  { name: '1366×1024 large tablet landscape', width: 1366, height: 1024, touch: true },
  { name: '1440×900 laptop', width: 1440, height: 900 },
  { name: '900×1440 laptop portrait', width: 900, height: 1440 },
  { name: '1920×1080 desktop', width: 1920, height: 1080 },
  { name: '2560×1440 wide screen', width: 2560, height: 1440 },
  { name: '1440×2560 wide screen portrait', width: 1440, height: 2560 },
  { name: '1280×720 at 200% zoom', width: 640, height: 360, deviceScaleFactor: 2 },
  { name: '1920×1080 at 200% zoom', width: 960, height: 540, deviceScaleFactor: 2 },
];

/** Playwright context options for a size: touch sizes emulate a phone or tablet (touch, coarse pointer). */
export function sizeOptions(size: ScreenSize) {
  return {
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.deviceScaleFactor ?? 1,
    hasTouch: size.touch ?? false,
    isMobile: size.touch ?? false,
  };
}

let seeded: Promise<ScreenSeed> | undefined;

/** The fictional workspace for this worker: one source, a confirmed decision and a requirement awaiting review. */
export function screenSeed(): Promise<ScreenSeed> {
  seeded ??= makeSeed();
  return seeded;
}

async function makeSeed(): Promise<ScreenSeed> {
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const word = `screencheck${runId}`;
  const decisionText = 'We keep the weekly delivery on Tuesdays.';
  const requirementText = 'Every delivery note lists the name of the driver.';
  const content = [
    `Delivery planning (${word})`,
    '',
    `Owner: ${decisionText}`,
    'Assistant: Noted. Should the depot open earlier on Tuesdays?',
    `Owner: Not yet. ${requirementText}`,
    'Assistant: Understood. I will add it to the checklist.',
    '',
  ].join('\n');
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const post = async (path: string, data: unknown) => {
      const response = await api.post(path, { data });
      // The message is a step title in the report even when the call succeeds, so a token's reply (its secret) is never
      // quoted. Tokens are made with untracedAgent instead, outside the trace too.
      const reply = path.startsWith('/v1/tokens') ? '(a token’s reply is not quoted)' : await response.text();
      expect(response.ok(), `${path}: ${response.status()} ${reply}`).toBeTruthy();
      return (await response.json()) as { id: string; evidence?: Array<{ id: string }> };
    };
    const sourceTitle = `Delivery planning ${runId}`;
    const source = await post('/v1/sources', { title: sourceTitle, kind: 'paste', content });
    const quote = (text: string) => {
      const startChar = content.indexOf(text);
      return [{ sourceId: source.id, startChar, endChar: startChar + text.length }];
    };
    const decision = await post('/v1/records', {
      kind: 'decision',
      title: `Weekly delivery on Tuesdays (${runId})`,
      lifecycleStatus: 'decided',
      statedRole: 'owner',
      statementMode: 'quoted',
      evidence: quote(decisionText),
    });
    await post(`/v1/records/${decision.id}/confirm`, {});
    // A long speaker name: its "said by" tag must wrap on a 320 px phone, not push the page sideways.
    const speaker = await post('/v1/actors', { kind: 'person', displayName: `Harbor Supply orders desk, weekend shift ${runId}` });
    const candidate = await post('/v1/records', {
      kind: 'requirement',
      title: `Delivery notes name the driver (${runId})`,
      statedByActorId: speaker.id,
      statedRole: 'third_party',
      statementMode: 'quoted',
      evidence: quote(requirementText),
    });
    // Filed in a folder, so the reading view shows its breadcrumb and, on a wide screen, its folder pane.
    const project = await post('/v1/projects', { name: `Deliveries ${runId}` });
    const folder = await post('/v1/folders', { projectId: project.id, name: 'Planning' });
    await post('/v1/filing', { sourceIds: [source.id], folderId: folder.id, home: true });
    // Recognition and links (ADR-0015 §6): a summary holding the same paragraph, linked by hand, and a copy of the
    // source with Windows line endings, which recognition suggests is the same as the source.
    const summary = await post('/v1/sources', {
      title: `Delivery planning, summary for the depot team, with a long title that has to wrap on a phone ${runId}`,
      kind: 'paste',
      content: [...content.split('\n').slice(2), `The summary adds a note on the driver rota for the depot team (${word}).`, ''].join('\n'),
    });
    await post('/v1/links', { kind: 'comes_from', fromSourceId: summary.id, toSourceId: source.id, note: 'Written after the planning call.' });
    await post('/v1/sources', { title: `Delivery planning, saved again ${runId}`, kind: 'paste', content: content.replace(/\n/g, '\r\n') });
    // Labels (ADR-0015 §6): a topic on the source, a narrower topic with a long name on a passage, and a rule that
    // adds a tag, so the labels panel, a label's page and the rules page have something to lay out.
    const topic = await post('/v1/labels', { kind: 'topic', name: `Deliveries ${runId}`, synonyms: [`Shipping ${runId}`] });
    const narrower = await post('/v1/labels', {
      kind: 'topic', name: `Tuesday delivery runs from the harbour depot ${runId}`, parentLabelId: topic.id,
    });
    const { currentRevision } = (await (await api.get(`/v1/sources/${source.id}`)).json()) as { currentRevision: { id: string } };
    await post('/v1/assignments', { labelId: topic.id, target: { sourceId: source.id } });
    const passage = quote(decisionText)[0]!;
    await post('/v1/assignments', { labelId: narrower.id, target: { ...passage, revisionId: currentRevision.id } });
    // The summary is in no folder: its reading view shows the topic pane alone in the side column on a wide screen,
    // with the topic on the summary and a mention with a long name on one of its passages.
    await post('/v1/assignments', { labelId: topic.id, target: { sourceId: summary.id } });
    const summaryNote = 'The summary adds a note on the driver rota for the depot team';
    const summaryText = (await (await api.get(`/v1/sources/${summary.id}`)).json()) as { currentRevision: { id: string; contentText: string } };
    const noteAt = summaryText.currentRevision.contentText.indexOf(summaryNote);
    const mention = await post('/v1/labels', {
      kind: 'mention', mentionType: 'organisation', name: `Harbour depot planning and rota office, north quay ${runId}`,
    });
    await post('/v1/assignments', {
      labelId: mention.id,
      target: { sourceId: summary.id, revisionId: summaryText.currentRevision.id, startChar: noteAt, endChar: noteAt + summaryNote.length },
    });
    const tag = await post('/v1/labels', { kind: 'tag', name: `planning-${runId}` });
    const ruleResponse = await api.post('/v1/rules', {
      data: { name: `Delivery planning gets a tag (${runId})`, condition: { titleContains: sourceTitle }, action: { folderId: folder.id, labelId: tag.id } },
    });
    expect(ruleResponse.ok(), `/v1/rules: ${ruleResponse.status()} ${await ruleResponse.text()}`).toBeTruthy();
    const rule = (await ruleResponse.json()) as { rule: { id: string } };
    // A token, so the Tokens page shows its table (with a hidden "Actions" column label) at every width: without
    // one, a phone page widened by that label went unseen (staging, 1 Dec 2026). Made outside the trace and the report
    // (untraced-agent.ts), and its secret is never used.
    const agent = await untracedAgent(apiUrl, {
      name: `Screen check ${runId}`, scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await agent.dispose();
    // A conversation long enough to page (lib/reading.ts readingPages): its second message runs over several pages, so
    // page 2 is the middle of a message ("Continued…", "Continues…"), and its one mark is on the last page, so the
    // list of marks leads there.
    const words = 'the depot opens at six and the drivers load the vans before the morning round'.split(' ');
    const prose = (length: number) => {
      let text = '';
      for (let i = 0; text.length < length; i++) text += `${text ? ' ' : ''}${words[(i * 7) % words.length]}${i % 12 === 11 ? '.' : ''}`;
      return text;
    };
    const longDecision = `The depot opens at six from March (${runId}).`;
    const longContent = [
      `# Depot rota ${runId}`,
      '',
      ...[['user', 'Sam', prose(10_000)], ['assistant', 'Assistant', prose(60_000)], ['user', 'Sam', longDecision]].flatMap(([role, who, text], i) => [
        `### Message ${i + 1} · ${role} · ${who} · time unknown`, '', `> ${text}`, '',
      ]),
    ].join('\n');
    const long = await post('/v1/sources', { title: `Depot rota, a long conversation ${runId}`, kind: 'paste', content: longContent });
    const longAt = longContent.indexOf(longDecision);
    const longRecord = await post('/v1/records', {
      kind: 'decision', title: `The depot opens at six (${runId})`, statedRole: 'owner', statementMode: 'quoted',
      evidence: [{ sourceId: long.id, startChar: longAt, endChar: longAt + longDecision.length }],
    });
    // An archived project, with a folder and a source filed only there: Files and folders lists it in the "Archived
    // projects" fold at the end of the tree (closed on the other pages, open on its own). Its text names this run, as
    // every seeded source's does: the API answers a paste of text it already holds with the source it holds, so on a
    // database an earlier run used, the same text would give back that run's source, under that run's title.
    const oldSchedule = await post('/v1/sources', {
      title: `Old van schedule ${runId}`, kind: 'paste', content: `Old van schedule (${word})\n\nThe vans left at seven.\n`,
    });
    const archivedProject = await post('/v1/projects', { name: `Old deliveries, before the new depot ${runId}` });
    const archivedFolder = await post('/v1/folders', { projectId: archivedProject.id, name: 'Schedules' });
    await post('/v1/filing', { sourceIds: [oldSchedule.id], folderId: archivedFolder.id });
    const archiving = await api.patch(`/v1/projects/${archivedProject.id}`, { data: { archived: true } });
    expect(archiving.ok(), `archiving a project: ${archiving.status()} ${await archiving.text()}`).toBeTruthy();
    // Ask POII (ADR-0020 §9): a chat about the source, its question answered without AI (POII lists what it found).
    const chatResponse = await api.post('/v1/chats', { data: { message: 'When is the weekly delivery?', scope: { kind: 'source', sourceId: source.id } } });
    expect(chatResponse.ok(), `/v1/chats: ${chatResponse.status()} ${await chatResponse.text()}`).toBeTruthy();
    const { chatId } = (await chatResponse.json()) as { chatId: string };
    const answered = await api.post(`/v1/chats/${chatId}/turns/1/send`, { data: { withoutAi: true } });
    expect(answered.ok(), `send without AI: ${answered.status()} ${await answered.text()}`).toBeTruthy();
    // ADR-0025: a PDF of this run's own, brought in and read (its pages 3 and 7 hold no text), filed in the folder; and
    // a recording brought in as a file, which its job refuses.
    const fileJob = await bringInFile(api, apiUrl, { bytes: tenPagePdf(runId), fileName: 'depot-plan.pdf', title: `Depot plan, a PDF ${runId}` });
    expect(fileJob.status, `bringing in a PDF: ${JSON.stringify(fileJob.error)}`).toBe('succeeded');
    const fileSourceId = (fileJob.result as { sourceId: string }).sourceId;
    await post('/v1/filing', { sourceIds: [fileSourceId], folderId: folder.id });
    const fileText = ((await (await api.get(`/v1/sources/${fileSourceId}/reading`)).json()) as { revision: { contentText: string } }).revision.contentText;
    const onPage5 = 'The depot opens at 04:00 on page 5.';
    const fileAt = fileText.indexOf(onPage5);
    expect(fileAt, 'the PDF was read').toBeGreaterThan(0);
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]), Buffer.from(` ${runId}\n`)]);
    const refused = await bringInFile(api, apiUrl, { bytes: webm, fileName: 'meeting.webm', mediaType: 'video/webm', title: `A recording ${runId}` });
    expect(refused.status, 'a recording is refused').toBe('failed');
    return {
      runId, word, sourceId: source.id, sourceTitle, decisionId: decision.id, decisionEvidenceId: decision.evidence![0]!.id,
      candidateId: candidate.id, linkedSourceId: summary.id,
      labelId: topic.id, narrowerLabelId: narrower.id, ruleId: rule.rule.id, longSourceId: long.id,
      longDecisionId: longRecord.id, longDecisionEvidenceId: longRecord.evidence![0]!.id, archivedProjectId: archivedProject.id, projectId: project.id,
      revisionId: currentRevision.id, decisionSelect: `${passage.startChar}-${passage.endChar}`, chatId,
      fileSourceId, fileSelect: `${fileAt}-${fileAt + onPage5.length}`, refusedJobId: refused.id,
    };
  } finally {
    await api.dispose();
  }
}

/** Fails on any serious or critical axe finding, WCAG 2.2 AA target size included. Lists every finding it saw. */
export async function expectNoSeriousAxeFindings(page: Page, what: string, testInfo?: TestInfo) {
  const results = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const lines = results.violations.map(
    v => `${v.impact ?? 'unknown'} ${v.id}: ${v.help} (${v.nodes.length}×: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')})`,
  );
  if (testInfo && lines.length) await testInfo.attach(`axe ${what}`, { body: lines.join('\n'), contentType: 'text/plain' });
  const serious = results.violations
    .filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => `${v.id}: ${v.help} → ${v.nodes.slice(0, 5).map(n => `${n.target.join(' ')} (${n.failureSummary?.replace(/\s+/g, ' ')})`).join(' | ')}`);
  expect(serious, `${what}: serious or critical accessibility findings`).toEqual([]);
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Layout = {
  viewport: { width: number; height: number; client: number };
  scrollWidth: number;
  nav: Box | null;
  headings: Array<Box & { clipped: boolean; coveredBy: string | null }>;
  /** `area` is what counts for overlap: for a text field, the box the words are typed in (inside its padding). */
  controls: Array<Box & { name: string; area: Box }>;
  /** The menu behind its button: the button when it shows, whether it opens the menu without script, and the links. */
  menu: { button: (Box & { name: string }) | null; opensInNav: boolean; links: number; shownLinks: number; foldedLinks: number; deviceClass: 'phone' | 'tablet' | 'desktop' };
  header: Array<Box & { name: string }>;
  /** What a person would see as broken anywhere on the page: a control or heading cut or off the window, overlaps. */
  faults: string[];
  /** Words shortened on purpose with an ellipsis, each with where its full words are. */
  truncated: string[];
  /** How long the whole measurement took in the browser, in milliseconds. */
  took: number;
};

/**
 * Measures the page in the browser, in one call: the navigation, the main heading, the navigation's controls and
 * the header (asserted by expectSoundLayout), then every control and heading on the page for clipping and overlap:
 *
 * - Cut: a control (link, button, field, summary, anything focusable) or a heading whose box an ancestor with
 *   overflow hidden or clip cuts, or that runs off the window sideways; or whose own words are cut, an empty
 *   field's placeholder included. Text shortened with an ellipsis is listed in `truncated` when its full words are
 *   elsewhere (a title, the control's name, the same words shown elsewhere on the page), and is a fault when not.
 * - Overlap: two controls whose boxes (each line of a wrapped link on its own) cross by more than 2 px both ways;
 *   words drawn over a control they are not part of; a control that stays under a bar fixed to the top or bottom of
 *   the window (the bar for marking a selection) however far the page scrolls.
 *
 * Left alone, on purpose: what is not drawn (display: none, visibility: hidden, opacity 0, closed <details> and
 * popovers), visually hidden text (a clip-path or a box of 1 px), what sits wholly off the window (the skip link
 * until focused, closed off-canvas sheets), and whatever a scroll box holds (a table that scrolls sideways): it can
 * be scrolled to, and its overflow is clipped before anything is compared. A fixed layer (the bar for marking a
 * selection, a sheet over the page) is compared only with what is in the same layer: the page scrolls under it by design.
 * So is a box made sticky to the foot of the window while it is stuck there, above its place in the page (the message
 * box at the foot of a chat on a tablet and a desktop): the page scrolls under it, and it goes back to its place,
 * after everything it covered, when the page scrolls there. Stuck to the top (a side column), a box stays part of the
 * page and is compared with it.
 */
function measureInBrowser(classes: { tablet: number; desktop: number }): Layout {
  const started = performance.now();
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  // Drawn: what a closed <details> holds keeps its box when asked for one (the browser lays it out on demand) but is
  // not drawn, which checkVisibility knows (the person's list folded under their name in the side menu).
  const shown = (el: Element) => {
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0 && el.checkVisibility();
  };
  // A text field's words are typed inside its padding; an icon or a key drawn in that padding (the menu's search field)
  // is not over them, so overlap is measured against the field's content box.
  const typedIn = (el: Element) =>
    el.matches('input:not([type="checkbox"], [type="radio"], [type="file"], [type="hidden"], [type="range"], [type="color"], [type="submit"], [type="button"], [type="reset"], [type="image"]), textarea');
  const inner = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const n = (v: string) => parseFloat(v) || 0;
    const left = r.left + n(s.borderLeftWidth) + n(s.paddingLeft);
    const right = r.right - n(s.borderRightWidth) - n(s.paddingRight);
    const top = r.top + n(s.borderTopWidth) + n(s.paddingTop);
    const bottom = r.bottom - n(s.borderBottomWidth) - n(s.paddingBottom);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  const nav = document.querySelector('nav[aria-label="Primary"]');
  const label = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const headings = Array.from(document.querySelectorAll('main h1')).filter(shown).map(h => {
    const b = box(h);
    const hit = document.elementFromPoint(Math.min(Math.max(b.left + Math.min(b.width, 40) / 2, 0), window.innerWidth - 1), b.top + b.height / 2);
    const covered = hit && !h.contains(hit) && !hit.contains(h) ? hit : null;
    return {
      ...b,
      clipped: h.scrollWidth > h.clientWidth + 1,
      coveredBy: covered ? `${covered.tagName.toLowerCase()}.${(covered as HTMLElement).className}` : null,
    };
  });
  // The menu's own controls as they are laid out: the menu button, the rail's or the side menu's links, the search
  // field (what a closed drawer holds is not shown, so it is not measured).
  const controls = nav
    ? Array.from(nav.querySelectorAll('a[href], button, input')).filter(shown).map(el => ({ name: label(el) || (el.getAttribute('placeholder') ?? ''), ...box(el), area: typedIn(el) ? inner(el) : box(el) }))
    : [];
  // The menu behind its button (ADR-0023 §2): the button, what it opens, and how many links that holds.
  const menuButton = nav?.querySelector('button[popovertarget]:not([popovertargetaction="hide"])') ?? null;
  const opened = menuButton ? document.getElementById(menuButton.getAttribute('popovertarget') ?? '') : null;
  const menu = {
    button: menuButton && shown(menuButton) ? { name: label(menuButton), ...box(menuButton) } : null,
    /** The button opens a native popover inside the menu's landmark: no script is needed to reach the items. */
    opensInNav: !!opened && !!nav?.contains(opened) && opened.hasAttribute('popover'),
    links: nav ? nav.querySelectorAll('a[href]').length : 0,
    shownLinks: nav ? Array.from(nav.querySelectorAll('a[href]')).filter(shown).length : 0,
    /** Links folded away in a closed <details> (the person's list in the side menu): shown on a click, no script. */
    foldedLinks: nav ? nav.querySelectorAll('details:not([open]) a[href]').length : 0,
    deviceClass: matchMedia(`(width >= ${classes.desktop / 16}em)`).matches ? ('desktop' as const) : matchMedia(`(width >= ${classes.tablet / 16}em)`).matches ? ('tablet' as const) : ('phone' as const),
  };
  const header = Array.from(document.querySelectorAll('.site-header > *')).filter(shown).map(el => ({ name: label(el), ...box(el) }));

  // ----- every control and heading: cut, off the window, overlapping -----
  type Rect = { left: number; top: number; right: number; bottom: number };
  type Around = {
    /** Inside something hidden on purpose (a visually hidden box). */
    hidden: boolean;
    /** What every overflow box around it leaves visible (scroll boxes too). */
    view: Rect;
    /** The overflow: hidden or clip boxes around it, per axis, up to the first box that scrolls on that axis. */
    cutX: { left: number; right: number; by: Element | null };
    cutY: { top: number; bottom: number; by: Element | null };
    /** A box around it scrolls on that axis: what it holds can be scrolled to. */
    scrollsX: boolean;
    scrollsY: boolean;
  };
  const SLACK = 2; // px: rounding, borders and the half pixels of anti-aliasing are not overlaps
  const CONTROL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const root = document.documentElement;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const css = (el: Element) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };
  const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const nameOf = (el: Element) => {
    const said = (el.getAttribute('aria-label') || words(el) || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim();
    const first = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0];
    return `${el.tagName.toLowerCase()}${first ? `.${first}` : ''}${said ? ` "${said.length > 48 ? `${said.slice(0, 47)}…` : said}"` : ''}`;
  };
  const visible = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const meet = (a: Rect, b: Rect): Rect => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const crossing = (a: Rect, b: Rect) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const empty = (r: Rect) => r.right - r.left < 1 || r.bottom - r.top < 1;
  // Makes its positioned descendants (fixed ones too) its own: a transform, a filter, containment, a container.
  const holds = (s: CSSStyleDeclaration) =>
    s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || s.containerType !== 'normal' || /paint|layout|strict|content/.test(s.contain) || /transform|filter|perspective/.test(s.willChange);
  const topLayer = (el: Element) => el.matches(':popover-open, :modal');
  /** The box whose overflow comes next around el: its parent, or for a positioned element its containing block. */
  const clipParent = (el: Element): Element | null => {
    if (topLayer(el)) return null;
    const position = css(el).position;
    let up = el.parentElement;
    if (position === 'absolute') while (up && up !== root && css(up).position === 'static' && !holds(css(up))) up = up.parentElement;
    if (position === 'fixed') while (up && up !== root && !holds(css(up))) up = up.parentElement;
    return up && up !== root && up !== document.body ? up : null;
  };
  const NOWHERE: Around = {
    hidden: false,
    view: { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity },
    cutX: { left: -Infinity, right: Infinity, by: null },
    cutY: { top: -Infinity, bottom: Infinity, by: null },
    scrollsX: false,
    scrollsY: false,
  };
  const ownHidden = (s: CSSStyleDeclaration) => s.clipPath !== 'none' || (s.position !== 'static' && s.clip !== 'auto' && s.clip !== '');
  const inside = new Map<Element, Around>();
  /** What the boxes around el do to el's own box. */
  const around = (el: Element): Around => {
    const up = clipParent(el);
    return up ? within(up) : NOWHERE;
  };
  /** What el and the boxes around it do to what el holds. */
  const within = (el: Element): Around => {
    const known = inside.get(el);
    if (known) return known;
    const outer = around(el);
    const s = css(el);
    let result = outer;
    const clipsX = s.overflowX !== 'visible', clipsY = s.overflowY !== 'visible';
    if (outer.hidden || ownHidden(s)) result = { ...outer, hidden: true };
    else if ((clipsX || clipsY) && s.display !== 'inline' && s.display !== 'contents') {
      const r = el.getBoundingClientRect();
      const left = r.left + el.clientLeft, top = r.top + el.clientTop;
      const pad = { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
      // A box of a pixel or less that clips: the visually hidden pattern.
      if (r.width <= 1 || r.height <= 1) result = { ...outer, hidden: true };
      else {
        const scrollsX = s.overflowX === 'auto' || s.overflowX === 'scroll';
        const scrollsY = s.overflowY === 'auto' || s.overflowY === 'scroll';
        result = {
          hidden: false,
          view: meet(outer.view, { left: clipsX ? pad.left : -Infinity, right: clipsX ? pad.right : Infinity, top: clipsY ? pad.top : -Infinity, bottom: clipsY ? pad.bottom : Infinity }),
          cutX: scrollsX ? NOWHERE.cutX : clipsX && !outer.scrollsX ? { left: Math.max(outer.cutX.left, pad.left), right: Math.min(outer.cutX.right, pad.right), by: el } : outer.cutX,
          cutY: scrollsY ? NOWHERE.cutY : clipsY && !outer.scrollsY ? { top: Math.max(outer.cutY.top, pad.top), bottom: Math.min(outer.cutY.bottom, pad.bottom), by: el } : outer.cutY,
          scrollsX: outer.scrollsX || scrollsX,
          scrollsY: outer.scrollsY || scrollsY,
        };
      }
    }
    inside.set(el, result);
    return result;
  };
  /**
   * Boxes sticky to the foot of the window and stuck there, above their place in the page: found by laying each out
   * where it would sit unstuck for a moment (a sticky box keeps its room in the page, so nothing else moves) and
   * putting it back before anything else is measured.
   */
  const stuck = new Set<Element>();
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (css(el).position !== 'sticky' || css(el).bottom === 'auto') continue;
    const at = el.getBoundingClientRect();
    const style = (el as HTMLElement).style;
    const was = { value: style.getPropertyValue('position'), priority: style.getPropertyPriority('position') };
    style.setProperty('position', 'static', 'important');
    const home = el.getBoundingClientRect();
    if (was.value) style.setProperty('position', was.value, was.priority);
    else style.removeProperty('position');
    if (at.top < home.top - 1) stuck.add(el);
  }
  const layers = new Map<Element, Element | null>();
  /** The fixed, top-layer or stuck sticky element el is drawn in (null: the page itself). */
  const layerOf = (el: Element): Element | null => {
    if (layers.has(el)) return layers.get(el)!;
    const layer = css(el).position === 'fixed' || topLayer(el) || stuck.has(el) ? el : el.parentElement && el.parentElement !== root ? layerOf(el.parentElement) : null;
    layers.set(el, layer);
    return layer;
  };

  const faults: string[] = [];
  const truncated: string[] = [];
  type Item = { el: Element; name: string; layer: Element | null; box: Rect; parts: Rect[]; around: Around };
  const items: Item[] = [];
  const shownText = (() => {
    let text: string | undefined;
    return () => (text ??= document.body.innerText.replace(/\s+/g, ' '));
  })();
  /** Where the full words of el, shortened with an ellipsis, can be read; null when nowhere. */
  const fullWords = (el: Element) => {
    const all = words(el);
    for (let up: Element | null = el; up; up = up.parentElement) if (up.getAttribute('title')?.includes(all)) return 'its title';
    const control = el.closest(CONTROL);
    if (control && control !== el && (control.getAttribute('aria-label') ?? words(control)).includes(all) && words(control) !== all) return `the name of ${nameOf(control)}`;
    if (shownText().split(all).length > 2) return 'the same words elsewhere on the page';
    return null;
  };
  let ruler: CanvasRenderingContext2D | null | undefined;
  /**
   * el's words cut by its own overflow: fine when shortened on purpose and readable elsewhere. A text field's value
   * is left out: one longer than its field scrolls inside it, as in every browser (a search word at 320 px, a long
   * title). Its placeholder is POII's own hint and must fit: an empty one-line field is measured with its font.
   */
  const ownWords = (el: Element, name: string) => {
    const s = css(el);
    if (el instanceof HTMLInputElement && !el.value && el.placeholder && !el.matches('[type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"]')) {
      ruler ??= document.createElement('canvas').getContext('2d');
      if (!ruler) return;
      ruler.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      // The box the words are typed in: the field's width less its edges and padding. (Not clientWidth: for a field,
      // Chromium may give the width inside the padding already, and taking the padding off again left the menu's
      // search field 41 px of room where it has 141.)
      const room = inner(el).width;
      const needs = ruler.measureText(el.placeholder).width;
      if (needs > room + 1) faults.push(`${name}: its placeholder is cut (${Math.round(needs)} px of words in ${Math.round(room)} px)`);
      return;
    }
    if (s.display === 'inline' || s.display === 'contents' || el.matches('input, textarea')) return;
    const cutX = (s.overflowX === 'hidden' || s.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1;
    const cutY = (s.overflowY === 'hidden' || s.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1;
    if (!cutX && !cutY) return;
    const onPurpose = (cutX && s.textOverflow === 'ellipsis') || (cutY && s.webkitLineClamp !== 'none' && s.webkitLineClamp !== '');
    const where = onPurpose ? fullWords(el) : null;
    if (where) truncated.push(`${name} is shortened with an ellipsis; the full words are in ${where}`);
    else faults.push(`${name}: its words are cut${onPurpose ? ' (an ellipsis, and the full words are nowhere else)' : ''}`);
  };

  for (const el of Array.from(document.body.querySelectorAll(`${CONTROL}, h1, h2, h3, h4, h5, h6`))) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const at = around(el);
    if (at.hidden || ownHidden(css(el))) continue;
    const layer = layerOf(el);
    // Wholly off the window on purpose: the skip link above the page, a sheet waiting off to one side.
    if (r.right <= 0 || r.left >= width || r.bottom + (layer ? 0 : window.scrollY) <= 0) continue;
    const name = nameOf(el);
    if (r.left < at.cutX.left - SLACK || r.right > at.cutX.right + SLACK) faults.push(`${name} is cut at the side by ${nameOf(at.cutX.by!)} (overflow ${css(at.cutX.by!).overflowX})`);
    else if (r.top < at.cutY.top - SLACK || r.bottom > at.cutY.bottom + SLACK) faults.push(`${name} is cut at the top or bottom by ${nameOf(at.cutY.by!)} (overflow ${css(at.cutY.by!).overflowY})`);
    else if (!at.scrollsX && (r.left < -1 || r.right > width + 1)) faults.push(`${name} runs off the window sideways (${Math.round(r.left)} to ${Math.round(r.right)} px of ${width})`);
    ownWords(el, name);
    if (!el.matches(CONTROL)) continue;
    const parts = (typedIn(el) ? [inner(el)] : Array.from(el.getClientRects())).map(p => meet(p, at.view)).filter(p => !empty(p));
    if (parts.length) items.push({ el, name, layer, box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, parts, around: at });
  }

  // Shortened on purpose anywhere else (a short word under a menu icon, a greeting).
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const s = css(el);
    if (s.textOverflow !== 'ellipsis' || el.matches(`${CONTROL}, h1, h2, h3, h4, h5, h6`)) continue;
    if (!visible(el) || within(el).hidden) continue;
    ownWords(el, nameOf(el));
  }

  // Two controls crossing each other, in the same layer. Sorted by top, so the inner loop stops at the first
  // control that starts below the current one's bottom.
  items.sort((a, b) => a.box.top - b.box.top);
  for (const [i, a] of items.entries()) {
    for (const b of items.slice(i + 1)) {
      if (b.box.top >= a.box.bottom) break;
      if (a.layer !== b.layer || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const most = Math.max(...a.parts.flatMap(p => b.parts.map(q => crossing(p, q))));
      if (most > SLACK) faults.push(`${a.name} and ${b.name} overlap (by ${Math.round(most)} px)`);
    }
  }

  // Words drawn over a control they are not part of (each line of each text on its own, as far as it is visible).
  const visibleParent = new Map<Element, boolean>();
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const reported = new Set<string>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!/\S/.test(node.nodeValue ?? '')) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    let drawn = visibleParent.get(parent);
    // Words straight inside a closed fold (outside its summary) are not drawn, though the fold itself is visible and
    // the browser still gives their lines a place (the sign-in page's note for the person who set up POII).
    const folded = parent instanceof HTMLDetailsElement && !parent.open;
    if (drawn === undefined) visibleParent.set(parent, (drawn = !folded && visible(parent) && !within(parent).hidden));
    if (!drawn) continue;
    const layer = layerOf(parent);
    const view = within(parent).view;
    range.selectNodeContents(node);
    for (const line of Array.from(range.getClientRects())) {
      const part = meet(line, view);
      if (empty(part)) continue;
      for (const item of items) {
        if (item.layer !== layer || item.box.top >= part.bottom || item.box.bottom <= part.top || item.el.contains(node)) continue;
        if (item.parts.some(p => crossing(p, part) > SLACK)) {
          const fault = `the words "${(node.nodeValue ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}" are drawn over ${item.name}`;
          if (!reported.has(fault)) faults.push(fault);
          reported.add(fault);
        }
      }
    }
  }

  // A bar fixed to the bottom (or top) of the window, across it, such as the bar for marking a selection: every control of the
  // page itself must be able to scroll clear of it. Sheets (taller than a third of the window) cover the page on
  // purpose and close. A stuck sticky box is no such bar: it goes back to its place in the page, after what it covered.
  let clearTop = 0, clearBottom = height;
  for (const layer of new Set(items.map(item => item.layer))) {
    if (!layer || stuck.has(layer)) continue;
    const r = layer.getBoundingClientRect();
    if (r.width < width * 0.9 || r.height > height / 3) continue;
    if (Math.abs(r.bottom - height) <= 1) clearBottom = Math.min(clearBottom, r.top);
    else if (r.top <= 1) clearTop = Math.max(clearTop, r.bottom);
  }
  const furthest = root.scrollHeight - height;
  for (const item of items) {
    if (item.layer || item.around.scrollsY || item.around.view.bottom !== Infinity) continue;
    const top = item.box.top + window.scrollY, bottom = item.box.bottom + window.scrollY;
    if (bottom - top > clearBottom - clearTop) continue;
    if (Math.max(0, bottom - clearBottom) > Math.min(furthest, top - clearTop) + SLACK) faults.push(`${item.name} stays under a bar fixed to the window however far the page scrolls`);
  }

  return {
    viewport: { width: window.innerWidth, height: window.innerHeight, client: document.documentElement.clientWidth },
    scrollWidth: document.documentElement.scrollWidth,
    nav: nav && shown(nav) ? box(nav) : null,
    headings,
    controls,
    menu,
    header,
    faults,
    truncated,
    took: performance.now() - started,
  };
}

/** Measures once the page's fonts are there: a page opened by a spec itself, or changed since, is waited for here. */
// The device classes follow the text size (em media queries), as the stylesheet's do (lib/navigation DEVICE_WIDTHS).
async function measure(page: Page): Promise<Layout> {
  await fontsReady(page);
  return page.evaluate(measureInBrowser, { ...DEVICE_WIDTHS });
}

/** The clipping and overlap part of the measurement alone, for the test that proves the check sees what it should. */
export async function layoutFaults(page: Page): Promise<{ faults: string[]; truncated: string[] }> {
  const { faults, truncated } = await measure(page);
  return { faults, truncated };
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/**
 * No horizontal scroll; the menu's landmark and exactly one main heading are visible, inside the window's width, not
 * clipped and not overlapping; every menu control is at least 44×44 px and overlaps no other; the header's items do
 * not overlap. Measured at the top of the page, as it first appears.
 *
 * "The menu is visible" (ADR-0023 §2: a drawer on a phone, a rail on a tablet, a side menu on a desktop) means, by the
 * class the window is in: on a desktop every item of the menu is laid out and there is no menu button; on a tablet
 * the menu button and the rail's ways in are in sight; on a phone the menu button is. Wherever there is a button, it
 * says "Open the menu" and opens a native popover that sits inside the landmark and holds the items, so they are one
 * press away without script (the drawer itself, opened: screens.spec.ts, keyboard.spec.ts and no-script.spec.ts).
 *
 * A page without the menu (sign-in, `menu: false`) must show none, and is checked for the rest. Then every control and
 * heading on the page: none cut, off the window or overlapping (see measureInBrowser; a soft assertion, so one run
 * lists every page that fails). Returns the words shortened on purpose, for the report, and how long the browser took
 * to measure.
 */
export async function expectSoundLayout(page: Page, what: string, { menu = true }: { menu?: boolean } = {}): Promise<{ truncated: string[]; took: number }> {
  const layout = await measure(page);
  const width = Math.min(layout.viewport.width, layout.viewport.client);
  expect(layout.scrollWidth, `${what}: the page scrolls sideways (content ${layout.scrollWidth} px, window ${width} px)`).toBeLessThanOrEqual(width);
  expect.soft(layout.faults, `${what}: controls or headings cut, off the window or overlapping`).toEqual([]);
  const found = { truncated: layout.truncated, took: layout.took };

  if (!menu) {
    expect(layout.nav, `${what}: no navigation on this page`).toBeNull();
    // Nor a way in from the header, or a word on whether AI is set up: not in the page, nor in the data it came with.
    await expect(page.getByTestId('header-search'), `${what}: no Search in the header`).toHaveCount(0);
    await expect(page.getByTestId('menu-open'), `${what}: no menu button`).toHaveCount(0);
    await expect(page.getByTestId('ai-pill'), `${what}: no word on whether AI is on`).toHaveCount(0);
    expect(await page.content(), `${what}: the page carries no word on whether AI is on`).not.toMatch(/menu-ai|AI-assisted extraction|AI assistance is off/);
    expect(layout.headings, `${what}: exactly one main heading is visible`).toHaveLength(1);
    const heading = layout.headings[0]!;
    expect(heading.left, `${what}: the heading starts inside the window`).toBeGreaterThanOrEqual(-0.5);
    expect(heading.right, `${what}: the heading ends inside the window`).toBeLessThanOrEqual(width + 0.5);
    expect(heading.clipped, `${what}: the heading's text is clipped`).toBe(false);
    expect(heading.coveredBy, `${what}: something covers the heading`).toBeNull();
    return found;
  }

  expect(layout.nav, `${what}: the navigation is visible`).not.toBeNull();
  const nav = layout.nav!;
  expect(nav.left, `${what}: navigation starts inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(nav.right, `${what}: navigation ends inside the window`).toBeLessThanOrEqual(width + 0.5);

  expect(layout.headings, `${what}: exactly one main heading is visible`).toHaveLength(1);
  const heading = layout.headings[0]!;
  expect(heading.left, `${what}: the heading starts inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(heading.right, `${what}: the heading ends inside the window`).toBeLessThanOrEqual(width + 0.5);
  expect(heading.top, `${what}: the heading is in the first screen`).toBeLessThan(layout.viewport.height);
  expect(heading.clipped, `${what}: the heading's text is clipped`).toBe(false);
  expect(overlap(heading, nav), `${what}: the heading and the navigation overlap`).toBe(0);
  expect(heading.coveredBy, `${what}: something covers the heading`).toBeNull();

  // The least a menu holds, for someone who may only read: Home, Waiting for review, The current picture, All files
  // and folders, All projects, Sources, Current decisions, All records, Topics and tags, Rules, Export and Glossary.
  const inMenu = layout.menu;
  expect(inMenu.links, `${what}: the menu holds its items`).toBeGreaterThanOrEqual(12);
  if (inMenu.deviceClass === 'desktop') {
    expect(inMenu.button, `${what}: a desktop shows the side menu, not a menu button`).toBeNull();
    expect(inMenu.shownLinks, `${what}: the side menu shows every item, but for the person's list folded under their name`).toBe(inMenu.links - inMenu.foldedLinks);
  } else {
    expect(inMenu.button, `${what}: the menu button is in sight`).not.toBeNull();
    expect(inMenu.button!.name, `${what}: the menu button says what it does`).toMatch(/^Open the menu/);
    expect(inMenu.opensInNav, `${what}: the menu button opens the menu, a native popover inside the landmark, without script`).toBe(true);
    if (inMenu.deviceClass === 'tablet') {
      expect(inMenu.shownLinks, `${what}: the rail shows the ways in`).toBeGreaterThanOrEqual(4);
      expect(inMenu.shownLinks, `${what}: the rail shows only the ways in; the rest is in the drawer`).toBeLessThan(inMenu.links);
    } else {
      expect(inMenu.shownLinks, `${what}: on a phone the closed menu shows no item`).toBe(0);
    }
  }
  expect(layout.controls.length, `${what}: the menu shows its controls`).toBeGreaterThanOrEqual(inMenu.deviceClass === 'desktop' ? 12 : inMenu.deviceClass === 'tablet' ? 5 : 1);
  // One assertion for all of the menu's controls, not one for each pair: a side menu has some thirty-five, and
  // six hundred assertions a page, each a step in the report, made a desktop walk of every page three times as long.
  const controlFaults: string[] = [];
  for (const [i, control] of layout.controls.entries()) {
    if (control.width < 44) controlFaults.push(`"${control.name}" is ${control.width} px wide, under 44`);
    if (control.height < 44) controlFaults.push(`"${control.name}" is ${control.height} px high, under 44`);
    if (control.left < -0.5) controlFaults.push(`"${control.name}" starts outside the window (${control.left})`);
    if (control.right > width + 0.5) controlFaults.push(`"${control.name}" ends outside the window (${control.right} of ${width})`);
    for (const other of layout.controls.slice(i + 1)) {
      if (overlap(control.area, other.area) > 0.5) controlFaults.push(`"${control.name}" and "${other.name}" overlap`);
    }
  }
  expect(controlFaults, `${what}: the menu's controls are 44 px or more each way, inside the window, and none overlaps another`).toEqual([]);
  for (const [i, item] of layout.header.entries()) {
    expect(item.right, `${what}: header item "${item.name}" ends inside the window`).toBeLessThanOrEqual(width + 0.5);
    for (const other of layout.header.slice(i + 1)) {
      expect(overlap(item, other), `${what}: header items "${item.name}" and "${other.name}" overlap`).toBeLessThanOrEqual(0.5);
    }
  }
  return found;
}

/** With SCREENSHOT_DIR set, saves a full-page screenshot for a person to look at. Nothing compares pixels. */
export async function saveScreenshot(page: Page, name: string) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${name.replace(/[^A-Za-z0-9×%.-]+/g, '-')}.png`, fullPage: true });
}
