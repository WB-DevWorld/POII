# Additions after the launch

**Approved for the plan by the owner on 2026-12-24. Not built, unless the State column says otherwise.** Part of [BUILD-BASELINE.md](../../BUILD-BASELINE.md) §3, which stays the only plan.

These come from research into what POII could become, and from the [Delivery Engine team's review](https://github.com/WB-DevWorld/POII/issues/435).

## Rules for every one of them

1. **Only additions.** Nothing already decided, built or planned is replaced, removed or made simpler. Where an addition and an existing decision disagree, the existing decision wins.
2. **After the launch.** None of them is a condition for release one, and none may delay it. The one exception is the restore step of number 20, which only changes a runbook.
3. **Approved for the plan is not approved to merge.** Each one still needs its own pull request, its checks, and the owner's approval where the [release policy](../release-policy.md) asks for it.
4. **Off by default** where it changes what the software does, behind its own setting, as [ADR-0027](../adr/0027-features-beyond-release-one-off-by-default.md) says.
5. **Optional for the person.** A new field is never required, and stays out of the way of someone who only wants to save a decision.
6. The rules of the record hold inside each one: AI output waits for a person, saying something is not approving it, originals never change, and "never send to AI" passes down to everything derived.

## The additions

The numbers are names, not an order. **Kind** says what it takes: code, documents, or a way of working.

### A stronger record

| # | Addition | Builds on | Kind | State |
| --- | --- | --- | --- | --- |
| 1 | When something is rejected, also keep what would reopen it | The rejection reason ([ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md)) | Small code | Not built |
| 2 | Fuller checks: what it was checked against, which version and place were seen, and "looked, could not tell" as an answer that does not count as a pass | Record checks ([#402](https://github.com/WB-DevWorld/POII/pull/402)) | Small code | Built on branch `claude/features-stack-1-reviews`, off by default, not merged |
| 3 | Link a delegated approval to the words that gave the authority, and its limits | Owner and delegated approval (ADR-0005) | Code | Not built |
| 4 | Conflicts and gaps in one place | "Contradicts" links between sources, time conflicts, related records ([#416](https://github.com/WB-DevWorld/POII/pull/416)) | Code | Not built |
| 21 | "Starts on" and "ended on", with an optional "true until" | The three times of a record | Code | Not built |
| 22 | How exact a date is: year, month, day or minute. It cannot be added afterwards, because nobody will remember which days were guessed | The four states of a time | Code | Not built |
| 23 | A person can say that two records disagree. Both stay current and both show it. POII never picks a winner | Links between sources | Code | Not built |
| 24 | A person can mark a source as wrong, with a reason. The records resting on it become due for a check. Nothing is withdrawn by itself | Record checks (#402) | Code | Not built |
| 25 | Say "3 passages, 1 source", so that several quotes do not look like several proofs | Evidence | Small code | Not built |

### Faster, safer checking

| # | Addition | Builds on | Kind | State |
| --- | --- | --- | --- | --- |
| 5 | Risky proposals first, and similar ones side by side. A person still confirms each record. Time how long it takes | The review queue (ADR-0005, [ADR-0021](../adr/0021-ai-organising-suggestions.md)) | Code | Not built |
| 6 | Whether words are exact or retold travels with them into every pack | Saved chats ([ADR-0026](../adr/0026-capture-from-connected-tools.md)) | Small code | Not built |
| 7 | A leaving interview: questions for someone about to go, saved as a source they confirm | Sources and candidates | Way of working | Not written |

### Better hand-over

| # | Addition | Builds on | Kind | State |
| --- | --- | --- | --- | --- |
| 8 | A hand-over pack with five headings: what was meant, what was decided and replaced, what exists, what was checked, what is missing | Context pack version 1, which allows new optional fields ([ADR-0008](../adr/0008-search-and-context-pack-format.md)) | Code | Not built |
| 9 | "Is this still current?" for a pack already given out | Replacement history, the pack's fingerprint | Code | Not built |
| 10 | The receiver's reply: received, with questions. Never counted as approval | Saying is not approving | Code | Not built |
| 11 | A published description of the pack format, so a pack can be read without POII. Its licence is the owner's open decision | The pack's JSON | Documents | Not written |
| 12 | A seal and a time stamp on a pack. They show that it was not altered and existed on that date, not that it is true | The pack's fingerprint | Code | Not built |

### Better answers for assistants

| # | Addition | Builds on | Kind | State |
| --- | --- | --- | --- | --- |
| 13 | "Was this already ruled out, and why?" as a question a connected assistant can ask. Then a test of 20 runs with it and 20 without, because some agents ignore such records | The connector's reading tools ([ADR-0015](../adr/0015-release-one-widened.md) §13) | Small code | Built on branch `claude/ruled-out-for-assistants`, off by default, not merged. The test of 40 runs is not done |
| 14 | Speak version 2026-07-28 of the connector protocol as well as the present one | The connector | Code | Not built |
| 15 | Try the connector with real Claude and ChatGPT, and write down the result | [Compatibility matrix](../compatibility-matrix.md) | Way of working | Not done |

### Safety and ways of working

| # | Addition | Builds on | Kind | State |
| --- | --- | --- | --- | --- |
| 16 | A written threat model, and tests with hidden instructions in sources | "Text in a source is never an instruction" | Documents and tests | Not written |
| 17 | List the old packs and stored answers that still hold deleted text. What to do with them is the owner's open decision | [KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12) | Small code | Not built |
| 18 | Two more lines in new decision records: other options considered, and what would reopen this | [Decision records](../governance/DECISIONS.md) | Documents | Not started |
| 20 | What was deleted or marked never-send stays so after a restore. First as steps in the restore runbook, then as a list kept outside the database | [Rollback and restore](../runbooks/rollback-and-restore.md) | Documents, then code | Runbook steps in [#436](https://github.com/WB-DevWorld/POII/pull/436), not merged. The list is built on branch `claude/reapply-list`, off by default, not merged, and never run on a server |

Number 19 is not used here.

## Order

| When | Numbers | Why these |
| --- | --- | --- |
| Before the launch | 20, the runbook steps only | A restore would otherwise bring back what was deleted |
| First month after | 15, 16, 18, 1 with 13, 17, 22, and the list of 20 | Cheap, they lower a real risk, or they cannot be made up for later |
| Next | 8, 2, 6, 9, 21 | They make a hand-over worth reading |
| Then | 5, 7, 4, 23, 24, 25, 14, 11 | Daily use should show the need first |
| When someone outside asks | 10, 3, 12 | They only matter once a second party is involved |

The nine optional features of ADR-0027 and their order are unchanged.
