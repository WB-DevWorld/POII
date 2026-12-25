# Keeping the documentation true

The owner made this a standing requirement on 2026-12-24: documentation is maintained as part of the work, not written once. [PROJECT_KNOWLEDGE_INDEX.md](PROJECT_KNOWLEDGE_INDEX.md) is the entry point.

## The rule

**A change and its documents go in the same pull request.** If the change makes a sentence untrue, that sentence is part of the change. If no document is affected, the pull request says so.

## Which change needs which document

| When you change | Update |
| --- | --- |
| An endpoint, its fields or errors | [docs/api.md](docs/api.md) |
| A table, column or migration | [DATABASE.md](docs/architecture/DATABASE.md), and [backup-format.md](docs/backup-format.md) if a backup carries it |
| A setting | [CONFIGURATION.md](docs/engineering/CONFIGURATION.md), `.env.example` and `compose.dokploy.yaml` ([L-16](docs/lessons/LESSONS_LEARNED.md#l-16)) |
| An app, package, port, adapter or module | [ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) |
| What is sent to or received from another system | [INTEGRATIONS.md](docs/architecture/INTEGRATIONS.md), [DATA_FLOWS.md](docs/architecture/DATA_FLOWS.md), [SECURITY_AND_PRIVACY.md](docs/security/SECURITY_AND_PRIVACY.md) |
| A role, capability, token scope or never-send rule | [SECURITY_AND_PRIVACY.md](docs/security/SECURITY_AND_PRIVACY.md) and [docs/api.md](docs/api.md) |
| A workflow, check or gated path | [CI_CD.md](docs/engineering/CI_CD.md), [release-policy.md](docs/release-policy.md) |
| A script or command | [DEVELOPMENT.md](docs/engineering/DEVELOPMENT.md), and [README.md](README.md) if it is part of the start |
| A test suite or how it runs | [TESTING.md](docs/engineering/TESTING.md) |
| How something is deployed, watched, saved or restored | Its [runbook](docs/runbooks/) and [OPERATIONS.md](docs/operations/OPERATIONS.md) |
| An AI model or price | [ai-models.md](docs/ai-models.md) (a test compares it with the code) |
| A word on a screen | [glossary.md](docs/glossary.md) |
| A page's calls, size or layout | [page-budgets.md](docs/quality/page-budgets.md), [experience-audit.md](docs/quality/experience-audit.md) |
| Scope | [BUILD-BASELINE.md](BUILD-BASELINE.md) (the owner approves) |
| A material technical choice | A new [ADR](docs/adr/) and a row in [DECISIONS.md](docs/governance/DECISIONS.md) |
| A design that is now built | The ADR's status line, and its row in DECISIONS.md |

| When you learn | Write it in |
| --- | --- |
| Something went wrong, or a surprise with a reason | [docs/lessons/LESSONS_LEARNED.md](docs/lessons/LESSONS_LEARNED.md), as [LESSONS_LEARNED.md](LESSONS_LEARNED.md) describes |
| A fault or gap that stays open | [KNOWN_ISSUES_AND_TECHNICAL_DEBT.md](docs/lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) |
| A lesson that could cost another team money, data or a day | The same, and a comment on [issue 446](https://github.com/WB-DevWorld/POII/issues/446) the same day, or an issue in that team's repository |
| Something another team wrote that helps POII | [FROM_OTHER_TEAMS.md](docs/lessons/FROM_OTHER_TEAMS.md) |
| A symptom and its cure | [TROUBLESHOOTING.md](docs/engineering/TROUBLESHOOTING.md) |
| What a server did | [LIVE-ENVIRONMENT-FACTS.md](LIVE-ENVIRONMENT-FACTS.md), with the time |
| What was run for a change | [CURRENT-WORK.md](CURRENT-WORK.md) |

## What is checked by a machine

| Check | Where |
| --- | --- |
| Every relative link and heading link works, and every document can be reached from the index | `apps/web/test/docs.test.ts` |
| Every setting the code reads is listed in CONFIGURATION.md | the same test |
| Every table of the schema is listed in DATABASE.md | the same test |
| Every ADR has a row in DECISIONS.md | the same test |
| Model prices match the code | `apps/api/test/ai-models-doc.test.ts` |
| Secrets and private file names | gitleaks and `infra/scripts/forbidden-material.sh` in CI |

They run in the required `verify` check, so a pull request that adds a setting, table, decision record or document without its line cannot merge. No machine can see that a sentence has become untrue. That is what the reviews are for.

## Reviews

| When | What | By |
| --- | --- | --- |
| Every pull request | The rule above. The template asks for it | The author |
| Every three days | New lessons, fixed issues, changed facts, what the other teams learned ([steps](docs/lessons/README.md#keeping-it-current)) | The scheduled lessons review |
| Once a month | [OPERATIONS.md](docs/operations/OPERATIONS.md), [RISKS.md](docs/governance/RISKS.md), [STANDARDS.md](docs/governance/STANDARDS.md), and the status in [OVERVIEW.md](docs/project/OVERVIEW.md) | **RECOMMENDED**: the owner names someone |
| After an outage, a restore or a first production step | The runbook that was used, while it is fresh | Whoever did it |

## Who owns what

| Documents | Owner |
| --- | --- |
| BUILD-BASELINE, AGENTS, SOURCE-OF-TRUTH, OWNERSHIP, ADRs, release policy, `infra/` | The owner approves every change ([CODEOWNERS](.github/CODEOWNERS)) |
| `docs/lessons/` | The lessons review. Others add at the end of the list |
| CURRENT-WORK, LIVE-ENVIRONMENT-FACTS | Whoever merges or deploys |
| Everything else | The author of the change that affects it |

## How to write

- One fact, one home. Link to it instead of copying it.
- Say what is true now, with the commit or date if it can change. Never write "currently" without one.
- Keep "written", "merged", "on staging" and "in production" apart. Call mocked work mocked.
- Use the [labels](PROJECT_KNOWLEDGE_INDEX.md#labels) for anything that is not plain from the code.
- Do not create a document to fill a gap in a list. Create it when it has something to say, and link it from the index.
- When a document is overtaken, correct it. If its old text matters as a record, put the date and "overtaken by" at the top.
- Lesson, issue and recommendation numbers never change. Other projects cite them.

## What never goes in

The repository is public. No keys, passwords or tokens; no names of staff; no quotes from private conversations; no customer or business data; no private file listings; no new server addresses. Say "the owner". If something private explains a decision, write the general reason and note that the detail is held privately.

## The owner's local folder

The owner keeps a private working folder outside Git with exported conversations, reviews and a copy of these documents. **The repository is the master.** The copy names the commit it was made from. Nothing flows from that folder into the repository without being reduced to what may be public.
