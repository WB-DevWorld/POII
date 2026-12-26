# Known issues and technical debt

As of 2026-12-25, `main` at `5f56648`, with what merged by 2026-12-26 11:00 UTC (`89c15ac`). Whether a linked pull request has merged since is on its own page. Issues and evidence are **facts**. The last column is a **recommendation**. The formal list of open release items is in [release-one-status.md](../release-one-status.md); this page adds what is missing there and points back to it.

Numbers are kept when an item is closed. Closed items move to the end with the change that closed them.

## Blocks or limits the launch

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-01"></a>KI-01 | Production does not exist | No server set-up, environments or secrets. The promotion workflow has never deployed anything. | [runbook](../runbooks/production-deploy.md), [ADR-0013](../adr/0013-production-promotion-mechanics.md) | Owner sets it up, then a dry run, a first deploy, a backup and a restore |
| <a id="ki-02"></a>KI-02 | Many finished changes are not merged | On 25 December 19 pull requests are open. Seven gated ones have passed their tests and wait for the owner's approval. The optional features are nine more, and are not needed for the launch. | [open list](https://github.com/WB-DevWorld/POII/pulls) | Launch changes first, features afterwards |
| <a id="ki-03"></a>KI-03 | AccessLobby sign-in is only partly proven | On staging a person has checked connecting, signing in and both ways of signing out. Since 24 December POII has a client secret there, and an account without a grant is refused. Not checked: renewal, and ending the session after a disconnect. The page does not yet explain a refusal. No production registration. | [#401](https://github.com/WB-DevWorld/POII/pull/401), [#433](https://github.com/WB-DevWorld/POII/pull/433), [ledger](../../CURRENT-WORK.md), [runbook](../runbooks/accesslobby-client-registration.md) | Launch with password sign-in, and finish these after |
| <a id="ki-04"></a>KI-04 | Speed on staging is not measured | No page behind sign-in has been timed there. The figures in this folder are from local runs. | [release-one-status.md](../release-one-status.md) | Time the main pages with a signed-in browser |
| <a id="ki-27"></a>KI-27 | Four memory items of release one are not on `main` | Raw exports, "Work with a model", PDF and office files, and saving chats from connected tools. They are built, in two pull requests: [#426](https://github.com/WB-DevWorld/POII/pull/426) first, then [#442](https://github.com/WB-DevWorld/POII/pull/442). The owner wants them before the launch. | [ADR-0023 §9](../adr/0023-new-look-is-release-one.md), [overview](../project/OVERVIEW.md#scope) | Merge [#426](https://github.com/WB-DevWorld/POII/pull/426), then finish [#442](https://github.com/WB-DevWorld/POII/pull/442) and approve its last version |
| <a id="ki-29"></a>KI-29 | A backup made after a rollback can be incomplete | When an older version runs on a database that a newer one has changed, its backup leaves the newer parts out and still says that it succeeded. Found in a rehearsal, before any release that would cause it. | [#441](https://github.com/WB-DevWorld/POII/pull/441) | Merge it before [#442](https://github.com/WB-DevWorld/POII/pull/442) |
| <a id="ki-30"></a>KI-30 | Only one computer can open and merge pull requests | It holds the bot's identity. While it was offline on 25 December nothing was merged, although [#444](https://github.com/WB-DevWorld/POII/pull/444) had passed all its checks. | [pull requests](https://github.com/WB-DevWorld/POII/pulls), [setup](../runbooks/owner-setup.md) | A second place with the bot's identity, and a written way to switch |

## Not proven

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-06"></a>KI-06 | No person has done the first-use test | Nobody outside the project has been watched using POII. | [first-use-test.md](../first-use-test.md) | One newcomer, before or just after launch |
| <a id="ki-07"></a>KI-07 | No person has done the screen-reader pass | Automated and keyboard checks pass. What a screen reader says is unknown. The runbook was rewritten for the New look on 24 December. | [runbook](../runbooks/screen-reader-pass.md), [#404](https://github.com/WB-DevWorld/POII/pull/404) | Run it on the New look |
| <a id="ki-08"></a>KI-08 | No real OpenAI call | The adapter is tested with recorded and mocked replies only. | [compatibility matrix](../compatibility-matrix.md) | One small call on staging, by the owner |
| <a id="ki-09"></a>KI-09 | Optional features tested without real services | Work apps against simulated services, team sign-in against a mock, transcription not at all. Search by meaning found 7 of 10 in a small test. | [#409](https://github.com/WB-DevWorld/POII/pull/409), [#414](https://github.com/WB-DevWorld/POII/pull/414), [#415](https://github.com/WB-DevWorld/POII/pull/415), [#418](https://github.com/WB-DevWorld/POII/pull/418) | One real check each before it is switched on |
| <a id="ki-10"></a>KI-10 | Monitoring, end to end | The rules exist and are tested. The last step is still to be proven. | [monitoring runbook](../runbooks/monitoring.md) | Run one harmless alert from start to end |
| <a id="ki-11"></a>KI-11 | Search and import at full size on staging | Measured on a development computer only. | [search](../runbooks/search-speed.md), [import](../runbooks/big-import.md) | Run both on staging or change the target |

## Waiting for a decision by the owner

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-12"></a>KI-12 | What deletion leaves behind | Earlier exports and stored replies can still hold deleted text. A restore brings back what was deleted after the backup. The runbook now has a step to delete it again, by hand. | [#83](https://github.com/WB-DevWorld/POII/pull/83), [#436](https://github.com/WB-DevWorld/POII/pull/436), [release-one-status.md](../release-one-status.md) | Decide: remove, expire or keep, and say so on screen. Later, keep a list of deletions outside the database |
| <a id="ki-13"></a>KI-13 | One rule of the change policy | A hardening point. The detail is held privately until it is settled. | [Open points](../security/SECURITY_AND_PRIVACY.md#open-points) | Decide, then update the policy |
| <a id="ki-14"></a>KI-14 | How deploy records are classed | Recording a manifest is a gated change, so the records arrive late and in batches. [#391](https://github.com/WB-DevWorld/POII/pull/391) brought twelve days at once. Deploys after 21 December are not recorded yet. | [#391](https://github.com/WB-DevWorld/POII/pull/391), [ADR-0013](../adr/0013-production-promotion-mechanics.md) | Let the workflow store them, or give them a class of their own |
| <a id="ki-15"></a>KI-15 | One step of the web image build | A hardening point, not a leaked secret. The detail is held privately until it is settled. | [Open points](../security/SECURITY_AND_PRIVACY.md#open-points) | Accept it in writing, or change the build |

## Technical debt

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-16"></a>KI-16 | CI is one long job | About 30 to 40 minutes, with a limit of 75. Later suites do not run when an earlier one fails. | [ci.yml](../../.github/workflows/ci.yml), [#371](https://github.com/WB-DevWorld/POII/pull/371) | Split it after launch |
| <a id="ki-17"></a>KI-17 | Browser tests share one person and one database | Failures by order and timing have been fixed one at a time. | [#229](https://github.com/WB-DevWorld/POII/pull/229), [#232](https://github.com/WB-DevWorld/POII/pull/232), [#292](https://github.com/WB-DevWorld/POII/pull/292), [#341](https://github.com/WB-DevWorld/POII/pull/341) | A workspace per file |
| <a id="ki-18"></a>KI-18 | Page budgets are not tested against growth | CI checks calls, rounds and size for every page since 24 December, with a small set of data. A page that makes more calls as data grows would pass. | [#419](https://github.com/WB-DevWorld/POII/pull/419), [page budgets](../quality/page-budgets.md) | Add a run with ten times as many rows |
| <a id="ki-19"></a>KI-19 | Very large files | The reading page has 1,590 lines, AI execution 1,097, the organising page 946, the files page 931. | [reading page](../../apps/web/src/app/sources/%5Bid%5D/read/page.tsx), [execution.ts](../../apps/api/src/ai/execution.ts) | Split each one when it is next changed |
| <a id="ki-20"></a>KI-20 | Settings are listed by hand in several places | A new one can be forgotten in the deploy file. The check covers only the names it was given. | [config.ts](../../apps/api/src/config.ts), [compose](../../compose.dokploy.yaml), [check](../../infra/scripts/check_compose.py), [#406](https://github.com/WB-DevWorld/POII/pull/406) | One list that generates the rest |
| <a id="ki-21"></a>KI-21 | Only AccessLobby settings fail softly | Any other wrong setting still stops the API. That is right for required ones only. | [config.ts](../../apps/api/src/config.ts), [#383](https://github.com/WB-DevWorld/POII/pull/383) | Sort each setting into required or optional |
| <a id="ki-22"></a>KI-22 | Base images depend on one public registry | It refused downloads again on 24 December, on `main` and on a pull request. [#443](https://github.com/WB-DevWorld/POII/pull/443) takes the same images, by the same digests, from another registry. | [#443](https://github.com/WB-DevWorld/POII/pull/443), [ci.yml](../../.github/workflows/ci.yml) | Approve and merge [#443](https://github.com/WB-DevWorld/POII/pull/443) |
| <a id="ki-23"></a>KI-23 | A temporary package upgrade in both Dockerfiles | Added to get past one fault in the base image. The comment says to remove it when the base image has the fix. | [#388](https://github.com/WB-DevWorld/POII/pull/388), [Dockerfile](../../apps/api/Dockerfile) | Remove it at the next base image update |
| <a id="ki-31"></a>KI-31 | The catch-up can end without starting CI | On 24 December it finished without starting CI on `27ba85c`, and CI was started by hand. The cause was not looked into. | [ledger](../../CURRENT-WORK.md), [main-ci-catchup.yml](../../.github/workflows/main-ci-catchup.yml) | Find the cause. Until then, check that `main` has a CI run after each automatic merge |
| <a id="ki-32"></a>KI-32 | A failed migration takes POII offline | Compose removes the old API and web app before the migration runs. If it fails, neither version runs until the previous digests are set and redeployed. Seen in a rehearsal with empty containers, not on staging, and not through Dokploy. [#440](https://github.com/WB-DevWorld/POII/pull/440) writes the steps into the production runbook. | [compose.dokploy.yaml](../../compose.dokploy.yaml), [L-65](LESSONS_LEARNED.md#l-65), [way back](../runbooks/rollback-and-restore.md#1-roll-back-the-application-one-step) | Before a release with migrations, run them on a copy of the data and have the previous digests at hand |
| <a id="ki-33"></a>KI-33 | One decision can be replaced twice | Two different records can each be confirmed as the replacement of the same one, and both then count as current. [#447](https://github.com/WB-DevWorld/POII/pull/447) refuses the second and names the first, and adds a check for older data. | [#447](https://github.com/WB-DevWorld/POII/pull/447), [ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md) | Merge it, then run the check on staging |

## Documents that no longer match

| | Issue | What is known | Evidence | Suggested next step |
| --- | --- | --- | --- | --- |
| <a id="ki-24"></a>KI-24 | Decision records with an old status | ADR-0010 says the staging deploy was never run. It has run since 24 November. ADR-0012, 0016 to 0022 and others say "proposed" or "design only". The owner did approve the pull requests that brought them in, and most of what they describe is merged, so only the wording is wrong. | [the list, with approvals](../governance/DECISIONS.md), [docs/adr](../adr/) | One change that corrects the status lines. It is gated |
| <a id="ki-26"></a>KI-26 | The ledger is too long to read | 1,391 lines in one file. Since 24 December one writer keeps it, which ended the conflicts. | [CURRENT-WORK.md](../../CURRENT-WORK.md) | Move closed months to their own files |

## Closed

| | Issue | Closed by | What is left |
| --- | --- | --- | --- |
| <a id="ki-05"></a>KI-05 | Two saving faults: a mark whose answer was lost could be saved twice, and a page could say "Not sent" when that was not known | [#405](https://github.com/WB-DevWorld/POII/pull/405) and [#408](https://github.com/WB-DevWorld/POII/pull/408), both on `main` and on staging since 2026-12-24 | A smaller gap in the first fix, closed too: [KI-28](#ki-28) |
| <a id="ki-25"></a>KI-25 | Live facts ended on 15 December, and the outage of 17 to 21 December was told only in part | [#391](https://github.com/WB-DevWorld/POII/pull/391), merged 2026-12-24. The facts now reach 21 December and hold the outage | Deploys after 21 December are not recorded yet: [KI-14](#ki-14) |
| <a id="ki-28"></a>KI-28 | A mark sent twice could still be saved twice, when a ten-minute mark of the clock fell between the two sends | [#444](https://github.com/WB-DevWorld/POII/pull/444), on `main` since 2026-12-26 | A check on staging ([EA-005](../quality/experience-audit.md)) |
