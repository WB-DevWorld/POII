# Experience audit

The living list of what is wrong, or not yet shown, in POII's experience. How to read and keep it: [`README.md`](README.md) (results, severity, "Keeping it current"). Started 2026-12-21 against `main` `29568b0`; staging served the same commit when it was read (`/health/version`, 2026-12-21 about 19:10 UTC).

Lines are never deleted or renumbered. Each line names the next check; a line closes only when that check passes against the original symptom.

## Summary

| Status | Lines |
| --- | --- |
| Open | 8 (EA-001, 002, 007, 008, 009, 010, 011, 012) |
| Unknown: not yet checked | 3 (EA-003, 004, 005) |
| Fixed, recheck | 1 (EA-006) |
| Closed | 0 |

## Lines

### EA-001 · No screen-reader pass has been made · S2 · Open

- **What:** WCAG 2.2 AA needs a person to hear what a screen reader says. `docs/accessibility-audit.md` ("What is left") rests 1.3.1, 4.1.2 and 4.1.3 partly on review until that pass is made.
- **Evidence:** `docs/accessibility-audit.md`, owner choice 7; `docs/release-one-status.md`, "A screen-reader pass by a person". `docs/runbooks/screen-reader-pass.md` was written on 2026-12-06 for the old look and says its steps are rewritten for the New look first.
- **Next check:** the builder rewrites the runbook's steps for the New look as it is on staging; then a person runs NVDA on Windows and VoiceOver on an iPhone over the journey, including the correction journey of EA-003, and records the result in the accessibility audit.
- **Owner of the next step:** builder (runbook), then the owner (the pass).

### EA-002 · Imported text is read with English rules · S3 · Open

- **What:** WCAG 3.1.2 is partly met. A source in another language is announced as English.
- **Evidence:** `docs/accessibility-audit.md`, 3.1.2 and owner choice 5.
- **Next check:** the owner's choice: nothing now, or an optional language per source (a contract and API change, gated).

### EA-003 · Correcting a source that an answer rests on · S2 · Unknown

- **What:** when a source is corrected (a new revision, a replaced record, a passage marked never-send, a share revoked), every place that leaned on the old words must show the change to a reader who may see it: an old citation, a search result, an Ask POII answer, the current picture, a context pack and a shared page. Nothing may keep showing the old words as current, and nothing hidden may leak.
- **Evidence:** not yet mapped. Tests touch parts of it (`apps/web/test/reader-details.spec.ts`, `ask.spec.ts`, `journey-rest.spec.ts`, `acceptance.spec.ts`), but no test follows one correction to every place it reaches.
- **Next check:** list each place a corrected source reaches and the test that covers it; add a browser test for the places none covers; then run the journey once on staging with fictional data.
- **Owner of the next step:** builder.

### EA-004 · A retelling must never read as the original speaker, or as approval · S2 · Unknown

- **What:** ADR-0026 separates full capture, imported conversations and an assistant's retelling. On screen a retelling must say it is one, who retold it and what it left out, and it can never confirm a decision (ADR-0023 §12: AI output is a candidate until a person with authority confirms it).
- **Evidence:** ADR-0026 §1 to §3. Not checked on the New look's Reader and record pages.
- **Next check:** bring in one claim as a retelling and the same claim from its original export; check both are kept, linked, labelled by how they were captured, and that the retelling cannot be confirmed as the speaker's words.
- **Owner of the next step:** builder.

### EA-005 · An offline draft must not look like a saved record · S2 · Unknown in part

- **What:** a form filled in offline keeps its text and sends later. A person must be able to tell "kept on this device", "sent, waiting for the server" and "saved", and a retry must not save twice.
- **Evidence:** `apps/web/test/offline-drafts.spec.ts` and `offline-drafts.test.ts` run in CI. Whether they cover a connection lost *after* the server received the save (the case that can save twice) is not yet read.
- **Next check:** read those tests for that case; if it is missing, add it: lose the answer after the server stored the record, recover the draft, retry, and see exactly one record.
- **Owner of the next step:** builder.

### EA-006 · The image scan failed on main · S1 · Fixed, recheck

