# POII launch status

**Last update: 2026-12-23 21:49 UTC.** Launch day: 26 December 2026.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger.

## Readiness: not ready

Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged | 8 pull requests open, none in conflict with `main`; CI `verify` passes on all 8; all wait for the owner's approval |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `831d45c`, the head of `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 23 December 21:49 UTC |
| Nightly staging backup ran 23 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `831d45c` | GitHub Actions, 22 December 22:50 UTC |

## In progress

| What | State |
| --- | --- |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Page speed, part 1: #393 | Up to date with `main` (`7b429d8`) and CI `verify` passed. Gated: **ready for the owner's approval** |
| Page speed, part 2: #394 | Up to date with `main`, sign-in fault fixed (`3b99897`); CI `verify` passed, seen 14:03 UTC. Gated: waits for the owner's approval, after #393 |
| Page speed, part 3: #395 | Up to date with `main` and the fix from #394 (`0931132`); CI `verify` passed, seen 13:48 UTC. Gated: waits for the owner's approval, after #393 and #394 |
| Source details page of the New look: old links lead to the Reader | Being built and tested on its own branch; no pull request yet |

## Outstanding

| Pull request | State at 23 December 21:49 UTC |
| --- | --- |
| #364 Settings page; #366 file counts; #315 hook test in CI | `verify` passes; wait for the owner's approval (earlier approvals were dismissed) |
| #391 staging release manifests | `verify` passes; waits for the owner's approval |
| #392 dependency updates | `verify` passes; labelled gated, waits for the owner's approval |
| #397 `hono` security update to 4.13.28; #398 quality-standard documents; #399 README link to this file | Opened 23 December, routine; `verify` is running. Routine pull requests merge by themselves when every check passes |
| #400 no setting name shown on the Organise page when AI is off | Opened 23 December, gated; `verify` is running, then it waits for the owner's review |

A branch that records the first AccessLobby checks on staging (`claude/accesslobby-staging-record`) waits for its pull request.

## Blocked: waiting for the owner

1. Production set-up and the activation approval (`docs/runbooks/production-deploy.md`). The set-up starts after the planned maintenance of the older production Dokploy is finished.
2. The owner's approving review on GitHub for each gated pull request above. The owner approved the first eight in chat on 23 December; the release policy also requires the review on GitHub. #393 comes first of the page-speed three.
3. The AccessLobby sign-in checks on staging with a real account, and the client secret for POII's staging API (see the AccessLobby need below).
4. The first real OpenAI call on staging. The Anthropic one was done on 25 November.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| AccessLobby | On staging: client authentication switched on for `poii-staging` (step 8 of their `docs/runbooks/register-poii.md`), so that POII can renew sign-ins. First the owner creates the client secret on POII's side and sets it in POII's staging API (step 7). Until both are done, an AccessLobby sign-in on staging ends when its first access token does. Reported 23 December by the POII sign-in work; the repositories do not show whether either step is done |
| AccessLobby, which other teams name as confirming the maintenance of the older production Dokploy | Write in your status file when it is planned, when it starts and when it is finished: POII's production set-up waits for it |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## What other teams need from POII

Nothing found in their repositories on 23 December. If you need something, write it in your own status file; it is read about every 30 minutes.

## Read in the other repositories, 23 December, 21:33 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `c26600f` | Staging follows `main` by itself. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. Latest changes: a production layout on three servers with automatic database takeover, built and rehearsed, with live traffic to move after 26 December, and permission and sign-in steps for outside companies, switched off; no change found that needs work in POII |
| ContentDomains (Matlao) | `4c40f91` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready; their launch code is merged, not yet tested on staging with the real shop system. They report that the shop opening can now move past 26 December. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `2ae1018`, `d88baa9`, `918c6cf` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready, and that their launch may move past 26 December if the new Medusa servers have not passed their tests; their production update waits for a time with the owner. No POII dependency |
| CETECH_Medusa | `3469d6b` | Manual Mobile Money merged and corrected. No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `7ed83cb`, `1caae6b` | POII is a later integration only. Tool-Tracker is preparing its own production release |
| cetech-woocommerce-delivery-engine | `0af0f30` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- Three days are left and production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in that time.
- The three page-speed pull requests must be approved and merged one after another.
- Speed on staging has not been measured behind sign-in.
- AccessLobby staging restarts can briefly fail sign-ins during checks.
- POII's server is managed by the older production Dokploy (the owner, 23 December 21:42 UTC). Maintenance of that Dokploy is planned, and the ERPNext and Matlao teams hold their production updates for it. POII's production set-up waits for it too, which shortens the time left. No fixed time was found. The ERPNext team proposed at 21:39 UTC on 23 December that its own update goes first that night, with the Dokploy update straight after; the owner's answer is not known here. POII merges deploy staging through Dokploy, so they should not run during the maintenance either.

## Update log

- 2026-12-23 19:48 UTC: no change: all eight open pull requests pass CI and wait for approval. Staging healthy.
- 2026-12-23 20:03 UTC: no change in POII. Twentieth cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 20:18 UTC: no change: all eight open pull requests pass CI and wait for approval. Staging healthy.
- 2026-12-23 20:33 UTC: no change in POII. Twenty-first cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 20:48 UTC: no change: all eight open pull requests pass CI and wait for approval. Staging healthy.
- 2026-12-23 21:04 UTC: no change in POII. Twenty-second cross-team review, nothing needs work in POII. Staging healthy.
- 2026-12-23 21:18 UTC: no change: all eight open pull requests pass CI and wait for approval. Staging healthy.
- 2026-12-23 21:34 UTC: no change in POII. Twenty-third cross-team review, nothing needs work in POII; the shop teams report their launch may move past 26 December. Staging healthy.
- 2026-12-23 21:43 UTC: the owner confirmed that POII's server is managed by the older production Dokploy, so POII's production set-up waits for its planned maintenance.
- 2026-12-23 21:47 UTC: the owner approved all eight open pull requests in chat; each still needs the owner's review on GitHub before it can merge. All pass CI.
- 2026-12-23 21:48 UTC: added the need for a client secret on staging, so that AccessLobby sign-ins can renew.
- 2026-12-23 21:49 UTC: four new pull requests opened (#397 to #400), checks running. The eight older ones pass CI and wait for the owner's review on GitHub. Staging healthy.
