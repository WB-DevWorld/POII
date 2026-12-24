# POII launch status

**Last update: 2026-12-24 05:34 UTC.** Launch day: 26 December 2026.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger.

## Readiness: not ready

Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged | 30 pull requests open; they go in one at a time, with a staging check after each. The machine that does the merging went offline at 23:51 UTC on 23 December, so merging has stopped until it is back. Merged this evening: #400 and the page-speed change #395. #392 and the newer gated ones still need the owner's review on GitHub |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `c6d5c75`, the head of `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 24 December 05:34 UTC |
| Merged 23 December 22:50 UTC: #400, no setting name shown on the Organise page when AI is off. On staging since 23:31 UTC | Staging deploy run and `/health/version` |
| Merged 23 December 23:31 UTC: #395, the page-speed change (it contains #393 and #394). On staging since 24 December 00:13 UTC | CI and staging deploy runs, `/health/version` |
| Nightly staging backup ran 24 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `c6d5c75` | GitHub Actions, 24 December 00:13 UTC |

## In progress

| What | State |
| --- | --- |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Rehearsal of all launch merges on a throwaway branch | Finished, reported by the launch work on 24 December 02:53 UTC: all 16 go in, with one small conflict in a test's text (#405 with #408). On the result, tests pass: API 839 of 839, web 624 of 624, infrastructure 238 of 238; browser 553 of 556, with 2 skipped and 1 that the test machine cannot run; pages within budget. The optional features also go in on top, after some rework in shared files |
| Production set-up sheet | Written. The owner's part takes about 2 hours, plus about 45 minutes of waiting, in two sittings. One open point: a person who starts a production run may not approve it themselves, so the owner cannot start the dry run alone |
| Page speed: #395 merged and on staging | Health is checked; the pages behind sign-in and their speed on staging are not measured yet. #393 and #394 are inside it and still open |
| Source details page of the New look: #407 | Up to date with `main` (`6fa3b15`); every other check passes. Gated: **needs the owner's review on GitHub** |

## Outstanding

| Pull request | State at 24 December 05:34 UTC |
| --- | --- |
| #364 Settings page; #366 file counts; #315 hook test in CI; #391 staging release manifests | Every check passes and the owner approved them on GitHub; ready to merge |
| #392 dependency updates | `verify` passes; gated, **waits for the owner's review on GitHub** |
| #399 README link to this file | Routine; every check passes; ready to merge |
| #398 quality-standard documents | Routine; every check passes; ready to merge |
| #401 record of the first AccessLobby checks; #404 browser tests | Routine; checks passed, but both now conflict with `main` and wait for #398 |
| #417 test that a late migration is still applied | Routine; every check passes; ready to merge |
| #397 `hono` security update to 4.13.28 | Every check passes. Kept open in case #392, which already brings a safe version, does not go in |
| #405 a passage marked again after a lost answer is saved once, not twice | Routine; every check passes; ready to merge, next in the order |
| #408 wording when POII does not answer a save | Gated; goes in after #405 and needs the owner's review on GitHub; every other check passes |
| #413 the Reader's Details no longer send the document text twice (that view was over the 150 KB page budget, about 160 KB) | Gated; brought up to date with `main` (`3daf88b`); every other check passes; needs the owner's review on GitHub |
| #419 CI check that holds every page to its budgets | Gated; every other check passes; needs the owner's review on GitHub; goes in last |
| #420 headings of the current picture say their count apart from the words | Routine; every check passes; ready to merge |

New features the owner asked for on 23 December, each switched off by default and none needed for the launch: #402, #403, #406, #409, #410, #411, #412, #414, #415, #416, #418. They are gated drafts, not approved yet, and most of their CI runs were cancelled on purpose, to let the launch pull requests go first. GitGuardian flags #414: it is a made-up password in a test, not a real one (read in the code).

## Blocked: waiting for the owner

1. Production set-up and the activation approval (`docs/runbooks/production-deploy.md`). The set-up starts after the maintenance of the older production Dokploy, proposed for 24 December from 18:45 UTC, is finished.
2. The owner's approving review on GitHub for #392, #403, #406, #407, #413 and #419. #408 needs it too, after #405 is in. Eight others already have it.
3. The AccessLobby sign-in checks on staging with a real account, and the client secret for POII's staging API (see the AccessLobby need below).
4. The machine that merges POII's pull requests has to be back online.
5. The first real OpenAI call on staging. The Anthropic one was done on 25 November.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| AccessLobby | On staging: client authentication switched on for `poii-staging` (step 8 of their `docs/runbooks/register-poii.md`), so that POII can renew sign-ins. First the owner creates the client secret on POII's side and sets it in POII's staging API (step 7). Until both are done, an AccessLobby sign-in on staging ends when its first access token does. Reported 23 December by the POII sign-in work; the repositories do not show whether either step is done |
| AccessLobby | Confirm the time of the older production Dokploy's maintenance, and write when it starts and when it is finished (see the next section). Asked in [their issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343). Their [launch status page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) answers part of it: proposed for 24 December from 18:45 UTC, only with the owner's yes, and the page will say so before it starts. Still open: how long it takes and what it does to POII's staging |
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

Matlao asks every team to cancel GitHub test runs it does not need (24 December 02:35 UTC). Nothing else found. If you need something, write it in your own status file, which is read about every 30 minutes, or open an issue here.

