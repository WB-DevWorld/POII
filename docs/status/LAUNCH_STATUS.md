# POII launch status

**Last update: 2026-12-24 22:04 UTC.** Earlier target: 26 December 2026. Current estimate: 28 December, not yet confirmed by the owner.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger. An identical copy is kept in the owner's local POII folder; if its time is older than the one on GitHub, that computer was asleep and the copy is caught up later.

## Readiness: not ready

**The earlier target, 26 December, is at risk; 28 December is the project's own estimate, and the owner has not confirmed it.** On 24 December 10:30 UTC the owner decided that four unfinished release-one items are to be finished before launch (see In progress). The Matlao shop and the CETECH shop moved to Monday 28 December on the owner's word (Medusa's page, 24 December 17:21 and 17:22 UTC). Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged; four items still being built | 14 pull requests open; the owner said on 24 December at 21:35 UTC that pending pull requests may be merged until 05:35 UTC on 25 December, and protected ones still need the owner's review. They go in one small group at a time, with a staging check after each. The machine that does the merging was offline from 23:51 UTC on 23 December and is back since 09:11 UTC on 24 December, so merging goes on. The owner has approved all the gated launch pull requests on GitHub (24 December 10:18 UTC) |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `9588fc1`, the newest `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 24 December 22:04 UTC |
| Merged 23 December 22:50 UTC: #400, no setting name shown on the Organise page when AI is off. On staging since 23:31 UTC | Staging deploy run and `/health/version` |
| Merged 23 December 23:31 UTC: #395, the page-speed change (it contains #393 and #394). On staging since 24 December 00:13 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December, 09:15 to 09:22 UTC, as one group: #417 (test that a late migration is still applied), #399 (README link to this file), #398 (quality-standard documents), #420 (picture headings) and #405 (a mark whose answer was lost is saved once, not twice). On staging since 10:15 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #364, the Settings page of the New look (10:17 UTC), and #421, a file chosen before the upload page is ready is kept (10:19 UTC). On staging since 11:39 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December, 11:40 to 12:12 UTC, as one group: #401 (record of the first AccessLobby checks), #404 (browser tests and the screen-reader check list), #422 (launch-risk documents), #423 (lessons and history), #403 (the plan for the optional features), #366 (file counts), #424 (the running version of POII in Settings) and #425 (wording on the search page and the theme choice). On staging since 13:08 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #427, the knowledge index with guides for every area, #391, the staging release manifests (both 13:12 UTC), #428, wording and counts on the file lists' buttons (13:23 UTC), and #407, the New look Reader in place of a source's old details page (13:37 UTC). On staging since 14:38 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #429, the record of the launch merges (14:42 UTC), and #413, the Reader's Details send the document text once (14:43 UTC). On staging since 15:26 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #315, the Claude Code hook tested against the real API image in CI (15:27 UTC), and #408, a save POII did not answer reads as not confirmed (15:28 UTC). On staging since 16:38 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #392, dependency updates, among them the `hono` security fix (17:01 UTC); #397, the reserve for it, is closed. On staging since 18:57 UTC. One browser test, about page layout, failed in the full checks of `2eb1984` (17:40 UTC); the repeated checks passed (18:19 UTC) and the staging deploy was held until the Dokploy maintenance was finished. #432 repairs the cause of the failed test: a tag under a title that moved the page on a phone | GitHub |
| Merged 24 December: #432, the phone layout fix (19:09 UTC), and #406, the server settings of the optional features, each off by default (19:10 UTC). On staging since 19:56 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #419, the CI check that holds every page to its budgets (20:11 UTC). On staging since 20:52 UTC | CI and staging deploy runs, `/health/version` |
| Nightly staging backup ran 24 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `9588fc1` | GitHub Actions, 24 December 20:52 UTC |

## In progress

| What | State |
| --- | --- |
| Four release-one items the owner wants finished before launch (24 December 10:30 UTC): raw conversation exports with JSON views; "Work with a model"; PDF and office files; saving chats from connected tools | Work on each started 24 December 10:31 UTC. Earlier unmerged work for them was found and is now on GitHub, as 42 `land/*` branches; it is being brought up to date with `main`. Raw conversation exports are built, and the API and browser tests pass on a copy of `main` with the waiting pull requests added; they wait for #426 to merge (#408 is in), and are not tried on staging or with a real export yet (last retested and reported 21:06 UTC). "Work with a model" is built, and its own tests pass with a stand-in for the AI (reported 10:45 UTC). PDF and office files are built in parts, and wait for raw conversation exports. Saving chats is built in two parts, both off by default, and its local tests pass; it is not tried on staging or with a real chat yet (reported 11:14 UTC). The first part, Claude Code, is #426 (gated; brought up to date with `main` at `6a54bef`, its tests pass; it waits for the owner's approval on GitHub). Nothing is merged yet |
| The release-one set as one line of branches | All seven pieces are joined on #426's head, with migrations 0025 to 0029: raw exports, PDF and office files in three parts, "Work with a model", the Reader's long files, and saved chats part 2. Its thread reports that all 1,164 API tests passed on the whole set (22:00 UTC). Still running or to come: the previous version on the new database, the full browser tests, page budgets, and the upgrade of a filled database. Nothing of it is pushed or on staging yet |
| The optional features as one tested stack, each off by default | All of them are joined: record checks (#402), votes, related records, search by meaning, audit export, team features, meetings and work apps (reported 21:59 UTC). Every test is now run with each feature on; page budgets come after that. The list of accounts and keys the owner would need is written |
| First additions for after the launch | Being prepared since 21:34 UTC: letting a connected AI ask what was already ruled out and why, and a list of deletions that survives a restore. Off by default, merged only after the launch and with the owner's approval |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Rehearsal of all launch merges on a throwaway branch | Finished, reported by the launch work on 24 December 02:53 UTC: all 16 go in, with one small conflict in a test's text (#405 with #408). On the result, tests pass: API 839 of 839, web 624 of 624, infrastructure 238 of 238; browser 553 of 556, with 2 skipped and 1 that the test machine cannot run; pages within budget. The optional features also go in on top, after some rework in shared files |
| Production set-up sheet | Written. The owner's part takes about 2 hours, plus about 45 minutes of waiting, in two sittings. One open point: a person who starts a production run may not approve it themselves, so the owner cannot start the dry run alone |
| Page speed: #395 merged and on staging | Health is checked; the pages behind sign-in and their speed on staging are not measured yet. #393 and #394 are inside it and are closed |

## Outstanding

| Pull request | State at 24 December 22:04 UTC |
| --- | --- |
| #433 a refused AccessLobby sign-in says why and offers a different account | Its tests passed; it waits only for the owner's approval on GitHub, because it changes sign-in |
| #436 after a restore, deletions and "never send to AI" marks are done again before AI is switched on | Instructions only; its tests passed, and the last automatic check waits for a free test machine (22:04 UTC). Found by the Delivery Engine team ([issue 435](https://github.com/WB-DevWorld/POII/issues/435)) |
| #437 the record of the latest launch merges | Documents only; its tests are running (21:49 UTC) |
| #438 the approved additions for after the launch, in the plan and marked as not built | Documents only, but it changes the build plan, so it needs the owner's approval; not urgent. Its tests wait for a free test machine (22:04 UTC) |

New features the owner asked for on 23 December, each switched off by default and none needed for the launch: #402, #409, #410, #411, #412, #414, #415, #416, #418. Their plan (#403) is merged. #406 (their server settings) is merged. The others are not approved yet, and most of their CI runs were cancelled on purpose, to let the launch pull requests go first. GitGuardian flags #414: it is a made-up password in a test, not a real one (read in the code).

## Blocked: waiting for the owner

| What | Why only the owner can do it | What goes on meanwhile |
| --- | --- | --- |
| 1. Approval of #426, saving chats part 1 (head `6a54bef`), and #433, the clearer sign-in refusal (head `7c368ac`), on GitHub and in the chat. The tests of both passed | Both change protected parts, and the release policy asks for the owner's review | The rest of the release-one set is put together on top of #426; #436 and #437 go through their tests |
| 2. The AccessLobby sign-in checks on staging: a new sign-in, a renewal 15 to 30 minutes later, a sign-out, and Disconnect | They need the owner's own account | Everything else; the result then goes to AccessLobby on their issue 343 |
| 3. Approval of the restart setting and log limits, once their pull request is open. They may go in before production if the owner approves | They change how the servers run; tonight's crash on another server is the reason | The change is ready; its pull request is opened after #426 and #436 are merged |
| 4. POII's launch date | It is a business decision. 28 December is an estimate | All work goes on as fast as it can |
| 5. The production set-up and the activation approval (`docs/runbooks/production-deploy.md`) | It needs the owner's access, secrets and approval. The Dokploy maintenance it waited for finished on 24 December at 18:49 UTC | The written steps are ready; staging gets every merged change |

Not waiting for the owner any more: the first real OpenAI call on staging. The owner agreed on 24 December 10:46 UTC to one small test with each AI provider, once "Work with a model" is on staging.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| AccessLobby | On staging: client authentication switched on for `poii-staging` (step 8 of their `docs/runbooks/register-poii.md`), so that POII can renew sign-ins. First the owner creates the client secret on POII's side and sets it in POII's staging API (step 7). The owner did step 7 on 24 December, and the redeploy finished at about 19:19 UTC with staging healthy and AccessLobby on; the owner's sign-in worked at about 19:25 UTC, and an account without a grant was refused as intended. AccessLobby answered in [their issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343) on 24 December 12:32 UTC: the client is still public, they take step 8 and have rehearsed it. We [told them on that issue](https://github.com/WB-DevWorld/AccessLobby/issues/343#issuecomment-8044013919) at 19:27 UTC that they can start, and asked them to write when they start and finish. **Their half is finished** (19:50 UTC, [their line](https://github.com/WB-DevWorld/AccessLobby/issues/343#issuecomment-8044574026)). They ask POII to check one new sign-in, one renewal and one sign-out and to write the result there. Their staging is back since about 20:28 UTC, so these checks can go ahead |
| AccessLobby | Nothing open. The older production Dokploy's maintenance is finished (24 December, 18:49 UTC, [their issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343)). POII's staging deploy worked on the updated Dokploy, and we [reported it there](https://github.com/WB-DevWorld/AccessLobby/issues/343#issuecomment-8043326793) |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## Taking turns on the older production Dokploy

For AccessLobby, ERPNext, PIM, Commerce Bridge, Matlao and anyone else who uses it. POII's server is managed by it, so its staging deploys and its first production set-up depend on it.

**What we ask, in your own status file:**

- The hours in which you plan to release or do maintenance through it, as soon as you know them.
- One line when each release starts, and one when it ends or is put back.

**What we do in return:**

- We read your status files about every 15 minutes. POII merges, which deploy staging, pause from your start line until your end line.
- The maintenance is finished, so POII's production set-up can start once the owner is ready. We write here before it starts and when it ends.
- POII uses it now for: staging deploys only, one at a time.

If one of our deploys is in your way, write it in your status file or open an issue in this repository.

## What other teams need from POII

Matlao asks every team to cancel GitHub test runs it does not need (24 December 02:35 UTC). AccessLobby asks every team for its view on the shared storage of the staging server, and asks POII which images and releases must stay ([their issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367), 24 December 14:33 UTC); POII has answered every point put to it (24 December, 14:37 to 15:03 UTC). All nine teams agreed, and the [final text](https://github.com/WB-DevWorld/AccessLobby/issues/367#issuecomment-8046621645) is there since 21:17 UTC. POII merges its part only after its own launch. POII's images are not built on that server. ERPNext's [issue 157](https://github.com/WB-DevWorld/CETECH-ERPNext/issues/157) on product details is not POII's; POII answered that it has no objection (18:05 UTC). Nothing else found. If you need something, write it in your own status file, which is read about every 30 minutes, or open an issue here.

## Read in the other repositories, 24 December, 22:04 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `6091efd` | [Their launch status page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) is refreshed about every 15 minutes. Staging follows `main` by itself, and since 24 December 10:07 UTC installs come whenever a tested change is ready; the quiet hours planned until 18:00 are cancelled. Each install stops staging sign-in for about a minute. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. Latest changes: a production layout on three servers with automatic database takeover, built and rehearsed, with live traffic to move after 26 December, and permission and sign-in steps for outside companies, switched off; no change found that needs work in POII |
| ContentDomains (Matlao) | `d27ebe0` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready for the shop's opening. **The release is finished:** matlao.com runs `27e41a1` since 24 December 13:23 UTC, on the owner's approval, with its shop still closed (their page). The owner's sign-in on matlao.com works since 15:46 UTC, and AccessLobby's client secret change is finished (16:18 UTC). The shop opening is planned for 28 December. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `2ce3270`, `a7a4b03`, `e445acc` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready, and that their launch may move past 26 December if the new Medusa servers have not passed their tests; their production update was started and put back on 23 December. The new try **finished on 24 December**: production runs PIM 0.30.0 and Bridge 0.23.0 since 10:44 UTC and all its checks passed (their page, 10:49). The older production Dokploy is free again. No POII dependency |
| CETECH_Medusa | `1e249a5` | Production runs `b5fb68a` on all three servers since 24 December 13:04 UTC, by their own report; a paid checkout is not tested there ([their status page](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-vemhgr/docs/handover/LAUNCH-STATUS.md)). Its servers are managed from a separate, new Dokploy (their launch plan), so POII does not have to pause. Production Medusa moved to its new servers, with the shop's data (Matlao's status file, 23:58 UTC); POII does not use it. Manual Mobile Money merged and corrected. New: a production layout on three servers that take over from each other. No POII dependency |
| Monitoring-Stack | `24a29f6` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `726a0d2`, `c237ee7` | POII is a later integration only. POII [answered DonLoft's issue 122](https://github.com/WB-DevWorld/DonLoft/issues/122#issuecomment-8043206100) about the files behind products (18:54 UTC); nothing has to be built in POII. Tool-Tracker's [status file](https://github.com/WB-DevWorld/Tool-Tracker/blob/claude/project-thread-7tqevz/docs/handoff/LAUNCH-STATUS.md) (04:47 UTC) says not ready for production: it waits for a web address and backup storage |
| cetech-woocommerce-delivery-engine | `d928687` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |
| Complicated-Storefront | `3c6f08d` | The new CETECH shop. [Its requests to other teams](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/docs/plan/REQUESTS-TO-TEAMS.md) (read 24 December 02:04 UTC) ask nothing of POII. It asks others to have their most urgent items on staging by 24 December 18:00 UTC and on production by 25 December 12:00 UTC. POII takes part in the teams' discussion of the product and commerce design ([issue 141](https://github.com/WB-DevWorld/Complicated-Storefront/issues/141)); it is not part of POII's launch |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- The four release-one items added to the launch on 24 December 10:30 UTC are not merged, fully tested or approved yet. They made 26 December unrealistic, and the estimate of 28 December depends on them.
- Production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in the last days before the launch.
- The page-speed change (#395) is large and reached staging only on 24 December 00:13 UTC, so it has had little use there yet.
- Speed on staging has not been measured behind sign-in.
- The owner set the client secret and the API's memory limit on POII's staging; the redeploy finished at about 19:19 UTC on 24 December and staging is healthy. The owner's AccessLobby sign-in worked after it (about 19:25 UTC). AccessLobby's half is done since 19:50 UTC; a sign-in with both halves and a renewal are not tested yet.
- The shared staging server of the other teams was mostly down on 24 December from 20:01 UTC, after a Docker crash. AccessLobby's staging sign-in answers again (200 at 20:33 UTC), and all containers there run again ([AccessLobby, 20:33 UTC](https://github.com/WB-DevWorld/AccessLobby/issues/367#issuecomment-8045588756)). A full sign-in with an account after the crash is not tested yet. POII's own staging is on another server and stayed healthy.
- AccessLobby plans two installs on its staging tonight, one starting between 21:10 and 22:00 UTC and one between 22:00 and 23:30 UTC. Each stops staging sign-in for about 80 seconds ([its announcement](https://github.com/WB-DevWorld/AccessLobby/issues/367#issuecomment-8046225511)).
- AccessLobby staging restarts can briefly fail sign-ins during checks.
- GitHub's test machines are shared by all the teams' repositories and are busy (Matlao, 24 December 02:35 UTC), so checks can wait in a queue. DonLoft counted about 9 jobs running and about 127 waiting in five repositories on 24 December at 21:57 UTC ([issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367#issuecomment-8047517457)); POII's own checks are waiting too. POII cancels runs it does not need.
- POII's server is managed by the older production Dokploy (the owner, 23 December 21:42 UTC). Maintenance of that Dokploy ran on 24 December from 18:45 to 18:49 UTC, with the owner's approval ([AccessLobby's issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343)). AccessLobby's page gives the order for 24 December, one at a time and each with the owner's go-ahead: Matlao's production release and a sign-in check, AccessLobby's sign-in change for Matlao, ERPNext's production update before 18:45, the new CETECH shop's sign-in after it has also passed on its staging shop, then the maintenance. ERPNext's update (10:44 UTC) and Matlao's release (13:23 UTC) are finished, and so is the CETECH shop's sign-in (about 16:02 UTC); AccessLobby's sign-in change for Matlao is finished and tested too (16:18 UTC, its page). The maintenance is finished too (18:49 UTC), and Matlao turned on longer sign-ins at 18:56 UTC (its page). ERPNext proposes one more production update for Sunday 27 December in the morning, about 20 minutes, which waits for the owner's confirmation (its page and Medusa's, 17:32 UTC); POII's set-up must not overlap it. POII merges deploy staging through Dokploy, so they pause while any of these run on that Dokploy.

## Update log

- 2026-12-24 19:19 UTC: #432 (phone layout) and #406 (server settings of the optional features, all off) are merged; their full checks on main are running, then staging follows. The owner set POII staging's client secret and memory limit; the redeploy finished at about 19:19 UTC and staging is healthy with AccessLobby on. One test sign-in by the owner comes next. Correction to 19:04: the first deploy on the updated Dokploy was the CETECH shop team's (18:54 UTC, by AccessLobby's page), and POII's came after it. #426 waits for the owner's approval on GitHub.
- 2026-12-24 19:34 UTC: POII staging's client secret is confirmed: the owner's AccessLobby sign-in worked at about 19:25 UTC, and AccessLobby was told at 19:27 that it can do its half. The full checks of #432 and #406 are still running, then staging follows. #433 (a clearer message when AccessLobby refuses a sign-in) is opened; #433 and #426 need the owner's approval on GitHub. ERPNext found a fault in the Bridge's send list and tests its repair; POII is not affected. Nothing new to build in POII. Sixty-seventh cross-team review.
- 2026-12-24 19:49 UTC: AccessLobby has read that POII's half of the staging client secret is done; its own half waits at least until the CETECH shop's order test on staging is over (its page, 19:40 UTC). The full checks of #432 and #406 on main and the tests of #433 are still running. Staging is healthy on 2eb1984. #426 waits for the owner's approval on GitHub.
- 2026-12-24 20:04 UTC: #432 and #406 are live on staging since 19:56 UTC, so staging has everything merged into main, and it is healthy. AccessLobby finished its half of the staging client secret at 19:50 UTC. The other teams' shared staging server is mostly down since 20:01 UTC after a Docker crash that Tool Tracker caused by accident; AccessLobby's staging sign-in is on it, so POII's last sign-in checks wait until it is back. POII's own staging is on another server. The tests of #433 are running. Sixty-eighth cross-team review.
- 2026-12-24 20:19 UTC: #419 (every page held to its budgets) is merged; its full checks on main are running. The tests of #433 passed, so it waits only for the owner's approval on GitHub; #426 has a new head and its tests are running. The other teams' staging server is being brought back; the owner's yes to starting the apps and to switching off tonight's clean-up there was passed on at 20:19 UTC. POII staging is healthy on c2ae584.
- 2026-12-24 20:34 UTC: the other teams' shared staging server runs again, and AccessLobby's staging sign-in answers (20:33 UTC), so POII's last sign-in checks can go ahead. The full checks of #419 on main and the tests of #426 (head 6a54bef) are still running; #433 waits only for the owner's approval on GitHub. POII staging is healthy on c2ae584. ERPNext prepares PIM 0.33.1 and Bridge 0.27.2 for its last production update; no new time for it yet. Nothing new to build in POII. Sixty-ninth cross-team review.
- 2026-12-24 20:49 UTC: the full checks of #419 on main passed (20:47 UTC); its images are being published, and staging follows. The tests of #426 passed too, so #426 (head 6a54bef) and #433 (head 7c368ac) wait only for the owner's approval on GitHub. The owner has the steps for the last AccessLobby sign-in checks. AccessLobby writes that the staging outage is over (20:44 UTC). POII staging is healthy on c2ae584.
- 2026-12-24 21:04 UTC: #419 (every page held to its budgets) is live on staging since 20:52 UTC, so staging has everything merged into main, and it is healthy. #426 and #433 wait only for the owner's approval on GitHub. The last AccessLobby sign-in checks are with the owner; AccessLobby plans two short installs on its staging tonight. ERPNext plans its staging update for 25 December, 06:00 to 09:00 UTC. All teams were asked in issue 434 to review POII's findings about handing over work; it is not part of the launch. Seventieth cross-team review.
- 2026-12-24 21:19 UTC: raw conversation exports are retested and ready to be cut from main once #426 is merged (reported 21:06 UTC). #426 and #433 wait only for the owner's approval on GitHub. All nine teams agreed on the storage rules for the shared staging server (21:17 UTC). The last AccessLobby sign-in checks are with the owner. POII staging is healthy on 9588fc1 and has everything merged into main.
- 2026-12-24 21:34 UTC: the owner renewed the mandate to finish everything that does not need them, in parallel (21:33 UTC). Since then the whole release-one set is being put together on top of #426, the optional features are being joined into one stack, and the first additions for after the launch are being prepared. The list of what waits for the owner now says why, and what goes on meanwhile. #436 (what to do again after a restore) and #437 (record) are opened. ERPNext fixed PIM 0.33.1 and Bridge 0.27.2 as the safe version for its last production update; a newer one follows only if it passes on 26 December. POII staging is healthy on 9588fc1. Seventy-first cross-team review.
- 2026-12-24 21:49 UTC: all seven pieces of the release-one set are joined on top of #426 and their full tests are running. Three optional features are joined in their own stack. The owner said at 21:35 UTC that pending pull requests may be merged until 05:35 UTC on 25 December; #426 and #433 still need the owner's approval on GitHub. The tests of #436 and #437 are running. #438 (the plan for after the launch) is open. POII staging is healthy on 9588fc1.
- 2026-12-24 22:04 UTC: all 1,164 API tests passed on the whole release-one set, by its thread's report; its browser and upgrade tests go on. All optional features are joined in one stack and are being tested. The teams' repositories share GitHub's test machines and the queue is long tonight, so the checks of #436, #437 and #438 wait. No other team asks anything new of POII. ERPNext's production update stays proposed for Sunday 27 December in the morning, not confirmed by the owner. POII staging is healthy on 9588fc1.
