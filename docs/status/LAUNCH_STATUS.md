# POII launch status

**Last update: 2026-12-23 13:04 UTC.** Launch day: 26 December 2026.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger.

## Readiness: not ready

Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged | 8 pull requests open, none in conflict with `main`; #395 fails a sign-in test, #394 is back in CI; the others wait for the owner's approval |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `831d45c`, the head of `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 23 December 13:04 UTC |
| Nightly staging backup ran 23 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `831d45c` | GitHub Actions, 22 December 22:50 UTC |

## In progress

| What | State |
| --- | --- |
| Launch-readiness audit of this repository | Reported 23 December 11:29 UTC: what can be done without the owner is built and tested; the rest needs approvals, the builder or the owner's set-up. The CI failures below came after that report |
| Page speed, part 1: #393 | Up to date with `main` (`7b429d8`) and CI `verify` passed. Gated: **ready for the owner's approval** |
| Page speed, part 2: #394 | **CI failed** at 12:01 UTC on one browser test of 535 run: a record's page moves too much when fonts arrive late (`fonts.spec.ts`). Reported as not reproducible locally, and #395, which contains the same changes, passed that test in CI, so it is probably an unreliable test. The job was started again about 12:34 UTC and is running. Gated |
| Page speed, part 3: #395 | **CI failed again** at 12:58 UTC (`23036d4`). The earlier failure is fixed and the main browser suite passed, but the sign-in test after it failed: the menu's AI line did not appear after signing in (`signin.spec.ts`). The same test passed on #393. Cause not known yet. Gated |

## Outstanding

| Pull request | State at 23 December 13:04 UTC |
| --- | --- |
| #364 Settings page; #366 file counts; #315 hook test in CI | `verify` passes; wait for the owner's approval (earlier approvals were dismissed) |
| #391 staging release manifests | `verify` passes; waits for the owner's approval |
| #392 dependency updates | `verify` passes; labelled gated, waits for the owner's approval |

Ready on branches, waiting for the builder to open pull requests: the `hono` security update to 4.13.28 (`claude/hono-security`; MCP tests reported passing) and the quality-standard documents (`claude/project-thread-84d89n`).

## Blocked: waiting for the owner

1. Production set-up and the activation approval (`docs/runbooks/production-deploy.md`).
2. Approval of the gated pull requests above. #393 comes first of the page-speed three.
3. The AccessLobby sign-in checks on staging with a real account.
4. The builder run that opens the two pull requests above.
5. The first real OpenAI call on staging. The Anthropic one was done on 25 November.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## What other teams need from POII

Nothing found in their repositories on 23 December. If you need something, write it in your own status file; it is read about every 30 minutes.

## Read in the other repositories, 23 December, 13:03 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `cef8426` | Staging follows `main` by itself. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. New since the last review: private IDs for outside companies' apps, and a register of services and AI agents; no change found that needs work in POII |
| ContentDomains (Matlao) | `8c6e902` | [Their status file](https://github.com/WB-DevWorld/ContentDomains/tree/status/launch-2026-12-26) says not ready; their launch code is merged, not yet tested on staging with the real shop system. No POII dependency |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `d488fdf`, `433d0dc`, `fe39c59` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready; their production update waits for a time with the owner. No POII dependency |
| CETECH_Medusa | `658c998` | Manual Mobile Money merged and corrected. No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `3ee52f0`, `1caae6b` | POII is a later integration only. Tool-Tracker is preparing its own production release |
| cetech-woocommerce-delivery-engine | `0af0f30` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- Three days are left and production has never been deployed, nor its promotion workflow run past the switch, so its first deploy, backup and restore check all fall in that time.
- The three page-speed pull requests must pass CI and be approved one after another.
- Speed on staging has not been measured behind sign-in.
- AccessLobby staging restarts can briefly fail sign-ins during checks.

## Update log

- 2026-12-23 10:33 UTC: first version.
- 2026-12-23 10:34 UTC: added the Delivery Engine team's status file; nothing changed in POII.
- 2026-12-23 10:49 UTC: #393 updated and pushed, CI running; #394 in progress. Corrected the count of open pull requests from 7 to 8. Staging unchanged and healthy.
- 2026-12-23 11:04 UTC: #394 updated and pushed, #395 being tested; second cross-team review, nothing needs work in POII. Staging unchanged and healthy.
- 2026-12-23 11:18 UTC: #393 passed CI and waits for approval; #394 in CI, #395 still being tested. Staging unchanged and healthy.
- 2026-12-23 11:34 UTC: all three page-speed pull requests are up to date with `main`; `hono` fix ready on a branch; third cross-team review, nothing needs work in POII.
- 2026-12-23 11:48 UTC: no change: #394 and #395 still in CI, #393 waits for approval. Staging healthy.
- 2026-12-23 12:04 UTC: #394 and #395 each failed one browser test in CI and need a fix; #393 passes and waits for approval. Fourth cross-team review, nothing needs work in POII.
- 2026-12-23 12:18 UTC: the two CI failures are being fixed: #395's is corrected locally, #394's cause is being found. Staging healthy.
- 2026-12-23 12:34 UTC: #395 corrected and back in CI; #394 waits for a re-run. Corrects 12:18: the #394 failure does not reproduce locally. Fifth cross-team review, nothing needs work in POII.
- 2026-12-23 12:48 UTC: #394 is running again in CI, #395 still running. Staging healthy.
- 2026-12-23 13:04 UTC: #395 failed CI on the sign-in test; #394 still running. Sixth cross-team review, nothing needs work in POII. Staging healthy.
