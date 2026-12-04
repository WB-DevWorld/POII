// Page speed, the lab half (ADR-0015 Targets; budgets, profile and arithmetic in scripts/lighthouse.ts): Lighthouse
// on six key pages of the production build, on a mid-range phone over slow 4G. Not part of the browser smoke (its
// name does not end in .spec.ts); run it with
//
//   pnpm --filter @poii/web lighthouse
//
// which starts the built API and web app exactly as the smoke does (playwright.lighthouse.config.ts reuses
// playwright.config.ts), against the database DATABASE_URL names. The pages show the browser tests' fictional
// workspace (screenSeed() in test/screens.ts), under local-owner as in the smoke, so no session is needed.
//
// Each run is Lighthouse's own command line, which starts a fresh Chrome (chrome-launcher, as Lighthouse CI does):
// Playwright's Chromium, the one `playwright install chromium` put there, in Chrome's new headless mode. Error
// reporting is off, so nothing leaves the machine. Each page is fetched once first, so the server has loaded that
// route's code, then measured LAB_RUNS times; each figure is the median. The reports (HTML, the median run) and summary.md / summary.json go to
// apps/web/lighthouse-report; in GitHub Actions the table is also written to the job summary. The summary is written
// after the test, so a run that times out still says how far it got.
//
// One test for all six pages, so a page over budget or a run that fails does not stop the others or restart the
// worker. It fails at the end if any page is over budget or could not be measured. Whether that fails CI is the
// workflow's choice (.github/workflows/ci.yml, "Page speed, lab").
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import {
  LAB_RETRIES, LAB_RUNS, LIGHTHOUSE_REPORT_DIR, RETRY_ERRORS, labConfig, medianMetrics, metricsOf, overBudget, profileProblems, reportName,
  representativeRun, summaryMarkdown, summaryTable, type LabMetrics, type LabResult, type PageOutcome,
} from '../scripts/lighthouse';
import { screenSeed, type ScreenSeed } from './screens';

/** The key pages: Start, the reading view of a long source, a decision, the current picture, Files and folders, search. */
const LAB_PAGES: Array<{ name: string; route: string; path: (seed: ScreenSeed) => string }> = [
  { name: 'Start', route: '/', path: () => '/' },
  // A conversation of about 70 KB of text; its first page holds about 45 KB, as much as any page of the reading view
  // holds however long the source is (lib/reading.ts readingPages), so a longer source loads no more.
  { name: 'Reading a long source', route: '/sources/[id]/read', path: s => `/sources/${s.longSourceId}/read` },
  { name: 'A decision', route: '/records/[id]', path: s => `/records/${s.decisionId}` },
  { name: 'The current picture', route: '/picture', path: () => '/picture' },
  { name: 'Files and folders', route: '/files', path: () => '/files' },
  { name: 'Search', route: '/search', path: s => `/search?q=${s.word}` },
];

const apiUrl = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
const reportDir = join(__dirname, '..', LIGHTHOUSE_REPORT_DIR);
const outcomes: PageOutcome[] = [];
let lighthouseVersion = 'unknown';

/**
 * Lighthouse's command line: an ES module, run as its own Node process (Playwright loads this file as CommonJS).
 * Lighthouse is a dependency of tools/lighthouse, not of the web app, so that no image installs it
 * (scripts/lighthouse.ts says why); it is resolved from there.
 */
const LIGHTHOUSE_CLI = createRequire(join(__dirname, '..', '..', '..', 'tools', 'lighthouse', 'package.json')).resolve('lighthouse/cli/index.js');
// Playwright's Chromium runs without the sandbox on Linux, as Playwright itself launches it: GitHub's Ubuntu runners
// allow no sandbox for a browser outside the system's own.
const CHROME_FLAGS = ['--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];

/** One Lighthouse run: its result, and its HTML report. A run that ends in a runtime error still writes both. */
function lighthouseRun(url: string, workDir: string, configPath: string): Promise<{ lhr: LabResult; report: string }> {
  const out = join(workDir, 'run');
  const json = `${out}.report.json`;
  const html = `${out}.report.html`;
  rmSync(json, { force: true });
  rmSync(html, { force: true });
  const args = [
    LIGHTHOUSE_CLI, url, `--config-path=${configPath}`, '--output=json', '--output=html', `--output-path=${out}`,
    `--chrome-flags=${CHROME_FLAGS.join(' ')}`, '--no-enable-error-reporting', '--quiet',
  ];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { env: { ...process.env, CHROME_PATH: chromium.executablePath() }, timeout: 180_000 }, (error, _stdout, stderr) => {
      if (existsSync(json) && existsSync(html)) {
        resolve({ lhr: JSON.parse(readFileSync(json, 'utf8')) as LabResult, report: readFileSync(html, 'utf8') });
      } else {
        const why = error ? (error.message.split('\n')[0] ?? '') : 'no error';
        reject(new Error(`Lighthouse wrote no result (${why}): ${String(stderr).slice(-500)}`));
      }
    });
  });
}

