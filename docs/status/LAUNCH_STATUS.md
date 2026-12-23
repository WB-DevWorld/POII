# POII launch status

**Last update: 2026-12-23 10:49 UTC.** Launch day: 26 December 2026.

The newest copy is on the branch [`claude/project-thread-58023b`](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md). It is meant to be renewed every 15 minutes until launch; if the time above is old, the updates have stopped. The branch keeps these updates off `main`, because every merge to `main` deploys staging. "Done" means merged or observed, and says which. `CURRENT-WORK.md` stays the execution ledger.

## Readiness: not ready

Staging works. Production does not exist yet, and setting it up needs the owner.

| Part | State | What is missing |
| --- | --- | --- |
| Staging | Healthy | Nothing blocking |
| Production | **Not ready** | Set-up and activation by the owner; no production deploy has run (the "Deploy production" runs in GitHub stop at their switch) |
| Release-one code | Mostly merged | 8 pull requests open, 2 of them (#394, #395) in conflict with `main` |
| Sign-in through AccessLobby | On, on staging | The owner's checks with a real account; a production client. Password sign-in does not depend on it |

## What POII owns

The POII web app, API, MCP server and database: sources, records, decisions with their evidence, search, Ask POII and context packs. See `OWNERSHIP.md`.

## Done

| What | Evidence |
| --- | --- |
| Staging serves `831d45c`, the head of `main`; database migrations are current (0023) | `/health/version` and `/health/ready`, last read 23 December 10:48 UTC |
| Nightly staging backup ran 23 December 03:15 UTC and succeeded | `/health/version` |
| AccessLobby is switched on, on staging | `/health/version` |
| Merged 22 December: #338, #310, #309, #339, #390, #337, #357, #367, #368 | GitHub |
| CI, image publish and staging deploy passed for `831d45c` | GitHub Actions, 22 December 22:50 UTC |

## In progress

| What | State |
| --- | --- |
| Launch-readiness audit of this repository | Started 23 December 10:30 UTC |
| Page speed, part 1: #393 | Brought up to date with `main` at 10:41 UTC (`7b429d8`). The session doing it reports API 827/827, web unit 605/605 and Home browser tests 28/28 locally. CI `verify` is running. Gated: needs the owner's approval |
| Page speed, part 2: #394 | Being brought up to date; 1 of 834 API tests failed locally and is being fixed. Not pushed yet |
| Page speed, part 3: #395 | Follows #394; still in conflict with `main` |

## Outstanding

| Pull request | State at 10:48 UTC |
| --- | --- |
| #364 Settings page; #366 file counts; #315 hook test in CI | `verify` passes; wait for the owner's approval (earlier approvals were dismissed) |
| #391 staging release manifests | `verify` passes; waits for the owner's approval |
| #392 dependency updates | `verify` passes; labelled gated, waits for the owner's approval |

Also open: a quality-standard documents branch with no pull request yet (`claude/project-thread-84d89n`), and a failed Dependabot security update for `hono` (23 December 06:46 UTC), not yet investigated.

## Blocked: waiting for the owner

1. Production set-up and the activation approval (`docs/runbooks/production-deploy.md`).
2. Approval of the gated pull requests above.
3. The AccessLobby sign-in checks on staging with a real account.
4. The first real OpenAI call on staging. The Anthropic one was done on 25 November.

## What POII needs from other teams

| Team | Need |
| --- | --- |
| AccessLobby | For AccessLobby sign-in in production: a production client `poii`, made with their `docs/runbooks/register-poii.md`. That runbook starts only after POII production is live, so POII can launch with password sign-in first |
| Monitoring | Nothing now. Their copies of POII's two alert files match this repository apart from the copy header (compared 23 December). Production targets need switching on once production exists |

## What other teams need from POII

Nothing found in their repositories on 23 December. If you need something, write it in your own status file; it is read about every 30 minutes.

## Read in the other repositories, 23 December, about 10:31 to 10:36 UTC

| Repository | `main` | What matters here |
| --- | --- | --- |
| AccessLobby | `ea81bb0` | Staging follows `main` by itself. Production still runs a 14 December release and waits for the owner's yes. A deploy can interrupt sign-in for about 70 to 80 seconds. No change found that needs work in POII |
| ContentDomains (Matlao) | `7f0bdd2` | Is adopting AccessLobby's newer organisation-membership contract. No POII dependency found |
| CETECH-ERPNext, cetech_pim, cetech_commerce_bridge | `b0cda3d`, `853a668`, `677b33f` | [Their status file](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) says not ready. No POII dependency |
| CETECH_Medusa | `70f6658` | No POII dependency |
| Monitoring-Stack | `ba51b2a` | Watches POII staging; see above |
| DonLoft, Tool-Tracker | `af523af`, `577d62d` | Mention POII as a later integration only |
| cetech-woocommerce-delivery-engine | `0af0f30` | [Their status file](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) says built, not yet tested on staging. No POII dependency |
| cetech-open-places | `2e76e6e` | No POII dependency |

MindMesh, ResearchFlow and Chameleon have no repository visible to this work, so their state is unknown.

## Risks

- Three days are left and production has never been deployed, so its first deploy, backup and restore check all fall in that time.
- The three page-speed pull requests must be up to date with `main`, pass CI and be approved one after another.
- AccessLobby staging restarts can briefly fail sign-ins during checks.

## Update log

- 2026-12-23 10:33 UTC: first version.
- 2026-12-23 10:34 UTC: added the Delivery Engine team's status file; nothing changed in POII.
- 2026-12-23 10:49 UTC: #393 updated and pushed, CI running; #394 in progress. Corrected the count of open pull requests from 7 to 8. Staging unchanged and healthy.
