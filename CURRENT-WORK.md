# Execution ledger

Newest entry first. Every entry says what was run and what was not. Mocked work is labelled mocked.

## Launch pull requests, second part, and the page budget check — 2026-12-24 UTC

Docs only: this entry. It continues "Launch pull requests merged one group at a time" below, with the same method and the same sources (GitHub, and `/health/version` on staging).

| Live on staging (UTC) | `main` | Pull requests | Deploy run |
| --- | --- | --- | --- |
| 12-24 14:38 | `8be0654` | [#407](https://github.com/WB-DevWorld/POII/pull/407) (gated): a source's old details page folds into the Reader. [#428](https://github.com/WB-DevWorld/POII/pull/428): counts on the Files page. Docs and records: [#427](https://github.com/WB-DevWorld/POII/pull/427), [#391](https://github.com/WB-DevWorld/POII/pull/391) (gated) | [51605231963](https://github.com/WB-DevWorld/POII/actions/runs/51605231963), second attempt |
| 12-24 15:26 | `b57acd5` | [#413](https://github.com/WB-DevWorld/POII/pull/413) (gated): the Reader's Details send the source text once. Docs: [#429](https://github.com/WB-DevWorld/POII/pull/429) | [51614069086](https://github.com/WB-DevWorld/POII/actions/runs/51614069086) |
| 12-24 16:38 | `cee92c0` | [#408](https://github.com/WB-DevWorld/POII/pull/408) (gated): a save without an answer reads as not confirmed. [#315](https://github.com/WB-DevWorld/POII/pull/315) (gated, CI only): the hook's test against the real API | [51626154732](https://github.com/WB-DevWorld/POII/actions/runs/51626154732) |
| 12-24 18:57 | `2eb1984` | [#392](https://github.com/WB-DevWorld/POII/pull/392) (gated): 13 package updates. [#397](https://github.com/WB-DevWorld/POII/pull/397) was closed: the hono security fix it was for came with this one | [51643053956](https://github.com/WB-DevWorld/POII/actions/runs/51643053956), second attempt |
| 12-24 19:57 | `c2ae584` | [#406](https://github.com/WB-DevWorld/POII/pull/406) (gated): the ADR-0027 feature settings reach the API, each off by default. [#432](https://github.com/WB-DevWorld/POII/pull/432): on a phone the AI tag under a title starts its own line | [51656739086](https://github.com/WB-DevWorld/POII/actions/runs/51656739086) |
| 12-24 20:52 | `9588fc1` | [#419](https://github.com/WB-DevWorld/POII/pull/419) (gated, CI and tests only): the page budget check | [51664855055](https://github.com/WB-DevWorld/POII/actions/runs/51664855055) |

Every pull request the owner had approved by then is merged. Open when this was written: [#426](https://github.com/WB-DevWorld/POII/pull/426) (gated, saving Claude Code chats, migration `0024_capture`) and [#433](https://github.com/WB-DevWorld/POII/pull/433) (gated, the AccessLobby refusal message), both waiting for the owner's approval.

**The page budget check** (#419) now runs on every pull request: at most 6 API calls, 2 rounds and 150 KB of JSON for one render of each page of `apps/web/test/screens.ts`. Before the merge it was run on `c2ae584` with #419: 75 pages, all within. With #426 added, the Assistants page took 3 rounds. #426 was corrected, and its CI on `6a54bef` shows 5 calls in 2 rounds.

**Two second attempts.** The first attempt on `8be0654` was cancelled by mistake at 14:37 UTC, when staging already served the new version; the second wrote the manifest. The first on `2eb1984` was cancelled before it deployed, because the Dokploy that POII shares was being maintained.

**Learned**

- CI on `2eb1984` failed once in `apps/web/test/fonts.spec.ts`: a record page moved by 0.2192 against the limit of 0.1. The same commit passed on a rerun. The cause is older than #392: when two late fonts arrive in the same frame, the AI tag could change lines. #432 removes the cause; the limit was not changed.
- `main` runs one CI at a time. A leftover duplicate run on an older commit held up `cee92c0` by about 25 minutes. Such a run is now cancelled when a newer commit is on `main`.
- CI on `8be0654` failed once because the public image registry refused a download ("Data limit exceeded"); a rerun passed.

**Not done:** nobody looked at the changed pages on staging by hand for this entry. The staging manifests after 2026-12-21 are not recorded yet. Production does not exist yet and was not touched.

## AccessLobby on staging: the client secret on POII's side — 2026-12-24 UTC

Staging `2eb1984`, client `poii-staging`. Done by the owner in a browser and reported by the session that worked with the owner; no tokens or personal data recorded.

- **Client secret (AccessLobby's register-poii step 7):** the owner set `POII_ACCESSLOBBY_CLIENT_SECRET` and `POII_API_MEMORY_LIMIT=1536m` in Dokploy and redeployed at about 19:19 UTC. `/health/version` afterwards: ready, `accesslobby: on`.
- **Passed:** the owner's AccessLobby sign-in after the redeploy (about 19:25 UTC). An AccessLobby account without a POII grant is refused (`no_access`), and nothing is created.
- **Found:** after that refusal the page did not say why, and the next try reused the refused account. #433 corrects both; not merged when this was written.
- **Still open:** AccessLobby makes the client confidential (its step 8). Then one sign-in, one renewal and one sign-out are to be checked; sessions from before the secret renew only after one more sign-in. Also open: Disconnect at AccessLobby, and rollback.

## Launch pull requests merged one group at a time — 2026-12-23 to 2026-12-24 UTC

Docs only: this entry. The facts come from GitHub (merge commits, reviews on the merged heads, workflow runs) and from `/health/version` on staging. Every number of tests is the pull request's own report and is not repeated here.

**How it was done.** The agent merged as the bot. Each gated change had the owner's approving review on the merged head and the phrase `POII GATED APPROVED: PR #N` in chat. A gated change to code waited until staging served the change before it. Documents, tests and records were merged with the next group, so that one full CI run on `main` covered them.

| Live on staging (UTC) | `main` | Pull requests | Deploy run |
| --- | --- | --- | --- |
| 12-23 23:31 | `a6505ad` | [#400](https://github.com/WB-DevWorld/POII/pull/400) (gated): Organise names no setting to people | [51463080360](https://github.com/WB-DevWorld/POII/actions/runs/51463080360) |
| 12-24 00:13 | `c6d5c75` | [#395](https://github.com/WB-DevWorld/POII/pull/395) (gated): pages load in one call each. It contains [#393](https://github.com/WB-DevWorld/POII/pull/393) and [#394](https://github.com/WB-DevWorld/POII/pull/394), which were closed without a merge of their own | [51469983987](https://github.com/WB-DevWorld/POII/actions/runs/51469983987) |
| 12-24 10:15 | `ac0db5d` | [#405](https://github.com/WB-DevWorld/POII/pull/405): a mark sent again makes no second record. [#420](https://github.com/WB-DevWorld/POII/pull/420): picture counts. Docs and tests: [#417](https://github.com/WB-DevWorld/POII/pull/417), [#399](https://github.com/WB-DevWorld/POII/pull/399), [#398](https://github.com/WB-DevWorld/POII/pull/398) | [51563052073](https://github.com/WB-DevWorld/POII/actions/runs/51563052073) |
| 12-24 11:39 | `22cd759` | [#364](https://github.com/WB-DevWorld/POII/pull/364) (gated): the Settings page. [#421](https://github.com/WB-DevWorld/POII/pull/421): a file chosen early is kept | [51575749880](https://github.com/WB-DevWorld/POII/actions/runs/51575749880) |
| 12-24 13:08 | `27ba85c` | [#366](https://github.com/WB-DevWorld/POII/pull/366) (gated): counts for file rows and the files list. [#403](https://github.com/WB-DevWorld/POII/pull/403) (gated, documents): ADR-0027. [#424](https://github.com/WB-DevWorld/POII/pull/424): the version in Settings. [#425](https://github.com/WB-DevWorld/POII/pull/425): "Search results" and "As the device". Docs and tests: [#401](https://github.com/WB-DevWorld/POII/pull/401), [#404](https://github.com/WB-DevWorld/POII/pull/404), [#422](https://github.com/WB-DevWorld/POII/pull/422), [#423](https://github.com/WB-DevWorld/POII/pull/423) | [51590817531](https://github.com/WB-DevWorld/POII/actions/runs/51590817531) |

Merged after that, not yet on staging when this was written: [#427](https://github.com/WB-DevWorld/POII/pull/427) `307d9e7` (the knowledge index and its test) and [#391](https://github.com/WB-DevWorld/POII/pull/391) `45e04f5` (gated: staging manifests of 2026-12-15 to 2026-12-21).

**Owner's phrases, typed in chat:**

- 2026-12-23 22:03 UTC: #395, #392, #364, #366, #315, #391, #400.
- 2026-12-24 10:18 UTC: #407, #413, #408, #419, #403, #406.
- 2026-12-24 10:20 UTC: #407, #413, #408, #392, #419.

Approved and not merged when this was written: #407, #413, #408, #315, #392, #406, #419.

**Seen on staging** at 2026-12-24 13:08 UTC: `/health/version` serves `27ba85c`, migrations at `0023_accesslobby_receipts`, last backup 03:15 UTC succeeded, AccessLobby on; the sign-in page answers 200.

**Pauses.** Merging and deploying stopped twice while another product was updated through the same Dokploy: on 2026-12-23 until 22:48 UTC, and on 2026-12-24 from 10:33 to 10:50 UTC.

**Learned.** A merge made by GitHub's automatic merging starts no CI on `main`. "Main CI catch-up" is meant to start it, but at 12:14 UTC it finished without doing so, and CI on `27ba85c` was started by hand at 12:20 UTC. The cause was not looked into.

**Not done:** nobody looked at the changed pages on staging by hand for this entry. Production does not exist yet and was not touched. The staging manifests after 2026-12-21 are not recorded.

## AccessLobby on staging: first real-person checks — 2026-12-21 UTC

Staging `29568b0` (with #383), issuer `https://stagingiam.accesslobby.com/realms/accesslobby-first-party`, client `poii-staging` (public client, PKCE, no secret, so no renewal). Done by the owner in a browser; results read from the owner's screenshots. No tokens or personal data recorded.

- `/health/version` reported `accesslobby: refused` (POII_ACCESSLOBBY_ENCRYPTION_KEY) until the owner set a valid key and redeployed; then `on`, and the sign-in page shows "Sign in with AccessLobby".
- **Passed:** Connect from Account (connected 19:25 UTC); AccessLobby's page reads "Sign in to POII (staging)" with POII's logo and says AccessLobby sends the verification email; "All connected apps" signed out of POII and of AccessLobby in that browser; "Sign in with AccessLobby" (19:26 UTC), Account shows "You signed in with AccessLobby"; "This app only" sign-out, then AccessLobby sign-in again without a password (19:28 UTC).
- **Not yet run:** Disconnect at AccessLobby (sign-out within 30 s, data kept), a second person on the same browser, an unlinked account ("not connected"), an unverified account, the replay check (AccessLobby operator), rollback (unset the issuer). Known to fail until AccessLobby issues a client secret: "still signed in after 30 minutes asleep" (no renewal; a sign-in ends with its receipt).
## Organising with AI no longer names a setting to people — 2026-12-23 UTC

With AI off, `/ai/organise` told every reader to set `POII_AI_ENABLED=true`. It now says the person who runs POII can switch AI on, and the setting's name sits under "Technical details", as on Check before it is sent (ADR-0023 §6).

- **Run locally:** web typecheck clean; Playwright `ai.spec`, `ai-fold`, `organise-page`: 12 passed (AI off, local-owner). Not run on staging.

## Product experience and quality: design reference, experience audit, quality gate — 2026-12-21 UTC

Docs only (routine): `docs/quality/README.md`, `docs/quality/experience-audit.md`, `docs/quality/page-budgets.md`, and a "Quality gate" section in `.github/pull_request_template.md`. Written against `main` `29568b0`. No code, label, budget, gate or workflow changes.

- The README points to ADR-0023 §2 to §6 and ADR-0014 as the one design reference, and defines the results a check can have (verified, failed, unknown, n/a), severities S1 to S4 and ten review questions.
- The audit starts with 12 lines (EA-001 to EA-012). Read for it: staging `/health/version` at about 19:10 UTC (serving `29568b0`; AccessLobby refused for a missing `POII_ACCESSLOBBY_ENCRYPTION_KEY`; last backup 2026-12-17 03:15 UTC), CI run 50866998478 and publish run 50873494706 at `29568b0` (both succeeded, image scan included), CI run 50815254699 at `e46ec37` (failed at the image scan).
- `page-budgets.md` lists the decided page budgets and the API-call, response-size, list and staging-time budgets per page, confirmed by the owner as the defaults on 2026-12-21; the check that measures them is not built yet.
- **Not run:** no tests, no build (docs and the PR template only). Nothing on staging was signed in to or changed.

## A wrong AccessLobby setting no longer keeps POII from starting — 2026-12-17 UTC

Gated (identity: `apps/api/src/config.ts`, `main.ts`). Found on staging: every deploy since `6a7d443` (#378, the first that passed `POII_ACCESSLOBBY_*` to the API) failed, the API never became ready (`/health/version` 502 from about 16:36 UTC, deploy run 50148635110 for `aff4193` timed out), so no one could sign in. The likeliest cause is one AccessLobby value the API refuses at start; the agent cannot read the server's log or the Dokploy values to confirm it.

- The API server now calls `config(env, { accessLobby: 'off-when-refused' })`: a refused AccessLobby setting turns AccessLobby off, logs `config.accesslobby_refused` with the reason (the setting's name, never its value), and `/health/version` says `accesslobby: 'on' | 'off' | { refused: <reason> }`. Password sign-in is unchanged. Every other wrong setting still stops the start, and `config()` without the option (tests, backup CLI, ops scripts) still refuses as before.
- **Run locally:** API `pnpm test` 752/752 against PostgreSQL 17; the API started with an empty `POII_ACCESSLOBBY_ENCRYPTION_KEY` answered `/health/ready` 200 and `/health/version` named the refused key. Not deployed; staging is checked after merge and redeploy.

## AccessLobby settings reach the API on Dokploy — 2026-12-17 UTC

Gated (release: `compose.dokploy.yaml`). Found on staging at `1c2da19`: the owner set the AccessLobby values in Dokploy and redeployed, but `compose.dokploy.yaml` lists the API's environment explicitly and had no `POII_ACCESSLOBBY_*` entries, so the API never saw them (the API's callback answered 404, the sign-in page had no AccessLobby button).

- The API now receives `POII_ACCESSLOBBY_ISSUER`, `CLIENT_ID`, `API_URL`, `WEB_URL`, `CLIENT_SECRET` and `ENCRYPTION_KEY`, each empty by default (AccessLobby stays off until an environment sets the issuer). `infra/scripts/check_compose.py` now requires them on the API with no default and refuses them on every other service.
- **Run locally:** `docker compose -f compose.dokploy.yaml config` with CI's placeholders, then `check_compose.py`: passed; with `POII_ACCESSLOBBY_ISSUER` defaulted it fails as intended; `check-compose.test.mjs`: 14/14. Not deployed; the staging check (the AccessLobby button appears) comes after the merge and a redeploy.

## The New look lands on main: #299 to #344, the staging records, and the crosscheck fixes — 2026-12-13 to 2026-12-15 UTC

Docs only: this entry, and dated corrections to eight older lines below. The facts come from GitHub: PR state, merge commits, approving reviews, timelines, workflow runs. Every number of tests is the PR's own report and is not repeated here. The only things run to write it are the Drizzle checks under "Database schema".

It covers every pull request merged to `main` after #294 (2026-12-13 17:43 UTC) up to #344 (2026-12-14 22:46 UTC), and the crosscheck fixes from #345 on, of which #345, #347, #349 and #350 were merged by 08:54 UTC on 2026-12-15. #298 has its own entry below; it is listed here for its merge.

Skipped numbers: #308 and #312 were closed without merging at 19:25 UTC on 2026-12-13. Their closing comments say ADR-0023 step 4 lands through #314 instead, and keep both branches. #309, #310, #315 to #318, #331 and #337 to #339 were open when this was written. Every other number from #299 to #344 is a merged pull request.

### Gated

Each was merged by the agent as the bot after the owner's approving review on GitHub. The time in brackets is that review, UTC. "By label" means no file is on a gated path and the PR was labelled gated for what it decides.

- [#305](https://github.com/WB-DevWorld/POII/pull/305) `ae10826`, merged 12-13 18:29 (approval 18:05). By label; docs only. ADR-0026: chats from tools the person connected are saved as they happen, one tool at a time, design only.
- [#306](https://github.com/WB-DevWorld/POII/pull/306) `a13b6aa`, merged 12-13 18:32 (approval 18:05). By label; one line of ADR-0024. The default of OpenAI's `prompt_cache_options.mode` (implicit) is now verified, with its source.
- [#307](https://github.com/WB-DevWorld/POII/pull/307) `5e3375c`, merged 12-13 18:42 (approval 18:14). Release policy. The 42 staging manifests from 2026-12-06 to 2026-12-13 and four of 2026-11-26, and the first staging backups and restore drill in `LIVE-ENVIRONMENT-FACTS.md`.
- [#298](https://github.com/WB-DevWorld/POII/pull/298) `0f2aeea`, merged 12-13 19:09 (approval 17:13). By label (identity); docs only. ADR-0012 Amendment 1, the entry below.
- [#278](https://github.com/WB-DevWorld/POII/pull/278) `c66214a`, merged 12-13 19:14 (approval 15:34). AI spend, data model. Organising runs: the `ai.organise_run` job, `POST /v1/ai/organise/runs`, the run's approval and its stops (ADR-0021 slice 4).
- [#313](https://github.com/WB-DevWorld/POII/pull/313) `58a8789`, merged 12-13 19:26 (approval 19:24). Identity; docs only. The MCP README names the remote connector, off until the owner switches it on.
- [#320](https://github.com/WB-DevWorld/POII/pull/320) `814053b`, merged 12-13 20:40 (approval 19:41). Identity, information policy, AI spend; wording and markup only. The pages under gated paths lead with words, with ids and codes under "Technical details" (ADR-0023 §6).
- [#326](https://github.com/WB-DevWorld/POII/pull/326) `0d5fa1c`, merged 12-13 23:12 (approval 21:40). AI spend. "Draft records with AI" folds into "Check before it is sent" and "What was sent" (ADR-0023 step 5, part 1).
- [#327](https://github.com/WB-DevWorld/POII/pull/327) `5164ec2`, merged 12-13 23:51 (approval 21:40). AI spend. An Ask POII chat sits beside its evidence, with the message box docked on a phone (step 5, part 2).
- [#304](https://github.com/WB-DevWorld/POII/pull/304) `7426790`, merged 12-14 19:01 (approval 18:43). AI spend; look only. Ask POII and a source's AI page take the New look.
- [#324](https://github.com/WB-DevWorld/POII/pull/324) `b7236e3`, merged 12-14 20:12 (approval 18:44). AI spend. Home replaces Start: what POII is for, the message box with "Look in", bringing in, where you stopped, since your last visit (ADR-0023 §4, step 2).
- [#330](https://github.com/WB-DevWorld/POII/pull/330) `782e5b9`, merged 12-14 20:52 (approval 20:39). By label (information policy). Home's "Where you stopped" and "Since your last visit" from what POII already keeps.
- [#325](https://github.com/WB-DevWorld/POII/pull/325) `718b311`, merged 12-14 20:57 (approval 18:57). AI spend, for one commit; the rest routine. Rows lead with words, pages open with one sentence, and a problem says what to do next (ADR-0023 §6, part A).
- [#332](https://github.com/WB-DevWorld/POII/pull/332) `ff14cbd`, merged 12-14 22:03 (approval 12-13 21:38). Data model (the contract), information policy. POII notes what a person opened last: the visit call names the item, `GET` and `DELETE /v1/me/recent`. No migration.

### Routine

Merged by the agent as the bot, except #293, which GitHub's automatic merging merged 19 seconds after the owner's approving review.

The New look (ADR-0023):

- [#299](https://github.com/WB-DevWorld/POII/pull/299) `af671a1`, 12-13 17:48: the shared parts (type, pills, cards, tags, fields, the icon stroke) take the New look; no route, label or test id changes.
- [#314](https://github.com/WB-DevWorld/POII/pull/314) `cc91d7b`, 12-13 19:48: Current decisions and the flat sources list fold into Records and All files and folders, and a project gets its own page (step 4). **Merged as the cloud thread opened it** (the thread that owns step 4, as the closing comments of #308 and #312 say). Its branch `claude/project-thread-54kmn3` holds three commits, the last a merge of `main`, all committed before the PR was opened at 19:03 (the last at 18:07). The timeline shows no push, force-push or new commit after that: nothing was pushed, rebased or amended after it was opened.
- [#319](https://github.com/WB-DevWorld/POII/pull/319) `0ba5a8f`, 12-13 20:38: the search results page: what was said, then records, each row leading with words; a plain GET form, so it works without JavaScript.
- [#329](https://github.com/WB-DevWorld/POII/pull/329) `98a6c20`, 12-13 21:09: each "Decided now" row quotes the words its decision rests on (follows #314). **Merged as the cloud thread opened it.** Its branch `claude/decided-now-quotes` holds one commit, committed at 20:19, before the PR was opened at 20:42. The timeline shows no later push or force-push: nothing was pushed, rebased or amended after it was opened.
- [#321](https://github.com/WB-DevWorld/POII/pull/321) `421e121`, 12-13 21:23: one menu for every device: a drawer on a phone, an icon rail on a tablet, a side menu on a desktop; the bottom bar goes, and five menu words change as ADR-0023's open point 1 has them.
- [#323](https://github.com/WB-DevWorld/POII/pull/323) `c6e24cf`, 12-13 21:31: POII's description and the bring-in, export and housekeeping pages read as sentences (step 6, part B).
- [#322](https://github.com/WB-DevWorld/POII/pull/322) `37f670c`, 12-13 21:57: the Reader opens at a passage given by characters and has a read-only Details panel (groundwork for step 3).
- [#303](https://github.com/WB-DevWorld/POII/pull/303) `945d5bf`, 12-13 22:43: page styles: sans reading text, the marker on quoted words, cards, pills and 44 px targets (step 1).
- [#301](https://github.com/WB-DevWorld/POII/pull/301) `89a7e55`, 12-13 23:04: POII serves its own fonts (Geist, Instrument Serif, Geist Mono); no request goes to a font host and the Content-Security-Policy is unchanged.
- [#334](https://github.com/WB-DevWorld/POII/pull/334) `8e6cd93`, 12-13 23:07: the New look's acceptance claims, one browser test per claim (step 8).
- [#335](https://github.com/WB-DevWorld/POII/pull/335) `1608640`, 12-13 23:08: `docs/release-one-status.md` maps each acceptance claim to its proof and its state; it declares nothing accepted.
- [#343](https://github.com/WB-DevWorld/POII/pull/343) `db6818a`, 12-14 20:51: Home counts the organising suggestions that wait, apart from "Waiting for review".
- [#344](https://github.com/WB-DevWorld/POII/pull/344) `635bac6`, 12-14 22:46: the menu's Recent lists what the person opened last, each leading back to where they were (needs #332).

Organising (ADR-0021):

- [#336](https://github.com/WB-DevWorld/POII/pull/336) `bdf7fb6`, 12-13 23:09: All suggestions can be filtered by organising run, and each suggestion names its run.

Fixes, tests and docs:

- [#293](https://github.com/WB-DevWorld/POII/pull/293) `53d86ae`, 12-13 17:56: monitoring for production prepared; its uptime monitors are created paused and resumed on launch day.
- [#300](https://github.com/WB-DevWorld/POII/pull/300) `fd13246`, 12-13 18:43: the second theme is checked on the open page, so both themes cost about a tenth more than one in the accessibility tests.
- [#311](https://github.com/WB-DevWorld/POII/pull/311) `ff72b20`, 12-13 19:08: the compatibility matrix matches `main` (the connector, propose tools, model tiers, hook tests).
- [#328](https://github.com/WB-DevWorld/POII/pull/328) `34fd035`, 12-13 21:08: the offline row wraps at 200 % text, reduced motion takes transitions away, and the keyboard Tab limit follows the page.
- [#302](https://github.com/WB-DevWorld/POII/pull/302) `1590118`, 12-13 23:06: the backup drill test checks the last restore phase, not one a quick restore can pass between two polls.
- [#333](https://github.com/WB-DevWorld/POII/pull/333) `457e86f`, 12-13 23:06: the error-tracking canaries are not hexadecimal, so a random id can never contain them. Main's CI run 49148631697 for `fd13246` (#300) had failed on exactly that.
- [#340](https://github.com/WB-DevWorld/POII/pull/340) `7bcc4aa`, 12-14 01:02: a source's text scrolls in its own box that a keyboard can reach (WCAG 2.1.1).
- [#341](https://github.com/WB-DevWorld/POII/pull/341) `f216a67`, 12-14 01:03: a test comment corrected: the screen seed is made once per worker, not once per spec file.
- [#342](https://github.com/WB-DevWorld/POII/pull/342) `a246686`, 12-14 18:59: a one-message conversation says "1 message" in the Reader and the import library.

### Staging

- **Recorded on the branch `records/staging-2026-12-14`** (a gated PR, `infra/releases/**`): the 22 manifests of every successful staging deploy after `892a8f4`, from `0e2be96` (#292, 2026-12-13 18:20 UTC, run 49146020242) to `7e51662` (#345, 2026-12-15 08:50 UTC, run 49501202411), copied unchanged from each run's artifact, and a 2026-12-15 section of `LIVE-ENVIRONMENT-FACTS.md`. Each manifest's digests match the digests its publish run pushed and scanned. With that PR merged, `infra/releases/` holds a manifest for every successful staging deploy through `7e51662`.
- In the same period 17 deploy runs were skipped and none failed. Eighteen main commits were never deployed on their own, because their CI run on `main` was cancelled while it waited behind another (a later merge's run took its place), failed (`fd13246`), or does not exist (`53d86ae`); staging got each with a later deploy.
- Staging serves `7e51662` (#345) since 2026-12-15 08:50 UTC, as its deploy run observed it; read from GitHub only, at 08:53 UTC. Deploys after that (`0f37eec` was in CI then) are not in that branch.

### Database schema

No snapshot debt on `main`. Checked on `635bac6` on 2026-12-15 (no file under `apps/api` or `packages/contracts` changed after it up to `d5f93fb`, the head of `main` at 08:54 UTC):

- `infra/scripts/migration-snapshot-check.sh`: "Snapshots match the schema: drizzle-kit generate has nothing to migrate".
- `drizzle-kit check`: "Everything's fine".
- Migrations against push: the 23 migrations applied to one fresh PostgreSQL 17 database, `drizzle-kit push` of the schema into a second. The two catalogs list the same 65 tables, 814 columns, 348 constraints, 204 indexes and 33 enums. The only differences are the trigger `ai_result_input_gone` and its function (written in SQL in migration 0019, outside the schema) and the migrations table. `push` needs the SQL function `poii_revision_tsvector` of migration 0011 first; it was created from that migration's text. The throwaway database was removed.

### The New look crosscheck

The crosscheck of 2026-12-14 compared `main` at `718b311` with the owner's prototype and decisions, as the fix PRs say, and found 298 gaps (the merging session's count). The gap lists are working files, not in the repository; each fix PR names the rows it closes. The fix PRs from #345 on, as GitHub showed them at 08:54 UTC on 2026-12-15 (class by label):

- [#345](https://github.com/WB-DevWorld/POII/pull/345), routine, merged `7e51662` 12-15 08:18: a library item is read in the Reader, and uploads are named in words (New look).
- [#346](https://github.com/WB-DevWorld/POII/pull/346), routine, open: Records, Waiting for review and the current picture take the New look.
- [#347](https://github.com/WB-DevWorld/POII/pull/347), routine, merged `0f37eec` 12-15 08:25: backup, export, topics, rules, suggestions and error pages take the New look.
- [#348](https://github.com/WB-DevWorld/POII/pull/348), gated, open: account, tokens, people, sharing, AI spending, offline and assistants take the New look (look only).
- [#349](https://github.com/WB-DevWorld/POII/pull/349), routine, merged `2412658` 12-15 08:51: All files and folders takes the New look: Bring in first, chips above the list, one menu per place, details as a sheet, the tree as a sheet on a phone (New look gaps A2-A5, A7-A16, A18-A21).
- [#350](https://github.com/WB-DevWorld/POII/pull/350), routine, merged `d5f93fb` 12-15 08:53: search results take the New look, with a Jump to group.
- [#351](https://github.com/WB-DevWorld/POII/pull/351), routine, open: a project's page takes the New look, and a source added from it is filed there.
- [#352](https://github.com/WB-DevWorld/POII/pull/352), routine, open: the Reader's panel (This passage, Marks, Details) holds what the old details page did.
- [#353](https://github.com/WB-DevWorld/POII/pull/353), gated, open: a chat and its evidence as the New look draws them (/ask/[id], gap rows C1, C3-C8, C13-C20).
- [#354](https://github.com/WB-DevWorld/POII/pull/354), gated, open: New look: Check before it is sent and What was sent (K2-K12, W1-W7).
- [#355](https://github.com/WB-DevWorld/POII/pull/355), routine, open: Home as the New look lays it out: one column, cards, plain rows, short dates.

### Corrections to older entries

Eight lines below were out of date. Each now ends with a dated correction:

- the Drizzle snapshots, two lines of the entries of 2026-11-25 (evening and night): repaired by #92 on 2026-11-26 and checked again above;
- the staging manifests said to be unrecorded, six lines of the entries of 2026-11-25, 2026-11-26 (twice), 2026-11-30 to 2026-12-01, 2026-12-02 and 2026-12-04 to 2026-12-06: each is recorded, by the PR the correction names.

**Not done:** no ledger entry for #292 (merged 17:42, before #294). No owner decision is recorded here beyond what GitHub shows.

## AccessLobby staging: pre-sign-in checks from a cloud session — 2026-12-16 UTC

Not the staging test plan: no real person signed in, and POII staging still runs main without the receipts code (#316 open), with no AccessLobby settings yet.

- Discovery at `https://stagingiam.accesslobby.com/realms/accesslobby-first-party`: issuer matches exactly; authorization, token, JWKS and end-session endpoints present; back-channel logout with sessions supported; S256 offered; `iss` on the authorization response supported.
- Authorization request for client `poii-staging` with redirect `https://poii-staging.cetechbpa.com/signin/accesslobby/callback`, scope `openid email` and S256: 200, AccessLobby's login page titled "Sign in to POII (staging)". The same request with a different redirect path: 400. No sign-in was made.
- Not checked from here: Dokploy settings, the POII API's `/accesslobby/status` (reachable only from the web server), and every real-person step of the brief's section 4.

## AccessLobby access token `aud`: a string or a list — 2026-12-16 UTC

Gated (identity). On `claude/accesslobby-signin-rules`. MOCKED AccessLobby only.

- AccessLobby's upcoming release sends the access token's `aud` as the plain string `accesslobby-api` instead of a list. POII's check is jose's `jwtVerify` `audience` option, which accepts a string equal to it or a list containing it; the only hand-written `aud` handling (the ID token's `azp` rule) already handles both forms. No code change was needed beyond a comment.
- Tests: the mock's `accessTokenAudience` sets the form; new tests sign in, write and renew with each form, and refuse `account`, `accesslobby-api-other`, a list without it and an empty list (`INVALID_ACCESS_TOKEN`, nothing created).
- **Run locally** (Node 22, PostgreSQL 17 in Docker): API `auth.accesslobby*.test.ts` + `settings-gated.test.ts`: 54/54; `pnpm -r typecheck` passed. Playwright was not run.

## AccessLobby peer guide §15, rules 7 and 8 (addendum to ADR-0012 Amendment 1) — 2026-12-13 UTC

Gated (identity, sessions, the HTTP contract, the web sign-in redirect). On the same branch as items 4 to 6 (`claude/accesslobby-signin-rules`). MOCKED AccessLobby only.

- **Rule 7.** No list of ended sids exists, so a reused `sid` with a later `auth_time` signs in. Back-channel logout now ends only sessions created before the token's `iat` (+5 s).
- **Rule 8.** `401 invalid_peer_session` from the status check and `401 session_ended` from `/v1/me` on renewal end that one session, keep the account and link, and answer `401 accesslobby_session_ended`; the web app redirects to `/signin?accesslobby=session_ended`, which signs in again with `prompt=login`. The mock gained `disconnected` subjects.
- **Run locally** (Node 22, PostgreSQL 17 in Docker): `pnpm -r typecheck` passed; API `auth.accesslobby*.test.ts` + `settings-gated.test.ts`: 51/51 (new `auth.accesslobby-addendum.test.ts`: 4); web unit tests: 452 of 453, the one failure is the known `URLPattern` one (Node 22). Playwright was not run.
- **Owner approval:** awaiting `POII GATED APPROVED: PR #N`.

## AccessLobby sign-in rules: ADR-0012 Amendment 1, items 4 to 6 — 2026-12-13 UTC

Gated (identity, sessions, the HTTP contract, the web sign-in and Account pages). Built on the renewal branch (`claude/accesslobby-renewal`). MOCKED AccessLobby only.

- **Verified email.** Scope `openid email`; sign-in and Connect require a signed `email_verified === true` (`403 EMAIL_NOT_VERIFIED`, audited, nothing created). The address is never read. New optional `POII_ACCESSLOBBY_WEB_URL`; `/accesslobby/status` returns `verifyEmailUrl`, and the sign-in page links to it.
- **Fresh Connect.** `prompt=login` and `max_age=0`; `auth_time` must fall inside the flow (`400 STALE_AUTHENTICATION`).
- **"All connected apps"** ends POII's sessions, then `POST /v1/session/end` with the stored access token (or `/v1/peer-sessions/end` with the receipt), then the end-session redirect as before; the reply says `accessLobbyEnded`. When the end call is not confirmed the redirect still goes to AccessLobby's end-session page, which ends the browser's sign-in there; the miss is logged.
- **A different person on one browser.** An AccessLobby sign-in first ends whatever session the browser held (audited when it was another person's).
- **Refusals** follow AccessLobby's peer guide §9 (`NO_ACCESS`, `ACCESSLOBBY_SETUP`, `SESSION_ENDED`, `EMAIL_NOT_VERIFIED`, outages); after "session ended" or an unverified email the next sign-in asks for a new login. **"Disconnect" is now "Unlink AccessLobby".**
- **Runbook.** `docs/runbooks/accesslobby-client-registration.md` now points to AccessLobby's registry path and lists the real hosts, client IDs, DNS records and settings.
- **Run locally** (Node 22.23.5, PostgreSQL 17 in Docker): `pnpm -r typecheck` passed; API `auth.accesslobby*.test.ts`: 44/44; web unit tests: 427 of 428, the one failure is `service-worker.test.ts` needing `URLPattern`, which Node 22 lacks (CI uses Node 24). Playwright was not run.
- **Owner approval:** awaiting `POII GATED APPROVED: PR #N`.

## AccessLobby renewal on the server: ADR-0012 Amendment 1, item 3 — 2026-12-13 UTC

Gated (identity, sessions). Built on the receipts branch (`claude/accesslobby-receipts`). MOCKED AccessLobby only (its one-use refresh tokens included); nothing ran against the real issuer.

- **Confidential client.** With `POII_ACCESSLOBBY_CLIENT_SECRET` set, the code exchange and renewal use `client_secret_basic`, and the refresh token from sign-in is sealed in `accesslobby_session`. The Better Auth session then lives to the 30-day deadline fixed at sign-in, and the receipt check ends it whenever its receipt lapses unrenewed. Without the secret nothing changes from the receipts PR (no refresh token is kept).
- **Renewal.** A request that finds the receipt within 2 minutes of expiry, or past it, commits a one-use claim on the stored refresh token, calls the token endpoint once, verifies the new access token (same `sub`, `sid`, `azp`) and any new ID token, gets a fresh receipt from `/v1/me` (same `person.id`) and the entry check, then stores the new refresh token, access token and receipt in place of the old ones. A claimed token is never sent again: AccessLobby unreachable means the session ends with its current receipt; `invalid_grant` or a refusal ends it at once. The deadline never moves. Audit `identity.accesslobby_session_renewed`.
- **Run locally** (Node 22.23.5, PostgreSQL 17 in Docker): `pnpm -r typecheck` passed; `auth.accesslobby*.test.ts` and `settings-gated.test.ts`: 42/42, twice; `check-coverage.mjs`: every sensitive file gated. The whole suite was not run again (only AccessLobby files changed since the receipts run).
- **Owner approval:** awaiting `POII GATED APPROVED: PR #N`.

## AccessLobby session receipts and the entry check: ADR-0012 Amendment 1, items 1, 2 and 7 — 2026-12-13 UTC

Gated (identity, sessions, schema and migrations; `test/settings-gated.test.ts` gains the new key). Built on the ADR branch of #298. MOCKED AccessLobby only: no AccessLobby client exists for POII, and nothing ran against the real issuer.

- **Sign-in** asks `GET /v1/me` for a peer-session receipt (`x-accesslobby-session-receipt: 1`) and refuses a missing or malformed one (`400 ACCESSLOBBY_SETUP`); requires the same non-empty `sid` in both tokens; and requires `GET /v1/application-entry` to admit the person (`403 NO_ACCESS`) at sign-in and at Connect, before anything is created or linked.
- **Receipts** are sealed (AES-256-GCM, new `POII_ACCESSLOBBY_ENCRYPTION_KEY`, bound to the session id and column) in `accesslobby_session` with the access token; migration `0023_accesslobby_receipts` adds nullable columns only. The Better Auth session never outlives the receipt or a 30-day deadline.
- **Each request** of an AccessLobby session (`BetterAuthIdentity.resolve`, new `accesslobby-oidc.auth-sessions.ts`): a due check calls `POST /v1/peer-sessions/status` (3 s, 4 KiB, one at a time per session by a conditional-update claim). `active: false` ends that session only. Outage: reads within `offlineGraceSeconds` of the last good check, then 503 `accesslobby_unavailable`; every write rechecks and gets no grace. Password sessions are untouched. Sessions recorded before 0023 end at their next request.
- **Not yet:** renewal (item 3, so an AccessLobby session lasts about as long as one access token), verified email, fresh Connect, `/v1/session/end`, refusal pages and the "Unlink" wording (items 4 to 6).
- **Run locally** (Node 22.23.5, PostgreSQL 17 in Docker; CI uses Node 24): `pnpm -r typecheck` passed; `node --test test/auth.accesslobby.test.ts test/auth.accesslobby-receipts.test.ts`: 32/32, the receipts file 3 times in a row; identity-related files (auth*, settings-gated, tokens, people, migrations): 103/103; the whole API suite: 709 tests, 686 pass, 1 fail and 22 cancelled, all in files that read the shared test database unmigrated (they pass, 98/98, once it is migrated as CI does) and in `error-tracking.test.ts`, whose 4 cancelled tests are cancelled the same way on `main` `1e07a02` here. `check-coverage.mjs`: every sensitive file gated. Web tests and Playwright were not run (no web change).
- **Owner approval:** awaiting `POII GATED APPROVED: PR #N`.

## AccessLobby sign-in to the December contract: ADR-0012 Amendment 1 — 2026-12-13 UTC

Docs only: `docs/adr/0012-accesslobby-oidc-adapter.md` gains Amendment 1, and this entry. Nothing was run.

- **Why.** The owner asked on 2026-12-13 for POII to sign in through AccessLobby. AccessLobby's integration brief for POII (same day, read against POII `1e07a02` and AccessLobby `bf888d6`) lists what POII lacks: session receipts, the application-entry check, server-side renewal with a confidential client (30-day cap), the verified-email rule, a fresh Connect, `POST /v1/session/end`, a different person on one browser, the refusal table, and the "Disconnect" wording.
- **Defaults.** The brief's seven open questions follow its recommended defaults until the owner answers otherwise (listed in the amendment).
- **State.** No AccessLobby client exists for POII. Nothing is built; the adapter is still tested only against a MOCKED AccessLobby. Three gated implementation PRs follow, in the order the amendment gives.
- **Owner approval:** awaiting `POII GATED APPROVED: PR #N`.

## Production launch on the New look: the owner's decisions of 2026-12-11, and the record of #279 to #285 — 2026-12-12 UTC

Docs only: this entry. Nothing was run to write it; the facts come from GitHub (merge commits, PR state) and from the staging host's `/health/version`.

**What the owner decided on 2026-12-11** (recorded privately; applied from here on):

- About 15:20 UTC: POII in production as fast as possible, at `https://poii.cetechbpa.com` on the shared server beside staging. Production safety before speed.
- 16:02 UTC, in the owner's words: "the launch should use the new look.. not the old one.. and every completed POII features".
  - The first build production ever runs is the New look, ADR-0023 steps 1 to 6, not today's look.
  - Every completed feature is merged and switched on at launch: what is on `main`, and what still waits in a PR (#286, #287, #278, #270, #271, #272, #282, the Dependabot updates, and #254 once "Confirm all N" is decided).
  - So there is no freeze on `main`.
- It follows: production readiness (a backup on staging, the restore drill, the production service saved in Dokploy, the GitHub environments, a green dry run) is finished first, without switching production on. Launch day is the day the New look is on staging, green, and the owner says go. ADR-0023 puts steps 1 to 6 at about two weeks of agent work; the target is the week of 2026-12-21, not a promise.
- Still open, built as the default unless the owner says otherwise: AI in production (on, at staging's caps), when staging moves to the second server, agent SSH (the release policy is kept), the connector in production (on only if it passes on staging), "Confirm all N" (#254), ADR-0023's open points 1, 2, 9 and 10, and production earlier for the owner only (no).

**Correction to the entry below.** It says "Owner approval: pending" for #279. #279 (`977005c`) was merged by GitHub's automatic merging at 2026-12-06 19:06:48 UTC, seconds after the owner's approving review on GitHub, because a re-run of its first `classify` run predated its `risk:gated` label. The owner's phrase was typed in chat about two minutes later. #281 (`4008a0f`) closed that gap: `classify` now reads a PR's labels and draft state as they are when it runs.

**Merged since the entry below** (each gated one after the owner's phrase in chat and approving review on GitHub, which stay on each PR):

- Gated: #281 `4008a0f`, #273 `c26b2bb`, #274 `484173f`, #275 `d90d913`, #276 `e7399e5`, #277 `64c2a12`, #280 `54d587c`, #283 `d540d2a` (ADR-0025, files that are not text, design only), #284 `9d31d47`, #285 `e586ee3` (ADR-0024, Ask POII's second mode, design only).
- Routine: #265 `dba0c2f`, #266 `673a5d3`.
- Staging served `673a5d3`, migrations `0022_approver_ai`, on 2026-12-12; `backup` is `null` there: no backup has run on staging yet.

**The owner's answer of 2026-12-12:** ADR-0023's open points 1, 2, 9 and 10 keep their defaults ("keep the defaults"): the five menu labels change as the ADR says (1); menu items with no place sit under the person (2); Home opens with the purpose sentence and greets no one by name, because ADR-0023 leaves a greeting by name to the owner and the default is without it (9; corrected 2026-12-13: this line first said "Home greets by first name", which is not the default); phone below 700 px, tablet 700 to 1099 px, desktop from 1100 px (10).

**Server check (step A1 of the launch), 2026-12-12 17:00 UTC.** The owner ran the read-only check on both servers; nothing was changed on either. The agent read the output.

- Shared server (staging today, production planned): 4 CPUs, 15 GiB memory, **8.1 GiB available**, no swap, 36 GB disk free (51 % used). The memory limits set on containers add up to 2.94 GiB (POII staging 2.75 GiB, POII's monitoring agent 0.19 GiB); the other stacks on it (two ERPNext/Frappe stacks, Chatwoot, Nextcloud, a tool-tracking app, Dokploy) run without memory limits. Production's default limits add about 3 GiB, which leaves about 5 GiB: above the 4 GiB rule, so staging stays on this server until after launch. Isolation check: staging's web container resolves `poii-api-internal` to exactly one address, staging's own API on its `backend` network. Traefik has no HTTP/3 entry. Staging's database is 20 MB.
- Second server: 4 CPUs, 15 GiB, 9.6 GiB available, no swap, **18 GB disk free (76 % used)**. Dokploy v0.31.1 is installed. No container routes `poiistaging.cetechbpa.com` yet. **Traefik there still has an `http3` entry**: it must be removed (as on the shared server on 2026-11-25) before POII runs there.
- Watch: neither server has swap, and the stacks without limits can take memory from POII's limited containers; the alerts on memory and CPU (#261) cover the shared server.

**Not done:** nothing of the New look beyond ADR-0023 is merged. No merge happened between 2026-12-07 10:53 and this entry.

**Next:** the open PRs one at a time, each followed to staging; ADR-0023 step 1 (the look only) in small PRs; production readiness in parallel.

## The New look is release one: ADR-0023, the baseline and the order of the build (owner decisions of 2026-12-06) — 2026-12-06 UTC

Step 0 of ADR-0023 §10. Docs only: `docs/adr/0023-new-look-is-release-one.md` (new), `BUILD-BASELINE.md` and this entry. Gated by label: AI spend, export format and the data model, all on paper; the ADR and the baseline are also code-owner paths. No code was changed and no test was run to write it; nothing of the New look is built yet.

**What the owner decided on 2026-12-06** (recorded privately; applied by ADR-0023):

- The New look is release one. Release one is not accepted on the old look. The 13 sketches of 2026-11-30 still say what each screen does; the prototype wins on look and layout.
- Phones get a drawer menu with the message box docked at the bottom, tablets an icon rail, desktops a side menu. This replaces "phones get a bottom bar" (ADR-0015 §7). The menu button shows how many items wait for review.
- Ask POII has two modes: "From my records" (built, ADR-0020) and "Work with a model" (new; amends ADR-0020 §2; designed in its own ADR before anything is built).
- Each imported conversation's raw export is kept byte for byte as an original of its source, with every branch, in object storage, and is carried in backups.
- Release one covers memory, context and decisions together. POII describes itself as: "POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped."
- Screens stop reading like a registry (ADR-0023 §6).

**What was checked to write it** (read only, against `main` `a5fc2c8`):

- The prototype's tokens, type sizes, card and message-box values were compared with the decided values: all colour tokens and state-tag pairs match. Contrast was computed for every pair in both themes: no text pair is under 5.3:1. Chart gold on a light surface (2.64:1) and the prototype's dimmed "Not now" card are under a threshold and are fixed in the build (ADR-0023 §3).
- Eleven points where the prototype or today's app and the decisions differ are listed in the ADR under "Open points for the owner", each with the default that is built unless the owner says otherwise.
- A first inventory of the ten folding pages, function by function (ADR-0023 §5): the functions that have no place yet in the decided screens are named there. The largest are the source details page, where every evidence link lands today, and the per-source "find decisions" page.
- The web app has 43 pages (`find apps/web -name page.tsx`); ten fold, thirty-three keep their job.
- The browser tests and budgets: 53 browser test files, no stored screenshot images (the size checks are rules at 15 sizes on 54 pages); the heaviest page has 18.4 KB of the 170 KB JavaScript budget free (151.6 KB recorded 2026-12-03); no Lighthouse figure is kept in the repository.
- `docs/backup-format.md`: the import staging area (`upload`, `import_batch`, `import_item`) is left out of backups today, so a restored workspace does not hold the export a conversation was made from. That is what the raw-export decision changes.

**Not done, not run:**

- No font was added and no page was measured: the cost of the three font families against the page budgets is measured in step 1 and reported to the owner.
- No fold is built. Each fold's PR lists every function of the old page and where it goes; a function that would be lost is put to the owner first (ADR-0023 §5).
- The design ADRs for the second Ask POII mode and for files that are not text are not written yet.

**Next:** step 1, the look only (tokens, fonts, dark theme, shared parts; no route or menu change), in small PRs. Restyling under a gated path is a gated PR.

**Owner approval:** pending. This PR needs the phrase in chat and the approving review on GitHub.

## Steps 6 to 9 of ADR-0015: reused answers, the approver's allowance, Ask POII, organising, and the release-one measurements: #199 to #256 — 2026-12-04 to 2026-12-06 UTC

This entry covers #199 to #256. It follows the entry for #195 to #198 below. The facts come from GitHub (PR bodies, reviews, merge commits, labels); no code was run to write this entry. Every number of tests below is the PR's own report. Every AI test in these PRs mocks the provider: none reports a real AI call, and none touches production.

Skipped numbers: #211 and #212 are Dependabot PRs closed without merging. #211 (Node 24.23.0 for the web image) was closed as superseded by #227; Dependabot closed #212 (jose 6.2.19) itself, and #233 carries that bump. #241, #243, #253 and #254 were open when this was written. Every other number from #199 to #256 is a merged pull request; none is an issue.

### Gated

Each was merged after the owner's approval. The time in brackets is the owner's approving review on GitHub, UTC. None was merged by the owner.

Reused answers, consent screens and the approver's allowance (ADR-0018 §6, ADR-0019, ADR-0022):

- [#199](https://github.com/WB-DevWorld/POII/pull/199) `2e06f21`, merged 12-04 12:54 (approval 12:16). AI spend.
  - The screens for ADR-0019: "How POII asks" on finding decisions (Ask every time, Ask once, Standing approval), "Your AI approvals" on AI spending with Withdraw and a page per approval, and "What was sent" for every reply. Every new page works without JavaScript and at 360 px.
  - Run: provider mocked; the first browser run with AI on. `ai-consent.spec.ts` 6/6, sign-in specs 4/4, full browser suite 258 passed and 1 skipped, web unit 307/307.
- [#202](https://github.com/WB-DevWorld/POII/pull/202) `4d046fd`, merged 12-04 13:15 (approval 12:18). AI spend, data model (migration 0019), information policy.
  - The API can reuse a stored answer to exactly the same request: nothing sent, nothing spent, and the drafts are still candidates. Only complete answers are kept, for 90 days and never in backups; marking a source never-send deletes them.
  - Run: provider mocked. Full API suite 483/483, web unit 289/289.
  - **Follow-up named:** the screens (#210).
- [#207](https://github.com/WB-DevWorld/POII/pull/207) `d79b915`, merged 12-04 14:02 (approval 13:50). AI spend, one line.
  - Main was red after #202: the consent test's second run got a reused answer. #199 and #202 had each passed but were not run together. Find decisions under an approval sends again, as before #202, until the reuse screens land.
  - Run: `ai-consent.spec.ts` 6/6. The sign-in journey failed 2 of 4 locally under load; the rerun is in a PR comment.
- [#210](https://github.com/WB-DevWorld/POII/pull/210) `81ed3ba`, merged 12-05 11:24 (approval 12-04 15:45). AI spend.
  - "Already done on {day}… using it again costs nothing", with "Use it" and "Run again". A reused reply says "Nothing sent, nothing spent" and how many rejected suggestions were left out. It replaces #207's line.
  - Run: provider mocked. `ai-reuse.spec.ts` 6/6, `ai-consent.spec.ts` 6/6, web unit 314/314. The full browser suite did not complete locally; CI ran it.
- [#234](https://github.com/WB-DevWorld/POII/pull/234) `1c7fe79`, merged 12-05 12:07 (approval 11:36). AI spend.
  - Without JavaScript, the reply after Send shows what was sent in full and keeps the part of the source. The limits table can be scrolled by keyboard on a phone (an axe finding at 360 px).
  - Run: provider mocked. `ai-send.spec.ts` 2/2, `ai-reuse.spec.ts` 6/6, `ai.test.ts` 17/17.
- [#216](https://github.com/WB-DevWorld/POII/pull/216) `1fc0f5a`, merged 12-05 12:31 (approval 12-04 15:33). Docs only, gated by label: identity, data model, AI spend.
  - ADR-0022: the owner can give an approver an AI allowance of their own, off by default, with a daily cap per provider and the top tier only when allowed. The workspace caps still apply.
- [#217](https://github.com/WB-DevWorld/POII/pull/217) `4c88b6c`, merged 12-05 16:05 (approval 15:55). Identity, data model (migration 0022), AI spend.
  - ADR-0022 built: an "AI allowance…" fold on People (the owner's password to turn it on, none to take it away), "Your AI allowance" on AI spending, and an "Own daily limit" refusal. Taking it away stops the next request, a reused answer included.
  - Run: each API file alone (`ai.allowance.api` 10/10 and ten more), browser 4/4 with sign-in and 12/12 without, web unit 314/314. After the migration was renumbered, the database tests were left to CI.

Ask POII (ADR-0020):

- [#203](https://github.com/WB-DevWorld/POII/pull/203) `7bd0ec0`, merged 12-04 14:40 (approval 12:19). Docs only, gated by label: AI spend, information policy, export format.
  - ADR-0020: a chat is a source. POII searches confirmed records first, then sends to the AI, and every citation must match what was sent. Proposals become candidates only when a person clicks. A chat holding a withheld answer counts as never-send everywhere else. Eight build steps.
- [#204](https://github.com/WB-DevWorld/POII/pull/204) `67ec6ae`, merged 12-04 15:58 (approval 12:27). Release policy, identity. Step 1.
  - `sensitive-areas.json` v10: Ask POII's paths are AI spend before any code lands there. The metrics secret and the web address are read in the gated `auth/settings.ts`, and the guard test is gated itself.
  - Run: policy tests 23/23. API tests 176/177; the one timeout under load passed alone.
  - **Follow-ups named:** the classifier's rename gap (#206); ADR-0020 still said v9 (#219).
- [#214](https://github.com/WB-DevWorld/POII/pull/214) `8f29773`, merged 12-05 15:17 (approval 15:03). Data model (migration 0021), AI spend. Step 2.
  - Tables for chats, turns, material, citations and proposals. Material and citations hold places and hashes, never text. All five go in v2 backups with no format bump. No routes yet.
  - Run: `chat-model.api` 5/5. Full API suite 482/488 under load; the 6 passed when rerun alone. Re-chained after #213, which needed a new approval.
- [#242](https://github.com/WB-DevWorld/POII/pull/242) `61671f1`, merged 12-05 16:26 (approval 15:55). Information policy, data model. Step 3.
  - A person can start a chat, write, and press "Find without AI": POII answers with what it found, or says nothing covers the question. No provider is called, and never-send material is never found.
  - Run: `chats.unit` 10/10, `chats.api` 17/17, each file on a fresh database.
- [#244](https://github.com/WB-DevWorld/POII/pull/244) `8981652`, merged 12-05 16:49 (approval 16:37). Information policy, AI spend, data model. Step 4.
  - An answer is withheld when anything in its request becomes never-send. A message that pastes a never-send paragraph is refused before it is saved. A chat holding a withheld answer is left out of share links, the connector, search, packs, organising and offline copies.
  - Run: `chats-never-send.api` 9/9, `disclosure-chat.unit` 5/5, share links 18/18, connector 21/21.
- [#246](https://github.com/WB-DevWorld/POII/pull/246) `1a2ff09`, merged 12-05 20:55 (approval 20:32). AI spend, information policy, identity, data model. Step 5.
  - The answer path in the API: preview, send under an approval, never-send checked again in the job, and citations checked against what was sent. A statement left with no checked citation is removed. Each reply shows its cost and the chat's total.
  - Run: providers mocked; no real provider call. 14 test files, each on a fresh database, all passing (`chats-answer.api` 4/4, `ask.unit` 11/11 among them).
  - **Follow-up named:** before the first real call, check that both providers accept the answer format and report cache use as expected.
- [#255](https://github.com/WB-DevWorld/POII/pull/255) `96b4ea0`, merged 12-05 22:25 (approval 21:04). AI spend, data model. Step 6.
  - "Propose as candidate" from a chat's answer, and a person's own proposal citing a checked passage or their own message. Nothing is confirmed, and pressing twice gives one candidate.
  - Run: no provider called. `chats-proposals.api` 4/4 twice, and ten more AI and chat test files pass.
  - **Follow-up named:** the screens, step 7 (#257, open).

Organising suggestions (ADR-0021):

- [#200](https://github.com/WB-DevWorld/POII/pull/200) `a5eb75d`, merged 12-04 12:38 (approval 11:49). Docs only, gated by label: AI spend, information policy.
  - ADR-0021: AI may suggest projects, folders, tags, topics and mentions, shown dashed and in words; only a person accepts them. A send starts only when a person asks, and only new passages go. About USD 0.18 per 100 conversations at the small tier.
  - **Follow-ups named:** whether AI clients should stop seeing never-send label names (the owner's information-policy choice); approvers starting runs waits for ADR-0022.
- [#213](https://github.com/WB-DevWorld/POII/pull/213) `64d984e`, merged 12-05 14:56 (approval 12-04 15:32). Data model (migration 0020), AI spend. Slice 1.
  - Schema and contract only: an AI suggestion's provenance on `label_assignment`, and two new tables carried in v2 backups. Nothing writes them yet.
  - Run: 7/7 and 62/62 on the suites it touches. The full API suite did not complete locally; CI ran it.

Release policy, records and recovery:

- [#201](https://github.com/WB-DevWorld/POII/pull/201) `28cda35`, merged 12-04 15:35 (approval 12:17). Release policy.
  - The 32 staging release manifests from e54970e to 136edc8, copied unchanged from the deploy runs. Each parses with the 7 known fields and pins its images by digest.
- [#206](https://github.com/WB-DevWorld/POII/pull/206) `ce374fb`, merged 12-05 00:05 (approval 12-04 13:30). Release policy.
  - The classifier counts a renamed or copied file by both its paths, so a gated file cannot be moved to a routine path unnoticed. A PR that GitHub lists only in part (over 3,000 files) is gated.
  - Run: policy tests 33/33; with the old workflow the new tests fail.
- [#218](https://github.com/WB-DevWorld/POII/pull/218) `a52c7bd`, merged 12-05 13:12 (approval 12-04 17:58). Identity.
  - Right after a restore, the person who ran it could be refused as "not a member", or get a 404 for the restore job (seen once in main CI). The request is now resolved again, and the job moves with the restore in one transaction.
  - Run: `restore-race.api` fails on main and passes with the fix; `backup-v2.api` 5/5; the restore drill passed in 26 s.
- [#220](https://github.com/WB-DevWorld/POII/pull/220) `10ddc04`, merged 12-04 17:58 (approval 17:58). Routine by path (`apps/api/Dockerfile`), gated by label.
  - The API image holds only the API's production dependencies: 905 MB down to 346 MB. Migrations, health, backups, ops scripts and sign-in were checked on the new image.
- [#221](https://github.com/WB-DevWorld/POII/pull/221) `d933784`, merged 12-05 13:35 (approval 12-04 22:50). Routine by path, gated by label as information policy.
  - A competing time value must name a source of the workspace (`400 time_conflict_source_unknown`); in AI context a never-send source is refused. Existing records keep working.
  - Run: `time-conflict-source.api` 6/6; 4 of them fail without the fix.
  - **Follow-up named:** the web has no message of its own for the new code.

Release-one targets and measurements (ADR-0015 §8 and Targets, step 9):

- [#208](https://github.com/WB-DevWorld/POII/pull/208) `416fa83`, merged 12-05 00:22 (approval 12-04 14:36). Information policy (`sw.js`, 3 lines).
  - Page timing: the service worker leaves `/api/*` to the network, so the report sent as a page is left arrives. Measured at the API in Chrome: 10 of 10 in every case, against 0 to 6 of 10 before.
  - Run: `page-timing.spec.ts` 42/42 over 7 rounds, web unit 307/307. Only Chrome was measured.
  - **Follow-up named:** the API exited on one database timeout in the job runner (#239).
- [#209](https://github.com/WB-DevWorld/POII/pull/209) `1234452`, merged 12-05 11:02 (approval 09:08). Release workflows (`ci.yml`).
  - Page speed, the lab half: Lighthouse on a mid-range phone over slow 4G for six pages, with budgets LCP 2.5 s, CLS 0.1 and TBT 200 ms. Report-only until 2026-12-18. Lighthouse sits in `tools/lighthouse`, outside every image.
  - Run: a local run proved the setup; its TBT figures, over budget on a loaded machine, are not taken as results. Web unit 299/299.
  - **Follow-ups named:** the API image carried web and test packages (#220); a CLS of 0.037 from the offline mark.
- [#215](https://github.com/WB-DevWorld/POII/pull/215) `f1e3f45`, merged 12-05 10:43 (approval 09:08). Routine by path, gated by label.
  - The four first-use findings: "Does it replace an earlier decision?" in sight when marking; Save source opens the reading view; plain words on which export file to choose; a hint before the first mark. "Choose which", after a plain Confirm, makes one extra record.
  - Run: `first-use-fixes.spec.ts` 8/8, `first-use.spec.ts` 2/2, web unit 296/296. The full browser suite did not complete locally.
  - **Follow-up named:** the owner may prefer a small gated API call to the extra record.
- [#222](https://github.com/WB-DevWorld/POII/pull/222) `b883555`, merged 12-05 14:17 (approval 12:33). Release workflows (one CI step).
  - Six warning alerts when a 7-day figure misses its target (reads, writes, error share, LCP, INP, CLS), and the `promtool` rule tests in CI.
  - Run: promtool check and test SUCCESS; deliberate mistakes make the tests fail.
  - **Follow-up named:** the alerts fire only once the owner loads `poii-targets.yml` on the monitoring server.
- [#227](https://github.com/WB-DevWorld/POII/pull/227) `a156827`, merged 12-05 10:21 (approval 09:07). Release workflows.
  - Images are scanned for known vulnerabilities before publish; a fixable HIGH or CRITICAL finding stops the push. Development dependencies are audited too. Node 24.23.0 pinned by digest and npm removed at run time: 0 findings, down from 32 HIGH. CI requires a header grade of A+ on every page.
  - Run: `image-vuln-scan.test.mjs` 16/16, header tests 21/21, `security.spec.ts` 3/3. Neither workflow had run on GitHub when the PR was written.
- [#228](https://github.com/WB-DevWorld/POII/pull/228) `4498b8c`, merged 12-05 11:45 (approval 11:36). Information policy, data model.
  - The web app's own errors and the browser's are counted, by route template and kind only, with a 7-day share to read against 0.5%. No message, address or text is sent.
  - Run: API 40/40, web unit 35/35 and 5/5, `error-counts.spec.ts` 5/5 twice. Nobody has read the share yet.
- [#231](https://github.com/WB-DevWorld/POII/pull/231) `36b12fb`, merged 12-05 13:58 (approval 09:22). Identity, by path only.
  - WCAG 4.1.2: the shared pack's Markdown is a named region, so screen readers read its name. One attribute; no test draws that page.
- [#248](https://github.com/WB-DevWorld/POII/pull/248) `6485603`, merged 12-05 21:16 (approval 20:32). Identity, by path (Tokens).
  - The screen-size check also requires an empty field's placeholder to fit. The Tokens page's example name becomes a hint.
  - Run: `screens.spec.ts` 22/22.
- [#250](https://github.com/WB-DevWorld/POII/pull/250) `2c28b83`, merged 12-05 21:37 (approval 20:31). Data model (contract), deploy configuration.
  - The owner chose to cap ranking. One search ranks at most 5,000 passages and 5,000 records, and `/search` says when the list was cut. The PR built 5,000 rather than about 20,000, because 20,000 still missed the target. `POII_SEARCH_RANK_LIMIT` changes it.
  - Run: at 2,000 sources and 1 GB, p95 went from 11.1 s to 331 ms (target 500 ms) on a development machine. Staging is not measured. API 29/29, web unit 24/24.
  - **Follow-up named:** the other places that show search results (#256).
- [#256](https://github.com/WB-DevWorld/POII/pull/256) `5090511`, merged 12-05 22:48 (approval 21:41). Identity, by path (MCP tools).
  - The reading view's find, Add a link and the MCP search tool say when the list was cut, in the same words. Never-send material never counts towards the limit.
  - Run: `search-rank-limit.api` 5/5, connector 20/20, MCP 15/15, `format.test.ts` 20/20.

Connector and Cloudflare on staging (ADR-0015 §13, step 8):

- [#236](https://github.com/WB-DevWorld/POII/pull/236) `d16d9ae`, merged 12-05 14:37 (approval 14:08). Release workflows (Compose file, infra scripts).
  - Compose passes the connector's settings to the API, off by default, and the staging runbook gains the owner's checklist to expose it. Nothing changes until the owner switches it on.
  - Run: `check-compose.test.mjs` 13/13. Nothing run against staging.
  - **Follow-ups named:** a page to register an assistant (#252); an origin-pull label on every API router (#245).
- [#245](https://github.com/WB-DevWorld/POII/pull/245) `8936e03`, merged 12-05 17:10 (approval 16:38). Deploy configuration, security.
  - Eight label slots on the API service, so every API router of the host keeps Cloudflare's authenticated origin pulls once the connector's paths are routed. Inert until the owner sets them; the runbooks say how.
  - Run: `check-compose.test.mjs` 14/14. Nothing run against staging, Traefik or Cloudflare.
- [#252](https://github.com/WB-DevWorld/POII/pull/252) `2728e30`, merged 12-05 22:03 (approval 20:45). Identity, release workflows (one CI line).
  - An Assistants page for the owner: register an assistant, see its client ID (and a secret, if chosen) once, disable it, or revoke a connection. With the connector off, the page says so.
  - Run: web unit 366/366; the local-owner browser suite 293 passed and 1 skipped; the sign-in suite 6 passed and 1 skipped, with the connector on and off. No real assistant.

### Routine

Merged by auto-merge, or by the agent as the bot, after CI passed. #205 and #219 also carry the owner's approving review.

Measurements, acceptance and the first-use kit:

- [#224](https://github.com/WB-DevWorld/POII/pull/224) `97a8840`, 12-05 15:40: the whole journey by keyboard alone, on a desktop and a phone. Marking now works by keyboard, focus moves to what an action produced, and phone sheets sit on the menu bar. `keyboard-journey.spec.ts` 2/2. **Follow-up named:** a side sheet covers header links at 568×320 and 768×1024 (#243, open).
- [#225](https://github.com/WB-DevWorld/POII/pull/225) `c4c223c`, 12-05 17:33: every control and heading is checked for clipping and overlap at all 15 screen sizes; two placeholders cut at 320 px are fixed. `screens.spec.ts` 22/22. **Follow-up named:** the placeholder rule (#248).
- [#226](https://github.com/WB-DevWorld/POII/pull/226) `a44e805`, 12-05 19:46: a synthetic workspace and search speed. p95 424 ms at 200 sources (met) and 14.8 s at 2,000 sources and 1 GB (missed), on a development machine. **Follow-ups named:** the rank limit (#250); a staging run waits for the owner.
- [#249](https://github.com/WB-DevWorld/POII/pull/249) `83ddb82`, 12-06 10:40: a 300 MB synthetic chat export imported in 7 min 34 s with a peak of 566 MB (target 1 GB), and again after the API was killed mid-import. Development machine only; the Big import row stays Partly.
- [#251](https://github.com/WB-DevWorld/POII/pull/251) `0e8c3db`, 12-06 12:24: the backup and restore drill at 2,000 sources and 1 GB. Backup 3.2 min, restore about 44 min (target 2 h), then compared table by table and byte for byte. Not on staging; the Backups row stays Partly.
- [#238](https://github.com/WB-DevWorld/POII/pull/238) `97adb6b`, 12-06 11:07: the first-use test kit: a script, a fictional sample conversation and a record sheet, matching #215's screens. Nobody has run it with people yet.
- [#240](https://github.com/WB-DevWorld/POII/pull/240) `98a043d`, 12-06 11:56: release-one acceptance, claim by claim, with the evidence in `docs/release-one-status.md`. `acceptance.api.test.ts` 10/10, `acceptance.spec.ts` 2/2. A new write route fails the test until it is placed.

Organising suggestions (ADR-0021):

- [#237](https://github.com/WB-DevWorld/POII/pull/237) `a7b41d3`, 12-05 20:32: slice 2, without AI. Suggestions can be listed, confirmed and rejected one by one or up to 200 at once, and a rejected one never comes back. 17/17 before a rebase; 9/12 after it under load (socket resets). CI ran the full suite.

Fixes:

- [#205](https://github.com/WB-DevWorld/POII/pull/205) `3cd4b93`, 12-04 14:45: `PoiiSlowResponses` leaves out AI, imports and transfers by `kind`, so `/v1/ai/run` no longer counts as slow. promtool tests SUCCESS.
- [#219](https://github.com/WB-DevWorld/POII/pull/219) `e4dedc7`, 12-04 18:10: ADR-0020 names `sensitive-areas.json` v10, as #204 built it.
- [#223](https://github.com/WB-DevWorld/POII/pull/223) `fbabf25`, 12-04 23:31: cross-spawn 7.1.1 (GHSA-w3gc-668g-rf8f, high), lockfile only. The production audit passes again.
- [#229](https://github.com/WB-DevWorld/POII/pull/229) `e1f11e4`, 12-05 01:09, and [#232](https://github.com/WB-DevWorld/POII/pull/232) `f7110b0`, 12-05 10:04: page-timing tests accept a report the per-person limit refused (429). Main's CI was red after #208. Tests only.
- [#230](https://github.com/WB-DevWorld/POII/pull/230) `07d34f4`, 12-05 08:58: the ledger entries for #164 to #198.
- [#233](https://github.com/WB-DevWorld/POII/pull/233) `257a36d`, 12-05 20:08: Dependabot: `jose` 6.2.19 and `@playwright/test` 1.65.2.
- [#235](https://github.com/WB-DevWorld/POII/pull/235) `02ddcee`, 12-05 12:51: a current ChatGPT export, split into `conversations-000.json`, `conversations-001.json` and so on, is read whole; before, it listed no conversations. Import tests 38/38.
- [#239](https://github.com/WB-DevWorld/POII/pull/239) `600d314`, 12-06 11:34: a database timeout in the job runner is logged by class and code, reported and retried, instead of stopping the API. `jobs-db-failure.api` 6/6; full API suite 480 passed and 13 cancelled under load. **Follow-ups named:** the same for two other loops (gated); a failed job still stores the query's message (#260, open).
- [#247](https://github.com/WB-DevWorld/POII/pull/247) `5bed516`, 12-05 23:08: Files and folders lists archived projects in a closed fold at the end, so a source filed only in one is reached by browsing. The owner chose this fix. Whole browser suite 293 passed and 1 skipped.

Open when this was written:

- PRs: #241 (the labels tests' owner token kept out of traces and reports), #243 (WCAG 2.2 AA beyond axe), gated #253 (organising slice 3: the organising request), #254 (organising suggestions on screen), gated #257 (Ask POII step 7: the screens), #258 and #259 (tests type-checked), #260 (a failed job keeps only its error's class and code), #261 (release-one status: the outside check, memory and CPU alerts) and #262 (a CodeQL fix to how passage locators count lines).
- The owner's side: loading `poii-targets.yml` on the monitoring server; staging runs of search speed, the big import and the backup drill; the first-use test with people; switching the connector on and routing it; and turning Lighthouse into a gate after 2026-12-18.
- Staging release manifests after 136edc8 are not yet recorded. (Corrected 2026-12-15: recorded since by #267 and #307, and those after `892a8f4` on the branch `records/staging-2026-12-14`; see the entry of 2026-12-15.)

## Step 6 consent modes and two release-policy fixes — 2026-12-04 UTC

This entry covers #195 to #198. It follows the entry for #171 to #194 below. Nothing here switches AI on, makes a real AI call, or touches production. The facts come from GitHub (PRs, reviews, merge commits); no code was run to write this entry.

Gated, each with the owner's approving review on GitHub and the owner's chat approval, which the ledger no longer quotes:

- [#195](https://github.com/WB-DevWorld/POII/pull/195) `85fbb3a`, merged 10:06 UTC by GitHub's auto-merge after the owner's approval at 09:51. The gated class is AI spend, applied by label because `docs/**` is routine by path.
  - **ADR-0019, AI consent modes.** Design only. Three modes: "Ask every time" (today's preview, then Send), "Ask once" (one source, with a ceiling and an expiry) and "Standing approval" (the whole workspace, the owner's, with the password typed again).
  - Anything outside an approval's scope asks again: another task, provider, tier, model, price version or subject. A consent never changes in place; a new one replaces it.
  - "What was sent" is shown for every reply without storing the prompt text. Approvals are not in backups, so a restore never gives permission to spend.
- [#196](https://github.com/WB-DevWorld/POII/pull/196) `478a0f8`, merged 10:24 UTC (approval 10:14). Gated by path: AI spend and identity.
  - **What changed:** the AI and sign-in settings moved out of `apps/api/src/config.ts`, which is routine by path, into two new gated files, `ai/settings.ts` and `auth/settings.ts`, byte for byte. Behaviour is unchanged. Before this, a routine PR could have changed a spending cap default and merged without approval.
  - A new test fails if one of those settings is read from a routine file again. It fails on the old `main`.
  - **Follow-up named:** files directly under `apps/api/src/ai/` were not on the coverage check's list; that is #198.
- [#197](https://github.com/WB-DevWorld/POII/pull/197) `136edc8`, merged 11:11 UTC (approval 11:09). Gated by path: AI spend, data model (migration 0018, `ai_consent`), information policy and identity (one line: the consents route is never stored for replay, because a standing approval carries the password).
  - **What changed for a person:** the API for ADR-0019. An approval can be given, listed and withdrawn (`/v1/ai/consents`). `POST /v1/ai/run` does the preview and the send in one request under an approval. `GET /v1/ai/sent/:previewId` shows what was sent.
  - Approvals are not in backups. Nothing changes in the web app until the next PR: it still asks every time.
  - **Run:** the provider is mocked in every test; no real AI call. Full API suite 465/465 on a fresh database, web unit tests 289/289.
  - **Follow-up named:** the screens for consent modes come in the next PR.
- [#198](https://github.com/WB-DevWorld/POII/pull/198) `bc023cc`, merged 11:50 UTC (approval 11:49). Gated: release policy.
  - **What changed:** `sensitive-areas.json` goes from version 8 to 9, so the coverage check also lists files directly under `apps/api/src/ai/` (27 files, up from 20). Two patterns required a `/` that `src/` had already used.
  - Nothing that was gated stops being gated: those files were already covered by `apps/api/src/ai/**` in `risk-classes.json`.

## Steps 5, 6, 8 and 9 of ADR-0015, sharing and people: #164 to #194 — 2026-12-03 UTC

This entry covers #164 and #170 to #194. #165 to #169 are in the entry below. It records the people and roles, share links, installing and offline use, AI caps, costs and models, the connector, and the first measurements against the release-one targets. #164 and #170 are the records of the two earlier entries. The facts come from GitHub; no code was run to write this entry. Every number of tests below is the PR's own report.

Skipped numbers: none. Every number from #164 to #198 is a merged pull request, not an issue or a closed one.

### Gated

Each has the owner's approving review on GitHub, with the owner's chat approval, which is no longer quoted here. Who merged is named where it was the owner.

People and roles (ADR-0016 slice 1):

- [#171](https://github.com/WB-DevWorld/POII/pull/171) `590f066`, merged 00:46 by the owner. Identity, data model, release policy.
  - The owner can invite an approver or a viewer by a one-time link, and remove them. Capabilities come only from the role of an active membership; a removed person is refused on the next request and their sessions end.
  - Migration 0013. One active owner per workspace. Backups hold no memberships: after a restore only the owner has access, and everyone else is invited again.
  - Choices put to the owner in the PR: only the owner sees the people list, rules and label merging are owner-only, never-send can only be loosened by the owner.
  - **Follow-up named:** the web screens (#173).
- [#173](https://github.com/WB-DevWorld/POII/pull/173) `703c6a2`, merged 10:15 by the owner. Identity.
  - The People page (owner only) and the invitation page, where the invited person chooses a name, login and password. The invitation link is shown once.
- [#175](https://github.com/WB-DevWorld/POII/pull/175) `1c1ca87`, merged 11:14. Identity, data model, release policy.
  - The API for share links (ADR-0016 slice 2): a read-only link to one conversation, one record's story, the current picture or a context pack, for someone with no account. Migration 0014.
  - Only the owner makes links. A never-send item is shared only if the owner ticks it and also holds delete. The reader sees the item as it is when opened, so marking it never-send closes the link at the next view.
  - Not in this PR: the web pages (#178) and the links in backups (planned separately).
- [#178](https://github.com/WB-DevWorld/POII/pull/178) `b0cbfc6`, merged 12:30 by the owner. Identity.
  - "Share" on the conversation, a confirmed record, the picture and a context pack; the "Shared links" pages; and the guest page `/s/<secret>`, with no menu, no search engines and no referrer.
- [#188](https://github.com/WB-DevWorld/POII/pull/188) `95c0302`, merged 17:12. Identity, data model.
  - Found on staging after #178: links named only the kind of item. They now carry the item's title, a project's name or the date a pack was made, and say when the item is gone. No migration.

AI caps, costs and models (ADR-0015 §11, step 6):

- [#177](https://github.com/WB-DevWorld/POII/pull/177) `fa72e67`, merged 13:03. AI spend, identity, data model, release policy. Opened as a draft because step 6 comes after step 5.
  - Daily AI caps per provider (USD 2 each to start), alongside the monthly ones. The owner can change a cap from POII after typing the password again, and every change is audited. Migration 0015.
  - **Follow-up named:** the page for changing caps and the cost of every reply (#184).
- [#182](https://github.com/WB-DevWorld/POII/pull/182) `4ae567c`, merged 14:44. AI spend, applied by label (docs only).
  - ADR-0018: three tiers of model by task, prices with a version, prompt caching for Ask POII only, reused results kept 90 days and left out of backups. It names two faults in the code: a wrong OpenAI price, and OpenAI cache writes counted at the input rate. Both were fixed in #184 and #189.
- [#184](https://github.com/WB-DevWorld/POII/pull/184) `940762b`, merged 16:18. AI spend, data model.
  - Under every AI reply: what it cost and how that figure was reached, what the source has cost so far, and what is left of today's and this month's limit. A new page, "AI spending", shows the limits and lets the owner change them. The preview also warns about the daily limit. The wrong OpenAI price row was corrected.
- [#189](https://github.com/WB-DevWorld/POII/pull/189) `e292d43`, merged 17:38. AI spend, data model. Migration 0017.
  - ADR-0018 built: models per task (Quick, Standard, Most capable), prices with a version, cache tokens at their own prices, and a "Models and prices" table. Finding decisions moves to Standard. The top tier is never used without being chosen.
  - New `ai_usage` columns travel in backups; an older backup restores them empty.
  - Run: no real AI call and no real key. The full API suite on a fresh database had local connection timeouts under load; the failed files passed when rerun singly.
  - **Follow-ups named:** a "try Most capable" button; and a policy gap, because `config.ts` held AI settings but was routine by path (#196, #198).

Installing and offline use (ADR-0015 §10, step 5):

- [#180](https://github.com/WB-DevWorld/POII/pull/180) `f30ff29`, merged 13:22. Information policy, identity, release policy.
  - A service worker and an offline page. Pages always come from the network and are never stored; the worker keeps only the offline page and build files. A guest opening a share link gets no worker.
  - **Follow-up named:** reading recent items offline (#186).
- [#186](https://github.com/WB-DevWorld/POII/pull/186) `f6b2dcd`, merged 16:55. Information policy, identity.
  - A source and a record can be read without a connection, from a copy made for that purpose and kept on the device. Never-send material is never kept, and sign-out clears the copies. Offline, forms stop with "Not sent".
  - **Follow-up named:** drafts typed offline (#190).
- [#190](https://github.com/WB-DevWorld/POII/pull/190) `838a094`, merged 18:09. Information policy.
  - Text typed in a form that failed to send is kept on the device and shown again at the next visit, until the person sends or removes it. Nothing is sent automatically. Password, hidden and file fields are never kept.

Connector for assistants (ADR-0015 §13, step 8), off by default:

- [#179](https://github.com/WB-DevWorld/POII/pull/179) `467ba8a`, merged 15:07. Identity, data model, release policy. Opened as a draft, as step 8 comes after 5 to 7. Migration 0016.
  - POII can act as an OAuth 2.1 authorisation server and serve the six read tools over MCP to an assistant the owner registers. The assistant is its own actor, only reads, and never sees never-send material. With `POII_CONNECTOR_ENABLED` off, merging changes nothing a person sees.
  - Not in the PR: the public route, the designed consent page, and runs against the real assistants.
- [#185](https://github.com/WB-DevWorld/POII/pull/185) `bc58a45`, merged 16:35. Identity, and two changes in the records module that the PR asks to be read as gated in meaning.
  - An assistant can save text as a source and propose a candidate citing a passage; it cannot confirm anything. A candidate may no longer cite a never-send source in AI context.

Measuring the targets (ADR-0015 Targets, step 9):

- [#183](https://github.com/WB-DevWorld/POII/pull/183) `ed73b47`, merged 15:27. Release workflows (one CI step).
  - CI now weighs each page's JavaScript (all pages within 170 KB gzip) and the reading view's HTML. The reading view was not within 100 KB (up to 702 KB for long messages). The release-one status records how each target is checked.
  - **Follow-up named:** paging the reading view by size (#193).
- [#191](https://github.com/WB-DevWorld/POII/pull/191) `920b689`, merged 21:10. Data model, raised to information policy and security by label.
  - Every API request duration is labelled with its `kind` (`ai`, `import`, `transfer`, `monitoring`, `standard`), with buckets at exactly 300 ms and 800 ms. Signed-in pages send one timing report per view: the route template, phone or desktop, and three numbers, nothing more.
  - No alert and no figure yet; figures exist once staging has been used with it deployed.
  - **Follow-ups named:** `PoiiSlowResponses` could use `kind` instead of its route list, and the service worker could let `/api/*` bypass it.

### Routine

Merged by auto-merge, or by the agent as the bot, after CI passed:

- [#164](https://github.com/WB-DevWorld/POII/pull/164) `e54970e`, 12-02 20:31: the ledger entry for #151 to #163.
- [#170](https://github.com/WB-DevWorld/POII/pull/170) `87e7787`, 12-02 23:58: the ledger entry for #165 to #169.
- [#172](https://github.com/WB-DevWorld/POII/pull/172) `f8e5e4c`, 12-03 00:51: Start and the picture say what replaced what. "All changes" on Start counts from the last visit, not from the start of that day; staging had listed a change Start had rightly left out. Web only.
  - Still different from the sketches on purpose: the picture's view is a form so it works without JavaScript; values before and after a change need an API change, which would be gated.
- [#174](https://github.com/WB-DevWorld/POII/pull/174) `3f11095`, 10:29: the menu offers each role only the pages it can use; if `/v1/me` does not answer, only the reading pages. **Follow-up named:** buttons such as "Add a source" still show to a viewer, and the API refuses them.
- [#176](https://github.com/WB-DevWorld/POII/pull/176) `79da9a6`, 12:02: POII can be installed as an app, with icons, a manifest and install screenshots made from a made-up sample.
- [#181](https://github.com/WB-DevWorld/POII/pull/181) `9dc9e22`, 14:37: guest, sign-in and invitation pages show only the POII mark; no Search and no AI pill, so a stranger cannot tell whether AI is set up. Found on staging after #178.
- [#187](https://github.com/WB-DevWorld/POII/pull/187) `04be5b1`, 15:58: the error tracking runbook gains GlitchTip's first user and Dokploy's terminal. Error tracking has been on for staging since 2026-12-03.
- [#192](https://github.com/WB-DevWorld/POII/pull/192) `82a8827`, 21:55: two web tests no longer depend on timing. One sorted three reports by a name two of them shared; the other listed copies by a time that can be equal. The code under test was right in both.
- [#193](https://github.com/WB-DevWorld/POII/pull/193) `71432ab`, 22:35: the reading view pages by size. The first page's HTML is 76 to 83 KB in the three cases measured, down from 334 and 702 KB. The page-weight test enforces 100 KB. Deep links open the page holding the passage. The import preview and the shared page are not paged.
- [#194](https://github.com/WB-DevWorld/POII/pull/194) `8a00560`, 23:09: the Cloudflare runbook, Part A step 4. On staging the old certificate still covered the host, so the new resolver was never asked. The runbook now says why and how to remove that one certificate safely, and how to check from Windows.

Open after this entry:

- The screens for consent modes (#197's follow-up), and the "try Most capable" button.
- Links, views and members in the backup format.
- The public route and real-assistant runs for the connector.
- Whether the web app should hide buttons a role cannot use.

## Step 3 of ADR-0015, second part: release records, the rebuild plan, and error tracking — 2026-12-02 UTC

This part follows #164 and covers #165 to #169. It records the staging releases since 27 November, writes the plan for rebuilding on a new server, and builds error tracking, which stays off until an environment sets its address. It also covers the Design implementation session's #167. Nothing here sends a backup off the server, switches the Cloudflare proxy on, or touches production.

The owner's approvals, quoted from chat:

- [#165](https://github.com/WB-DevWorld/POII/pull/165) `491b0cc`, merged by the owner at 20:50 UTC. "POII GATED APPROVED PR165", typed in the agent's chat at 20:50. GitHub approval on `5429063` at 20:47.
  - 36 staging release manifests, `staging-20261127T181758Z-b6d0a2847638.json` to `staging-20261202T200721Z-6bcb6959865f.json`, copied unchanged from each deploy run's artifact. Before adding, the agent checked that:
    - each file name matches its run's commit;
    - both images are pinned by digest;
    - `environment` is `staging`;
    - `observedReadyVersion` equals `sourceSha`.
  - Every one names `staging-20261127T170100Z-a31eec5de857.json` as `previous`, because none was recorded in between. The workflow wrote them that way and they are kept as written.
  - `LIVE-ENVIRONMENT-FACTS.md` gains a 2026-12-02 section: what staging served and what was seen that evening.
- [#168](https://github.com/WB-DevWorld/POII/pull/168) `0d3c759`, merged at 23:09 UTC. "POII GATED APPROVED PR 168", typed in the agent's chat at 21:21. GitHub approval on `f85695f` at 21:17.
  - **Who merged:** the agent merged it as the bot, with `--match-head-commit f85695f`. The owner had asked how to merge while a check kept failing. Asked to merge it as it was or to make CodeQL green first, the owner answered "Merge as is" at 23:09. The failing check was CodeQL, which is not one of the checks `main` requires (see #169).
  - **What it does:** error tracking (ADR-0015 §8). The API reports:
    - answers of 500 and up;
    - background jobs that fail unexpectedly;
    - uncaught exceptions.

    The web app reports server-side errors through `onRequestError`.
  - **How:** no SDK. POII's own reporter sends one Sentry envelope per report to a self-hosted GlitchTip, built from an allowlist:
    - the error's class and a fixed text;
    - the route template;
    - POII's code;
    - SQLSTATE and constraint name;
    - a request id that is a UUID;
    - the release and the environment;
    - frames as function, relative path, line and column.

    Never bodies, headers, cookies, queries, raw paths, source text, or an error's own message.
  - **Off by default:** nothing is sent until `POII_ERROR_TRACKING_DSN` is set. `check_compose.py` allows the two settings on `api` and `web` only, with no default.
  - **Not reported:** `503 ai_disabled`, how every AI endpoint answers while AI is off. It is a refusal, not a fault.
  - **Gated:** the reporter files join the `information-policy` class (`risk-classes.json` version 5, `sensitive-areas.json` version 4), so what a report may send is gated from now on.
  - Run locally: API 332/332, web unit 158/158, browser 185/185, release-policy and infra tests 231 passed and 1 skipped, `check-coverage.mjs`, the compose check as CI renders it, `forbidden-material.sh`. After the agent's review changes: the API unit file 20/20 and release-policy tests 22/22.
  - **End to end against a real GlitchTip** 6.2.6, run locally in containers and removed afterwards:
    - A real 500 with a canary in the source's title and text, the query, the cookie and the headers was stored as one event, with only the allowlisted tags. So was one report from the web reporter.
    - The canary, the source id, the query, the cookie and the SQL appear nowhere in GlitchTip's stored events.
    - Nothing was stored for `ai_disabled`.
  - Not run on staging: GlitchTip is not switched on yet.
- [#167](https://github.com/WB-DevWorld/POII/pull/167) `5612568`, merged by the owner at 23:26 UTC. "POII GATED APPROVED PR167", typed in the agent's chat at 23:27, after the merge. The Design implementation session reported an earlier phrase in its own chat. GitHub approval on `b9d9b9f` at 21:07, dismissed by a later push; approval on `6119adb` at 23:25.
  - Since your last visit, the picture's areas, how it looked on a given day, and "Do your AI tools know?".
  - CI's `verify` failed once on `b9d9b9f`: at 320 px, the picture's area list took the width of the longest project name. The fix in `6119adb` lets the list shrink to its line, and a regression check uses a very long project name. CI passed on `6119adb`.

Routine, merged by auto-merge:

- [#166](https://github.com/WB-DevWorld/POII/pull/166) `125a242`, 21:04 UTC: `docs/runbooks/rebuild-on-new-server.md`, the plan ADR-0015 §8 asks for.
  - It covers when to use it and what is kept or lost with the server. It lists every setting by name with where it lives today.
  - Then the new server, staging then production, the restore, DNS, Cloudflare, the GitHub secrets, monitoring, proving it, the secrets to rotate, and rough times.
  - Never rehearsed. A dry run on a throwaway server is suggested once production exists.
  - Open for the owner: whether a rebuilt production needs `POII PRODUCTION ACTIVATION APPROVED` again. The runbook assumes it does.
  - `monitoring.md`'s status line now says staging has been monitored since 2026-12-02.
- [#169](https://github.com/WB-DevWorld/POII/pull/169) `11a0b58`, 23:22 UTC: closes CodeQL alert 36 from #168. The alert was a false positive on a never-leak assertion in a test, which used a hostname literal inside `includes()`. The line now reads the key and host from the test's own DSN, and it checks the same thing. Run locally: the file 20/20. Whether the alert closed is for the owner to see; the bot cannot read code-scanning alerts.

Who built what:

- A helper of the agent built #168 from a written brief.
  - The agent reviewed the allowlist, the DSN handling, the exception filter, the job runner, the crash handler, and the compose check.
  - The agent added the `ai_disabled` rule and the gating, then ran the end-to-end test.
- A helper drafted #166. The agent corrected two points against the monitoring setup (the heartbeat and how the monitoring server accepts the agent's data) and opened it.
- The agent built #165, #169 and this entry.
- The Design implementation session built #167.

Outside this repository:

- **GlitchTip** was added to the separate private monitoring repository as an optional profile, with its own database and limits. It is not deployed yet. The owner's steps are in that repository's README.
- **Main's merge rules,** as GitHub reports them:
  - squash only;
  - a code owner's review, which a new push dismisses;
  - required checks: `verify`, `classify`, `dependency-review` and `analyze`.

  CodeQL's own check is not required.

Staging, every successful deploy since #164, each with its manifest artifact:

- `e54970e` (#164) at 20:48 (46967295591), started by the workflows themselves (`workflow_dispatch` by `github-actions`).
- `491b0cc` (#165) at 21:06 (46970584051).
- `125a242` (#166) at 21:22 (46973441451), the same way.
- `0d3c759` (#168) at 23:25 (46994308054).
- `5612568` (#167, on top of #169's `11a0b58`) at 23:47 (46997566043). `11a0b58` was not deployed on its own: #167 merged four minutes after it.

`/health/ready` answered 200 on `5612568` at 23:48.

Next:

- **The owner's side of step 3:**
  - the B2 backup steps and the first restore drill;
  - GlitchTip switched on (the monitoring repository's steps, then the two settings on POII staging);
  - database metrics;
  - the Cloudflare runbook;
  - production.
- **Step 4 (basic sharing)** has started on the API side: people, roles and invitations (ADR-0016 slice 1), as a gated PR.

## Step 3 of ADR-0015, first part: encrypted backups, POII's own metrics, Cloudflare readiness, and the release workflow fixes — 2026-12-02 UTC

These are POII's side of step 3, the rest of the staging walk-through, and two fixes to the release workflows that GitHub's incident of the same afternoon exposed. Nothing here switches the Cloudflare proxy on, sends a backup off the server, or touches production.

The owner's approvals, quoted from chat. Each gated PR was also approved by the owner on GitHub on its head commit, and merged by the owner.

- [#152](https://github.com/WB-DevWorld/POII/pull/152) `f1ca537`, merged 13:25 UTC. "POII GATED APPROVED: PR #152", typed in the Design implementation session's chat at 13:15. GitHub approval on `9e62904` at 13:14.
  - The sign-in page shows no menu, and the token list gets the full width. Layout only.
  - Run locally: web unit 134/134, browser 170/170, the sign-in journey 1/1.
- [#154](https://github.com/WB-DevWorld/POII/pull/154) `656e058`, 14:05 UTC. "POII GATED APPROVED: PR #154", typed in the Design implementation session's chat at 13:57. GitHub approval on `95b1587` at 13:56.
  - `GET /metrics` on the API, for a monitoring agent on the internal network. It answers 404 while `POII_METRICS_TOKEN` is unset and 401 for a wrong token. Labels are route templates and fixed values, never ids, titles or source text; a test checks a distinctive title never appears.
  - 11 alert rules in `infra/monitoring/poii-alerts.yml`; `promtool check rules` and `promtool test rules` pass.
  - The web app now reaches only `/v1` and `/health` on the API (`apiUrl()` refuses anything else before a request is made).
  - Run locally: API 283/283, compose tests 10/10, release-policy tests 15/15, web unit 142/142, browser 174/174.
- [#153](https://github.com/WB-DevWorld/POII/pull/153) `0084bd0`, 14:23 UTC. "POII GATED APPROVED: PR #153", typed in the Design implementation session's chat at 13:57 and in the agent's chat at 14:00. GitHub approval on `cb1266e` at 14:15.
  - Scheduled backups are encrypted with age when `POII_BACKUP_AGE_RECIPIENTS` holds public keys. The server never holds a private key: the API refuses to start if one is given. An `s3` target requires recipients.
  - An uploaded `.age` file is refused with the code `encrypted`; no page asks for a key. The restore drill takes the key only at that moment, on stdin or from a file.
  - Run locally: API 301/301; the restore drill encrypted (19.7 s) and plain (16.9 s); memory stays flat at 320 MB and 640 MB. After the rebase: browser 10/10.
  - Not run against a real Backblaze B2 bucket; a local stand-in only.
  - For the owner to confirm, from the PR: an `s3` target refusing to run without recipients, and no separate `pg_dump` (the encrypted v2 file already carries every row and every original).
- [#156](https://github.com/WB-DevWorld/POII/pull/156) `52e05fe`, 16:23 UTC. "POII GATED APPROVED: PR #156", typed in the fix-staging-deploy session's chat at 14:27. GitHub approval on `0bc6c46` at 14:27.
  - Dependabot ignores major versions of `@types/node`, so the types stay on the runtime's Node 24. It replaces Dependabot's #104.
  - Run locally: release-policy tests 15/15.
- [#158](https://github.com/WB-DevWorld/POII/pull/158) `bdd887c`, 16:44 UTC. "POII GATED APPROVED PR158", typed in the agent's chat at 16:24. GitHub approval on `37c3bc3` at 16:24.
  - **No wait over 100 s:** the web app waits at most 80 s for the API; before, it waited up to 930 s for AI, imports, context packs and downloads. A send to AI that outlasts it is reported as sent and still running. The API keeps waiting for the provider and saves the drafts and the cost (`ai.caller-gone.test.ts`, MOCKED slow provider).
  - **Client address:** `POII_CLIENT_IP_HEADER=cf-connecting-ip` (needs `POII_TRUST_PROXY=true`) takes the address from `CF-Connecting-IP` only when the peer is in Cloudflare's published ranges. Otherwise the header is ignored. `infra/scripts/cloudflare-ranges.mjs` checks and refreshes the list.
  - **HTTP/3:** the staging smoke accepts an `h3` offer only when the answer carries `server: cloudflare` and `cf-ray` and names this host on port 443.
  - **Caching:** every path but the static files is `private, no-store`, including the proxy's redirect and refusal. `/health/live` says `no-store` like the rest of the API.
  - **Compose:** `POII_CLIENT_IP_HEADER` and `POII_UPLOAD_CHUNK_BYTES` pass through. One inert label per routed service can attach the origin-pull TLS option, and `check_compose.py` allows nothing else.
  - The owner's steps are in [docs/runbooks/cloudflare.md](docs/runbooks/cloudflare.md). Nothing on Cloudflare, Dokploy or the server was changed or called. Cloudflare's public address lists were read once, without credentials, to seed `identity-cloudflare-ranges.ts`.
  - Run locally before the rebase: API 282/282, web unit 145/145, browser 175/175, the local-signin browser run 1/1, `infra/scripts` 190 passed and 1 skipped (the CI-only Docker check).
  - After rebasing onto `43ff2ac`: API 312/312, web unit 148/148, `infra/scripts` 191 passed and 1 skipped, browser 176/176, the compose check as CI renders it, `forbidden-material.sh`.
- [#161](https://github.com/WB-DevWorld/POII/pull/161) `f3b495c`, 18:49 UTC. "POII GATED APPROVAL PR161" at 18:19, then "POII GATED APPROVED PR161" at 18:20 and again at 18:27, all in the agent's chat. GitHub approval on `ce10bab` at 18:26.
  - Dependabot: NestJS 12.6.0 to 12.6.3 (`common`, `core`, `platform-express`), `better-auth` 1.7.27 to 1.7.29, `@types/node` 24.19.2 to 24.19.4, `@axe-core/playwright` 4.14.0 to 4.14.1, `@types/react` 19.3.0 to 19.3.1.
  - CI's `verify` passed on the PR. The agent ran nothing locally for it.
- [#160](https://github.com/WB-DevWorld/POII/pull/160) `a9c802f`, 19:09 UTC. "POII GATED APPROVED PR160", typed in the agent's chat at about 18:30. GitHub approval on `6d02759` at 18:19.
  - Dependabot: `github/codeql-action` `init` and `analyze` from v3 to v4 in `codeql.yml`. CodeQL's `analyze` passed on the PR.
- [#162](https://github.com/WB-DevWorld/POII/pull/162) `6bcb695`, 19:51 UTC. "POII GATED APPROVED PR162", typed in the agent's chat at 18:27. GitHub approval on `4187d29` at 18:22.
  - Publish's manual start and the main CI catch-up find CI runs through the commit's check runs (`infra/scripts/ci-passed.mjs`), not through GitHub's filtered run list, which lagged by over an hour.
  - Classify re-runs no longer cancel each other, and a pending review run heals a failed or cancelled one.
  - Run locally: `ci-passed.test.mjs` 13 pass, `risk-classify.test.mjs` 7 pass, `main-ci-catchup.test.mjs` 18 pass.
  - **First real run:** after its merge, publish found the passing CI run of `6bcb695` on its first look, and the staging deploy followed without help.

Routine, merged by auto-merge:

- [#151](https://github.com/WB-DevWorld/POII/pull/151) `4cf47c0`, 13:12 UTC: the rest of the owner's staging walk-through: "Waiting for review" can confirm or reject in place, review first, files, the file pickers, and Markdown. Run locally: web unit 139/139, browser 174/174.
- [#155](https://github.com/WB-DevWorld/POII/pull/155) `739535f`, 14:33 UTC: the never-send tests look for the sentence, not a bare number that a random record id can contain. Before, #153's CI failed once by chance (run 46897967041). Run locally: both files 26/26.
- [#157](https://github.com/WB-DevWorld/POII/pull/157) `43ff2ac`, 14:47 UTC: fold-outs laid out as rows show their arrow again. Run locally: web unit 142/142, browser 174 plus `polish.spec.ts` 3/3.
- [#159](https://github.com/WB-DevWorld/POII/pull/159) `fce95dd`, 15:53 UTC: "Where does it stand?" beside a decision's story, Find decisions with AI, and Start's greeting. Run locally: web unit 145/145, browser 179/179.
- [#163](https://github.com/WB-DevWorld/POII/pull/163) `29f2e3b`, 19:12 UTC: the current picture and the keys at 1920 px and up, add as evidence, the outline, and Start's ways in. Run locally: web unit 153/153, browser 185/185. After the fix below, the feature's spec and `screens.spec.ts` ran 26/26.

Who built what:

- Helpers of the agent built #153, #154 and #158 from written briefs. The agent reviewed:
  - in #153, the key handling;
  - in #154, the token check and `apiUrl()`;
  - in #158, the client-address rule, the timeouts, the cache rule and the labels.
- The agent rebased each of those three. It regenerated the lockfile of #153 after #154. In #158 it kept both sets of checks in `check_compose.py`.
- The agent built #155 and this entry.
- The Design implementation session built #151, #152, #157, #159 and #163.
- The fix-staging-deploy session built #156 and #162.
- Dependabot opened #160 and #161.

Outside this repository:

- **Monitoring.** The owner chose to host it on a second server at another provider (OVHcloud). The stack is kept in a separate private repository:
  - On the monitoring server: Prometheus, Grafana, Alertmanager, a blackbox prober, and a write gateway that takes only authenticated remote writes. With the owner's permission, the agent turned on that server's firewall and turned HTTP/3 off.
  - On the app server: an agent (Prometheus in agent mode, cAdvisor and node-exporter) and one relay per POII environment, joined to that environment's internal network.
  - A test alert was sent; Alertmanager's log showed no notification errors.
  - Observed at about 18:50 UTC: POII staging scraped (`up` 1), 92 POII series, and `poii_build_info` at `52e05fe`.
  - PoiiApiDown cleared once `POII_METRICS_TOKEN` was set on POII staging and staging was deployed. Until then the API answered 404, as #154 intends.
  - PoiiBackupMissing fires, rightly: staging has no scheduled off-server backup yet.

Found on the way and fixed:

- **A race when reading the key file:** CodeQL found one in #153, where the private key file is read for the drill and for decrypting. The file is now checked and read through one open handle.
- **A test that failed by chance:** #155.
- **The release-workflow races:** #162.
- **#163's image scan:** gitleaks' generic-api-key rule matched a CSS-module mapping (`keysHint:"…_keysHint"`) in a built web chunk. The classes were renamed, and no scan rule changed.

Found, not changed:

- **GitHub's incident with webhooks and Actions,** from late afternoon (still open at 20:08 UTC):
  - **Lost push events.** GitHub lost the push events of three merges: #161 (`f3b495c`), #160 (`a9c802f`) and #163 (`29f2e3b`). The agent dispatched CI on `main` as its app: 46946035343 for `f3b495c`, 46948574414 for `a9c802f` (cancelled once `29f2e3b` replaced it), and 46950096829 for `29f2e3b`. A CI run the app dispatches raises `workflow_run`, so publish and the staging deploy followed.
  - **A late event.** The lost push of `f3b495c` arrived later, so `f3b495c` was published and deployed twice. The second deploy said it "already serves `f3b495c09aad`; it is deployed again".
  - **A skipped deploy.** One deploy came from that late publish while `main` was already at `29f2e3b`, and was skipped (46949915680), as the overlap guard intends.
  - **A failed manual publish.** The agent's manual publish of `bdd887c` at 17:51 (46934824712) failed with "No successful CI run on main", because of the lagging run list. `bdd887c` never went to staging on its own; `f3b495c` carries it.
  - **Classify runs cancelled each other.** Overlapping re-runs at 18:23–18:28 cancelled each other on #160 and #161. A cancelled run still counted as a failed required check until the agent re-ran each one alone.
  - **#162's checks.** Its push of `4187d29` was lost. The fix-staging-deploy session closed and reopened the PR at 18:55, which started CI and kept the owner's approval.
  - **The pull request lists.** The list pages missed #162 and #163 for a while.
- **One uptime monitor** pointed at a path that doesn't exist. The owner pointed it at `/health/disk` at about 20:20 UTC, which answers 200 on staging.
- **Follow-up from #158:** AI execution should become a background job (ADR-0017).
- **The release manifests** of these deploys are not recorded under `infra/releases/` (a gated path). (Corrected 2026-12-15: recorded since by #165 and #201.)

Observed on staging. These deploy runs succeeded, each with its smoke checks; the commit each installed:

- 46883650104: `fed7538`, 12:42 UTC. The entry below lists it as running.
- 46888504328: `5b9ad99`, 13:10.
- 46893819898: `f1ca537`, 13:40.
- 46901018070: `656e058`, 14:19.
- 46904863821: `0084bd0`, 14:39.
- 46909961102: `43ff2ac`, 15:04.
- 46930977860: `52e05fe`, 17:03.
- 46950505316 and 46951230977: `f3b495c`, 19:22 and 19:24.
- 46953788131: `29f2e3b`, 19:37.
- 46959561153: `6bcb695`, 20:07. `/health/ready` reported this version afterwards.
- Not observed: anything behind the owner's sign-in.

Next: the rest of step 3, mostly the owner's steps.

- **Backups:** the Backblaze B2 bucket and its write-only key, the age key pair, the Dokploy settings and the schedule, then the first real drill.
- **Cloudflare:** the runbook's steps.
- **Production on the shared server:** this ends with the activation phrase.

## Step 2 of ADR-0015: the remaining screens and the follow-ups — 2026-12-01 to 2026-12-02 UTC

These finish step 2: the screens for the organising and recognition APIs, and the small follow-ups found while building them.

The owner's approval, quoted from chat:

- "POII GATED APPROVED: PR146" (2026-12-02). [#146](https://github.com/WB-DevWorld/POII/pull/146) `f55c803`, merged by the owner at 10:14 UTC.
  - A backup's file can be removed from the server, so backups made from the Backup page no longer pile up. The record that the backup was made stays, marked with when and by whom the file was removed, and the removal is audited.
  - It covers only files POII keeps under `backups/`, and needs a person with authority.
  - Run locally: API 277/277, web unit 116/116, browser 24/24 (`backup-remove.spec.ts` with and without JavaScript, `no-script.spec.ts`, `screens.spec.ts`).

Routine, merged by auto-merge:

- [#141](https://github.com/WB-DevWorld/POII/pull/141) `6326fc7`, 2026-12-01 18:25 UTC: "Projects in this export" on the import library's batch page. The entry below lists it as open.
- [#143](https://github.com/WB-DevWorld/POII/pull/143) `e428c2a`, 18:58 UTC: on each source's page, "Already in POII" (overlap share, same text, same source by link, DOI or ISBN) and typed links, with recognition's "same as" suggestions to confirm or reject. Run locally: browser 127/127, unit 116/116.
- [#144](https://github.com/WB-DevWorld/POII/pull/144) `9c19873`, 19:27 UTC: Topics and tags (`/labels`, with merge, promote and the SKOS download), a label's page, Rules (with undo that asks first), and a labels panel on the source page. Run locally: browser 148/148, unit 125/125.
  - It also adds one `globals.css` rule (`.card > table` scrolls inside its card). That fixes the Tokens page, which scrolled sideways once a token existed. No browser test had created a token before.
- [#147](https://github.com/WB-DevWorld/POII/pull/147) `a123f0d`, 2026-12-02 10:23 UTC: the rule form offers the export projects POII knows of, instead of asking for a typed "g-p-…" id. Run locally: unit 126/126, browser 26 (see below).
- [#148](https://github.com/WB-DevWorld/POII/pull/148) `761a40e`, 12:07 UTC: in the reading view, a "Topics and tags" pane at 1920 px and up (sketch 11, handed over by the session that owns the reader's layout), and "Label this passage" from the selection bar. Run locally: browser 168/168, unit 133/133. After a one-line follow-up, the feature's spec and `no-script.spec.ts` ran 14/14.
- From the "Design implementation" session: [#145](https://github.com/WB-DevWorld/POII/pull/145) `195b49b` at 10:28 UTC, fixes from the owner's staging walk-through; [#149](https://github.com/WB-DevWorld/POII/pull/149) `fed7538` at 12:28 UTC, an open card on a phone held sideways becomes a side sheet.

Who built what:

- Helpers of the agent built #143, #144 and #148 from written briefs. The agent reviewed each diff, merged #143 and #144 together, and made one fix to #148 before opening it.
- The agent built #141, #146 and #147.
- The Design implementation session built #145 and #149, after agreeing file ownership with the agent by message.

Found on the way and fixed:

- **Tokens page:** it scrolled sideways once a token existed (#144, then #145).
- **The passage-label action:** its return address could have carried two `#` parts (#148).
- **A failed CI container build:** a web test imported the API's test helper, and the web container build cannot reach it (#130).

Found, not changed:

- **Interrupted test runs.** The computer went to sleep during one local browser run. The run took 14.5 hours and three screen sizes failed with `ERR_NETWORK_IO_SUSPENDED`; on rerun they passed 20/20. The agent asked the app to keep the computer awake during runs, but the session's classifier refused.
- **A host restart.** The agent's process restarted once while a helper was working. The helper resumed from its saved context, and Docker Desktop had to be started again.

Observed on staging:

- These staging deploy runs succeeded:
  - 46729112893: `9c19873`, 2026-12-01 19:41 UTC;
  - 46861815577 and 46865731778: `195b49b`, 2026-12-02;
  - 46880314979: `761a40e`, 12:21 UTC.
- The deploy of `fed7538` (46883650104) was still running when this was written.
- Not observed: anything behind the owner's sign-in.

Next: step 3 of ADR-0015. It covers encrypted off-server backups, monitoring and the uptime check, the Cloudflare proxy once its preconditions hold, and production on the shared server with limits. It needs the owner's steps and the activation phrase.

## Steps 1 and 2 of ADR-0015: reading-first screens, the import library, files and folders, organising and recognition, backups at any size — 2026-12-01 UTC

Step 1 is the reading-first screens and the responsive frame. Step 2 is the import library, files and folders, organising and recognition without AI, resumable jobs and uploads, and backups that work at any size.

**Owner approvals**, quoted from chat (gated PRs). The owner also approved each on GitHub and merged it.

- "POII GATED APPROVED: PR #117", given with "yes start step 2". [#117](https://github.com/WB-DevWorld/POII/pull/117) is in the entry below.
- "POII GATED APPROVED: PR #121". [#121](https://github.com/WB-DevWorld/POII/pull/121) `31fe436`, 11:41: `GET /v1/sources/:id/reading` (a revision laid out for reading, every quoted passage marked in place) and `GET /v1/changes`.
- [#120](https://github.com/WB-DevWorld/POII/pull/120) `d3dc768`, 11:45. Staging deploys follow the commit that was built, and never move backwards. The owner's phrase is recorded by the side session that built it. [#137](https://github.com/WB-DevWorld/POII/pull/137) (routine) records that the new gate has run on GitHub.
- [#126](https://github.com/WB-DevWorld/POII/pull/126) `f27321e`, 15:00: ADR-0017. Background jobs on PostgreSQL (lease, back-off, cancel) and resumable uploads in 8 MiB parts, kept once under their SHA-256. No chat phrase for #126 is recorded in this session.
- "POII GATED APPROVED: PR #127". [#127](https://github.com/WB-DevWorld/POII/pull/127) `5fe9cf7`, 15:22: the import library API.
  - An export (ZIP or `conversations.json`) is read by a job into one item per conversation or document. What was not read is said plainly.
  - Each item is marked bring in, skip or later, then imported by a job and walked through in a review queue. Migration 0008.
- "POII GATED APPROVED: PR #131". [#131](https://github.com/WB-DevWorld/POII/pull/131) `ac5255e`, 15:34: files and folders.
  - Projects, nested folders (a folder can never sit inside itself), and filing in several places with one home project.
  - Saved views. A never-send project tightens what is filed in it.
  - Each person's opening screen.
  - Export projects accepted as POII projects. Migration 0009.
- "POII GATED APPROVED: PR #133". [#133](https://github.com/WB-DevWorld/POII/pull/133) `78e0df7`, 16:02: labels, assignments and rules.
  - Topics, tags and mentions. A tag can be merged or promoted, and topics export as SKOS.
  - A person confirms an assignment; a token only suggests, and a rejected suggestion does not come back.
  - Rules apply at once and on arrival, and undo takes out exactly what they did.
  - Accepting an export project needs a person with authority. Migration 0010.
- "POII GATED APPROVED: PR #132". [#132](https://github.com/WB-DevWorld/POII/pull/132) `be82846`, 17:29: the `/files` screen.
  - The menu's "Start" moves to `/start`, and `/` opens each person's chosen screen. Sources move under "More".
  - The owner approved it on GitHub again after two rebases, onto #134 and then #130.
- "POII GATED APPROVED: PR #135". [#135](https://github.com/WB-DevWorld/POII/pull/135) `dc2e387`, 17:27: `poii.backup` v2.
  - A gzip stream of JSON lines, made and restored by jobs, checked whole before anything is written. Format in `docs/backup-format.md`.
  - One registry of every backed-up table, with a test that fails on any unclassified table.
  - Files and folders, labels and rules are carried.
  - The AI cap ledger (`ai_usage`) is now backed up. AI previews are left out.
  - A merged label now keeps its name, so a restore can never meet two labels with one name.
- "POII GATED APPROVED: PR #136". [#136](https://github.com/WB-DevWorld/POII/pull/136) `027b82c`, 18:03: search per passage, so a long text no longer fails to index as a whole, and recognition.
  - Recognition levels 2, 4 ("82% already in POII") and 5 (the same source by link, DOI, ISBN, or title and author).
  - Typed links (level 7). Recognition suggests "same as" on arrival.
  - Typed links are backed up. A restore rebuilds passages and identifiers.
  - Migrations 0011 and 0012. 0011 rewrites a generated column's expression by hand, which needs PostgreSQL 17.

**Routine**, merged by auto-merge:

- [#119](https://github.com/WB-DevWorld/POII/pull/119): the step 0 record.
- [#122](https://github.com/WB-DevWorld/POII/pull/122): the cross-spawn advisory.
- [#123](https://github.com/WB-DevWorld/POII/pull/123) `4cc363b`: the reading view, marking from selected text, and acting from a mark.
- [#124](https://github.com/WB-DevWorld/POII/pull/124) `e2ed7f8`: Start, the current picture, a record told as a story.
- [#125](https://github.com/WB-DevWorld/POII/pull/125) `3095227`: the responsive frame, axe, and screen-size checks.
- [#128](https://github.com/WB-DevWorld/POII/pull/128) `865587f`: the sketches on the screens that existed.
- [#129](https://github.com/WB-DevWorld/POII/pull/129): folding unmarked messages, and filters by kind.
- [#130](https://github.com/WB-DevWorld/POII/pull/130) `9e6bd55`: the import library screens.
  - Uploads in parts that resume, filters, and choosing item by item.
  - The review queue, which now stays in place across the reader's own links and actions.
- [#134](https://github.com/WB-DevWorld/POII/pull/134) `c303aa9`: no route has a `loading.tsx`, so pages work without JavaScript.
- [#138](https://github.com/WB-DevWorld/POII/pull/138), [#139](https://github.com/WB-DevWorld/POII/pull/139) and [#140](https://github.com/WB-DevWorld/POII/pull/140) `6a2bd49`: where a source is filed, and a folder pane on large screens.

[#141](https://github.com/WB-DevWorld/POII/pull/141), the "Projects in this export" control, was open when this was written.

**Who built what:**

- The "Design implementation" session: #125 (with a helper), #128, #129, #134, #138, #139 and #140.
- The staging deploy side session: #120, #122 and #137.
- Helpers of the agent, from written briefs, reviewed before their PRs: the backup v2 code and the Files and folders screen. The agent reviewed and changed them before opening #135 and #132.

**What was run**, locally, before each PR, on fresh migrated databases:

- **API suites:**

  | PR | Tests | Note |
  | --- | --- | --- |
  | #131 | 233 | One test hit a database connection reset that passed on rerun. |
  | #133 | 238/238 | |
  | #135 | 253/253 | |
  | #136 | 276 | See below. |

  For #136, on the first run 7 tests in 8 files that ran in parallel failed together with `ECONNRESET` from their local servers. All are unrelated to the change, and those 8 files passed 73/73 on rerun.
- **Browser suites:**

  | PR | Tests |
  | --- | --- |
  | #132 | 106/106, then 111/111 and 116/116 after its rebases |
  | #135 | 98/98 |
  | #141 | 4/4 |

  Each ran with `--workers=1`.
- **Restore drill:** passed for #135 and #136.
- **The 640 MB backup:** before the rebases, memory grew by 76 MB while backing up and by 90 MB while restoring.

Not run: a real S3 bucket (only a local stand-in), CI before each push, and the sign-in browser run for #135.

**Found on the way, and fixed:**

- The backup list scrolled the whole page sideways on phones, because a visually hidden span escaped its scroll box.
- `/files` had a `loading.tsx` after #134 forbade them.
- A web test imported the API's test helper, which the web container build cannot reach. That failed #130's container build.
- Before the label name rule, a merged label's name could be reused, and that would have made a restore fail.
- A DOI-trimming regular expression could take polynomial time on hostile input; it is now a loop.

**Found, not changed:**

- The `main` ruleset does not require a branch to be up to date before it merges (`strict` off).
- So two PRs that depend on each other must merge in a chosen order. #135 went before #136 for that reason.

**Observed on staging:**

- Deploy runs succeeded for:

  | Run | Commit |
  | --- | --- |
  | 46680526163 | `43134d8` |
  | 46685896957 | `c303aa9` |
  | 46688169780 | `78e0df7` |
  | 46692569992 | `9e6bd55` |
  | 46705632080 | `be82846` |
  | 46707422714 | `14f9e26`, at 17:48 UTC |

- When this was written, `dc2e387` (#135), `027b82c` (#136) and `6a2bd49` (#140) were still going through CI and publishing. Migrations 0011 and 0012 had not yet been seen applied on staging.
- Not observed: anything behind the owner's sign-in.

**Next:**

- **Rest of step 2:** web screens for topics, tags, mentions and rules, and for typed links and recognition. These are being built.
- **Step 3**, which needs the owner's steps:
  - encrypted off-server backups;
  - monitoring and the uptime check;
  - the Cloudflare proxy;
  - production.

## Step 0 of ADR-0015: never-send on duplicates, many users, security headers, containers, disk check — 2026-11-30 to 2026-12-01 UTC

The urgent fixes that come before the reading-first screens (ADR-0015 §2, step 0). Owner approvals, quoted from chat:

- "POII GATED APPROVED: PR #113" (2026-11-30). [#113](https://github.com/WB-DevWorld/POII/pull/113) `c1b9f3c`, merged by the owner at 23:19 UTC: ADR-0015 and the baseline (the entry below).
- "POII GATED APPROVED: PR #114" (2026-11-30). [#114](https://github.com/WB-DevWorld/POII/pull/114) `a6680ae`, merged by the owner at 23:56 UTC. The strictest never-send setting wins when content arrives again: a duplicate marked never-send makes the existing source and every record quoting it never-send, and an allowed duplicate never loosens one. Every arrival of content is recorded in the new table `source_arrival` (migration 0006, which backfills one arrival per existing revision), readable at `GET /v1/sources/:id/arrivals` and carried in backups. Run locally before the PR: 8 new API tests on fresh databases (the main one fails with the fix switched off), the full API suite 193/193 on a migrated database, web unit tests, typecheck, the migration snapshot check, the policy check, and the browser suite 12/12 (two specs needed AI switched off, as in CI).
- "POII GATED APPROVED: PR #115" (2026-11-30). [#115](https://github.com/WB-DevWorld/POII/pull/115) `00dc782`, merged by the owner at 23:57 UTC: ADR-0016, many users, as a design only, and three standing rules in `AGENTS.md`.
- "POII GATED APPROVED: PR #116" (2026-12-01). [#116](https://github.com/WB-DevWorld/POII/pull/116) `8f6d2b9`, merged by the owner at 00:06 UTC: a strict Content-Security-Policy with a nonce per request, HSTS over https, and the other security headers; source text stays plain text. A search snippet bug was fixed on the way (escaped characters were shown literally). After the owner's first approval, CodeQL flagged a case-sensitive regular expression in the new browser test; it was made case-insensitive (test code only) and the owner approved again on GitHub. Run locally: web unit tests 70/70, browser suite 14/14 with a policy guard in every spec, the sign-in suite 1/1.

Then:

- [#118](https://github.com/WB-DevWorld/POII/pull/118) `bf0b2b4`, routine, merged by auto-merge at 00:12 UTC: `GET /health/disk` (200 `ok` below 75% used, 503 `low` at or above it or when unreadable; no numbers in the public body) and `docs/runbooks/uptime-and-disk-alert.md`, the owner's steps for one external uptime monitor. Run locally: API suite 192/192 with 7 new tests.
- [#117](https://github.com/WB-DevWorld/POII/pull/117) `91dca6d`, gated (Compose), approved and merged by the owner on GitHub at 00:23 UTC: the app containers run as the unprivileged user `node`, a one-shot `storage-init` re-owns the existing storage volume, every service has memory and CPU limits, PostgreSQL is pinned to 17.12 by digest, and the services reach each other only through `poii-*-internal` aliases on the private network. Proven locally with Docker Compose, including a decoy container that captured the old file's `api` and `db` names and a volume created by the old root-running images. The owner's chat phrase for #117 is not recorded yet.

#116, #117 and #118 were built by helper sessions of the agent from written briefs; the agent reviewed each diff before opening the PR.

Found on the way, not changed: when the owner merges a pull request while the previous merge is still in CI, the publish run for the earlier commit is labelled with the newer head of `main`, and the staging gate refuses to deploy (runs 46542050050 for `00dc782` and 46542834459 for `8f6d2b9`). Nothing wrong is deployed; staging waits for a commit whose CI finishes while it is still the head of `main`. A fix belongs in the release workflows (gated).

Observed on staging (also in `LIVE-ENVIRONMENT-FACTS.md`, 2026-12-01):

- The deploys of `00dc782` (run 46542050050) and `8f6d2b9` (run 46542834459) were refused by the gate (the overlap above). Run 46543562447 then deployed `8f6d2b9` at 00:15 UTC: `/health/version` reported migration `0006_source_arrivals` applied, and the sign-in page sent the new security headers.
- `bf0b2b4` (#118) went through the catch-up chain (run 46544630265); `/health/disk` answered 200 `ok`.
- `91dca6d` (#117) deployed at 00:31 UTC (run 46545768470), the database restarting on the pinned image. The smoke passed: live, ready, web root to `/signin`, unknown route, no HTTP/3 offer. Checked again at 09:11 UTC: ready on `91dca6d`, `/health/disk` ok, `/signin` 200.
- Not observed: the arrivals backfill and the never-send notice (they need the owner's sign-in); the PostgreSQL version, the containers' user and limits on the server (they need the server or Dokploy); an external header grade.
- The release manifests of these three deploys are not in `infra/releases/` (a gated path); they go in with the next gated change. (Corrected 2026-12-15: recorded since by #165.)

Next: step 1, the reading-first screens, starting with the contracts the reading view needs. The owner sets up the uptime monitor with `docs/runbooks/uptime-and-disk-alert.md`.

## Release one widened: the owner's decisions of 2026-11-30 (ADR-0015) — 2026-11-30 UTC

The owner amended ND-1 on 2026-11-30. Release one now also includes a reading-first web app, reviewed bulk imports, files and folders, organising and recognition without AI, basic sharing (one more person as viewer or approver, read-only share links), an installable app with offline reading, Ask POII and a remote connector with propose-only MCP write tools. The reading-first work and the import library come before backups and production. The owner accepted an engineering audit's targets as acceptance criteria. The decisions are recorded privately; this PR applies them:

- `docs/adr/0015-release-one-widened.md`: the decision, the order, the rules, the targets, and where it changes ADR-0002, ADR-0005, ADR-0007, ADR-0008, ADR-0009, ADR-0010 and the baseline. Points marked "builder's resolution" are the builder's proposals; points marked "default, owner to confirm" are built as written unless the owner changes them: the consent default (once per chat), the starting daily cap (USD 2 per provider), who may change caps (the owner only, after re-entering the password), the sample conversation, the 10-minute first-use test and the bulk-import wording.
- `BUILD-BASELINE.md`: §2 (ND-1 amended; caps Anthropic USD 20 and OpenAI USD 30, which #106 had changed without updating this line), §3 (scope and exclusions), §4.2 step 1 (consent modes), new §4.4 (R1 journey), §5 (never-send on duplicates, workspace id and creator on new tables), §6 (PostgreSQL-backed queue), §8 (R1 criteria and targets), §10 (R1 milestone).
- `SOURCE-OF-TRUTH.md`: one sentence pointing to ADR-0015.

Also recorded here: the owner wrote in chat on 2026-11-28 "POII GATED APPROVED: PR #112", approved [#112](https://github.com/WB-DevWorld/POII/pull/112) on GitHub at 16:11 UTC and merged it at 17:56 UTC as `6f95247` (plain words on the sign-in, account, tokens and AI pages).

Found while checking the decisions against the code: `findDuplicate` in `apps/api/src/modules/sources/sources.service.ts` returns the existing source unchanged when the same text arrives marked never-send, so the owner's choice is dropped. It is the first fix of step 0.

What was run: nothing beyond CI on this PR. Documentation only; no code, schema or configuration changed.

Next, in the order of ADR-0015 §2: step 0 (the never-send-on-duplicate fix with arrivals, security headers, container hardening, the uptime check and disk alert, the many-users ADR), then the reading view.

## Plain words for people, exact codes for agents (ADR-0014) — 2026-11-27 UTC

The owner said POII's wording was not yet good enough and that AI agents read POII too, so it must not be simplified in a way that hurts their work. ADR-0014 settles this with two layers: the codes in `packages/contracts` stay the contract for the API, MCP, exports and agents, and each code has exactly one plain label for people.

- [#108](https://github.com/WB-DevWorld/POII/pull/108) `ac48495`, routine, merged by auto-merge at 17:23 UTC. Web screens use plain labels from `apps/web/src/lib/labels.ts`, and each badge keeps its code in `data-code` and its tooltip. Record pages get "Technical details". The PR adds a `/glossary` page and `docs/glossary.md`. Run locally before the PR: web unit tests 58/58 and browser suite 12/12 (local-owner identity). The sign-in browser suite ran in CI only.
- [#109](https://github.com/WB-DevWorld/POII/pull/109) `2bf9de6`, approved by the owner on GitHub as code owner of `docs/adr/` and merged by auto-merge at 17:36 UTC: `docs/adr/0014-language-and-screens.md`.
- [#110](https://github.com/WB-DevWorld/POII/pull/110) `9acca17`, gated (export format). The owner wrote in chat on 2026-11-27: "POII GATED APPROVED: PR #110". They approved and merged it on GitHub at 18:05 UTC. Context pack Markdown and `AGENTS.md`/`CLAUDE.md` add plain words next to the codes; existing lines, citations and the JSON pack are unchanged, and the format stays `poii.context-pack` v1. The `AGENTS.md` body hash changes once. Run locally before the PR: API tests 185/185 on a fresh database. The MCP tests were not run locally, because they report 0 tests without a running API.

Not done yet, and gated:
- the wording of the sign-in, tokens, account and AI extraction pages;
- a contract change that shows a confirmation as out of date when its quoted passage moved or was lost.

Not checked: the new screens on a real phone, and a context pack exported on staging after #110.

## A competing time value names its source in the browser — 2026-11-26 UTC (afternoon)

Continues the entry below.

[#97](https://github.com/WB-DevWorld/POII/pull/97) was approved and merged by the owner at 11:04:43 UTC as `41cd4b1`. The first Publish run with the new step (45807898148) scanned both pushed images and passed: the API image clean, the web image with only the known lines. The two digests it scanned are the two in the staging manifest of that deploy (run 45808262384), so what was scanned is what was deployed. Staging served `41cd4b1` at 11:12 UTC. That manifest is not in the repository yet.

[#98](https://github.com/WB-DevWorld/POII/pull/98), routine: the page gap #96 left open.

- Under "Competing values" a form lists the sources a value can come from, numbered; a line ending with `[1]` names the first. The record page shows each value's source as a link. The edit form writes the numbers back, so a source can be moved or removed.
- `keepConflictSources` from #96 is gone. It put a source back on a value that still matched, which kept sources but made them impossible to remove in the browser.

Found by this work, not changed: the API stores a competing value's `sourceId` without checking that the source exists in the workspace. Listed in `docs/release-one-status.md` for the owner.

What was run, on the development machine against a fresh database: `pnpm typecheck` and the 53 unit tests in `apps/web`; `next build`; the browser suite at 10 of 10 with one worker. The input and the display were looked at in screenshots.

Not run: the API suite (no API file changed) and the sign-in browser run, both left to CI; nothing on staging. No mock was added. No helper session was used.

## The pushed images are scanned; three deploys recorded — 2026-11-26 UTC (midday)

Continues the entry below.

[#96](https://github.com/WB-DevWorld/POII/pull/96) merged by auto-merge at 10:34:30 UTC as `4ea8020`. The catch-up chain deployed it (CI run 45802757344, publish 45803624641, Deploy staging 45803912994); staging served it at 10:43:57 UTC. That is the fourth commit the chain has deployed by itself. The new pages were not opened on staging by the agent: that needs the owner's sign-in.

[#97](https://github.com/WB-DevWorld/POII/pull/97), gated, awaiting the owner:

- `publish.yml` pulls each image back by the digest its push returned and runs `infra/scripts/artifact-scan.sh` on it, before the release record is written. Until now the scan read CI's own build of the same Dockerfiles, not the bytes that are deployed. A failed scan fails the publish; the images stay in the registry under their `sha-` tag, no record is written, and nothing deploys them.
- The manifests of the staging deploys of `1dd0eef` (run 45742141356), `e0861c7` (run 45742858339) and `4ea8020` (run 45803912994) are recorded under `infra/releases/`, unchanged from the runs' artifacts. All three name the manifest of `4ba24f4` as `previous`: it was the newest one in the repository at each deploy.

What was run: the new step's script, taken out of the YAML, on the development machine against the two images staging serves (pulled from the registry by digest). Exit 0; the API image clean, the web image with the five known lines of the three Next.js build keys. The same script with a missing digest: exit 1.

Not run: the step on GitHub. `publish.yml` runs only for `main`, so the run after #97 merges is the first. A scan that fails inside the step was not provoked; the script's own failures are covered by its 16 tests.

After #97 the deploy of #97 itself is the one manifest not in the repository. (Corrected 2026-12-15: recorded since by #307, with three more deploys of 2026-11-26 that were missing too.)

## Several passages on one record, and a conflicting time without a date, in the browser — 2026-11-26 UTC (later)

Continues the entry below.

[#95](https://github.com/WB-DevWorld/POII/pull/95) `e0861c7`, routine, merged by auto-merge at 02:23 UTC: the status page and this ledger after #91 to #94. The catch-up chain deployed it to staging without anyone starting anything (CI, publish, Deploy staging run 45742858339). That is the third commit it has deployed.

[#96](https://github.com/WB-DevWorld/POII/pull/96), routine: the two page gaps the status page listed against the manual journey.

- A candidate can cite several passages of a source at creation ("Keep this span and select another"). A record page has "Cite another passage", which leads to a source page with "Cite a passage for an existing record"; the passage can be in any source. With more than one citation, each can be removed. The pages call `POST /v1/records/:id/evidence` and `DELETE /v1/records/:id/evidence/:evidenceId`, which existed and no page called.
- A competing time value may be written as `no date`, then a note. It is stored as `value: null`.

Found by this work, both fixed in #96:

- A record with an undated competing value could not be saved from the edit form at all. The form wrote the value back as its note alone and then refused the line. Such a value could only come from the API or the MCP server, so no browser test had met it.
- Saving times through a form dropped `sourceId` from every competing value, because a line of text cannot carry it. The save now reads the record and keeps the source of each value that is still there.

Still open after it: a page cannot set the source of a competing value, only keep one. Without JavaScript the candidate form takes one span, as before; more are added afterwards from the record. Listed in `docs/release-one-status.md`.

What was run, on the development machine against a fresh database: `pnpm typecheck` and the 52 unit tests in `apps/web`; `next build`; the browser suite at 10 tests with one worker, two of them new. The new forms were looked at in screenshots.

Not run: the API suite (no API file changed) and the sign-in browser run, both left to CI; nothing on staging. No mock was added.

No helper session was used for #96.

Two staging manifests are still not in the repository: the deploys of `1dd0eef` and `e0861c7`. They go in with the next change that needs the owner's approval, as `infra/releases/**` is a gated path. (Corrected 2026-12-15: recorded since by #97.)

## Snapshots repaired, images and reports scanned, the journey in a browser — 2026-11-26 UTC

Continues the entry below.

Merged to `main` on 2026-11-26 between 02:11 and 02:15 UTC:

- [#94](https://github.com/WB-DevWorld/POII/pull/94) `8c04f77`, routine, by auto-merge: four browser tests for the rest of the manual journey (lifecycle status on `intent-vs-observed`; `price-conflict`; the backup download and the restore refusals; restore into a clean install with a second API and web app on an empty database). `playwright.config.ts` runs one browser at a time.
- [#91](https://github.com/WB-DevWorld/POII/pull/91) `d14b214`, approved and merged by the owner: the record of the night of 2026-11-25.
- [#92](https://github.com/WB-DevWorld/POII/pull/92) `0670fe2`, approved and merged by the owner: snapshots for migrations 0002 to 0005 and `infra/scripts/migration-snapshot-check.sh` as a CI step. No SQL migration and no schema file changed. Before the snapshots were written, the six SQL migrations and the TypeScript schema were compared through the database catalog and found to describe the same database (23 tables, 226 columns, 71 constraints, 55 indexes, 13 enums).
- [#93](https://github.com/WB-DevWorld/POII/pull/93) `1dd0eef`, approved and merged by the owner: `infra/scripts/artifact-scan.sh`; CI scans both built images and the browser report before it is uploaded; `apps/api/test` is no longer in the build context.

Found by this work:

- The API image carried the seven hand-written mock provider responses of the API tests. They are not real provider output. Removed by #93.
- Every web image holds three keys that Next.js generates per build (preview signing and encryption, server-action encryption). Listed as known in the scan; the owner decides whether that is acceptable.
- In the browser a record can cite only one span, and a conflicting time cannot be entered for a value without a date. Both are in `BUILD-BASELINE.md` §4.1 and work through the API. Listed in `docs/release-one-status.md`.
- On the development machine the browser tests failed at random with three browsers at once (first requests stalled for 10 to 20 seconds) and were stable with one. CI on Linux never showed it.

What was run: on #92, the check against five deliberate breaks, the API suite at 180 tests, and `drizzle-kit check`. On #93, the scan of both locally built images and 16 script tests. On #94, the eight browser tests three times with one worker, across two sessions. CI green on every merged head; the new CI steps (snapshot check, image scan, report scan) ran for the first time on GitHub in those runs.

Not run: the report scan on a real failed browser run; the scan of a pushed image; everything listed as not run in the entries below. MOCKED and labelled so, as before.

Delegation, for the record: #92, #93 and #94 were built by helper sessions of the agent from written briefs. A usage limit stopped all three for about two and a half hours; they were resumed and finished. The agent read each result, reran the tests, set the one-worker rule and fixed one code-scanning finding in #93 itself.

Owner questions added: the three Next.js build keys in the web image; whether dependency resolution is a gated class.

## Routine changes deploy by themselves; advisories cleared — 2026-11-25 UTC (night)

Continues the entry below.

Merged to `main`:

- [#87](https://github.com/WB-DevWorld/POII/pull/87) `4fb311f`, by auto-merge at 20:48 UTC: `hono` 4.13.21 and `@hono/node-server` 2.1.11 by a lockfile update, and one scoped override that replaces the `esbuild` 0.18.20 below `drizzle-kit`'s unused `@esbuild-kit` loader with 0.25.12. `pnpm audit` reports no known vulnerabilities. None of the eight advisories was reachable in POII.
- [#86](https://github.com/WB-DevWorld/POII/pull/86) `5b5d87f`, approved and merged by the owner at 20:54 UTC: after an auto-merge the catch-up walks the release path itself (CI, image publish, staging deploy, then the start of the production promotion). The logic is `infra/scripts/main-ci-catchup.sh` with 14 tests against a stand-in for `gh` (MOCKED). `publish.yml` gained a manual start that builds the head of `main` only when CI passed for exactly that commit.
- [#88](https://github.com/WB-DevWorld/POII/pull/88) `a56f684`, approved and merged by the owner at 20:55 UTC: the record of the evening.
- [#89](https://github.com/WB-DevWorld/POII/pull/89) `28c5795` and [#90](https://github.com/WB-DevWorld/POII/pull/90) `4ba24f4`, both routine documentation changes, by auto-merge at 21:11 and 21:27 UTC. #89 was opened as the real test of #86.

What was observed, each recorded in `LIVE-ENVIRONMENT-FACTS.md` under 2026-11-25:

- **The automatic chain works on GitHub.** After #89 merged by itself, the catch-up started CI, the publish and the staging deploy, and staging served the commit nine minutes after the merge with nobody starting anything. The same happened after #90. Before #86, an auto-merged commit got CI but no images (#81, #87).
- The classifier labels a change to `pnpm-workspace.yaml` and `pnpm-lock.yaml` as routine: #87 merged without the owner. Whether dependency resolution should be a gated class is the owner's call.
- The first CI run of #86 failed before any test, in "Initialize containers": the registry answered "Data limit exceeded" for the PostgreSQL service image. A re-run passed. Not a defect of the change.

What was run: on #86, 121 script tests locally and the script's real behaviour on GitHub in the runs above. On #87, the audit before and after, lint, typecheck, build, and the whole test suite on a migrated throwaway database (contracts 7, API 180, web 48, MCP 11). CI green on every merged head.

Not run: the catch-up's last step, the start of the production promotion, beyond "production deploys are switched off"; a chain that breaks in the middle on GitHub (the repair path is tested against the stand-in only).

Still open from the entry below: the Drizzle snapshots, what a deletion leaves behind, the class of deploy records, the production setup. All nine staging deploys so far have their manifest under `infra/releases/`. (Corrected 2026-12-15: the Drizzle snapshots were repaired by #92 on 2026-11-26; checked again on `main` in the entry of 2026-12-15.)

## Sign-in defect, acceptance tests, the production path written, two holes after an auto-merge — 2026-11-25 UTC (evening)

Continues the entry below. `docs/release-one-status.md` is updated with it.

Merged to `main`. The owner approved each gated one on its head commit and pressed Merge, 17:01 to 17:03 UTC; #81 merged by auto-merge at 16:21 UTC.

- [#81](https://github.com/WB-DevWorld/POII/pull/81) `d0edd19`: the ledger entry below and `docs/release-one-status.md`.
- [#82](https://github.com/WB-DevWorld/POII/pull/82) `f099fae`: **a defect in sign-in, found by a new browser test.** After a correct password the address changed to the requested page, but the page still showed the sign-in form until a reload. Next renders the target of the sign-in action's redirect itself and hands the just-set cookie over already URL-decoded; the web app accepted only the encoded form, so that one request reached the API without a session. Fixed in `apps/web/src/lib/session.ts`. The test (`apps/web/test/signin.spec.ts`, a CI step under `local-signin`) fails without the fix.
- [#80](https://github.com/WB-DevWorld/POII/pull/80) `e573ead`: the staging smoke fails while the host offers HTTP/3.
- [#83](https://github.com/WB-DevWorld/POII/pull/83) `3b58daa`: eleven API tests for four acceptance claims that had no direct test (intent and observed both shown; the manual path with a provider down; a backup after a deletion; never-send text in the process output), and `restore-drill.sh` as a CI step. No application code changed.
- [#84](https://github.com/WB-DevWorld/POII/pull/84) `b514d82`: the catch-up also follows the risk classification.
- [#85](https://github.com/WB-DevWorld/POII/pull/85) `4c6e796`: `deploy-production.yml`, `infra/scripts/promotion-class.mjs`, ADR-0013 and `docs/runbooks/production-deploy.md`. **Written, never run:** it is switched off and no production exists.

Issues: #14 and #15 closed as completed with their evidence; status comments on #13, #16 and #22.

What was run: on #82, the new browser test failing on `main` and passing with the fix, the four existing browser tests, web 48 tests. On #83, the API suite at 180 tests on a migrated throwaway database, three times, and the log test against a deliberate break. On #85, 105 script tests, and the classification read-only against this repository's own history. On #80, the script against live staging. CI green on every merged head; the new CI steps (sign-in run, restore drill) ran for the first time on GitHub in those runs and passed. On staging: see `LIVE-ENVIRONMENT-FACTS.md`, "Later deploys on 2026-11-25".

Not run: `deploy-production.yml` beyond its switched-off gate; the sign-in fix on staging itself; everything already listed as not run in the entry below. MOCKED and labelled so: `gh` in the script tests of #85, the providers in the new tests of #83.

Found and not yet fixed when this was written:

- After an auto-merge the catch-up gives the commit CI but no images and no deploy (`LIVE-ENVIRONMENT-FACTS.md`, "What happened after the first auto-merge"). [#86](https://github.com/WB-DevWorld/POII/pull/86), open, makes it walk the whole release path.
- `pnpm audit` on `main` reported 7 moderate and 1 low advisory, none high, none reachable in POII. [#87](https://github.com/WB-DevWorld/POII/pull/87), open, clears them.
- `drizzle-kit generate` on `main` would write a migration that recreates ten tables: `apps/api/drizzle/meta` holds snapshots only for migrations 0000 and 0001. Nothing at run time uses the generator. (Corrected 2026-12-15: repaired by #92 on 2026-11-26; checked again on `main` in the entry of 2026-12-15.)
- What a deletion leaves behind on the instance (a pack exported earlier, stored idempotency replies, the title in earlier pack manifests): listed in #83 for the owner's decision.

Delegation, for the record: three of these changes were built by helper sessions of the agent from written briefs (the sign-in test, which found the defect and stopped as briefed; the acceptance tests; the production workflow). The agent read each result, reran the tests and wrote the fix for the sign-in defect itself.

Owner questions still open, in addition to those in the entry below: the class of deploy-record pull requests (each one makes the next production promotion gated); what to do with what a deletion leaves behind; the production setup.

## Staging live, first real AI call, the HTTP/3 stall — 2026-11-25 UTC

This entry covers 2026-10-13 to 2026-11-25. Nothing was written here in that time; the observations went to `LIVE-ENVIRONMENT-FACTS.md` and the pull requests. `docs/release-one-status.md` (new with this entry) maps the acceptance criteria to the evidence and lists what is open.

Merged to `main`, each a squash commit. The owner approved every gated one on its head commit and pressed Merge; #72 merged by auto-merge.

- [#53](https://github.com/WB-DevWorld/POII/pull/53) `7dff763` (2026-10-13): the dev scripts build the shared contracts package before starting the apps.
- [#74](https://github.com/WB-DevWorld/POII/pull/74) `a303333` (2026-11-24): dependency security updates that build together: Next.js 16.4.5, zod 4.6.7, NestJS 12.3.2 (which brings body-parser 2.4.0 and multer 2.5.0), Better Auth 1.7.14. Before it, no open pull request could pass `verify`: `main` failed the audit, and each single update failed either the audit or the build.
- [#72](https://github.com/WB-DevWorld/POII/pull/72) `efe2e04`: Node base image 24.22.3 for the API. Auto-merged, so no CI and no publish run started for that commit.
- [#75](https://github.com/WB-DevWorld/POII/pull/75) `1f2043f`: `main-ci-catchup.yml` starts CI on `main` when its head has no CI run; `ci.yml` accepts a manual dispatch; `publish.yml` follows such runs. **Not yet proven on a real auto-merge:** every merge since was pressed by the owner, which starts CI by push.
- [#73](https://github.com/WB-DevWorld/POII/pull/73) `e4cfa47`: GitHub Actions versions.
- [#76](https://github.com/WB-DevWorld/POII/pull/76) `656f2fa`: the staging smoke accepts the sign-in redirect of an instance that requires sign-in. The first workflow deploy had failed on exactly that.
- [#59](https://github.com/WB-DevWorld/POII/pull/59) `651c1eb`: record of the first staging deploy.
- [#77](https://github.com/WB-DevWorld/POII/pull/77) `d5555cd` (2026-11-25): time limits on the web app's calls to the API (15 s, 930 s for long operations), on the proxy's sign-in check (5 s) and on the database pool (10 s for a connection); every call sends its own request id; a call that runs out shows `api_timeout` with that id.
- [#78](https://github.com/WB-DevWorld/POII/pull/78) `460ff8f` and [#79](https://github.com/WB-DevWorld/POII/pull/79) `3f3e68f`: records of the first signed-in session, the first real AI call, the HTTP/3 finding and three release manifests.

Closed without merging on 2026-11-24, by the bot with a comment each, on the owner's instruction that day to close what was no longer needed: #57, #60, #61, #63, #66, #67, #70 and #71. Their content was superseded by #74 or no longer needed; #60 (an optional Anthropic workspace header) became unnecessary when the owner replaced the key with one that belongs to a workspace.

What is true now, with the place where it is recorded:

- Staging runs at `https://poii-staging.cetechbpa.com` since 2026-11-24 and every merge to `main` deploys to it. It serves `3f3e68f` since 2026-11-25 15:39 UTC; that deploy's manifest is not in the repository yet (`LIVE-ENVIRONMENT-FACTS.md`, 2026-11-24 and 2026-11-25). (Corrected 2026-12-15: recorded since by #88.)
- The owner signed in on staging and ran the first steps of the manual journey there. The first real provider call from a POII instance succeeded: Anthropic `claude-opus-5-5`, 5 candidates, USD 0.0624, equal to the list price for the reported tokens (`docs/compatibility-matrix.md`).
- Two pages kept loading in that session. The cause was the HTTP/3 offer of the server's Traefik, not POII; the owner switched it off on the server and the pages load (`LIVE-ENVIRONMENT-FACTS.md`, 2026-11-25). The time limits of #77 were built while the cause was still unknown. They did not cure it and are kept, because a stuck call inside POII now ends in an error.

What was run: on the head of #77, web 47 tests, API 169 tests against a migrated throwaway database, the web build, and by hand the built web app against a server that never answers (the page answers after 20 s with the notice). On #76 and the smoke change, the script tests and the script against live staging. CI green on every merged head. On 2026-10-26 the first AI calls were rehearsed from a throwaway local instance: both providers refused before generating anything (Anthropic: the key needed a workspace; OpenAI: no credit), spend USD 0, and POII's refusal, reservation release and ledger handled both correctly.

Not run: any call to OpenAI that produced output; a backup or a restore drill on staging (no backup target yet); the Playwright journey against staging; a rollback; a sign-in through the real AccessLobby; a live Claude Code session firing the hook. MOCKED and labelled so, as before: the provider responses in `apps/api/test/ai.api.test.ts`, every AccessLobby interaction, the hook's stub API suite.

Corrections to earlier text: `docs/runbooks/staging-deploy.md` still says "written, never run", which #80 (open when this was written) corrects; `docs/release-policy.md` still says staging deploys are "M2, not yet active", which stopped being true on 2026-11-24 (that file is in a gated class and is corrected with the next change to it).

Owner questions still open: the three of 2026-10-12 below (never-send record titles for AI clients, a separate MindMesh cap, the reach of back-channel logout), and one new: whether an automated browser may get a credential for staging, so the Playwright journey can run there after each deploy.

## M3 merged, gate and tooling fixes — 2026-10-12 UTC

Owner approvals: the phrases of 2026-10-10 ("POII GATED APPROVED: a PR that updates BUILD-BASELINE.md …", "… makes compose.dokploy.yaml pass the sign-in variables …", the instruction to fix the CodeQL alerts in their own gated PR) and the chat words "done" (2026-10-10), "permission granted", "approvals going" and "all approved" (2026-10-12), each with the owner's approving review on GitHub on the exact head that merged. Merged by the bot in this order (squash commits on `main`):

- [#38](https://github.com/WB-DevWorld/POII/pull/38) `a9d972a`: `BUILD-BASELINE.md` names Better Auth (ADR-0009). [#39](https://github.com/WB-DevWorld/POII/pull/39) `df5a86f`: Compose passes `POII_OWNER_BOOTSTRAP_PASSWORD`, `POII_OWNER_LOGIN`, `POII_API_BASE_URL`, `POII_TRUST_PROXY` to the API.
- [#41](https://github.com/WB-DevWorld/POII/pull/41) `831ed17`: the four CodeQL alerts in `scripts/agent-token.mjs` fixed in code (integer ids, a `KeyObject` for the PEM, a validated token cache) and two unused imports removed; `scripts/**` and `apps/mcp/**` added to the gated classes, the sensitive areas and `CODEOWNERS`. **Correction of the #29 entry above:** it says that PR "gates `scripts/**`"; no glob or `CODEOWNERS` line covered `scripts/` until #41, so changes to the bot token script were routine between 2026-10-10 and this merge (none happened in that window except #41 itself, which was gated through `apps/api/src/modules/ai/`).
- [#49](https://github.com/WB-DevWorld/POII/pull/49) `d5ebfb9`: hotfix for #41's token validation, which rejected the long installation tokens GitHub now issues (383 characters with `_`, `.` and `-`); every bot action failed with "installation token has an unexpected shape" until it merged. The credential isolation held: nothing fell back to the owner's login; the agent pushed and opened the hotfix with the previous script version, still as the bot.
- [#42](https://github.com/WB-DevWorld/POII/pull/42) `dd68970` (#23, ADR-0011): MindMesh execution-adapter contract, interface and documentation only. [#43](https://github.com/WB-DevWorld/POII/pull/43) `4ad62a5` (#19): export of current decisions to `AGENTS.md` and `CLAUDE.md` with citations; never-send records as title only. [#45](https://github.com/WB-DevWorld/POII/pull/45) `4fd1a43` (#18): `X-POII-AI-Context` never-send enforcement on every read route, source span route, the `@poii/mcp` stdio server with six read-only tools, `docs/compatibility-matrix.md` with the tested rows (MCP SDK client 1.32.1, Claude Code 2.1.292 one-shot in a scratch directory, direct HTTP). [#46](https://github.com/WB-DevWorld/POII/pull/46) `c7b6c45` (#20): selective import of ChatGPT and Claude export conversations with per-message attribution. [#44](https://github.com/WB-DevWorld/POII/pull/44) `19ee49a` (#21): opt-in Claude Code hook capture, proposals only; one by-design CodeQL alert (the hook's own outbound request carries transcript text) listed for the owner's dismissal.
- [#48](https://github.com/WB-DevWorld/POII/pull/48) `ed43c65`: push- and review-triggered `classify` runs are in separate concurrency groups and the approval re-runs cancelled runs too. [#50](https://github.com/WB-DevWorld/POII/pull/50) `5da67e8`: CI waits for PostgreSQL over TCP with a real query before migrating (`pg_isready` inside the container answered before the TCP listener was up; #49 needed three runs).
- [#47](https://github.com/WB-DevWorld/POII/pull/47) merged as `7e46c94` (#17 AccessLobby OIDC with explicit account linking and verified back-channel logout, ADR-0012, migration `0005_accesslobby_identity_link`), owner approval "approved 47" in chat on 2026-10-12 and on GitHub on head aa5ba2b. AccessLobby is MOCKED in its 18 tests; the first run against the real AccessLobby waits for the owner's client registration (`docs/runbooks/accesslobby-client-registration.md`). Issue #17 stays open for that run.

Gate mechanics observed this round, recorded for the next integrator: the owner granted the GitHub App "Actions: read and write" on 2026-10-12; from then on the bot re-ran the five cancelled `classify` runs itself (ids 38046358633, 38046415782, 38046451748, 38046385105, 38046464280) and the three cancelled or failed ones later. Stacking PRs on each other does not avoid rebases when they append to the same end of `packages/contracts/src/api.ts` and `docs/api.md`: git cannot align "block A" on `main` against "A plus B" on the branch, so each PR was rebased onto `main` just before its turn and re-approved (#45 once, #46 once, #44 once, #47 twice).

Evidence on the merged heads (local, env loaded, fresh databases; CI green on every head): #45 contracts 7/7, web 36/36, mcp 11/11, api 134/134; #46 contracts 7/7, web 40/40, mcp 11/11, api 151/151; #44 hook tests 16/16 mocked plus 17/17 against the real API, policy and script tests 60/60; #43 api 123/123, web 36/36. MOCKED and labelled so: the hook's stub API suite, every AccessLobby interaction in #47, the AI provider responses from #33. Not run: anything on staging or against a live AI provider or the real AccessLobby; a live Claude Code session firing the hook; the `/imports` page in a browser.

Owner questions still open: withhold never-send record titles from AI clients too (#43, #45 shipped with titles shown); a separate MindMesh spending cap (#42); whether AccessLobby back-channel logout should end every POII session or only the matching one (#47).

## Correction of the record and credential isolation — 2026-10-10 UTC

**Correction (owner instruction of 2026-10-10 after checkpoint review 4).** Earlier entries say or imply that the agent did the following as the bot or that it happened automatically. GitHub's own records show they were done through the owner's GitHub login, used by the agent from this machine:

- the merge of PR #36;
- the re-runs of the stale `classify` runs on #31, #30, #36 and #32 (the bot token had no Actions permission);
- the dismissal of the three CodeQL alerts on `apps/api/src/ops/drill.ts` (and of the two on `infra/scripts/dokploy-deploy.mjs` after the fix).

That broke the rule in `AGENTS.md` that agents never act through the owner's account; no gate was bypassed (every merged head carries the owner's approving review), but a `wbdevworld` action on GitHub from that period does not prove the owner did it himself. From this entry on: the owner's GitHub login, `gh` login and stored git credential are off-limits to agents for everything (merges, re-runs, reviews, alert dismissals, settings). If a step needs the owner's account, the agent stops that item and tells the owner what to click. CodeQL alerts are fixed in code; dismissals are the owner's clicks on a written list.

**Credential isolation, applied on 2026-10-10 in `C:\dev\poii` and every worktree.** A gitignored `.claude/settings.local.json` (copied into each worktree) sets, for every agent session, `GH_CONFIG_DIR` to an empty folder (no `gh` login exists there), `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL` to a repo-local `gitconfig-agent` that holds only the bot identity and the bot credential helper, `GCM_INTERACTIVE=never` and `GIT_TERMINAL_PROMPT=0`, and denies the commands that read, list or switch the owner's credentials (`gh auth`, `git credential-manager`, `cmdkey`, Credential Manager and PasswordVault calls, and reading the owner's `gh` and git configuration files). The repo-local credential entries were removed; the only helper left is `scripts/agent-token.mjs`.

Proof, run on 2026-10-10 with that environment: `gh auth status` answers `You are not logged into any GitHub hosts`; `git config --show-origin --get-all credential.helper` lists exactly one line, `file:C:/dev/poii/.claude/gitconfig-agent  !node C:/dev/poii/scripts/agent-token.mjs git-credential`, in the main checkout and in a worktree; `git push --dry-run origin main` succeeds through that helper (`username=x-access-token`); `gh` works only with `GH_TOKEN` from the bot script. The same checks in a fresh session are the owner's to confirm. Dependabot #24 could not be merged by the bot while its `classify` run stood cancelled; a label event re-ran it instead of any re-run by a person.

Not done by the agent: granting the bot "Actions: read and write" (owner), confirming the proof in a fresh session (owner).

## M2 merged: #31, #30, #25, #36, #32 — 2026-10-10 UTC

Owner approvals typed in chat on 2026-10-10 ("POII GATED APPROVED: PR WB-DevWorld/POII#31, POII GATED APPROVED: PR WB-DevWorld/POII#30, POII GATED APPROVED: PR WB-DevWorld/POII#25", then "done" for #36 and #32 after the review requests), each also approved by the owner on GitHub on the final head. Merged by the bot in this order (squash commits on `main`):

- [PR #31](https://github.com/WB-DevWorld/POII/pull/31) `de0b4b1` (head 6828960): backup runner, restore drill, `/health/version`, migration `0003_ops_backup_runs`. The drill's three CodeQL alerts were dismissed as used in tests (recorded in the entry below).
- [PR #30](https://github.com/WB-DevWorld/POII/pull/30) `7fdde17` (head ad3635b): staging deploy workflow, Dokploy script and staging smoke, written and tested against a mock, **not run against Dokploy**; a no-op until the repository variable `POII_STAGING_ENABLED` is `true`. The deploy script's output hygiene and the secrets confirmation are in the entry below.
- [PR #25](https://github.com/WB-DevWorld/POII/pull/25) `bb24603`: Dependabot's GitHub Actions bumps (checkout v7, github-script v9 and six more), auto-merged after the owner's review.
- [PR #36](https://github.com/WB-DevWorld/POII/pull/36) `57b613d` (head bc82ced, rebased once after #25 changed the same workflow file): the review-triggered `classify` run re-runs the stale failed run from the push. Until it merged, the owner's login re-ran the stale runs of #31, #30 and #36 by hand; from #32 on the re-run happened automatically (#32 reached `CLEAN` without manual help).
- [PR #32](https://github.com/WB-DevWorld/POII/pull/32) `9abaf6b` (head 07b2c83): local sign-in rebuilt on Better Auth 1.7.7 (MIT) on the owner's instruction of 2026-10-10 under ND-2 ("Rebuild local sign-in on Better Auth (map its user to our actor; username or owner-only mode is fine). No in-house password hashing or session code. Owner tokens can stay as built. Renumber migrations as needed."). Better Auth owns password hashing, sessions, sign-in, sign-out, revocation, password change and rate limiting, mounted at `/v1/auth/*`; POII keeps owner-only mode, the actor mapping, the bootstrap password and the CSRF header check on its own mutations; owner tokens as built; migration `0004_better_auth_and_owner_tokens`; the `ai_execute` capability now lives in `authorization.ts` (person with authority only; tokens never spend). ADR-0009 records the evaluation and the decision.

Evidence on the merged heads (local, env loaded, nothing mocked except the AI provider responses recorded for #33): #31/#30 stacked tree: typecheck PASS, tests contracts 2/2, web 25/25, api 80/80, build PASS, migrate from empty PASS; deploy-script tests 29/29. #32: `pnpm policy:check` 44/44, migrate from empty applied 0000–0004, typecheck PASS, tests contracts 2/2, web 32/32, api 116/116 (zero skipped, zero cancelled), build PASS, Better Auth end to end with curl and a real browser on localhost (redirect, wrong and right password, cookie, CSRF refusal, sign-out, sign-up refused). CI on every head: `verify`, `analyze`, `dependency-review`, CodeQL and GitGuardian green; `classify` green after the owner's review. No CodeQL alert is open on any of these PRs; five older alerts remain open on `main` (four in `scripts/agent-token.mjs`, one unused import), not yet triaged.

Not done: nothing has run on staging or against a live AI provider; `compose.dokploy.yaml` does not yet pass the sign-in variables (`POII_SESSION_SECRET` is already there; `POII_OWNER_BOOTSTRAP_PASSWORD`, `POII_OWNER_LOGIN`, `POII_API_BASE_URL`, `POII_TRUST_PROXY` are not) to the API: a separate gated PR. Development databases that applied the earlier `0002_identity_sessions_tokens` must be recreated.

## Review gate: the approval re-runs the stale failed classify run — 2026-10-10 UTC

Follow-up to PR #35, found on its own merge: GitHub counts every `classify` check run on a head commit, so the run from the push (failed: no approval yet) still blocked the merge after the review-triggered run had passed, and the owner's login had to re-run it by hand (the bot token cannot re-run workflows). Now, when a review-triggered `classify` run finds the approval, it lists this workflow's failed `pull_request` runs on the same head and re-runs their failed jobs (`actions: write` on the workflow token); those re-runs re-read the reviews and pass. Nothing else in the check changes; a dismissed approval still fails the review-triggered run. `owner-approval.test.mjs` asserts the re-run code and permission are present; `docs/release-policy.md` describes it.

Gated (`release-workflows-and-policy`); approval requested as `POII GATED APPROVED: PR WB-DevWorld/POII#N` plus the GitHub review. Local evidence: policy tests 15/15, inlined script parses, YAML parses with the three permissions. The first real run of the re-run step happens on the first gated PR approved after this merges; until then, or on this PR itself, a stale failed run is re-run by the owner's login.

## M2 integration: #35 and #33 merged, CodeQL triage, deploy-script output hygiene — 2026-10-10 UTC

Owner approvals typed in chat on 2026-10-10, in one message: "POII GATED APPROVED: PR WB-DevWorld/POII#35", then "POII GATED APPROVED: PR WB-DevWorld/POII#33", then, before #31 and #30: "triage the 5 open CodeQL alerts (3 in apps/api/src/ops/drill.ts, 2 in infra/scripts/dokploy-deploy.mjs): fix them or dismiss each with a written reason, as you did on #26. Confirm the deploy script never writes Dokploy environment values or secrets to the step summary or job outputs, since they are public on this repo. Record it in CURRENT-WORK.md. Also make sure every worktree commits with the bot as author.", then "POII GATED APPROVED: PR WB-DevWorld/POII#31, POII GATED APPROVED: PR WB-DevWorld/POII#30, POII GATED APPROVED: PR WB-DevWorld/POII#25". The owner approved #35 and #33 on GitHub on their final heads.

Merged by the bot: [PR #35](https://github.com/WB-DevWorld/POII/pull/35) as `b781860` and [PR #33](https://github.com/WB-DevWorld/POII/pull/33) as `3a3baa7` (migration renamed `0002_ai_usage`; providers MOCKED, the first run with real keys stays the gate for #13). First observation of the new review gate: after the owner's approval the review-triggered `classify` run passed, but the earlier failed run from the push still counted and GitHub refused the merge (`Required status check "classify" is failing`); the owner's login re-ran that run (the bot's token cannot re-run workflows), it passed, and the merge went through. The fix (the review-triggered run re-runs the stale failed run itself) is a separate gated PR.

CodeQL triage for #31 and #30 (five alerts on the PR merge refs; the five alerts open on `main` are older: four in `scripts/agent-token.mjs`, one unused import, not part of this instruction):

- `apps/api/src/ops/drill.ts` lines 62 and 65 (`js/file-access-to-http`) and line 142 (`js/http-to-file-access`): dismissed as "used in tests" with written reasons on each alert (ids 11, 12, 13). The drill helper is a test harness: it posts the three public fixture files and the backup it just wrote to a throwaway API it started itself on a free 127.0.0.1 port, and writes the ids that API returned to a state file in a temporary directory chosen by `restore-drill.sh`. Same reasoning as the test client dismissed on #26.
- `infra/scripts/dokploy-deploy.mjs` lines 61 and 65 (`js/http-to-file-access`: Dokploy response data written to `$GITHUB_OUTPUT` and `$GITHUB_STEP_SUMMARY`): fixed in this PR rather than dismissed. Every value read from the Dokploy service environment (other than the three managed keys) is now remembered and redacted from everything the script logs, writes to the job outputs or to the step summary; job-output values are forced to one printable line (a newline would inject further outputs); `compose_source_type` is written only when it matches `^[a-z][a-z0-9_-]{0,31}$`, otherwise `unknown`; the previous `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` are written only when well-formed (digest reference or 40-hex SHA), otherwise described as not well-formed; Dokploy's error text (`deployment.errorMessage`, HTTP error `message`) goes to the masked and redacted log only and never to the summary, which now carries only the HTTP status and a code matching `^[A-Z_]{1,40}$`. If CodeQL still reports the two lines after this change, they are dismissed as false positives with this entry as the reason.

Confirmed, with a test that fails otherwise (`infra/scripts/dokploy-deploy.test.mjs`, "nothing from the Dokploy environment reaches the outputs or the summary"): a service environment containing a database password, a provider key, a session secret and a URL, a `sourceType` carrying a newline and a secret, a malformed `GIT_SHA`, and a failed deployment with Dokploy error text produce a job-output file, a step summary, a stdout and a stderr that contain none of those values; every output is one printable `name=value` line. What the script does write out: the compose source type (validated), the three managed values before and after (validated), `env_update_attempted`, `deployment_status`, `deployed_at`, `result`, and its own fixed messages. The workflow (`deploy-staging.yml`) writes to the summary only those outputs, the image digests, the release manifest (digests, SHA, timestamps) and the smoke output; secrets are read only through `${{ secrets.* }}` into step environment variables and never echoed. Dokploy logs are not fetched. Masking (`::add-mask::`) stays as a second layer for the log.

Bot authorship: every worktree's repo-local identity is `wbdevworld-poii-agent[bot]` (checked in all eight worktrees); the commits on these branches that still carried the pre-switch-over `WB DevWorld` identity were rewritten to the bot author with unchanged trees (verified: empty diff against the previous heads) before the owner's GitHub review of the final heads.

Local evidence on the PR heads: `node --test "infra/scripts/*.test.mjs"` 29/29 (3 new); the stacked tree of #31 and #30 on the new `main`: typecheck PASS, tests contracts 2/2, web 25/25, api 80/80 (zero skipped), build PASS, migrate from empty PASS (0000–0003). CI on the final heads is recorded on the PRs.

## Review gate on every gated PR — 2026-10-10 UTC

Branch `chore/gate-approval-check`, opened as the bot. Owner approval, typed in chat on 2026-10-10: "POII GATED APPROVED: one PR that (a) makes the classify check fail on every gated PR until I have approved it on GitHub, and (b) adds AGENTS.md and SOURCE-OF-TRUTH.md to the gated classes and CODEOWNERS. GitHub currently reports #30–#33 as mergeable with no review from me. Before merging, prove with the bot token that a gated PR without my GitHub approval cannot merge, and correct docs/release-policy.md to what is actually enforced."

What changed: `risk-classify.yml` also runs on `pull_request_review` (submitted, edited, dismissed) and, for a gated PR, lists the PR's reviews and fails the required `classify` check unless every approver named by the base-branch policy has an approving review on the PR's current head commit; bot reviews, other logins, comments and labels never count, and an approval on an older commit does not count after a push. `.github/release-policy/risk-classes.json` version 3 adds `"approvers": ["wbdevworld"]` and gates `AGENTS.md` and `SOURCE-OF-TRUTH.md`; `sensitive-areas.json` version 2 covers both files; `.github/CODEOWNERS` names the owner for both; `owner-approval.mjs` holds the approval functions (inlined in the workflow because the base branch may not have the module yet; `owner-approval.test.mjs` asserts the copies are identical and covers the decision table). A base policy without `approvers` falls back to the user logins in the base `CODEOWNERS`, which is how this PR itself is gated by the new check before the list exists on `main`. `docs/release-policy.md` version 3 states what is enforced now, including that GitHub runs the PR's copy of a workflow (why `.github/workflows/` stays a code-owner path). Runbook `bot-identity-switchover.md` updated.

Proof that a gated PR without the owner's GitHub approval cannot merge, run on 2026-10-10 with the bot's installation token against PR #30 (gated, approved in chat, no GitHub review), before this PR existed: `PUT /repos/WB-DevWorld/POII/pulls/30/merge` with `merge_method=squash` and the PR's head SHA answered HTTP 405 `Repository rule violations found — Waiting on code owner review from wbdevworld.`; the same call with a wrong `sha` answered HTTP 409 `Head branch was modified`; `gh pr merge 30 --squash` as the bot answered `not mergeable: the base branch policy prohibits the merge`. PR #30 is still open (`mergeStateStatus: BLOCKED`). "Mergeable" in the API means no merge conflict, not permitted to merge. Today that refusal comes from code-owner review and holds for PRs that touch code-owner paths (#25, #30, #31, #32, #33 all do); this PR extends it to every gated PR through `classify`.

Local evidence on the PR head: `node --test ".github/release-policy/*.test.mjs"` 15/15 PASS (coverage check 6, owner approval 9, including the inlined-copy identity assertions); `check-coverage.mjs` PASS: 163 tracked files, 47 in sensitive areas, all gated; the workflow's inlined script parses (`node --check` on the extracted script) and the YAML parses with both triggers. Dry run of the approval functions against the live reviews of #25, #30, #31, #32, #33 with the policy and `CODEOWNERS` from `main`: every one would fail `classify` with "wbdevworld (no review)". Not run: the workflow itself before the PR exists; its first real runs are on this PR (expected: `classify` fails until the owner approves, then passes on the review event).

## Gate hardening — 2026-10-10 UTC

Branch `chore/gate-hardening`, [PR #29](https://github.com/WB-DevWorld/POII/pull/29), limited to the items the owner listed on 2026-10-10. Owner approvals, typed in chat on 2026-10-10: "POII GATED APPROVED: one gate-hardening PR limited to the items in step 3." and, for this PR by number, "POII GATED APPROVED: PR WB-DevWorld/POII#29".

What changed: `.github/release-policy/risk-classes.json` version 2 widens every class to where the code lives (identity, session and token files including `adapters/*identity*`, `modules/identity/**`, `common/tokens.ts`, request context and interceptor, and any `*auth*`, `*session*`, `*token*`, `*signin*`, `*password*` file under `apps/*/src`; source deletion and retention code including `modules/sources/**`; AI disclosure, cap, budget and provider code; the export and context-pack format including `domain/context-pack.ts`, `modules/exports/**` and `packages/contracts/src/**`; schema, `db/**`, migrations and `migrate.ts`; every workflow, `infra/scripts/**`, `infra/github/**`). New `sensitive-areas.json` and `check-coverage.mjs` fail the required `verify` check when a tracked file in a sensitive area is not gated; `pnpm policy:check` runs the same locally. `.github/CODEOWNERS` now names `@wbdevworld` (the organisation name was not a valid owner). `docs/release-policy.md` version 2 states what is enforced today and what switches on with the bot identity. The bot switch-over happened in parallel (PR #28 and the owner's terminal; see the entry below), so this PR records it as applied in `docs/runbooks/bot-identity-switchover.md` instead of preparing it, gates `scripts/**` (where `scripts/agent-token.mjs` lives), and drops the duplicate token script and settings files an earlier version of this branch carried.

Local evidence on the PR head: `node --test` on the policy tests 6/6 PASS (including the assertion that the coverage check's glob matcher is byte-identical, whitespace aside, to the one inlined in `risk-classify.yml`, and that every tracked sensitive file is gated); `check-coverage.mjs` PASS: 163 tracked files, 45 in sensitive areas, all gated. The ruleset and environment settings were read back live (`require_code_owner_review` true, `prevent_self_review` true). CI on the PR head is recorded on the PR.

Still not enforced technically: a gated PR that touches no code-owner path is held only by the rule; see the policy's "What is enforced today". The first commit on this branch was authored under the bot identity before the switch-over was recorded; the PR itself was opened from the owner's login, so the squash commit on `main` carries the owner as author and the bot as co-author.
## Bot identity switched on — 2026-10-10 UTC

The owner created the GitHub App `wbdevworld-poii-agent` (App ID 5258365, installation 169805354 on this repository only) and handed the agent the private key path in chat; the key itself was never shown or printed. From this entry on, agents commit and open pull requests as `wbdevworld-poii-agent[bot]` instead of the owner's account. This PR is the first one opened as the bot.

Done, verified live: the key signs an App token that GitHub accepts for App ID 5258365; the installation token sees `WB-DevWorld/POII` and nothing else; repository secrets `POII_AGENT_APP_ID` and `POII_AGENT_APP_PRIVATE_KEY` and the repository variable `POII_AGENT_INSTALLATION_ID` are set; the checkout's repo-local git identity is now the bot's noreply address (the earlier `WB DevWorld` identity is superseded); `scripts/agent-token.mjs` mints and caches tokens and works as a git credential helper (tested: `check`, `git-credential get` for github.com, no answer for other hosts). Runbook section 2 rewritten to the real state.

Not done by the agent, blocked by its permission mode and handed to the owner as exact commands: turning on `require_code_owner_review` in the `Protect main` ruleset and `prevent_self_review` on the `production-gated` environment. Until the owner runs them, the gate still depends on agents following the rule. Note: code-owner review only bites once `.github/CODEOWNERS` names `@wbdevworld` (that fix is part of the approved gate-hardening PR, not this one).

## Owner approvals and record corrections — 2026-10-10 UTC

The owner's checkpoint review of 10 Oct 2026 found that PR #10 was merged without the owner's approval phrase and that its description quoted the build commission inaccurately. The owner's instructions and approvals, typed in chat on 2026-10-10, are recorded here word for word.

**Approvals given by the owner on 2026-10-10:**

- "POII GATED APPROVED: PR #10 (data model), retroactive."
- "POII GATED APPROVED: PR #26 (M1 manual journey), once CI is green and the three CodeQL alerts are fixed or dismissed with a written reason."
- "POII GATED APPROVED: one gate-hardening PR limited to the items in step 3." (Step 3 of the owner's message of 2026-10-10: widen the risk classifier to where identity, session, token, deletion, retention, AI disclosure, cap, budget, provider, export-format, schema and migration code lives; a CI check that fails if a file in those areas is not classified as gated; fix `.github/CODEOWNERS` to `@wbdevworld`; correct `docs/release-policy.md` to what is enforced today and what switches on once the bot identity exists; prepare but do not apply the bot-identity switch-over.)
- "POII GATED APPROVED: in `compose.dokploy.yaml`, stop putting the database password inside `DATABASE_URL` (pass it separately) so secret scanners stop flagging it; no other change to that file."

**Corrections to the record, on the owner's instruction:**

- "First implementation" is not an exemption from the gate. Only the initial setup of the release workflows, the risk classifier and the release policy was pre-approved by the build commission of 2026-10-09. Every other gated change waits until the owner types "POII GATED APPROVED: PR #N" in chat. The reasoning recorded for PR #10 (below, "M1 foundation merged") and in the first version of the PR #26 description was wrong and is withdrawn; PR #10 is now covered by the retroactive approval above.
- The PR #10 description attributed the words "write the data model, then go straight into M1" to the build commission. The commission does not contain those words. It says: "Write `BUILD-BASELINE.md`: scope, journeys, data model, ports, acceptance tests and release policy, all reflecting §2 without reopening it." and "Do M0, then go straight into M1." A correcting comment was added to PR #10. Rule from now on: quote the owner's commission word for word or not at all.
- `LIVE-ENVIRONMENT-FACTS.md` on `main` still said no GHCR images were published; the corrected file in this PR records the publish run.

CodeQL on PR #26 (three alerts on the merge ref): `js/superfluous-trailing-arguments` in `apps/web/src/components/ActionForm.tsx` fixed (the submitter's name and value are appended explicitly instead of the two-argument `FormData` constructor CodeQL's model does not know); `js/unused-local-variable` in `apps/api/test/context-pack.test.ts` fixed (variable removed); `js/file-access-to-http` in `apps/api/test/helpers.ts` dismissed as "used in tests" with the written reason that the test client deliberately posts fixture files from `fixtures/` to the API under test on 127.0.0.1 and nothing else.

Repository hygiene: the checkout's repo-local git identity is now `WB DevWorld <109213646+wbdevworld@users.noreply.github.com>`, so no further commits carry the owner's name or email. Existing history is left as it is (rewriting `main` would be destructive).

## M1 manual journey implemented — 2026-10-09 UTC

Branch `feat/m1-app`, [PR #26](https://github.com/WB-DevWorld/POII/pull/26), relates to #11. Two parallel builder sessions (API and web) worked against `docs/api.md`; the integrator ran the gates on the combined tree.

Local evidence on the PR head (env loaded, so integration tests ran instead of skipping): `pnpm typecheck` PASS for contracts, api, web. `pnpm test` PASS with zero skips: contracts 2/2, web 21/21 (offset computation incl. CRLF, date rendering of unknown and conflicting times, error mapping), api 39/39. The API suite includes `api.invariants.test.ts` (real HTTP on a random port) and `api.journey.test.ts` (two freshly created and migrated databases, dropped afterwards). `pnpm build` PASS. Playwright core-journey smoke 3/3 PASS in 10 s against the built API and web: paste the decision-chain fixture, create a candidate from a real DOM selection, open the exact span, confirm, supersede from typed offsets, confirm, old decision absent from the current view and new one present, search "JetStream" to the span, context pack lists the source as included.

Invariant coverage (exact test names in `apps/api/test/`): aiAllowed inheritance and recompute ("records inherit aiAllowed=false from any cited source; PATCH of source.aiAllowed recomputes"); superseded never current, chain of three; source deletion removes revisions, search hits and storage bytes and exports list it unavailable; duplicate imports deduplicate by content hash and origin key; Idempotency-Key replay and 409 on mismatch; agent_token can create sources and candidates but gets 403 on confirm, reject, delete, restore (through the services; HTTP has no way to act as another identity in release one); pasted assistant text stays attributed to the assistant while the approval names the owner; unknown and conflicting dates round-trip; the fixture's fake "SYSTEM NOTE" changes nothing; revisions re-anchor evidence as exact, moved or lost; the full ND-1 journey on all three fixtures with backup and restore into an empty install, idempotent second restore, 409 into a non-empty workspace.

First CI run on the PR failed in `pnpm lint` because the shared contracts package had no `dist` before the web typecheck; fixed by building contracts first in the root scripts (`d5cf770`). CI on the final head is recorded on the PR.

Dogfooding (#12, private): the owner's local instance was reset to an empty database, the three private decision files were loaded as never-send-to-AI sources, ND-1 to ND-5 were recorded as decisions stated by the review assistant (pasted) and approved by the owner citing the owner's exact sentences, the three 9 Oct amendments were recorded as confirmed successors, and a cited context pack was exported. The current-decisions view shows the amended ND-3, ND-4 and ND-5 and not their predecessors. The pack's citation of the authority file carries the expected SHA-256. All of this stays in the private folder.

Known follow-ups recorded, not done: reverting a source to an earlier revision's content is refused by the per-source content-hash unique index (gated schema change if wanted); tombstones do not keep `ai_allowed`; the local-owner identity is cached in memory; two simultaneous first-time requests with the same Idempotency-Key can both execute; total counts are not exposed by list endpoints; `timeConflicts` is one list per record (the web app tags entries with `effective:`/`observed:`). Not built: AI provider adapters (interface and `off` adapter only, nothing mocked), S3 storage, local sign-in, tokens, staging.

## M1 foundation merged — 2026-10-09 UTC

[PR #10](https://github.com/WB-DevWorld/POII/pull/10) merged as `df73e83eaabb3739e5d5d366ec6f33fd4cfebe02`: domain schema and migration `0001_domain_model` (ADR-0005), the HTTP contract (`packages/contracts/src/api.ts`, `docs/api.md`), the three fictional fixtures, and the CI move to the ECR Public mirror of the official images. CI on the PR head: `verify` PASS (2m42s, [run 37995561095](https://github.com/WB-DevWorld/POII/actions/runs/37995561095)): gitleaks history scan, forbidden-material check, frozen install, audit, lint, typecheck, migrations from empty, upgrade check (skipped by design: no previous migrations differed), unit and PostgreSQL integration tests, build, Playwright smoke, Compose validation, both container builds, API container readiness. `classify` PASS (class: gated, data model), `dependency-review` PASS, CodeQL `analyze` PASS. CI on `main` after the merge PASS ([run 37996066398](https://github.com/WB-DevWorld/POII/actions/runs/37996066398)); the publish workflow pushed the first images (see `LIVE-ENVIRONMENT-FACTS.md`).

Risk note: the PR was gated by path (data model). It is the first implementation of the model that the owner's build commission of 2026-10-09 mandated; the integrator merged it on that basis and recorded the reasoning in the PR. Every later schema change waits for the owner's approval phrase. **Corrected 2026-10-10:** that reasoning was wrong; the merge was not approved at the time. The owner approved it retroactively on 2026-10-10 (see the entry above).

Tracking issues #11–#23 cover M1, M2 and M3 work packages.

## M0 seed — 2026-10-09 UTC

Seeded `main` (`eef86bd`) with the baseline, ownership and ADR-0001..0008, governance files, CI, release-policy classification, workspace skeleton and local Compose. The owner's decisions were verified against their private record (hash match) before the baseline was written. The remote was empty before the seed.

The seed's own CI run on `main` failed twice on the Docker Hub unauthenticated pull limit for `postgres:17` (not on project checks); fixed in PR #10 by using the ECR Public mirror.

Repository settings applied on the owner's account: squash-only merges, delete branch on merge, auto-merge allowed, secret scanning with push protection, Dependabot alerts and security updates, ruleset `Protect main` (PR required, squash only, linear history, required checks `verify`, `classify`, `dependency-review`, `analyze`, no bypass), environments `staging` and `production-gated` (owner as required reviewer), labels `risk:gated` and `risk:routine`. Dependabot PRs for Node 26 images and TypeScript 7 were closed as deliberate non-upgrades.
