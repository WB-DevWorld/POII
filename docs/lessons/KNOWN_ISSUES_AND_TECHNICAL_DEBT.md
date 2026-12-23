# Known issues and technical debt

As of 2026-12-23, `main` at `c6d5c75`. Issues and evidence are **facts**. The last column is a **recommendation**. The formal list of open release items is in [release-one-status.md](../release-one-status.md); this page adds what is missing there and points back to it.

Numbers are kept when an item is closed. Closed items move to the end with the change that closed them.

## Blocks or limits the launch

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-01"></a>KI-01 | Production does not exist | No server set-up, environments or secrets. The promotion workflow has never deployed anything. | [runbook](../runbooks/production-deploy.md), [ADR-0013](../adr/0013-production-promotion-mechanics.md) | Owner sets it up, then a dry run, a first deploy, a backup and a restore |
| <a id="ki-02"></a>KI-02 | Many finished changes are not merged | 30 pull requests open. Nine optional features are among them, and are not needed for the launch. | [open list](https://github.com/WB-DevWorld/POII/pulls) | Merge the launch changes one at a time, features afterwards |
| <a id="ki-03"></a>KI-03 | AccessLobby sign-in is only partly proven | On staging, connecting, signing in and both ways of signing out were checked by a person. Ending the session after a disconnect was not. Without a client secret a sign-in cannot renew. No production registration. | [#401](https://github.com/WB-DevWorld/POII/pull/401), [runbook](../runbooks/accesslobby-client-registration.md) | Launch with password sign-in, and finish these after |
| <a id="ki-04"></a>KI-04 | Speed on staging is not measured | No page behind sign-in has been timed there. The figures in this folder are from local runs. | [release-one-status.md](../release-one-status.md) | Time the main pages with a signed-in browser |
| <a id="ki-05"></a>KI-05 | Two saving faults have open fixes | A mark whose answer was lost can be saved twice. A page can say "Not sent" when that is not known. | [#405](https://github.com/WB-DevWorld/POII/pull/405), [#408](https://github.com/WB-DevWorld/POII/pull/408) | Merge both |

## Not proven

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-06"></a>KI-06 | No person has done the first-use test | Nobody outside the project has been watched using POII. | [first-use-test.md](../first-use-test.md) | One newcomer, before or just after launch |
| <a id="ki-07"></a>KI-07 | No person has done the screen-reader pass | Automated and keyboard checks pass. What a screen reader says is unknown. | [runbook](../runbooks/screen-reader-pass.md) | Run it on the New look |
| <a id="ki-08"></a>KI-08 | No real OpenAI call | The adapter is tested with recorded and mocked replies only. | [compatibility matrix](../compatibility-matrix.md) | One small call on staging, by the owner |
| <a id="ki-09"></a>KI-09 | Optional features tested without real services | Work apps against simulated services, team sign-in against a mock, transcription not at all. Search by meaning found 7 of 10 in a small test. | [#409](https://github.com/WB-DevWorld/POII/pull/409), [#414](https://github.com/WB-DevWorld/POII/pull/414), [#415](https://github.com/WB-DevWorld/POII/pull/415), [#418](https://github.com/WB-DevWorld/POII/pull/418) | One real check each before it is switched on |
| <a id="ki-10"></a>KI-10 | We do not know that alerts reach a person | The record does not show whether the monitors reported the outage of 17 to 21 December. | [monitoring runbook](../runbooks/monitoring.md) | Cause a harmless alert and see who gets it |
| <a id="ki-11"></a>KI-11 | Search and import at full size on staging | Measured on a development computer only. | [search](../runbooks/search-speed.md), [import](../runbooks/big-import.md) | Run both on staging or change the target |

## Waiting for a decision by the owner

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-12"></a>KI-12 | What deletion leaves behind | Earlier exports and stored replies can still hold deleted text. | [#83](https://github.com/WB-DevWorld/POII/pull/83), [release-one-status.md](../release-one-status.md) | Decide: remove, expire or keep, and say so on screen |
| <a id="ki-13"></a>KI-13 | Whether dependency changes are gated | A change to the lock file alone can merge without the owner. | [#87](https://github.com/WB-DevWorld/POII/pull/87), [risk classes](../../.github/release-policy/risk-classes.json) | Decide, then add it to the policy |
| <a id="ki-14"></a>KI-14 | How deploy records are classed | Recording a manifest is a gated change and makes the next promotion wait. | [#391](https://github.com/WB-DevWorld/POII/pull/391), [ADR-0013](../adr/0013-production-promotion-mechanics.md) | Let the workflow store them, or give them a class of their own |
| <a id="ki-15"></a>KI-15 | Build keys inside the web image | Whoever can pull the image can read three framework keys. The images are private. | [#93](https://github.com/WB-DevWorld/POII/pull/93) | Accept it in writing, or make new keys for each deploy |

## Technical debt

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-16"></a>KI-16 | CI is one long job | About 30 to 40 minutes, with a limit of 75. Later suites do not run when an earlier one fails. | [ci.yml](../../.github/workflows/ci.yml), [#371](https://github.com/WB-DevWorld/POII/pull/371) | Split it after launch |
| <a id="ki-17"></a>KI-17 | Browser tests share one person and one database | Failures by order and timing have been fixed one at a time. | [#229](https://github.com/WB-DevWorld/POII/pull/229), [#232](https://github.com/WB-DevWorld/POII/pull/232), [#292](https://github.com/WB-DevWorld/POII/pull/292), [#341](https://github.com/WB-DevWorld/POII/pull/341) | A workspace per file |
| <a id="ki-18"></a>KI-18 | Page budgets are not yet held by CI | The check is open, and does not test growth with data. | [#419](https://github.com/WB-DevWorld/POII/pull/419) | Merge it, then add a run with ten times as many rows |
| <a id="ki-19"></a>KI-19 | Very large files | The reading page has 1,585 lines, AI execution 1,097, the organising page 946, the files page 915. | [reading page](../../apps/web/src/app/sources/%5Bid%5D/read/page.tsx), [execution.ts](../../apps/api/src/ai/execution.ts) | Split each one when it is next changed |
| <a id="ki-20"></a>KI-20 | Settings are listed by hand in several places | A new one can be forgotten in the deploy file. The check covers only the names it was given. | [config.ts](../../apps/api/src/config.ts), [compose](../../compose.dokploy.yaml), [check](../../infra/scripts/check_compose.py), [#406](https://github.com/WB-DevWorld/POII/pull/406) | One list that generates the rest |
| <a id="ki-21"></a>KI-21 | Only AccessLobby settings fail softly | Any other wrong setting still stops the API. That is right for required ones only. | [config.ts](../../apps/api/src/config.ts), [#383](https://github.com/WB-DevWorld/POII/pull/383) | Sort each setting into required or optional |
| <a id="ki-22"></a>KI-22 | Base images depend on one public registry | It has refused downloads during CI. The same images have been found elsewhere with the same digests, and a branch is ready. | [ci.yml](../../.github/workflows/ci.yml) | Use the spare branch if repeated runs do not help |
| <a id="ki-23"></a>KI-23 | A temporary package upgrade in both Dockerfiles | Added to get past one fault in the base image. The comment says to remove it when the base image has the fix. | [#388](https://github.com/WB-DevWorld/POII/pull/388), [Dockerfile](../../apps/api/Dockerfile) | Remove it at the next base image update |

## Documents that no longer match

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-24"></a>KI-24 | Decision records with an old status | ADR-0010 says the staging deploy was never run. It has run since 24 November. ADR-0012, 0016 to 0022 and others say "proposed" or "design only", though most of what they describe is merged. | [docs/adr](../adr/) | One change that corrects the status lines. It is gated |
| <a id="ki-25"></a>KI-25 | Live facts end on 15 December | The outage of 17 to 21 December is told in the ledger only in part, and the deploys since then are in an open pull request. | [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md), [#391](https://github.com/WB-DevWorld/POII/pull/391) | Merge [#391](https://github.com/WB-DevWorld/POII/pull/391) and add the outage |
| <a id="ki-26"></a>KI-26 | The ledger is too long to read | 1,307 lines in one file that every branch edits. | [CURRENT-WORK.md](../../CURRENT-WORK.md) | Move closed months to their own files |

## Closed

None yet. This is the first review.
