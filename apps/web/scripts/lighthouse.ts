// Page speed, the lab half. ADR-0015 "Targets": "LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75, phones and desktops
// separately", measured by real-user timing sent to POII's own API (lib/page-timing.ts) and by "Lighthouse CI on a
// mid-range phone profile over slow 4G". This file holds the second: the budgets, the profile, and the arithmetic.
//
// - test/lighthouse.lab.ts runs Lighthouse on six key pages of the production build and uses everything here
//   (`pnpm --filter @poii/web lighthouse`, playwright.lighthouse.config.ts; in CI after the browser smoke).
// - test/lighthouse.test.ts covers everything here, with no browser.
//
// The profile is Lighthouse's default configuration (`lighthouse:default`, its mobile settings), performance only:
// a Moto G Power screen (412×823 at 1.75×), the CPU slowed down 4×, and slow 4G (150 ms round trip, 1.6 Mbps down,
// 750 kbps up), simulated (Lighthouse loads the page at full speed and computes what that network and CPU would have
// given). `--preset=perf` would switch to throttling the browser itself, which is noisier on a shared CI machine, and
// `--preset=desktop` is the wrong device. profileProblems() checks every run against this, so a Lighthouse release
// that changes its defaults shows up here instead of quietly measuring something else.
//
// INP needs a person: it is the time from their tap or key press to the next paint, and a page load has none.
// Lighthouse cannot measure it. Total Blocking Time (how long the main thread was blocked, beyond 50 ms per task,
// while the page loaded) is the lab stand-in Lighthouse and web.dev name for it; the budget is Lighthouse's own line
// for a good TBT on mobile. The real INP comes from real users only.
//
// Lighthouse is not a dependency of the web app but of tools/lighthouse, so that no image installs it (the API image
// keeps the whole node_modules of its build, which installs the web app's development dependencies too). Nothing here
// imports it: test/lighthouse.lab.ts runs its command line from there, and LabConfig below is the part of its
// configuration this check sets.
import { formatTable } from './page-weight';

/** ADR-0015 Targets: LCP ≤ 2.5 s. */
export const LCP_BUDGET_MS = 2500;
/** ADR-0015 Targets: CLS ≤ 0.1. */
export const CLS_BUDGET = 0.1;
/** Not a target of ADR-0015: the lab stand-in for INP ≤ 200 ms. Lighthouse marks a mobile TBT up to 200 ms as good (green). */
export const TBT_BUDGET_MS = 200;
/** Runs per page; each figure is the median of them (one run on a shared machine can be off by a lot). */
export const LAB_RUNS = 3;
/**
 * Lighthouse errors that ask to run it again: a trace it failed to record ("Something went wrong with recording the
 * trace over your page load. Please run Lighthouse again."), and NO_FCP ("The page did not paint any content. Please
 * ensure you keep the browser window in the foreground during the load and try again."), which a busy machine gives
 * for a page that has just answered. A run that ends in one of these is run again, at most LAB_RETRIES times; a page
 * that fails every time is reported as not measured. Any other error (the page did not load, hung, or has no LCP) is
 * reported at once.
 */
export const RETRY_ERRORS: readonly string[] = ['NO_TRACING_STARTED', 'NO_RESOURCE_REQUEST', 'NO_NAVSTART', 'NO_DCL', 'NO_FMP', 'NO_FCP'];
export const LAB_RETRIES = 2;
/** Where the reports and the summary go, relative to apps/web (gitignored; CI uploads it as an artifact). */
export const LIGHTHOUSE_REPORT_DIR = 'lighthouse-report';

/** Lighthouse's own mobile defaults, which profileProblems() expects. Values as Lighthouse 13 states them. */
export const PHONE_PROFILE = {
  formFactor: 'mobile',
  throttlingMethod: 'simulate',
  screen: { width: 412, height: 823, deviceScaleFactor: 1.75 },
  /** Slow 4G and a mid-range phone's CPU (Lighthouse's `mobileSlow4G`). */
  throttling: { rttMs: 150, throughputKbps: 1.6 * 1024, cpuSlowdownMultiplier: 4 },
} as const;

/**
 * The Lighthouse configuration file this check writes for Lighthouse's command line (`--config-path`): the part of
 * Lighthouse's own `Config` type that is set here, with the same names (Lighthouse 13: `extends`, and in `settings`
 * `onlyCategories`, `disableFullPageScreenshot` and `blankPage`).
 */
export type LabConfig = {
  extends: 'lighthouse:default';
  settings: { onlyCategories: string[]; disableFullPageScreenshot: boolean; blankPage?: string };
};

/**
 * The Lighthouse configuration: its default (mobile) with only the performance category, and no full-page screenshot
 * (it makes each report larger and adds nothing to the figures).
 */
export const LAB_CONFIG: LabConfig = {
  extends: 'lighthouse:default',
  settings: { onlyCategories: ['performance'], disableFullPageScreenshot: true },
};

