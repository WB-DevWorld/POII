// Unit tests of the page speed lab check (ADR-0015 Targets, scripts/lighthouse.ts): the budgets, the profile every run
// must have, reading a Lighthouse result, the median, and the summary. No browser and no Lighthouse run: the result is
// a fixture in the shape Lighthouse 13 writes. test/lighthouse.lab.ts runs the same functions on real results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BLANK_PAGE_PATH, CLS_BUDGET, LAB_CONFIG, LAB_RETRIES, LAB_RUNS, LCP_BUDGET_MS, RETRY_ERRORS, TBT_BUDGET_MS, labConfig, median, medianMetrics, metricsOf, overBudget, profileProblems, reportName,
  representativeRun, summaryMarkdown, summaryTable, type LabMetrics, type LabResult, type PageOutcome,
} from '../scripts/lighthouse';

/** The settings of a run of Lighthouse 13.7.0's default configuration, as its result states them (abridged). */
const phoneSettings: LabResult['configSettings'] = {
  formFactor: 'mobile',
  throttlingMethod: 'simulate',
  screenEmulation: { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false },
  throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 },
};

function lhr(values: { lcp?: number; cls?: number; tbt?: number; fcp?: number; score?: number | null } = {}): LabResult {
  const { lcp = 900, cls = 0, tbt = 120, fcp = 850, score = 0.97 } = values;
  return {
    lighthouseVersion: '13.7.0',
    requestedUrl: 'http://127.0.0.1:3200/picture',
    finalDisplayedUrl: 'http://127.0.0.1:3200/picture',
    runWarnings: [],
    configSettings: phoneSettings,
    audits: {
      'largest-contentful-paint': { numericValue: lcp },
      'cumulative-layout-shift': { numericValue: cls },
      'total-blocking-time': { numericValue: tbt },
      'first-contentful-paint': { numericValue: fcp },
    },
    categories: { performance: { score } },
  };
}

const metrics = (lcpMs: number, cls = 0, tbtMs = 100): LabMetrics => ({ lcpMs, cls, tbtMs, fcpMs: lcpMs - 50, score: 95 });

test('the budgets are the ones of ADR-0015, with TBT at 200 ms for INP; three runs per page, performance only', () => {
  assert.equal(LCP_BUDGET_MS, 2500);
  assert.equal(CLS_BUDGET, 0.1);
  assert.equal(TBT_BUDGET_MS, 200);
  assert.equal(LAB_RUNS, 3);
  assert.equal(LAB_CONFIG.extends, 'lighthouse:default');
  assert.deepEqual(LAB_CONFIG.settings?.onlyCategories, ['performance']);
  // Nothing in the configuration changes the device, the network or the CPU: those are Lighthouse's mobile defaults.
  for (const key of ['formFactor', 'throttling', 'throttlingMethod', 'screenEmulation', 'emulatedUserAgent']) {
    assert.equal(LAB_CONFIG.settings && key in LAB_CONFIG.settings, false, key);
  }
});

test("Lighthouse opens the web app's static icon before each page, on the pages' own origin, not about:blank", () => {
  assert.equal(BLANK_PAGE_PATH, '/icon.svg');
  const config = labConfig('http://127.0.0.1:3200');
  assert.equal(config.settings?.blankPage, 'http://127.0.0.1:3200/icon.svg');
  assert.equal(labConfig('http://127.0.0.1:3200/some/page?x=1').settings?.blankPage, 'http://127.0.0.1:3200/icon.svg');
  // Nothing else changes.
  assert.deepEqual({ ...config, settings: { ...config.settings, blankPage: undefined } }, { ...LAB_CONFIG, settings: { ...LAB_CONFIG.settings, blankPage: undefined } });
  assert.equal(LAB_CONFIG.settings?.blankPage, undefined);
});

