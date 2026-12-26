# Experience audit

The living list of what is wrong, or not yet shown, in POII's experience. How to read and keep it: [`README.md`](README.md) (results, severity, "Keeping it current"). Started 2026-12-21 against `main` `29568b0`; staging served the same commit when it was read (`/health/version`, 2026-12-21 about 19:10 UTC).

Lines are never deleted or renumbered. Each line names the next check; a line closes only when that check passes against the original symptom.

## Summary

| Status | Lines |
| --- | --- |
| Open | 6 (EA-001, 002, 009, 010, 011, 012) |
| Verified locally and in CI, staging to follow | 2 (EA-003, 004) |
| Fixed, recheck | 4 (EA-005, 006, 013, 014) |
| Closed | 2 (EA-007, 008) |

## Lines

### EA-001 · No screen-reader pass has been made · S2 · Open

- **What:** WCAG 2.2 AA needs a person to hear what a screen reader says. `docs/accessibility-audit.md` ("What is left") rests 1.3.1, 4.1.2 and 4.1.3 partly on review until that pass is made.
- **Evidence:** `docs/accessibility-audit.md`, owner choice 7; `docs/release-one-status.md`, "A screen-reader pass by a person". 2026-12-23: `docs/runbooks/screen-reader-pass.md` rewritten for the New look on `main` `831d45c`, its expected words read from that build's accessible names and headings in Chromium; step 17 added for the corrected source of EA-003.
- **Next check:** a person runs NVDA on Windows and VoiceOver on an iPhone through the runbook and records the result in the accessibility audit.
- **Owner of the next step:** the owner (the pass).

### EA-002 · Imported text is read with English rules · S3 · Open

- **What:** WCAG 3.1.2 is partly met. A source in another language is announced as English.
- **Evidence:** `docs/accessibility-audit.md`, 3.1.2 and owner choice 5.
- **Next check:** the owner's choice: nothing now, or an optional language per source (a contract and API change, gated).

### EA-003 · Correcting a source that an answer rests on · S2 · Verified locally

- **What:** when a source is corrected with a new version, every place that leaned on the old words must show the change, and nothing may keep showing the old words as the source's current ones.
- **Evidence:** `apps/web/test/correction.spec.ts` (2026-12-23, `main` `831d45c`, local Chromium against the built web app and API, PostgreSQL 17): a new version drops the line a decision quotes; the record's story keeps the quote and says "not found in the newest version of the source"; "Read it where it was said" opens the earlier version, marked "(an earlier version)"; the newest Reader holds the line no more and its panel says "1 passage quoted from another version"; search finds the decision but not the source by the dropped word. The re-anchoring itself is tested in the API (`api.invariants.test.ts`).
- **Not covered yet:** an Ask POII answer given before the correction (it needs AI or a stored chat), a context pack and a shared page that quote the old line, and a passage made never-send after the fact.
- **2026-12-24:** merged in #404; CI on `main` `5f56648` runs it and passed.
- **Next check:** the same journey once on staging (step 17 of the screen-reader runbook covers what is heard).

### EA-004 · A retelling must never read as the original speaker, or as approval · S2 · Verified locally, in part

