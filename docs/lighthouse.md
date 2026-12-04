# Page speed in the lab: Lighthouse in CI

ADR-0015's page speed target is "LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75, phones and desktops separately". It is measured in two ways. The real-user half sends timing from signed-in people's browsers to POII's own API ([`runbooks/monitoring.md`](runbooks/monitoring.md) §5). This page covers the lab half, "Lighthouse CI on a mid-range phone profile over slow 4G".

## What runs

- **Where:** the `verify` job in `.github/workflows/ci.yml`, step "Page speed, lab", on every pull request and every push to `main`. It runs after the browser smoke and the sign-in journey, against the same production build (`pnpm build`), started the same way (`next start` and the built API, under `local-owner`).
- **Data:** a fresh database (`poii_lighthouse`) holding the browser tests' fictional workspace, `screenSeed()` in `apps/web/test/screens.ts`. It holds a few sources, a confirmed decision, labels, a folder and a long conversation of about 70 KB.
- **Addresses:** local only. Nothing points Lighthouse at staging or any other server.
- **Pages:**

  | Page | Route |
  | --- | --- |
  | Start | `/` |
  | The reading view of a long source | `/sources/[id]/read` |
  | A decision | `/records/[id]` |
  | The current picture | `/picture` |
  | Files and folders | `/files` |
  | Search | `/search?q=…` |

  The reading view pages a source by size, so its first page holds about 45 KB of text, however long the source is. That makes the 70 KB conversation as heavy a first load as a longer one.
- **Profile:** Lighthouse's default configuration (`lighthouse:default`, its mobile settings), performance category only:
  - a Moto G Power screen, 412×823 at 1.75×;
  - the CPU slowed down 4×;
  - slow 4G: 150 ms round trip, 1.6 Mbps down, 750 kbps up.

  The throttling is simulated: Lighthouse loads the page at full speed and computes what that phone and network would have given. That is steadier on a shared CI machine than slowing the browser down. Every run's settings are checked against this profile, and a run with other settings counts as not measured.
- **Runs:** each page is fetched once to warm the server, then measured 3 times. Each figure is the median of the 3 runs.
  - Before each page, the run checks that the API is ready, so an error notice is never measured as the page.
  - Before each page, Lighthouse opens the web app's own icon (`/icon.svg`, a static file with no script), not `about:blank`. POII sends `Cross-Origin-Opener-Policy: same-origin`, and going from `about:blank` to a page with that header moves the tab to a new browsing context group. Lighthouse then often loses the start of the navigation (`NO_NAVSTART`): 4 runs in 5 on a plain test page with only that header. Starting on the same origin gave 5 in 5, with the same LCP. Lighthouse clears the cache and storage after opening the icon, so every run is still a first visit.
  - Some failed runs are run again, up to twice, and the summary says so. These are the failures where Lighthouse itself says "run Lighthouse again": a trace it failed to record (`NO_NAVSTART`), or no paint seen (`NO_FCP`) for a page that has just answered.
  - Any other failure leaves the page "not measured", and so does a page that fails every time.
  - The summary is written even when the run times out, and lists the pages it did not finish.
- **Browser:** each run is Lighthouse's own command line, which starts a fresh Chrome as Lighthouse CI does. That Chrome is Playwright's Chromium, already installed for the smoke, in Chrome's new headless mode (`CHROME_PATH`), so every run is a first visit. On Linux it runs without the sandbox, as Playwright runs it. Lighthouse's error reporting is off (`--no-enable-error-reporting`), so nothing leaves the machine.
- **Code:**
  - `apps/web/test/lighthouse.lab.ts` is the run.
  - `apps/web/playwright.lighthouse.config.ts` reuses the smoke's Playwright configuration and its servers.
  - `apps/web/scripts/lighthouse.ts` holds the budgets, the profile and the arithmetic.
  - `apps/web/test/lighthouse.test.ts` holds the unit tests.
