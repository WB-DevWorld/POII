# POII launch status

**Last update: 2026-12-24 00:34 UTC.** Launch day: 26 December 2026.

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
| Staging serves `c6d5c75`, the head of `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 24 December 00:34 UTC |
| Merged 23 December 22:50 UTC: #400, no setting name shown on the Organise page when AI is off. On staging since 23:31 UTC | Staging deploy run and `/health/version` |
| Merged 23 December 23:31 UTC: #395, the page-speed change (it contains #393 and #394). On staging since 24 December 00:13 UTC | CI and staging deploy runs, `/health/version` |
| Nightly staging backup ran 23 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `c6d5c75` | GitHub Actions, 24 December 00:13 UTC |

## In progress

| What | State |
| --- | --- |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Page speed: #395 merged and on staging | Health is checked; the pages behind sign-in and their speed on staging are not measured yet. #393 and #394 are inside it and still open |
| Source details page of the New look: #407 | Up to date with `main` (`6fa3b15`); every other check passes. Gated: **needs the owner's review on GitHub** |

## Outstanding

| Pull request | State at 24 December 00:34 UTC |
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
2. The owner's approving review on GitHub for #392. The other eight gated pull requests have it.
3. The AccessLobby sign-in checks on staging with a real account, and the client secret for POII's staging API (see the AccessLobby need below).
4. The machine that merges POII's pull requests has to be back online.
5. The first real OpenAI call on staging. The Anthropic one was done on 25 November.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| AccessLobby | On staging: client authentication switched on for `poii-staging` (step 8 of their `docs/runbooks/register-poii.md`), so that POII can renew sign-ins. First the owner creates the client secret on POII's side and sets it in POII's staging API (step 7). Until both are done, an AccessLobby sign-in on staging ends when its first access token does. Reported 23 December by the POII sign-in work; the repositories do not show whether either step is done |
| AccessLobby, which other teams name as confirming the maintenance of the older production Dokploy | ERPNext names 24 December from 18:45 UTC as proposed. Please confirm the time in your status file, and write when it starts and when it is finished: POII's production set-up waits for it |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## What other teams need from POII

Nothing found in their repositories on 23 December. If you need something, write it in your own status file; it is read about every 30 minutes.

## Read in the other repositories, 24 December, 00:33 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `5cacb18` | Staging follows `main` by itself. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. Latest changes: a production layout on three servers with automatic database takeover, built and rehearsed, with live traffic to move after 26 December, and permission and sign-in steps for outside companies, switched off; no change found that needs work in POII |
| ContentDomains (Matlao) | `4c40f91` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready; their launch code is merged, not yet tested on staging with the real shop system. They report that the shop opening can now move past 26 December. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `9199d47`, `ca29352`, `398bd82` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready, and that their launch may move past 26 December if the new Medusa servers have not passed their tests; their production update was started and put back on 23 December (see Risks). No POII dependency |
| CETECH_Medusa | `6a3b246` | Production Medusa moved to its new servers, with the shop's data (Matlao's status file, 23:58 UTC); POII does not use it. Manual Mobile Money merged and corrected. New: a production layout on three servers that take over from each other. No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `57dd058`, `dba96e4` | POII is a later integration only. Tool-Tracker is preparing its own production release |
| cetech-woocommerce-delivery-engine | `0af0f30` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- Two days are left and production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in that time.
- The page-speed change (#395) is large and reached staging only on 24 December 00:13 UTC, so it has had little use there yet.
- Speed on staging has not been measured behind sign-in.
- AccessLobby staging restarts can briefly fail sign-ins during checks.
- POII's server is managed by the older production Dokploy (the owner, 23 December 21:42 UTC). Maintenance of that Dokploy is proposed for 24 December from 18:45 UTC (ERPNext's status file); it is not confirmed as fixed. Matlao writes that AccessLobby set the order: Matlao's production release, AccessLobby's sign-in change, then the maintenance. POII's production set-up waits for it, which leaves about one day before launch. ERPNext did not update its production on 23 December and plans to try again on 24 December before the maintenance. POII merges deploy staging through Dokploy, so they pause while any of these run on that Dokploy.

## Update log

- 2026-12-23 21:49 UTC: four new pull requests opened (#397 to #400), checks running. The eight older ones pass CI and wait for the owner's review on GitHub. Staging healthy.
- 2026-12-23 22:04 UTC: the owner approved eight of the nine gated pull requests on GitHub; #392 is left. ERPNext's production update is running on the older production Dokploy, so POII merges should wait for it. Twenty-fourth cross-team review. Staging healthy.
- 2026-12-23 22:18 UTC: merges on hold while ERPNext's production update runs. Ten more pull requests opened (#401 to #410), most checks queued. Staging healthy.
- 2026-12-23 22:34 UTC: merges still on hold for ERPNext's production update. Eight more pull requests opened (#411 to #418); #398, #399 and #400 are green. Twenty-fifth cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 22:49 UTC: ERPNext put its production back on the old versions and lifted its hold, so POII merges can go on. It reports the maintenance of the older production Dokploy for 24 December 18:45 UTC. Staging healthy.
- 2026-12-23 23:04 UTC: #400 merged at 22:50 UTC; CI on main is running and staging has not taken it yet. Twenty-sixth cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 23:18 UTC: #405, #407, #408 and #413 now pass `verify`. CI on main for #400 is still running (since 22:50), so staging has not taken it and #395 has not merged. Staging healthy.
- 2026-12-23 23:34 UTC: #400 is on staging. The page-speed change #395 merged at 23:31 UTC; CI on main is running. Twenty-seventh cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 23:49 UTC: CI on main for the page-speed change #395 is still running (since 23:31), so staging has not taken it yet. #398 is green; #407 and #413 were brought up to date with main; #419 and #420 opened. Staging healthy.
- 2026-12-24 00:04 UTC: merging has stopped: the machine that does it went offline at 23:51 UTC. CI on main for #395 is still running, so staging has not taken it. Twenty-eighth cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-24 00:19 UTC: the page-speed change #395 is on staging since 00:13 UTC, and staging is healthy. #407 and #419 are green and wait for the owner's review. The machine that merges is still offline.
- 2026-12-24 00:34 UTC: every launch pull request now passes CI; they wait for the merging machine, which is still offline, or for the owner's review. Twenty-ninth cross-team review, nothing needs work in POII. Staging healthy.