test("a run with Lighthouse's mobile defaults has the phone profile; anything else is named", () => {
  assert.deepEqual(profileProblems(phoneSettings), []);
  assert.deepEqual(profileProblems({ ...phoneSettings, throttlingMethod: 'devtools' }), ['throttlingMethod is "devtools", not "simulate"']);
  assert.deepEqual(
    profileProblems({
      formFactor: 'desktop',
      throttlingMethod: 'simulate',
      screenEmulation: { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
      throttling: { rttMs: 40, throughputKbps: 10240, cpuSlowdownMultiplier: 1 },
    }),
    [
      'formFactor is "desktop", not "mobile"',
      'screenEmulation.mobile is false, not true',
      'screenEmulation.width is 1350, not 412',
      'screenEmulation.height is 940, not 823',
      'screenEmulation.deviceScaleFactor is 1, not 1.75',
      'throttling.rttMs is 40, not 150',
      'throttling.throughputKbps is 10240, not 1638.4',
      'throttling.cpuSlowdownMultiplier is 1, not 4',
    ],
  );
  assert.deepEqual(profileProblems({ ...phoneSettings, screenEmulation: { ...phoneSettings.screenEmulation, disabled: true } }), [
    'screenEmulation.disabled is true, not false',
  ]);
  assert.equal(profileProblems({}).length, 9, 'no settings at all: every one is named (a missing "disabled" is not disabled)');
});

test('a run gives LCP, CLS, TBT and FCP as Lighthouse measured them, and the score out of 100', () => {
  assert.deepEqual(metricsOf(lhr({ lcp: 1234.5, cls: 0.0368, tbt: 282, fcp: 870, score: 0.94 })), { lcpMs: 1234.5, cls: 0.0368, tbtMs: 282, fcpMs: 870, score: 94 });
});

test('a run that measured nothing is never a pass', () => {
  assert.throws(() => metricsOf({ ...lhr(), runtimeError: { code: 'NO_NAVSTART', message: 'Something went wrong' } }), /could not measure http:\/\/127\.0\.0\.1:3200\/picture: NO_NAVSTART/);
  const noLcp = lhr();
  noLcp.audits['largest-contentful-paint'] = {};
  assert.throws(() => metricsOf(noLcp), /no largest-contentful-paint figure/);
  const missing = lhr();
  delete missing.audits['total-blocking-time'];
  assert.throws(() => metricsOf(missing), /no total-blocking-time figure/);
  assert.throws(() => metricsOf(lhr({ score: null })), /no performance score/);
  assert.throws(() => metricsOf(lhr({ cls: Number.NaN })), /no cumulative-layout-shift figure/);
});

test('only a run Lighthouse asks to run again is, at most twice; a page that did not load is reported at once', () => {
  assert.equal(LAB_RETRIES, 2);
  assert.ok(RETRY_ERRORS.includes('NO_NAVSTART'));
  assert.ok(RETRY_ERRORS.includes('NO_FCP'));
  for (const code of ['PAGE_HUNG', 'ERRORED_DOCUMENT_REQUEST', 'FAILED_DOCUMENT_REQUEST', 'NO_LCP']) assert.equal(RETRY_ERRORS.includes(code), false, code);
});

test('each figure is the median of the runs on its own; the report kept is the run with the median LCP', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([7]), 7);
  assert.throws(() => median([]), /median of nothing/);
  const runs = [metrics(900, 0.04, 400), metrics(1100, 0, 130), metrics(800, 0, 180)];
  assert.deepEqual(medianMetrics(runs), { lcpMs: 900, cls: 0, tbtMs: 180, fcpMs: 850, score: 95 });
  assert.equal(representativeRun(runs), 0);
  assert.equal(representativeRun([metrics(5), metrics(1), metrics(3), metrics(2)]), 3, 'even count: the lower middle');
  assert.equal(representativeRun([metrics(2), metrics(2), metrics(2)]), 1, 'ties: the earlier run in the middle');
  assert.throws(() => representativeRun([]), /no runs/);
});

test('a figure at its budget is within it; one over it is named', () => {
  assert.deepEqual(overBudget(metrics(2500, 0.1, 200)), []);
  assert.deepEqual(overBudget(metrics(2501, 0.1001, 201)), [
    'LCP 2.50 s over 2.50 s',
    'CLS 0.100 over 0.1',
    'TBT 201 ms over 200 ms (the lab stand-in for INP)',
  ]);
  assert.deepEqual(overBudget(metrics(3120, 0.02, 90)), ['LCP 3.12 s over 2.50 s']);
});

