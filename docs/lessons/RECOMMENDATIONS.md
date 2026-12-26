# Recommendations

All of this is **recommendation**. It is a list to choose from and not a plan: [BUILD-BASELINE.md](../../BUILD-BASELINE.md) is the only plan, and the owner decides what goes into it.

## For POII, before the launch

| | Do | Why | Who | From |
| --- | --- | --- | --- | --- |
| R-01 | Set up production with an empty instance. Then a dry run, a deploy, a backup and a restore | It has never been done, and everything else depends on it | Owner, with an agent | [KI-01](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-01), [D-01](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-01) |
| R-02 | Merge the launch changes only. Leave the nine optional features for later | Each merge takes about 45 minutes, and each feature needs a new approval | Merging thread | [D-03](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-03), [D-04](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-04) |
| R-03 | Make sure an alert reaches a person | Staging was down for four days | Owner | [KI-10](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-10) |
| R-04 | Time the main pages on staging, signed in | The large speed change has been measured only locally | Someone with a sign-in | [KI-04](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-04) |
| R-05 | Launch with password sign-in | It does not depend on another team | Owner | [KI-03](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-03) |
| R-06 | **Done** 2026-12-24 ([#405](https://github.com/WB-DevWorld/POII/pull/405), [#408](https://github.com/WB-DevWorld/POII/pull/408)). ~~Merge the two saving fixes~~. The rare case that was left merged on 2026-12-26 ([#444](https://github.com/WB-DevWorld/POII/pull/444)) | People may lose trust in what is saved | Merging thread | [KI-28](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-28) |
| R-14 | Set up a second place that can open and merge pull requests | One computer offline stops everything | Owner, with an agent | [KI-30](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-30), [L-62](LESSONS_LEARNED.md#l-62) |
| R-15 | Merge the backup check ([#441](https://github.com/WB-DevWorld/POII/pull/441)) before the release that adds tables ([#442](https://github.com/WB-DevWorld/POII/pull/442)) | It helps only if the version you go back to already has it | Owner, merging thread | [KI-29](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-29), [L-59](LESSONS_LEARNED.md#l-59) |
| R-19 | Before the release that adds tables ([#442](https://github.com/WB-DevWorld/POII/pull/442)), run its migrations on a copy with real amounts of data, and have the previous image digests ready | If a migration fails, no version runs until someone goes back | Merging thread | [KI-32](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-32), [L-65](LESSONS_LEARNED.md#l-65) |

## For POII, in the first month after

| | Do | Size | From |
| --- | --- | --- | --- |
| R-07 | Watch one newcomer use POII, and do the screen-reader pass | Small | [KI-06](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-06), [KI-07](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-07) |
| R-08 | Split CI into parallel jobs, with a target of 15 minutes | Medium | [D-05](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-05) |
| R-09 | Keep one list of settings, each required or optional, and generate the rest from it | Medium | [D-08](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-08) |
| R-10 | Write and practise the outage path, including an image scan that fails for another reason | Small | [D-09](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-09) |
| R-11 | Switch on optional features one at a time, each after one real check on staging | Medium | [KI-09](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-09) |
| R-12 | Correct the status lines of the decision records | Small | [KI-24](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-24) |
| R-13 | Decide the open questions on deletion, dependencies, deploy records and build keys | Small, the owner's | [KI-12](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12) to [KI-15](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-15) |
| R-16 | Run the main journeys, offline included, in WebKit as well as Chromium | Medium | [DonLoft 28](FROM_OTHER_TEAMS.md) |
| R-17 | Test many people using one workspace at the same moment, on a throwaway copy | Medium | [DonLoft 27](FROM_OTHER_TEAMS.md) |
| R-18 | When production is set up, stop everything and start it again, and write down what happens | Small | [AccessLobby 21](FROM_OTHER_TEAMS.md) |
| R-20 | Run one set of date tests in a time zone other than UTC | Small | [Delivery Engine 74](FROM_OTHER_TEAMS.md) |
| R-21 | When several approved changes wait, join them on a scratch branch and run page weight and the sign-in browser tests before the first one merges | Small | [L-67](LESSONS_LEARNED.md#l-67) |

## For POII, later

- Give each browser test file its own workspace ([D-16](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-16)).
- Test the lost answer for every form ([D-17](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-17)).
- Split the largest files when they are next changed ([D-13](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-13)).
- One approval step instead of two ([D-07](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-07)).
- Archive the ledger by month ([KI-26](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-26)).

## For any new project

In this order. Each line is something POII learned late.

1. **Week one: the path to production.** An empty app, deployed to staging and production by the same workflow, with a backup restored once ([L-56](LESSONS_LEARNED.md#l-56), [L-26](LESSONS_LEARNED.md#l-26)).
2. **Rules as checks.** Bot identity, required approval, coverage of sensitive files ([L-01](LESSONS_LEARNED.md#l-01), [L-02](LESSONS_LEARNED.md#l-02), [L-04](LESSONS_LEARNED.md#l-04)).
3. **One list of settings**, each required or optional, and a health page that names what was refused ([L-16](LESSONS_LEARNED.md#l-16) to [L-18](LESSONS_LEARNED.md#l-18)).
4. **A clickable prototype** of the main journey, tried by a newcomer ([L-40](LESSONS_LEARNED.md#l-40)).
5. **Budgets in CI** for calls, kilobytes and CI time itself ([L-29](LESSONS_LEARNED.md#l-29), [L-08](LESSONS_LEARNED.md#l-08)).
6. **One real call** to each outside service before building on it ([L-37](LESSONS_LEARNED.md#l-37)).
7. **A visible list of work** with one owner per item, and a limit on what is open ([L-51](LESSONS_LEARNED.md#l-51), [L-55](LESSONS_LEARNED.md#l-55)).