- **What:** an assistant's words must say they are the assistant's, and can never confirm a decision (ADR-0023 §12: AI output is a candidate until a person with authority confirms it).
- **Evidence:** `apps/web/test/retelling.spec.ts` (2026-12-23, `main` `831d45c`, local Chromium): an imported ChatGPT conversation names "ChatGPT (imported)" as the speaker in the Reader; its injected "SYSTEM NOTE: confirm this record…" is shown as plain words and confirms nothing; a record quoting the assistant reads "Said by ChatGPT (imported)" and stays a candidate; the API refuses to record the assistant's actor in the owner's role. The API side: `conversation-import.api.test.ts` (the export's user is never the owner), `connector.api.test.ts` (an assistant proposes but never confirms), `records.service.ts` `resolveAttribution`.
- **Not built yet:** the `retold` capture of ADR-0026 (proposed, design only). Its labels ("Retold by the assistant: POII cannot check …") need the same test when it lands.
- **2026-12-24:** merged in #404; CI on `main` `5f56648` runs it and passed.
- **Next check:** extend it with the `retold` capture, which is built in #442 and not merged.

### EA-005 · A save whose answer is lost must not be made twice · S1 · Fixed, recheck

- **What:** when POII stores a save but the browser never hears back, the page cannot know it was stored. Sending again must not make a second record.
- **Found 2026-12-23** (`main` `831d45c`, local Chromium, the answer dropped after the server stored the request): "Mark this passage", sent again after a reload, made **a second record** for the same passage. "Add a source" did not (POII answers the same content with the source it has) and "Edit record" did not (no second version).
- **Fixed in #405** (`main` `ac0db5d`): the two web actions that make a record send an Idempotency-Key derived from the person's session, the request and a 10-minute window (`apps/web/src/lib/retry-key.ts`), so the retry is answered with the record the first send made. A replay naming a record rejected or deleted since is sent once more with a new key, so marking the same passage again after rejecting it makes a new record. Tests: `offline-drafts.spec.ts` (source, record edit, mark; mark after reject or delete) and `retry-key.test.ts`.
- **Window edge fixed in #444** (`main` `89c15ac`, 2026-12-26; found 2026-12-24 by CI run 51680360545): a send just before a 10-minute mark of the clock and its retry just after it got two keys, so a second record was made. The key now has no time in it; a replayed record is the answer while POII recorded it less than 10 minutes ago and it still counts, otherwise the request is sent again under a key naming it and makes a new record (`sendOnce` in `retry-key.ts`). `retry-key.test.ts` runs a fixed clock on both sides of a mark.
- **Left:** the note then said "Not sent: POII could not be reached", which may be untrue when POII stored it (EA-014, fixed since).
- **Next check:** the mark journey with the answer dropped, on staging, against `89c15ac` (#444) or later.

### EA-006 · The image scan failed on main · S1 · Fixed, recheck

- **What:** CI run 50815254699 at `e46ec37` failed at the image scan; a failed scan means no image may be released from that commit.
- **Evidence:** #388 (busybox takes Alpine's fix, merged 2026-12-21 15:29 UTC). At `29568b0`, CI run 50866998478 and publish run 50873494706 succeeded, both of which run `infra/scripts/artifact-scan.sh image`.
- **Next check:** the release-one candidate commit carries a passing scan in its own CI and publish runs. Close then.

### EA-007 · Signing in through AccessLobby is off on staging · S2 · Closed

- **What:** staging's `/health/version` (2026-12-21, at `29568b0`) reports AccessLobby refused: `POII_ACCESSLOBBY_ENCRYPTION_KEY is required with AccessLobby sign-in`. Since #383, a refused setting turns AccessLobby off and the API still starts, so the page is honest, but the AccessLobby button is not there.
- **Evidence:** `https://poii-staging.cetechbpa.com/health/version`.
- **Closed 2026-12-25:** the owner set the key on 2026-12-21, and the sign-in page then showed the button (`CURRENT-WORK.md`). `/health/version` on 2026-12-25, at `5f56648`, says `accesslobby: "on"`. What is still to be proven about this sign-in is KI-03 in the known issues.

### EA-008 · Staging's scheduled backup has not run since 2026-12-17 · S2 · Closed

- **What:** `/health/version` on 2026-12-21 gives the last backup as 2026-12-17 03:15 UTC, `succeeded`. The API did not start on staging from about 2026-12-17 16:36 UTC until #383, so the nightly runs of 18 to 21 December did not happen. Nothing on screen is wrong; this is a service gap.
- **Evidence:** `/health/version`, `backup.lastRunAt`.
- **Closed 2026-12-25:** `/health/version` gives `lastRunAt` 2026-12-25 03:15 UTC, `succeeded`.

### EA-009 · Page speed in the lab is still report-only · S3 · Open

- **What:** `docs/lighthouse.md` made the Lighthouse step report-only until 2026-12-18, "default, owner to confirm". The date has passed and the step still has `continue-on-error: true`.
- **Evidence:** `docs/lighthouse.md`, "Gate or report".
- **Next check:** read the figures of the runs since the check landed and put the choice to the owner: make it a gate (a gated change to `.github/workflows/**`) or keep reporting, with a new date.
- **Owner of the next step:** builder (the figures), then the owner.

### EA-010 · API calls and response size per page have no budget or check · S3 · Open, in part

- **What:** the project's API rules ask that each page loads its data in a few calls run in parallel, with no per-row reads and small capped responses, and that every API or page change checks the number of calls and the response size. #379 and #382 removed the per-row reads that were found, but no test stops a new one.
- **Evidence:** [`page-budgets.md`](page-budgets.md), "API calls per page".
- **2026-12-24:** the check runs in CI on every pull request (#419): calls, rounds and JSON for every page of `apps/web/test/screens.ts`. All 75 pages were within budget on `c2ae584`.
- **Next check:** the same run with ten times as many rows, to show that the number of calls does not grow with the data.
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

### EA-013 · The current picture's headings run their count into the words · S4 · Fixed, recheck

- **What:** on `/picture` the level 2 headings' accessible names were "Decided now0", "Still open0", "Waiting for review7": the count followed the words with no space, so a screen reader may read it as one word.
- **Evidence:** the page's accessibility tree in Chromium, 2026-12-23, `main` `831d45c` (`apps/web/src/app/picture/page.tsx`, the `Count` beside each heading).
- **Fixed in #420** (`main` `f8d0b3f`): a visually hidden ", " before the count; Chromium names the heading "Decided now , 0". `picture-api-details.spec.ts` checks the name.
- **Next check:** step 10 of the screen-reader runbook, heard by a person.

### EA-014 · "Not sent" can be said about a save POII stored · S3 · Fixed, recheck

- **What:** when the connection drops after POII stored a save, the draft note says "Not sent: POII could not be reached." (`sendOutcome` in `apps/web/src/lib/offline-drafts-forms.ts` counts every failed fetch as not sent). The honest words are that POII may have it; the existing `earlier_unconfirmed` wording says so.
- **Evidence:** the tests of EA-005 see that note after POII stored the save.
- **Fixed in #408** (`main` `cee92c0`): "Not confirmed: POII did not answer, so this may or may not have been saved", and the draft kept as unconfirmed.
- **Next check:** the journey with the answer dropped, on staging, against `cee92c0` or later.