test('the summary lists every page with its figures and verdict, and why a page was not measured', () => {
  const pages: PageOutcome[] = [
    { name: 'Start', route: '/', runs: [], median: metrics(870, 0, 282), over: overBudget(metrics(870, 0, 282)), errors: [], warnings: [] },
    { name: 'A decision', route: '/records/[id]', runs: [], median: metrics(1118), over: [], errors: [], warnings: ['run 2: NO_NAVSTART, run again'] },
    { name: 'Search', route: '/search', runs: [], over: [], errors: ['/search?q=x answered 500 before measuring'], warnings: [] },
  ];
  const table = summaryTable(pages);
  assert.match(table, /^Page\s+Route\s+LCP s\s+CLS\s+TBT ms\s+FCP s\s+Score\s+Verdict$/m);
  assert.match(table, /^Start\s+\/\s+0\.87\s+0\.000\s+282\s+0\.82\s+95\s+OVER BUDGET$/m);
  assert.match(table, /^A decision\s+\/records\/\[id\]\s+1\.12\s+0\.000\s+100\s+1\.07\s+95\s+within$/m);
  assert.match(table, /^Search\s+\/search\s+-\s+-\s+-\s+-\s+-\s+NOT MEASURED$/m);
  const cutShort: PageOutcome = { name: 'Cut short', route: '/files', runs: [metrics(900)], over: [], errors: [], warnings: [] };
  assert.match(summaryTable([cutShort]), /^Cut short\s+\/files(\s+-){5}\s+NOT MEASURED$/m, 'no median: never within');

  const markdown = summaryMarkdown(pages, '13.7.0');
  assert.match(markdown, /^### Page speed, lab: Lighthouse 13\.7\.0 on a mid-range phone over slow 4G$/m);
  assert.match(markdown, /412×823 phone screen, the CPU slowed down 4×, slow 4G \(150 ms round trip, 1\.6 Mbps\), simulated\. Each figure is the median of 3 runs\./);
  assert.match(markdown, /Total Blocking Time stands in for it/);
  assert.match(markdown, /^\| Start `\/` \| 0\.87 s \| 0\.000 \| 282 ms \| 0\.82 s \| 95 \| \*\*over budget\*\*: TBT 282 ms over 200 ms \(the lab stand-in for INP\) \|$/m);
  assert.match(markdown, /^\| A decision `\/records\/\[id\]` \| 1\.12 s \| 0\.000 \| 100 ms \| 1\.07 s \| 95 \| within \|$/m);
  assert.match(markdown, /^\| Search `\/search` \| \| \| \| \| \| \*\*not measured\*\* \|$/m);
  assert.match(markdown, /^- Search, not measured: \/search\?q=x answered 500 before measuring$/m);
  assert.match(markdown, /^- A decision: run 2: NO_NAVSTART, run again$/m);
  assert.match(markdown, /`poii-lighthouse-report` artifact, locally in `apps\/web\/lighthouse-report`/);
  // Every table row has the header's number of cells.
  const rows = markdown.split('\n').filter(l => l.startsWith('|'));
  assert.equal(rows.length, 5);
  for (const row of rows) assert.equal(row.split(/(?<!\\)\|/).length, 9, row);
  assert.equal(summaryMarkdown([{ ...pages[0]!, name: 'A | B' }], '13.7.0').includes('A \\| B'), true, 'a | in a name does not break the table');
  assert.equal(summaryMarkdown([{ ...pages[0]!, name: 'A \\| B' }], '13.7.0').includes('A \\\\\\| B'), true, 'a backslash before a | is escaped too');
});

test('report file names are plain', () => {
  assert.equal(reportName('Reading a long source'), 'reading-a-long-source');
  assert.equal(reportName('The current picture'), 'the-current-picture');
  assert.equal(reportName('Files and folders'), 'files-and-folders');
  assert.throws(() => reportName('…'), /no file name/);
});