/**
 * The static file of the web app that Lighthouse opens before each measured page, instead of `about:blank`.
 * POII's pages send `Cross-Origin-Opener-Policy: same-origin`, so going from `about:blank` to one of them moves the
 * tab into a new browsing context group, and Lighthouse 13.7 then lost the trace's start of navigation (NO_NAVSTART)
 * in four runs out of five, on a plain page with only that header. From a page of the same origin with the same
 * policy, five out of five ran, with the same LCP within a few milliseconds. The icon has that policy too (every
 * response does: SHARED_HEADERS in src/lib/security-headers.ts), runs no script, and Lighthouse clears the cache and
 * storage after opening it, so the measured load is still a first visit.
 */
export const BLANK_PAGE_PATH = '/icon.svg';

/** LAB_CONFIG with the web app's own blank page (BLANK_PAGE_PATH on the origin of the pages measured). */
export function labConfig(webUrl: string): LabConfig {
  return { ...LAB_CONFIG, settings: { ...LAB_CONFIG.settings, blankPage: new URL(BLANK_PAGE_PATH, webUrl).toString() } };
}

/** The part of a Lighthouse result (LHR) read here. */
export type LabResult = {
  lighthouseVersion: string;
  requestedUrl?: string;
  finalDisplayedUrl: string;
  runtimeError?: { code: string; message: string };
  runWarnings: string[];
  configSettings: {
    formFactor?: string;
    throttlingMethod?: string;
    screenEmulation?: { mobile?: boolean; width?: number; height?: number; deviceScaleFactor?: number; disabled?: boolean };
    throttling?: { rttMs?: number; throughputKbps?: number; cpuSlowdownMultiplier?: number };
  };
  audits: Record<string, { numericValue?: number } | undefined>;
  categories: Record<string, { score: number | null } | undefined>;
};

/** One run's figures. Milliseconds, except CLS (no unit) and the score (0 to 100). */
export type LabMetrics = { lcpMs: number; cls: number; tbtMs: number; fcpMs: number; score: number };

/** What the profile of a run differs in from PHONE_PROFILE; empty when it is the mid-range phone over slow 4G. */
export function profileProblems(settings: LabResult['configSettings']): string[] {
  const problems: string[] = [];
  const expect = (what: string, actual: unknown, expected: unknown) => {
    if (actual !== expected) problems.push(`${what} is ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`);
  };
  expect('formFactor', settings.formFactor, PHONE_PROFILE.formFactor);
  expect('throttlingMethod', settings.throttlingMethod, PHONE_PROFILE.throttlingMethod);
  const screen = settings.screenEmulation ?? {};
  expect('screenEmulation.mobile', screen.mobile, true);
  expect('screenEmulation.disabled', screen.disabled ?? false, false);
  expect('screenEmulation.width', screen.width, PHONE_PROFILE.screen.width);
  expect('screenEmulation.height', screen.height, PHONE_PROFILE.screen.height);
  expect('screenEmulation.deviceScaleFactor', screen.deviceScaleFactor, PHONE_PROFILE.screen.deviceScaleFactor);
  const throttling = settings.throttling ?? {};
  expect('throttling.rttMs', throttling.rttMs, PHONE_PROFILE.throttling.rttMs);
  expect('throttling.throughputKbps', throttling.throughputKbps, PHONE_PROFILE.throttling.throughputKbps);
  expect('throttling.cpuSlowdownMultiplier', throttling.cpuSlowdownMultiplier, PHONE_PROFILE.throttling.cpuSlowdownMultiplier);
  return problems;
}

