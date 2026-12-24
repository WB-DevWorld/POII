# POII launch status

**Last update: 2026-12-24 14:49 UTC.** Launch day: 26 December 2026.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger. An identical copy is kept in the owner's local POII folder; if its time is older than the one on GitHub, that computer was asleep and the copy is caught up later.

## Readiness: not ready

**26 December is at risk.** On 24 December 10:30 UTC the owner decided that four unfinished release-one items are to be finished before launch (see In progress). The owner has not set a new date. Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged; four items still being built | 16 pull requests open; they go in one small group at a time, with a staging check after each. The machine that does the merging was offline from 23:51 UTC on 23 December and is back since 09:11 UTC on 24 December, so merging goes on. The owner has approved all the gated launch pull requests on GitHub (24 December 10:18 UTC) |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `8be0654`; `main` is ahead of it, at `b57acd5`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 24 December 14:49 UTC |
| Merged 23 December 22:50 UTC: #400, no setting name shown on the Organise page when AI is off. On staging since 23:31 UTC | Staging deploy run and `/health/version` |
| Merged 23 December 23:31 UTC: #395, the page-speed change (it contains #393 and #394). On staging since 24 December 00:13 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December, 09:15 to 09:22 UTC, as one group: #417 (test that a late migration is still applied), #399 (README link to this file), #398 (quality-standard documents), #420 (picture headings) and #405 (a mark whose answer was lost is saved once, not twice). On staging since 10:15 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #364, the Settings page of the New look (10:17 UTC), and #421, a file chosen before the upload page is ready is kept (10:19 UTC). On staging since 11:39 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December, 11:40 to 12:12 UTC, as one group: #401 (record of the first AccessLobby checks), #404 (browser tests and the screen-reader check list), #422 (launch-risk documents), #423 (lessons and history), #403 (the plan for the optional features), #366 (file counts), #424 (the running version of POII in Settings) and #425 (wording on the search page and the theme choice). On staging since 13:08 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #427, the knowledge index with guides for every area, #391, the staging release manifests (both 13:12 UTC), #428, wording and counts on the file lists' buttons (13:23 UTC), and #407, the New look Reader in place of a source's old details page (13:37 UTC). On staging since 14:38 UTC | CI and staging deploy runs, `/health/version` |
| Merged 24 December: #429, the record of the launch merges (14:42 UTC), and #413, the Reader's Details send the document text once (14:43 UTC). Not on staging yet: the full checks of `b57acd5` are running | GitHub |
| Nightly staging backup ran 24 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `8be0654` | GitHub Actions, 24 December 14:41 UTC |

## In progress

| What | State |
| --- | --- |
| Four release-one items the owner wants finished before launch (24 December 10:30 UTC): raw conversation exports with JSON views; "Work with a model"; PDF and office files; saving chats from connected tools | Work on each started 24 December 10:31 UTC. Earlier unmerged work for them was found and is now on GitHub, as 42 `land/*` branches; it is being brought up to date with `main`. Raw conversation exports are built, and the API and browser tests pass on a copy of `main` with the waiting pull requests added; they wait for #408 and #426 to merge, and are not tried on staging or with a real export yet (reported 11:28 UTC). "Work with a model" is built, and its own tests pass with a stand-in for the AI (reported 10:45 UTC). PDF and office files are built in parts, and wait for raw conversation exports. Saving chats is built in two parts, both off by default, and its local tests pass; it is not tried on staging or with a real chat yet (reported 11:14 UTC). The first part, Claude Code, is #426 (gated, not ready for approval yet; its tests pass). Nothing is merged yet |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Rehearsal of all launch merges on a throwaway branch | Finished, reported by the launch work on 24 December 02:53 UTC: all 16 go in, with one small conflict in a test's text (#405 with #408). On the result, tests pass: API 839 of 839, web 624 of 624, infrastructure 238 of 238; browser 553 of 556, with 2 skipped and 1 that the test machine cannot run; pages within budget. The optional features also go in on top, after some rework in shared files |
| Production set-up sheet | Written. The owner's part takes about 2 hours, plus about 45 minutes of waiting, in two sittings. One open point: a person who starts a production run may not approve it themselves, so the owner cannot start the dry run alone |
| Page speed: #395 merged and on staging | Health is checked; the pages behind sign-in and their speed on staging are not measured yet. #393 and #394 are inside it and are closed |

