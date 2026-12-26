# What POII learned

This folder is for people and agents who did not take part in building POII. It says what was done, why, what went wrong, what it taught us, and what we would change.

**Read first:** [LESSONS_LEARNED.md](LESSONS_LEARNED.md) if you work on another product. [AI_AGENT_GUIDE.md](AI_AGENT_GUIDE.md) if you are an agent about to work here. [KNOWN_ISSUES_AND_TECHNICAL_DEBT.md](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) if you want to know what is not finished.

| Document | Question it answers |
| --- | --- |
| [PROJECT_HISTORY.md](PROJECT_HISTORY.md) | What was built, task by task, and how did each one go? |
| [PROJECT_RETROSPECTIVE.md](PROJECT_RETROSPECTIVE.md) | How good was the work, area by area? |
| [WHAT_WE_WOULD_DO_DIFFERENTLY.md](WHAT_WE_WOULD_DO_DIFFERENTLY.md) | If we started again, what would change, and why? |
| [LESSONS_LEARNED.md](LESSONS_LEARNED.md) | Which lessons can other projects reuse? Each has a number, its origin and an action. |
| [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md) | What was decided, and does it still look right? |
| [KNOWN_ISSUES_AND_TECHNICAL_DEBT.md](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) | What is broken, unproven, unfinished or out of date? |
| [RECOMMENDATIONS.md](RECOMMENDATIONS.md) | What should happen next, in what order? |
| [AI_AGENT_GUIDE.md](AI_AGENT_GUIDE.md) | How does an agent work here without repeating our mistakes? |
| [FROM_OTHER_TEAMS.md](FROM_OTHER_TEAMS.md) | Where do the other teams write their lessons, and what does POII take from them? |

## How to read the labels

- **Fact**: seen in Git, a pull request, a CI run, a test or a recorded observation. The link is the evidence.
- **Conclusion**: our reasoning from those facts. It could be wrong.
- **Recommendation**: what we would do. It is advice, not a decision.

"Built" means code on a branch. "Merged" means on `main`. "On staging" means deployed there. "Tested" always says against what. A mocked service is called mocked.

## How this folder fits with the rest

It repeats as little as possible, and where it disagrees with one of these, they win:

- [BUILD-BASELINE.md](../../BUILD-BASELINE.md) is the only plan. Nothing here is a second one.
- [docs/adr/](../adr/) holds the decisions themselves. [AGENTS.md](../../AGENTS.md) holds the rules.
- [CURRENT-WORK.md](../../CURRENT-WORK.md) is the ledger of what was run. [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md) is what was observed live.
- [release-one-status.md](../release-one-status.md) maps acceptance claims to evidence.

## What was reviewed

| Review | Covers | `main` at the time |
| --- | --- | --- |
| 1 · 2026-12-23 and 24 | Everything from the first commit (2026-10-09) to pull request [#420](https://github.com/WB-DevWorld/POII/pull/420) | `c6d5c75` |
| 2 · 2026-12-25 | Pull requests [#391](https://github.com/WB-DevWorld/POII/pull/391) to [#445](https://github.com/WB-DevWorld/POII/pull/445), the issues, the ledger and live facts, the knowledge base, the project's private notes, and the merging thread since review 1. Other threads were read through their notes only. New: L-58 to L-65 and L-67, KI-27 to KI-33. Closed: KI-05, KI-25, KI-28 | `5f56648`; pull requests looked at again on 2026-12-26, `89c15ac` |

**Reviewed in full or in the relevant parts by review 1:** the Git history (342 commits), all 406 pull requests as a list with the bodies of about 50 of them, the issues, the ledger, the live facts, the 26 decision records, the release policy, and the project's 18 other working threads from 2026-12-12 onward.

**Not available to either review:**

- The builder's own sessions from 2026-10-09 to 2026-12-11. That period is known only through this repository, so reasons that nobody wrote down are missing.
- Server logs and the settings in the deploy tool.
- The owner's private decision files. Only what the repository says about them is used.
- The conversations of other teams.

Where a cause could not be confirmed, the text says so.

## Keeping it current

A lesson is written in the change that taught it, on the same day. The owner also asked for a review every three days, which catches what was missed. Each one reads what is new since the last row above, then:

1. adds a row to the table above, with the date and the commit;
2. adds new lessons at the end of LESSONS_LEARNED.md. Numbers are never reused or changed, because other projects cite them;
3. moves anything fixed out of KNOWN_ISSUES_AND_TECHNICAL_DEBT.md, with the pull request that fixed it;
4. corrects older text that turned out to be wrong, and says that it was corrected;
5. reads what the other teams added, and tells them what could help them ([how](FROM_OTHER_TEAMS.md#how-this-page-is-kept)).

If nothing worth recording happened, no change is made.