test('Lighthouse on six key pages, a mid-range phone over slow 4G: LCP, CLS and TBT within budget', async ({ baseURL }, testInfo) => {
  // About 15 s a run on a CI machine: 18 runs and a few retries fit well within 10 minutes. A busier machine can give
  // the run longer with Playwright's --timeout (in milliseconds); the step's own limit in ci.yml stays the cap there.
  test.setTimeout(Math.max(testInfo.timeout, 10 * 60_000));
  rmSync(reportDir, { recursive: true, force: true });
  mkdirSync(reportDir, { recursive: true });
  const seed = await screenSeed();
  const workDir = mkdtempSync(join(tmpdir(), 'poii-lighthouse-'));
  const configPath = join(workDir, 'config.json');
  // Lighthouse opens the web app's icon before each page, not about:blank (BLANK_PAGE_PATH says why).
  writeFileSync(configPath, JSON.stringify(labConfig(baseURL!)));
  const measure = (url: string) => lighthouseRun(url, workDir, configPath);

  try {
    for (const page of LAB_PAGES) {
      await test.step(`${page.name} (${page.route})`, async () => {
        const outcome: PageOutcome = { name: page.name, route: page.route, runs: [], over: [], errors: [], warnings: [] };
        outcomes.push(outcome);
        try {
          // A page whose API has stopped would be measured as its error notice: measure nothing then.
          const ready = await fetch(`${apiUrl}/health/ready`).then(r => r.status, () => 0);
          if (ready !== 200) throw new Error(`the API is not ready (${ready || 'no answer'}), so the page would show an error`);
          const url = new URL(page.path(seed), baseURL).toString();
          // The page itself, not a redirect (to sign-in, or another opening screen) or an error page.
          const warm = await fetch(url, { redirect: 'manual' });
          if (warm.status !== 200) throw new Error(`${page.path(seed)} answered ${warm.status} before measuring`);
          const reports: string[] = [];
          for (let run = 1; run <= LAB_RUNS; run++) {
            let { lhr, report } = await measure(url);
            // Now and then a run records no usable trace (NO_NAVSTART) or sees no paint (NO_FCP) although the page just
            // answered: Lighthouse says to run it again, so it is, and the summary says so. Any other failure, or the
            // same one every time, leaves the page not measured.
            for (let again = 1; again <= LAB_RETRIES && lhr.runtimeError && RETRY_ERRORS.includes(lhr.runtimeError.code); again++) {
              outcome.warnings.push(`run ${run}: ${lhr.runtimeError.code}, run again (${again} of ${LAB_RETRIES})`);
              ({ lhr, report } = await measure(url));
            }
            lighthouseVersion = lhr.lighthouseVersion;
            const metrics = metricsOf(lhr);
            for (const problem of profileProblems(lhr.configSettings).map(p => `profile: ${p}`)) if (!outcome.errors.includes(problem)) outcome.errors.push(problem);
            const shown = new URL(lhr.finalDisplayedUrl).pathname;
            if (shown !== new URL(url).pathname) throw new Error(`measured ${shown}, not ${new URL(url).pathname}`);
            for (const warning of lhr.runWarnings) if (!outcome.warnings.includes(warning)) outcome.warnings.push(warning);
            outcome.runs.push(metrics);
            reports.push(report);
          }
          outcome.median = medianMetrics(outcome.runs);
          outcome.over = overBudget(outcome.median);
          outcome.report = `${reportName(page.name)}.report.html`;
          writeFileSync(join(reportDir, outcome.report), reports[representativeRun(outcome.runs)]!);
        } catch (error) {
          outcome.errors.push(error instanceof Error ? error.message : String(error));
        }
      });
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  expect(outcomes.flatMap(o => o.errors.map(e => `${o.name}: ${e}`)), 'every page was measured with the phone profile').toEqual([]);
  expect(outcomes.flatMap(o => o.over.map(e => `${o.name}: ${e}`)), 'every page is within the page speed budgets').toEqual([]);
});

// After the test, passed, failed or timed out: a page it did not finish or reach is listed as not measured.
test.afterAll(() => {
  for (const outcome of outcomes) if (!outcome.median && !outcome.errors.length) outcome.errors.push('not finished before the run ended');
  for (const page of LAB_PAGES.filter(p => !outcomes.some(o => o.name === p.name))) {
    outcomes.push({ name: page.name, route: page.route, runs: [], over: [], errors: ['not reached before the run ended'], warnings: [] });
  }
  mkdirSync(reportDir, { recursive: true });
  const markdown = summaryMarkdown(outcomes, lighthouseVersion);
  console.log(`\nPage speed, lab (Lighthouse ${lighthouseVersion}, median of ${LAB_RUNS} runs):\n${summaryTable(outcomes)}\n`);
  for (const o of outcomes) for (const line of [...o.errors, ...o.warnings]) console.log(`${o.name}: ${line}`);
  writeFileSync(join(reportDir, 'summary.md'), markdown);
  const round = (m: LabMetrics) => ({ lcpMs: Math.round(m.lcpMs), cls: Number(m.cls.toFixed(4)), tbtMs: Math.round(m.tbtMs), fcpMs: Math.round(m.fcpMs), score: m.score });
  const pages = outcomes.map(o => ({ ...o, runs: o.runs.map(round), median: o.median && round(o.median) }));
  writeFileSync(join(reportDir, 'summary.json'), `${JSON.stringify({ lighthouseVersion, runsPerPage: LAB_RUNS, pages }, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
});