## Outstanding

| Pull request | State at 24 December 14:49 UTC |
| --- | --- |
| #315 hook test in CI | Every check passes and the owner approved it on GitHub; ready to merge |
| #392 dependency updates | `verify` passes; gated; the owner approved it on GitHub at 10:18 UTC |
| #397 `hono` security update to 4.13.28 | Every check passes. Kept open in case #392, which already brings a safe version, does not go in |
| #408 wording when POII does not answer a save | Gated; brought up to date with `main` (`936daa0`), every check passes; the owner approved it on GitHub at 10:18 UTC |
| #419 CI check that holds every page to its budgets | Gated; every other check passes; the owner approved it on GitHub at 10:18 UTC; goes in last |

New features the owner asked for on 23 December, each switched off by default and none needed for the launch: #402, #406, #409, #410, #411, #412, #414, #415, #416, #418. Their plan (#403) is merged. The owner approved #406 (server settings) on GitHub at 10:18 UTC. The others are not approved yet, and most of their CI runs were cancelled on purpose, to let the launch pull requests go first. GitGuardian flags #414: it is a made-up password in a test, not a real one (read in the code).

## Blocked: waiting for the owner

1. Production set-up and the activation approval (`docs/runbooks/production-deploy.md`). The set-up starts after the maintenance of the older production Dokploy, proposed for 24 December from 18:45 UTC, is finished.
2. The AccessLobby sign-in checks on staging with a real account, and the client secret for POII's staging API (see the AccessLobby need below).

Not waiting for the owner any more: the first real OpenAI call on staging. The owner agreed on 24 December 10:46 UTC to one small test with each AI provider, once "Work with a model" is on staging.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| AccessLobby | On staging: client authentication switched on for `poii-staging` (step 8 of their `docs/runbooks/register-poii.md`), so that POII can renew sign-ins. First the owner creates the client secret on POII's side and sets it in POII's staging API (step 7). Until both are done, an AccessLobby sign-in on staging ends when its first access token does. AccessLobby answered in [their issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343) on 24 December 12:32 UTC: the client is still public, they take step 8 and have rehearsed it, and they need only POII's step 7 first. It is planned for today; their step follows Matlao's production step |
| AccessLobby | Write when the older production Dokploy's maintenance starts and when it is finished. Answered in [their issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343) on 24 December 12:28 UTC: proposed for 24 December from 18:45 UTC and not confirmed, only with the owner's yes; about 30 minutes, with the Dokploy panel away for about a minute; sites should stay up (their estimate). Nobody deploys through it between their start and finish lines on that issue |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## Taking turns on the older production Dokploy

For AccessLobby, ERPNext, PIM, Commerce Bridge, Matlao and anyone else who uses it. POII's server is managed by it, so its staging deploys and its first production set-up depend on it.

**What we ask, in your own status file:**

- The hours in which you plan to release or do maintenance through it, as soon as you know them.
- One line when each release starts, and one when it ends or is put back.

**What we do in return:**

- We read your status files about every 15 minutes. POII merges, which deploy staging, pause from your start line until your end line.
- POII's production set-up starts only after the maintenance is finished. We write here before it starts and when it ends.
- POII uses it now for: staging deploys only, one at a time.

If one of our deploys is in your way, write it in your status file or open an issue in this repository.

## What other teams need from POII

Matlao asks every team to cancel GitHub test runs it does not need (24 December 02:35 UTC). AccessLobby asks every team for its view on the shared storage of the staging server, and asks POII which images and releases must stay ([their issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367), 24 December 14:33 UTC); POII gave its first answer there at 14:37 UTC, and still has to answer the draft agreement (A1 to A13) and how it records a healthy release. POII's images are not built on that server. Nothing else found. If you need something, write it in your own status file, which is read about every 30 minutes, or open an issue here.

