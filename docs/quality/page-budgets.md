# Page budgets

Every budget a page has, in one place, and where each is checked. Written 2026-12-21 against `main` `29568b0`. The first four rows are decided (ADR-0015 "Targets", ADR-0023 §11) and only pointed to here. The API rows are new: they turn the project's API rules into figures and a check. The owner confirmed them as the defaults on 2026-12-21.

## Decided budgets

| Budget | Figure | Checked by | Where it stands |
| --- | --- | --- | --- |
| JavaScript per page | ≤ 170 KB compressed | `apps/web/scripts/check-page-weight.ts` in the `verify` job; `apps/web/test/page-weight.spec.ts` | `docs/release-one-status.md`, "Page weight: JavaScript" |
| Reading-view HTML | ≤ 100 KB before long content is paged in | `apps/web/test/page-weight.spec.ts` | `docs/release-one-status.md`, "Page weight: reading-view HTML" |
| Fonts | The measured figure, added to the page-weight check | ADR-0023 §3 and §11 | `docs/release-one-status.md` ("Pending": #301) |
| Page speed | LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75, phones and desktops apart | Lab: `docs/lighthouse.md` (TBT ≤ 200 ms stands in for INP; report-only, see audit EA-009). Field: `apps/web/src/lib/page-timing.ts` and `infra/monitoring/poii-targets.yml` | The job summary and the `poii-lighthouse-report` artifact of each CI run; the real-user histograms on staging |

## API calls per page (owner's defaults, 2026-12-21)

The project's API rules: POII stays REST; each page loads its data in a few calls, run in parallel; no per-row reads and no long chains of calls one after another; where a page needs several endpoints, one combined endpoint for that page or the related data in the list response, read with batched queries; every list is paged and capped; data already loaded (such as `/v1/me`) is reused; every API or page change checks the number of calls and the response size, and a change to a hot page is timed on staging.

The figures, for one server render of a page, in the browser tests' workspace and in a workspace of realistic size:

| Figure | Budget | Why |
| --- | --- | --- |
| API calls per render | ≤ 6, `/v1/me` counted once | "A few calls". #379 and #382 brought the pages that were over it down to one call per kind of data. |
| Calls one after another | ≤ 2 rounds | A round is a set of calls that start together; the second may depend only on the first (for example, the page's own call after `/v1/me`). |
| Calls that grow with the data | 0 | The number of calls must be the same for 3 rows as for 300. This is the per-row read the rules forbid. |
| Combined JSON per render | ≤ 150 KB before compression | The Reader is the one exception: source text can be long, so it loads the text in pages of about 100 KB each (its HTML budget above). |
| A list response | 50 items by default, never more than 100 | Every list is paged and capped by the API, whatever its size today. Several lists allow more today: audit EA-012. |
| API time on staging | Each call under 300 ms for 95% of requests (p95) | Measured on staging, signed in with a fictional workspace. |
| A page on a phone on staging | Usable within 2 seconds | Measured on staging on a phone profile. The release budget stays ADR-0015's LCP ≤ 2.5 s at p75; this is the target for the hot pages on staging. |

The hot pages, measured first: Home, the Reader, a project page, All files and folders, Records and Waiting for review, the results of "Search or jump to", and a chat.

### How it is checked

Since 2026-12-24 (#419) CI does this on every pull request, in the `verify` step "Page budgets":

- `apps/web/test/page-budgets.budget.ts` opens every page of `apps/web/test/screens.ts` once, on a fresh database with the browser tests' fictional workspace. It runs only with `POII_E2E_BUDGET=1`.
- The web server reaches the API through a small counting proxy (`apps/web/test/budget-proxy.mjs`). It holds each answer for 60 ms, so a call that waits for another one shows as a second round.
- It fails over 6 calls, 2 rounds or 150 KB of JSON, on an unexpected status, and when the API answers a call with an error of its own. No application code changes for it.
- The figures of every page go into the job summary.

**Not checked yet:** that the number of calls stays the same with ten times as many rows (EA-010).

- Timing on staging: a change to a hot page records, in its PR, the page's server time on staging before and after (signed in with a fictional workspace), as the API rules ask.

### Where it stands

First figures, 2026-12-22 and 2026-12-23, measured by hand in the cloud container: every page of `apps/web/test/screens.ts` rendered once by the production build, its API calls counted by a proxy in front of the API, on a local test database grown to about 1,050 sources, 240 labels and 125 people. These are the figures with the three page-budget PRs (#393, #394, #395); before them, 6 of 72 pages were within the call budget. With the check in CI, all 75 pages were within budget on `c2ae584` (2026-12-24).

| Page | Calls | Rounds | Grows with data | JSON |
| --- | --- | --- | --- | --- |
| All 72 pages | at most 6 | at most 2 | no | at most 150 KB |
| Exception: `/sources` (the old address; it only redirects to Files and folders) | 5 | 4 | no | 107 KB |
| Home (`/home`; `/` adds the opening-screen setting) | 3 | 2 | no | 103 KB |
| The Reader, details open (`/sources/:id/read?details=1`) | 4 | 2 | no | 122 KB |
| The current picture (`/picture`) | 3 | 2 | no | 136 KB |
| Rules (`/rules`) | 6 | 2 | no | 131 KB |
| Export (`/export`) | 3 | 2 | no | 33 KB |

API time and phone timing on staging are recorded per hot page here when first measured.