/** The figures of one run. Throws when the run failed or a figure is missing: a run that measured nothing is no pass. */
export function metricsOf(lhr: LabResult): LabMetrics {
  if (lhr.runtimeError) throw new Error(`Lighthouse could not measure ${lhr.requestedUrl ?? lhr.finalDisplayedUrl}: ${lhr.runtimeError.code} ${lhr.runtimeError.message}`);
  const value = (audit: string) => {
    const v = lhr.audits[audit]?.numericValue;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Lighthouse result has no ${audit} figure`);
    return v;
  };
  const score = lhr.categories.performance?.score;
  if (typeof score !== 'number') throw new Error('Lighthouse result has no performance score');
  return {
    lcpMs: value('largest-contentful-paint'),
    cls: value('cumulative-layout-shift'),
    tbtMs: value('total-blocking-time'),
    fcpMs: value('first-contentful-paint'),
    score: Math.round(score * 100),
  };
}

/** The middle value; for an even count, the mean of the two middle ones. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median of nothing');
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Each figure is the median over the runs, on its own. */
export function medianMetrics(runs: readonly LabMetrics[]): LabMetrics {
  const of = (key: keyof LabMetrics) => median(runs.map(r => r[key]));
  return { lcpMs: of('lcpMs'), cls: of('cls'), tbtMs: of('tbtMs'), fcpMs: of('fcpMs'), score: of('score') };
}

/** The run whose LCP is the median (the lower middle for an even count): its report is the one kept. */
export function representativeRun(runs: readonly LabMetrics[]): number {
  if (runs.length === 0) throw new Error('no runs');
  const order = runs.map((r, i) => ({ lcp: r.lcpMs, i })).sort((a, b) => a.lcp - b.lcp || a.i - b.i);
  return order[Math.floor((order.length - 1) / 2)]!.i;
}

/** Each budget the figures exceed, as a sentence. Empty when all are within. */
export function overBudget(metrics: LabMetrics): string[] {
  const over: string[] = [];
  if (metrics.lcpMs > LCP_BUDGET_MS) over.push(`LCP ${seconds(metrics.lcpMs)} s over ${seconds(LCP_BUDGET_MS)} s`);
  if (metrics.cls > CLS_BUDGET) over.push(`CLS ${metrics.cls.toFixed(3)} over ${CLS_BUDGET}`);
  if (metrics.tbtMs > TBT_BUDGET_MS) over.push(`TBT ${Math.round(metrics.tbtMs)} ms over ${TBT_BUDGET_MS} ms (the lab stand-in for INP)`);
  return over;
}

/** One page's outcome: its median figures, or why it could not be measured. */
export type PageOutcome = {
  name: string;
  route: string;
  runs: LabMetrics[];
  median?: LabMetrics;
  /** Budgets the median exceeds. */
  over: string[];
  /** Why the page was not measured, or what was wrong with the measurement (profile, address). */
  errors: string[];
  warnings: string[];
  report?: string;
};

const seconds = (ms: number) => (ms / 1000).toFixed(2);

/** The table as plain text, for the log. */
export function summaryTable(pages: readonly PageOutcome[]): string {
  const rows = pages.map(p =>
    p.median
      ? [p.name, p.route, seconds(p.median.lcpMs), p.median.cls.toFixed(3), String(Math.round(p.median.tbtMs)), seconds(p.median.fcpMs), String(Math.round(p.median.score)), verdictOf(p)]
      : [p.name, p.route, '-', '-', '-', '-', '-', verdictOf(p)],
  );
  return formatTable(['Page', 'Route', 'LCP s', 'CLS', 'TBT ms', 'FCP s', 'Score', 'Verdict'], rows);
}

function verdictOf(p: PageOutcome): string {
  if (p.errors.length || !p.median) return 'NOT MEASURED';
  return p.over.length ? 'OVER BUDGET' : 'within';
}

/** The summary as Markdown, for the job summary in CI and summary.md beside the reports. */
export function summaryMarkdown(pages: readonly PageOutcome[], lighthouseVersion: string, runs = LAB_RUNS): string {
  // A table cell: a backslash is escaped first, so an escaped bar cannot be undone by one already in the text.
  const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  const lines = [
    `### Page speed, lab: Lighthouse ${lighthouseVersion} on a mid-range phone over slow 4G`,
    '',
    `Lighthouse's default mobile profile: a ${PHONE_PROFILE.screen.width}×${PHONE_PROFILE.screen.height} phone screen, the CPU slowed down ${PHONE_PROFILE.throttling.cpuSlowdownMultiplier}×, ` +
      `slow 4G (${PHONE_PROFILE.throttling.rttMs} ms round trip, 1.6 Mbps), simulated. Each figure is the median of ${runs} runs. ` +
      'INP needs a person to tap or type, so Lighthouse cannot measure it: Total Blocking Time stands in for it here.',
    '',
    `| Page | LCP (≤ ${seconds(LCP_BUDGET_MS)} s) | CLS (≤ ${CLS_BUDGET}) | TBT, for INP (≤ ${TBT_BUDGET_MS} ms) | FCP | Score | Verdict |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...pages.map(p => {
      const name = `${cell(p.name)} \`${cell(p.route)}\``;
      if (!p.median) return `| ${name} | | | | | | **not measured** |`;
      const m = p.median;
      const verdict = p.errors.length ? '**not measured**' : p.over.length ? `**over budget**: ${cell(p.over.join('; '))}` : 'within';
      return `| ${name} | ${seconds(m.lcpMs)} s | ${m.cls.toFixed(3)} | ${Math.round(m.tbtMs)} ms | ${seconds(m.fcpMs)} s | ${Math.round(m.score)} | ${verdict} |`;
    }),
  ];
  const notes = pages.flatMap(p => [...p.errors.map(e => `- ${p.name}, not measured: ${e}`), ...p.warnings.map(w => `- ${p.name}: ${w}`)]);
  if (notes.length) lines.push('', ...notes);
  lines.push(
    '',
    `One report per page, of its median run: in CI in the \`poii-lighthouse-report\` artifact, locally in \`apps/web/${LIGHTHOUSE_REPORT_DIR}\`. ` +
      'How to read them: `docs/lighthouse.md`.',
    '',
  );
  return lines.join('\n');
}

/** A file name for a page's report: `Reading a long source` is `reading-a-long-source`. */
export function reportName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) throw new Error(`no file name for ${JSON.stringify(name)}`);
  return slug;
}