## Read in the other repositories, 24 December, 05:34 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `c574630` | [Their launch status page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) is refreshed about every 15 minutes. Staging follows `main` by itself, with merges until 10:19 UTC on 24 December and then a planned pause until 18:00; each install can stop staging sign-in for a minute or two. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. Latest changes: a production layout on three servers with automatic database takeover, built and rehearsed, with live traffic to move after 26 December, and permission and sign-in steps for outside companies, switched off; no change found that needs work in POII |
| ContentDomains (Matlao) | `1a75fea` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready; their release commit is now `27e41a1`, and its rehearsal on the production server passed. The release has not started and waits for the owner (their log, 24 December 04:47 UTC). They report that the shop opening can now move past 26 December. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `3f642f8`, `20d1bf0`, `68d89fc` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready, and that their launch may move past 26 December if the new Medusa servers have not passed their tests; their production update was started and put back on 23 December. The new versions (PIM 0.30.0, Bridge 0.23.0) are now tested, rehearsed and loaded on the servers, and the update waits for the owner's word (their log, 24 December 03:59 UTC). No POII dependency |
| CETECH_Medusa | `ca288fa` | Production Medusa moved to its new servers, with the shop's data (Matlao's status file, 23:58 UTC); POII does not use it. Manual Mobile Money merged and corrected. New: a production layout on three servers that take over from each other. No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `1fc50fe`, `15dbeb9` | POII is a later integration only. Tool-Tracker's [status file](https://github.com/WB-DevWorld/Tool-Tracker/blob/claude/project-thread-7tqevz/docs/handoff/LAUNCH-STATUS.md) (04:47 UTC) says not ready for production: it waits for a web address and backup storage |
| cetech-woocommerce-delivery-engine | `0af0f30` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |
| Complicated-Storefront | `242b265` | The new CETECH shop. [Its requests to other teams](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/docs/plan/REQUESTS-TO-TEAMS.md) (read 24 December 02:04 UTC) ask nothing of POII. It asks others to have their most urgent items on staging by 24 December 18:00 UTC and on production by 25 December 12:00 UTC |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- Two days are left and production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in that time.
- The page-speed change (#395) is large and reached staging only on 24 December 00:13 UTC, so it has had little use there yet.
- Speed on staging has not been measured behind sign-in.
- AccessLobby staging restarts can briefly fail sign-ins during checks.
- GitHub's test machines are shared by all the teams' repositories and are busy (Matlao, 24 December 02:35 UTC), so checks can wait in a queue. POII has none running or queued now, and cancels runs it does not need.
- POII's server is managed by the older production Dokploy (the owner, 23 December 21:42 UTC). Maintenance of that Dokploy is proposed for 24 December from 18:45 UTC (ERPNext's status file); the owner has not agreed the time yet (Matlao's status file). AccessLobby's page gives the order for 24 December, one at a time and each with the owner's go-ahead: Matlao's production release and a sign-in check, AccessLobby's sign-in change for Matlao, ERPNext's production update before 18:45, the new CETECH shop's sign-in in a free gap, then the maintenance. POII's production set-up waits for it, which leaves about one day before launch. ERPNext did not update its production on 23 December; its new try is ready and waits for the owner's word (24 December 03:59 UTC). It also goes through this Dokploy. POII merges deploy staging through Dokploy, so they pause while any of these run on that Dokploy.

## Update log

- 2026-12-24 03:04 UTC: the rehearsal of all launch merges passed, and the production set-up sheet is written. The merging machine is still offline. Thirty-fourth cross-team review, nothing needs work in POII; AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 03:19 UTC: last night's staging backup (03:15 UTC) succeeded. No change in POII's pull requests; the merging machine is still offline. No other team has started a production release. AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 03:34 UTC: Matlao reports its production release is rehearsed and waits only for the owner's check and approval; it has not started. No change in POII's pull requests; the merging machine is still offline. Thirty-fifth cross-team review, nothing needs work in POII; AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 03:49 UTC: no change in POII's pull requests; the merging machine is still offline. No other team has started a production release. The Storefront team merged its staging and production release set-up; which Dokploy will run its production is not written there. AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 04:04 UTC: ERPNext, PIM and Bridge report their production update is ready and waits for the owner's word, as Matlao's release does; neither has started. No change in POII's pull requests; the merging machine is still offline. Thirty-sixth cross-team review, nothing needs work in POII; AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 04:19 UTC: no change in POII's pull requests; the merging machine is still offline. Matlao's release and ERPNext's production update still wait for the owner; neither has started. AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 04:34 UTC: Matlao is rehearsing a newer commit for its production release, which has not started; ERPNext's production update still waits for the owner's word. No change in POII's pull requests; the merging machine is still offline. Thirty-seventh cross-team review, nothing needs work in POII; AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 04:49 UTC: Matlao's newer release commit passed its rehearsal; its release and ERPNext's production update both wait for the owner, and neither has started. No change in POII's pull requests; the merging machine is still offline. AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 05:04 UTC: Matlao reports that its own, ERPNext's and Medusa's production updates are all ready and wait for the owner; none has started. No change in POII's pull requests; the merging machine is still offline. Thirty-eighth cross-team review, nothing needs work in POII; AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 05:19 UTC: no change in POII's pull requests; the merging machine is still offline. No other team has started a production release. Tool-Tracker's status file is now linked here. AccessLobby has not answered yet. Staging healthy.
- 2026-12-24 05:19 UTC: AccessLobby's launch status page was found on its own branch and is now read every 15 minutes; it gives the order of work on the production server for today. The Dokploy maintenance stays proposed for 18:45 UTC, waiting for the owner's yes. Staging healthy.
- 2026-12-24 05:34 UTC: no other team has started a production release, and all of them still wait for the owner. No change in POII's pull requests; the merging machine is still offline. Thirty-ninth cross-team review, nothing needs work in POII; issue 343 has no answer yet. Staging healthy.
