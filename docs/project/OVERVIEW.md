# POII: overview

What POII is, whom it serves, and where it stands. Scope is decided in [BUILD-BASELINE.md](../../BUILD-BASELINE.md); this page explains it.

## In one paragraph

POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped. The full name is Personal/Organizational Intelligence Infrastructure. It stores original material unchanged, lets a person mark facts, requirements, decisions and questions in it, records who approved each one and what it replaced, and hands the current state to a person or an AI with exact sources.

**The guiding idea: own the knowledge, rent the intelligence.** AI providers can be replaced. The record stays with its owner.

## The problem

Work done with AI assistants leaves long conversations behind. In them:

- a proposal is easily mistaken for a decision;
- text an assistant wrote, pasted by a person, looks like that person's own words;
- nobody can tell which of three versions of a decision counts now;
- what was planned, what was built and what is running drift apart;
- each new tool or chat starts from nothing.

POII answers five questions about any subject: who decided it, on what evidence, what it replaced, what was really built or observed, and what is still unknown.

## Objectives

| Objective | What it means in the product |
| --- | --- |
| Trustworthy record | Saying something and approving it are stored separately. AI output is only a candidate until a person confirms it |
| Traceable | Every record opens its source at the exact passage |
| Current | Confirmed decisions that have been replaced never appear as current |
| Private by the owner's choice | "Never send to AI" covers a source and everything drawn from it |
| Independent | Works with every AI provider, and every other product, switched off |
| Light | One database and two application containers, on a shared server |

## Who uses it

| Role | Can | State |
| --- | --- | --- |
| Owner | Everything | In use |
| Approver | Read, propose, confirm, reject, replace. AI only with the owner's allowance | Built |
| Viewer | Read | Built |
| Guest with a share link | Read one shared item | Built |
| AI assistant or program with a token | Read, or read and propose. Never confirm | Built |

## Scope

Release one covers bringing material in (paste, upload, whole ChatGPT and Claude exports), reading it, marking and approving records, browsing by project and folder, search, the current picture, context packs, sharing, offline reading, Ask POII, a connector for AI assistants, and backups. The authoritative list is [BUILD-BASELINE.md §3](../../BUILD-BASELINE.md).

**In scope but not finished.** The owner added five memory items to release one on 2026-12-06 ([ADR-0023 §9](../adr/0023-new-look-is-release-one.md)). **VERIFIED** on `main` `5f56648`, 2026-12-25:

| Item | On `main` |
| --- | --- |
| "Where you stopped" and "Since your last visit" on Home | Done |
| Each conversation's raw export kept as an original, and JSON files with four views | Not on `main`. In [#442](https://github.com/WB-DevWorld/POII/pull/442) |
| Ask POII, "Work with a model" | The AI side only ([#309](https://github.com/WB-DevWorld/POII/pull/309)). The rest is in [#442](https://github.com/WB-DevWorld/POII/pull/442) |
| PDF and office files | The locked-down reader only ([#337](https://github.com/WB-DevWorld/POII/pull/337)). The formats are in [#442](https://github.com/WB-DevWorld/POII/pull/442) |
| Saving chats from connected tools as they happen | The design only ([ADR-0026](../adr/0026-capture-from-connected-tools.md)). Claude Code is in [#426](https://github.com/WB-DevWorld/POII/pull/426), Claude and ChatGPT in [#442](https://github.com/WB-DevWorld/POII/pull/442) |

Neither pull request is merged. [#426](https://github.com/WB-DevWorld/POII/pull/426) has passed CI and waits for the owner's approval. [#442](https://github.com/WB-DevWorld/POII/pull/442) is a draft: it passed CI on 2026-12-25, and is rebased and tested again once [#426](https://github.com/WB-DevWorld/POII/pull/426), [#439](https://github.com/WB-DevWorld/POII/pull/439) and [#441](https://github.com/WB-DevWorld/POII/pull/441) are on `main`. Both replace the older [branches `land/*`](https://github.com/WB-DevWorld/POII/branches/all?query=land%2F).

The owner decided on 2026-12-24 that the four are finished before the launch.

**Out of scope for release one:** automatic import of past chats, organisation administration, native mobile apps, editing while offline, billing, recognition by meaning, and research workflows, which belong to another product. Several extra features were written in December 2026 on separate branches. They are not part of `main`, and are meant to be off until switched on.

POII is one of several independent products of the same owner. It shares sign-in with AccessLobby by choice and must work without it. Boundaries are in [OWNERSHIP.md](../../OWNERSHIP.md) and [ADR-0001](../adr/0001-ownership.md).

## Status

**VERIFIED on 2026-12-25** unless another date is given.

| Area | State |
| --- | --- |
| Code | `main` at `5f56648`, 371 commits since 2026-10-09 |
| Staging | Running since 2026-11-24. Most merges to `main` deploy to it. On 2026-12-25 it serves `5f56648` |
| Production | **Does not exist.** The workflow is written and switched off, and has never deployed |
| Launch | First planned for 2026-12-26. **INFERRED:** later, because production does not exist and the last release-one items are not merged |
| Acceptance | Most claims are covered by tests in CI. The open ones are listed in [release-one-status.md](../release-one-status.md). The owner has not declared release one accepted |
| Backups | To an S3 target from staging since 2026-12-12, with one restore drill passed that day. The last one ran on 2026-12-25 and succeeded |
| People | No newcomer has done the [first-use test](../first-use-test.md). No one has done the [screen-reader pass](../runbooks/screen-reader-pass.md) |
| Open work | 19 pull requests and 6 issues. Seven pull requests have passed their tests and wait for the owner's approval, one can be merged, and nine are optional features |

This table ages quickly. For today's state look at [CURRENT-WORK.md](../../CURRENT-WORK.md) and the [open pull requests](https://github.com/WB-DevWorld/POII/pulls).

## How it developed

| When (2026) | What |
| --- | --- |
| October 9 to 12 | The baseline, nine decision records, the manual journey, AI extraction, sign-in, import, the MCP server |
| November 24 | First staging deploy |
| November 26 to 30 | The first staff test showed that a newcomer did not know where to begin. The owner widened release one ([ADR-0015](../adr/0015-release-one-widened.md)) |
| December 1 to 6 | Reading screens, jobs, sharing, offline reading, Ask POII, the connector. The owner made the New look part of release one ([ADR-0023](../adr/0023-new-look-is-release-one.md)) |
| December 12 to 24 | The New look, AccessLobby sign-in, first off-server backup, a four-day staging outage, page speed, launch preparation |

The full account, task by task, is in [PROJECT_HISTORY.md](../lessons/PROJECT_HISTORY.md).
