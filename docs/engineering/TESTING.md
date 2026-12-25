# Testing

What is tested, how to run it, and what tests do not prove. Counts are of `main` `5f56648`, 2026-12-25.

## The layers

| Layer | Where | Runs with | Proves |
| --- | --- | --- | --- |
| API and domain | `apps/api/test`, 113 files | `pnpm --filter @poii/api test` | Rules, permissions, never-send, caps, jobs, backup, against a real PostgreSQL |
| Web units | `apps/web/test/*.test.ts` | `pnpm --filter @poii/web test` | Logic, contrast, headers, the documents |
| MCP server | `apps/mcp/test` | `pnpm --filter @poii/mcp test` | The tools, with the SDK's own client |
| Browser | `apps/web/test/*.spec.ts`, 82 files | `pnpm --filter @poii/web smoke` | Journeys, layout at 15 sizes, keyboard, accessibility, offline, no-script |
| Browser, signed in | `*.signin.spec.ts` and `signin.spec.ts` | the same, with `POII_E2E_IDENTITY=local-signin` | Password sign-in and roles |
| Release rules | `.github/release-policy`, `infra/scripts` | `pnpm policy:check` | Risk classes, deploy scripts, image scans |
| Monitoring rules | `infra/monitoring` | `promtool`, in CI | Alerts fire when they should |
| Migrations | `infra/scripts/migration-*.sh` | CI | From empty, from the last release, and snapshots in step |
| Restore | `infra/scripts/restore-drill.sh` | CI | A backup restores into an empty install |
| Page budgets | `page-budgets.budget.ts` | CI, with `POII_E2E_BUDGET=1` | At most 6 API calls in 2 rounds and 150 KB of JSON for each page, on a small set of data |
| Claude Code hook | `infra/scripts/poii-hook.test.mjs` | CI, against the API image it built | The hook saves through the real API |
| Page weight and speed | `page-weight`, `lighthouse` | `pnpm --filter @poii/web …` | Script size (fails the build), lab speed (reports only) |

Tests use `node --test` and Playwright. Test data is made up ([fixtures](../../fixtures/README.md)).

## Running them

- API tests make and drop their own databases. They need `TEST_DATABASE_URL` or `DATABASE_URL`, and a user that may create databases.
- One file: `cd apps/api && node --import tsx --test test/domain.test.ts`.
- Browser tests need `pnpm build` first and a **fresh** database, because they share one person and one workspace ([KI-17](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-17)). They run one at a time.
- One browser file: `pnpm --filter @poii/web exec playwright test test/home.spec.ts`.
- The sign-in run needs `POII_OWNER_BOOTSTRAP_PASSWORD` and `POII_SESSION_SECRET`. [ci.yml](../../.github/workflows/ci.yml) shows the full set.

**VERIFIED 2026-12-24**, on `a5994aa` plus this documentation, with Node 24.24.0 in a clean Linux container: type check, build and page weight passed; API 838 of 838 tests, web units 620 of 620 (these on `27ba85c`), MCP 15 of 15. `policy:check` passed 279 of 289, skipped 1, and 9 failed because that container's network does not allow the download of the scanner image. The browser suites were not run there; they run in CI on every pull request.

## What a change needs

| Change | At least |
| --- | --- |
| Any | A test that fails without it |
| Something that saves | Also a lost answer and a double press ([L-31](../lessons/LESSONS_LEARNED.md#l-31)) |
| A permission or a new write endpoint | A place in the role test in `acceptance.api.test.ts`; it fails until you add one |
| Anything that leaves the server | A never-send test |
| A page | It joins `SCREEN_PAGES` in `apps/web/test/screens.ts`, which brings layout and accessibility checks |
| An outside service | A mock, called a mock, and one real try, recorded in the [compatibility matrix](../compatibility-matrix.md) |

## What the tests do not prove

- **Real providers.** Every AI reply and AccessLobby in the tests is simulated ([L-37](../lessons/LESSONS_LEARNED.md#l-37)).
- **Safari.** Browser tests use Chromium only.
- **People.** No newcomer and no screen-reader user has been watched.
- **Speed on the server.** Page speed is measured in the lab. Search and import at full size were measured on a development computer.
- **Two of anything.** One API process is all that has been tried.

Claim by claim: [release-one-status.md](../release-one-status.md).

## Rules

Never skip, weaken or repeat a test until it passes. Find the cause. Three tests that failed now and then showed real faults or real gaps.
