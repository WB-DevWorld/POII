# Lessons learned

The lessons themselves are in **[docs/lessons/LESSONS_LEARNED.md](docs/lessons/LESSONS_LEARNED.md)**, numbered from L-01. This page says how that record is kept. It is not a second list.

The record is continuous. A lesson is added with the change that taught it, on the same day, by whoever made it. A review every three days catches what was missed. Other projects cite the numbers, for example `POII L-17`, so a number never changes and is never reused.

## If you read only a few

| Lesson | In one line |
| --- | --- |
| [L-16](docs/lessons/LESSONS_LEARNED.md#l-16), [L-17](docs/lessons/LESSONS_LEARNED.md#l-17) | A setting must reach every layer, and an optional one must not stop the product |
| [L-29](docs/lessons/LESSONS_LEARNED.md#l-29) | Give each page a budget from the first day |
| [L-37](docs/lessons/LESSONS_LEARNED.md#l-37) | A mock proves your half only |
| [L-55](docs/lessons/LESSONS_LEARNED.md#l-55) | Building in parallel moves the queue to merging |
| [L-56](docs/lessons/LESSONS_LEARNED.md#l-56) | Deploy to production early, with nothing in it |
| [L-59](docs/lessons/LESSONS_LEARNED.md#l-59) | Rehearse the rollback with the newer data in place, backup included |

## What an entry holds

| Question | Where it is in an entry |
| --- | --- |
| Context | **From**: the task and the pull request |
| Problem or discovery, action and outcome | **What happened**. Verified fact only |
| Root cause, if it was established | **Why**. This is a conclusion. If the cause is not known, say so |
| What was learned | The heading, as one sentence |
| What to do next time | **Do this** |

## Adding one

1. Check that the list does not have it already. If it does, add your pull request to that entry.
2. Add the entry at the end of its section with the next free number, and a line in the index at the top of that file.
3. Write it so that someone who has never seen POII can use it. No names, hosts or quotes.
4. If it could help another team, tell them the same day ([issue 446](https://github.com/WB-DevWorld/POII/issues/446)).
5. If something is still broken, add a [known issue](docs/lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) too.

A lesson is worth writing when it would change what someone does. "We fixed a bug" is not one.

## Related

- [Lessons from the other teams](docs/lessons/FROM_OTHER_TEAMS.md), and what POII takes from them
- [What we would do differently](docs/lessons/WHAT_WE_WOULD_DO_DIFFERENTLY.md) if we started again
- [Project history](docs/lessons/PROJECT_HISTORY.md) and [retrospective](docs/lessons/PROJECT_RETROSPECTIVE.md)
- [Knowledge transfer](docs/governance/KNOWLEDGE_TRANSFER.md): patterns another project can copy