- **What:** CI run 50815254699 at `e46ec37` failed at the image scan; a failed scan means no image may be released from that commit.
- **Evidence:** #388 (busybox takes Alpine's fix, merged 2026-12-21 15:29 UTC). At `29568b0`, CI run 50866998478 and publish run 50873494706 succeeded, both of which run `infra/scripts/artifact-scan.sh image`.
- **Next check:** the release-one candidate commit carries a passing scan in its own CI and publish runs. Close then.

### EA-007 · Signing in through AccessLobby is off on staging · S2 · Open

- **What:** staging's `/health/version` (2026-12-21, at `29568b0`) reports AccessLobby refused: `POII_ACCESSLOBBY_ENCRYPTION_KEY is required with AccessLobby sign-in`. Since #383, a refused setting turns AccessLobby off and the API still starts, so the page is honest, but the AccessLobby button is not there.
- **Evidence:** `https://poii-staging.cetechbpa.com/health/version`.
- **Next check:** the owner sets the key in Dokploy (32 random bytes in base64) and redeploys; `/health/version` then says `accesslobby: "on"` and the sign-in page shows the button.
- **Owner of the next step:** the owner.

### EA-008 · Staging's scheduled backup has not run since 2026-12-17 · S2 · Open

- **What:** `/health/version` on 2026-12-21 gives the last backup as 2026-12-17 03:15 UTC, `succeeded`. The API did not start on staging from about 2026-12-17 16:36 UTC until #383, so the nightly runs of 18 to 21 December did not happen. Nothing on screen is wrong; this is a service gap.
- **Evidence:** `/health/version`, `backup.lastRunAt`.
- **Next check:** after 2026-12-22 03:15 UTC, `lastRunAt` is that night's run and `succeeded`.

### EA-009 · Page speed in the lab is still report-only · S3 · Open

- **What:** `docs/lighthouse.md` made the Lighthouse step report-only until 2026-12-18, "default, owner to confirm". The date has passed and the step still has `continue-on-error: true`.
- **Evidence:** `docs/lighthouse.md`, "Gate or report".
- **Next check:** read the figures of the runs since the check landed and put the choice to the owner: make it a gate (a gated change to `.github/workflows/**`) or keep reporting, with a new date.
- **Owner of the next step:** builder (the figures), then the owner.

### EA-010 · API calls and response size per page have no budget or check · S3 · Open

- **What:** the project's API rules ask that each page loads its data in a few calls run in parallel, with no per-row reads and small capped responses, and that every API or page change checks the number of calls and the response size. #379 and #382 removed the per-row reads that were found, but no test stops a new one.
- **Evidence:** [`page-budgets.md`](page-budgets.md), "API calls per page".
- **Next check:** the check described there lands in CI, and its first figures are written into `page-budgets.md`.
- **Owner of the next step:** builder.

### EA-011 · The first-use test has not been run on the New look · S2 · Open

- **What:** ADR-0023 §11: the first-use test of ADR-0015 ("given only the Start screen and no help") is run from Home, on the New look.
- **Evidence:** `docs/first-use-test.md`; `docs/release-one-status.md`.
- **Next check:** a person who has not seen POII runs it on staging from Home, after EA-007 is fixed if they sign in through AccessLobby.
- **Owner of the next step:** the owner.

### EA-012 · Some lists allow more than 100 items · S3 · Open

- **What:** the owner's list budget (2026-12-21, [`page-budgets.md`](page-budgets.md)) is 50 items by default and never more than 100. These list queries in `packages/contracts/src/api.ts` allow more today: `ListSourcesQuery`, `ListRecordsQuery`, `ListJobsQuery`, `ListImportItemsQuery`, `BrowseQuery` and `ListChatsQuery` (default 50, at most 200); `ChangesQuery` (default 100, at most 200); `ListLabelsQuery`, `ListAssignmentsQuery` and `ListSuggestionsQuery` (default 200, at most 500); `ShareLinkViewsQuery` (default 100, at most 500); `ListFoldersQuery` (default and at most 1000, the one call that loads every folder since #379).
- **Evidence:** read at `f4af3dc`.
- **Next check:** for each, find which pages ask for more than 100 and why; propose the new cap, or a reasoned exception for the owner (for example, folders loaded once for the whole tree). Lowering a cap changes the contract, so it is a gated PR.
- **Owner of the next step:** builder, then the owner.