- **Dependency:** `lighthouse` 13.7.0 (Apache-2.0), pinned in `pnpm-lock.yaml`. It is the only dependency of `tools/lighthouse`, a workspace package of its own, not of `apps/web`, so that it stays out of both images:
  - The API image keeps the whole `node_modules` of its build stage, and that stage installs the dependencies of every manifest it copies, the web app's development dependencies included. As a dependency of `apps/web`, Lighthouse and its tree (Puppeteer, chromium-bidi, the trace engine) were in the API image, and the image scan (`infra/scripts/artifact-scan.sh image`) refused it.
  - Neither Dockerfile copies `tools/*`, so neither build installs it. The web image holds only what the standalone build traces.
  - `pnpm install` at the root installs it with the rest, as in CI, and `apps/web/test/lighthouse.lab.ts` runs its command line from `tools/lighthouse`. Nothing in `apps/web` imports it: `LabConfig` in `apps/web/scripts/lighthouse.ts` is the part of its configuration that is set.

## Budgets

| Figure | Budget | Why |
| --- | --- | --- |
| LCP, Largest Contentful Paint | ≤ 2,500 ms | ADR-0015 |
| CLS, Cumulative Layout Shift | ≤ 0.1 | ADR-0015 |
| TBT, Total Blocking Time | ≤ 200 ms | Stands in for INP |

**INP is not measured here.** INP is the time from a person's tap or key press to the next paint. A page load has no person, so Lighthouse cannot measure it. Total Blocking Time is the lab figure that tracks it: how long the main thread was blocked, beyond 50 ms per task, while the page loaded. 200 ms is where Lighthouse stops marking a mobile TBT as good. A page within the TBT budget can still respond slowly to a tap. Only the real-user figures say what INP is.

A figure at its budget is within it. The verdict uses the medians. FCP and Lighthouse's performance score are shown for information only.

## Gate or report

**Report-only for the first two weeks, until 2026-12-18 (default, owner to confirm).**

- The step has `continue-on-error: true`. A page over budget, or a run that fails, shows the step as failed in the log and the summary, but the job still passes.
- To make the budgets a gate, delete that line from the step. That is a change to `.github/workflows/**`, so it is a gated PR.
- Before turning the gate on, read the figures of the runs since this check landed. Raise a budget only with the owner's decision, never to make a run green.

## Where to read the results

- **Job summary:** the run's summary page on GitHub (the `verify` job) shows a table with LCP, CLS, TBT, FCP and score per page, the verdict, and any retry or Lighthouse warning.
- **Artifact `poii-lighthouse-report`** (kept 14 days), with one file per page plus a summary:
  - `<page>.report.html` is Lighthouse's own report of the median run (by LCP). Open it in a browser. It names the LCP element, the long tasks behind TBT, and what shifted for CLS.
  - `summary.md` is the table above.
  - `summary.json` holds every run's figures.

  Like the smoke report, the folder is scanned for secrets and forbidden names (`infra/scripts/artifact-scan.sh dir`) before it is uploaded.
- **Locally:** after `pnpm build` (or `pnpm --filter @poii/contracts --filter @poii/mcp-tools build`, then the API's and the web app's builds), with `DATABASE_URL` naming a migrated database and `POII_IDENTITY_ADAPTER=local-owner`:

  ```sh
  SMOKE_API_PORT=3201 SMOKE_WEB_PORT=3200 WEB_BASE_URL=http://127.0.0.1:3200 CI=1 pnpm --filter @poii/web lighthouse
  ```

  `CI=1` makes Playwright refuse a port that is already in use instead of measuring whatever answers there. The table is printed, and the reports go to `apps/web/lighthouse-report/` (gitignored).

  The run is given 10 minutes, enough for a CI machine. A busy machine can take about a minute a run: add `--timeout=1800000` (30 minutes, in milliseconds) to give it longer.

## How far to trust the figures

- **The machine changes the figures.** The page is loaded at full speed and the simulation scales up the CPU time it observed. A busy or slow machine gives a higher TBT. Compare runs from the same kind of machine: CI with CI. Each report gives the machine's speed at its foot, as "CPU/Memory Power" (Lighthouse's `benchmarkIndex`). Under 1,000, Lighthouse adds the warning "The tested device appears to have a slower CPU than Lighthouse expects", and the summary repeats it. TBT from such a run is too high.
- **The workspace is small.** Start, Files and folders and Search hold a few items, not a real workspace's hundreds. The page weight check (`docs/release-one-status.md`, "Page weight") covers the JavaScript every page needs, whatever the data.
- **The server is `next start` on the same machine.** There is no Cloudflare, no HTTP/2 and no brotli, and the server answers in milliseconds. A real phone's first byte arrives later than in this run.
- **The figures are medians of 3 lab runs, not a p75 over visits.** The target's p75 per device class comes from the real-user half only.