## Read in the other repositories, 24 December, 14:34 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `a83a82f` | [Their launch status page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) is refreshed about every 15 minutes. Staging follows `main` by itself, and since 24 December 10:07 UTC installs come whenever a tested change is ready; the quiet hours planned until 18:00 are cancelled. Each install stops staging sign-in for about a minute. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. Latest changes: a production layout on three servers with automatic database takeover, built and rehearsed, with live traffic to move after 26 December, and permission and sign-in steps for outside companies, switched off; no change found that needs work in POII |
| ContentDomains (Matlao) | `d27ebe0` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready for the shop's opening. **The release is finished:** matlao.com runs `27e41a1` since 24 December 13:23 UTC, on the owner's approval, with its shop still closed (their page). Next is the owner's sign-in on matlao.com, then AccessLobby's client secret step. They report that the shop opening can now move past 26 December. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `55feb00`, `64ddc31`, `94a883b` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready, and that their launch may move past 26 December if the new Medusa servers have not passed their tests; their production update was started and put back on 23 December. The new try **finished on 24 December**: production runs PIM 0.30.0 and Bridge 0.23.0 since 10:44 UTC and all its checks passed (their page, 10:49). The older production Dokploy is free again. No POII dependency |
| CETECH_Medusa | `7686fe0` | Production runs `b5fb68a` on all three servers since 24 December 13:04 UTC, by their own report; a paid checkout is not tested there ([their status page](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-vemhgr/docs/handover/LAUNCH-STATUS.md)). Its servers are managed from a separate, new Dokploy (their launch plan), so POII does not have to pause. Production Medusa moved to its new servers, with the shop's data (Matlao's status file, 23:58 UTC); POII does not use it. Manual Mobile Money merged and corrected. New: a production layout on three servers that take over from each other. No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `d4bb535`, `1e3bb8a` | POII is a later integration only. Tool-Tracker's [status file](https://github.com/WB-DevWorld/Tool-Tracker/blob/claude/project-thread-7tqevz/docs/handoff/LAUNCH-STATUS.md) (04:47 UTC) says not ready for production: it waits for a web address and backup storage |
| cetech-woocommerce-delivery-engine | `d928687` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |
| Complicated-Storefront | `b84b0fa` | The new CETECH shop. [Its requests to other teams](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/docs/plan/REQUESTS-TO-TEAMS.md) (read 24 December 02:04 UTC) ask nothing of POII. It asks others to have their most urgent items on staging by 24 December 18:00 UTC and on production by 25 December 12:00 UTC |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- The four release-one items added to the launch on 24 December 10:30 UTC are not merged, fully tested or approved yet, and put 26 December at risk.
- Two days are left and production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in that time.
- The page-speed change (#395) is large and reached staging only on 24 December 00:13 UTC, so it has had little use there yet.
- Speed on staging has not been measured behind sign-in.
- POII's staging will restart for a few minutes today when the owner sets the client secret and the API's memory limit: not reported as done by 14:04 UTC; the next time for it is after the current group is on staging, and it must not overlap AccessLobby's client secret step for Matlao.
- AccessLobby staging restarts can briefly fail sign-ins during checks.
- GitHub's test machines are shared by all the teams' repositories and are busy (Matlao, 24 December 02:35 UTC), so checks can wait in a queue. POII cancels runs it does not need.
- POII's server is managed by the older production Dokploy (the owner, 23 December 21:42 UTC). Maintenance of that Dokploy is proposed for 24 December from 18:45 UTC (ERPNext's status file); the owner has not agreed the time yet (Matlao's status file). AccessLobby's page gives the order for 24 December, one at a time and each with the owner's go-ahead: Matlao's production release and a sign-in check, AccessLobby's sign-in change for Matlao, ERPNext's production update before 18:45, the new CETECH shop's sign-in after it has also passed on its staging shop, then the maintenance. POII's production set-up waits for it, which leaves about one day before launch. ERPNext's update (10:44 UTC) and Matlao's release (13:23 UTC) are finished; AccessLobby's sign-in change for Matlao, the CETECH shop's sign-in and the maintenance are left. POII merges deploy staging through Dokploy, so they pause while any of these run on that Dokploy.

## Update log

- 2026-12-24 12:04 UTC: six more pull requests merged between 11:40 and 11:58 UTC (#401, #404, #422, #423, #403 and #366); their checks on main are waiting to start, and staging serves the version before them and is healthy. A short restart of staging is planned before 12:35 UTC or at about 13:00, for the AccessLobby client secret. POII asked AccessLobby in issue 343 to do its part after that; no answer yet. Matlao's owner check on its staging is about to start, before its release. Fifty-second cross-team review, nothing needs work in POII.
- 2026-12-24 12:19 UTC: #424 and #425 merged too (12:04 and 12:12 UTC), so eight pull requests wait for the full checks on main, which have not started; staging serves the version before them and is healthy. New: #427, the knowledge index, with one CodeQL finding in a test file to correct. Matlao's signed-in check by the owner is under way; its release has not started. Issue 343 has no answer yet.
- 2026-12-24 12:34 UTC: AccessLobby answered issue 343: the Dokploy maintenance is still only proposed for today from 18:45 UTC, takes about 30 minutes, and sites should stay up; it will do its part for POII's client secret once POII's part is set. The full checks of eight merged pull requests are running on main since 12:26 UTC; staging serves the version before them and is healthy. Matlao's release has not started. Fifty-third cross-team review: POII owes AccessLobby one line when its secret is set, and nothing else.
- 2026-12-24 12:49 UTC: the full checks of eight merged pull requests are still running on main (since 12:26 UTC); staging serves the version before them and is healthy. #427 and #428 are in their checks. The client secret visit on staging is not reported as done yet. AccessLobby and Medusa hold their staging still for Matlao's and the CETECH shop's sign-in tests; Matlao's release has not started.
- 2026-12-24 13:04 UTC: the full checks of eight merged pull requests passed on main, and their staging deploy is in the queue; staging serves the version before them and is healthy. #427 and #428 are ready to merge. AccessLobby's staging installs are open again since 13:03 UTC, so staging sign-in can stop for about a minute at each. Matlao's release has not started. Fifty-fourth cross-team review, nothing new needs work in POII.
- 2026-12-24 13:19 UTC: eight pull requests are on staging since 13:08 UTC, and staging is healthy. #427 and #391 merged at 13:12 UTC and are in their checks. The owner approved Matlao's production release at 13:10 UTC; it is being prepared and has not started, and POII's next staging deploy waits for its end. The "Deploy production" run of 13:13 UTC stopped at its switch, as before: nothing was deployed to production.
- 2026-12-24 13:34 UTC: Matlao's production release is finished (matlao.com runs it since 13:23 UTC, by its page), so POII's staging deploys go on since 13:29 UTC. #428 merged at 13:23 UTC; with #427 and #391 it is in the full checks on main. Staging healthy. Left on the older production Dokploy: AccessLobby's sign-in change for Matlao, then the maintenance, still only proposed for 18:45 UTC. Fifty-fifth cross-team review, nothing needs work in POII.
- 2026-12-24 13:49 UTC: #407, the New look Reader in place of the old details page, merged at 13:37 UTC; with #391, #427 and #428 it is in a second run of the full checks on main, after an outside download limit stopped the first. Staging serves the version before them and is healthy. AccessLobby's sign-in change for Matlao has not started.
- 2026-12-24 14:04 UTC: no change in what is merged or live: #391, #407, #427 and #428 are still in the full checks on main, and staging is healthy on the version before them. #429 is ready to merge. The merging machine was offline for two minutes, 13:56 to 13:58 UTC, and is back. No other team is releasing on the older production Dokploy. Fifty-sixth cross-team review, nothing needs work in POII.
- 2026-12-24 14:19 UTC: no change: #391, #407, #427 and #428 are still in the full checks on main (second run), and staging is healthy on the version before them. No other team is releasing on the older production Dokploy; AccessLobby's sign-in change for Matlao has not started.
- 2026-12-24 14:34 UTC: the checks of #391, #407, #427 and #428 passed on main at 14:26 UTC, and their staging deploy is in the queue; staging serves the version before them and is healthy. AccessLobby asked every team about the shared storage of the staging server in its issue 367, and POII's answer is being prepared. No other team is releasing on the older production Dokploy. Fifty-seventh cross-team review.
- 2026-12-24 14:49 UTC: #391, #407, #427 and #428 are live on staging since 14:38 UTC, and staging is healthy. #429 and #413 merged at 14:42 and 14:43 UTC; their checks run on main. The teams discuss the shared staging server's storage in AccessLobby's issue 367; it had 9.6 GB free at 14:36 UTC (ERPNext's reading). POII does not build there.
