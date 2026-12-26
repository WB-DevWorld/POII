# Project knowledge index

The entry point to everything POII knows about itself. Every decision, discovery, procedure and lesson can be reached from here. It points to documents and does not repeat them.

First compiled 2026-12-24 against `main` `a5994aa`. Rules for keeping it true: [DOCUMENTATION_MAINTENANCE.md](DOCUMENTATION_MAINTENANCE.md). `pnpm --filter @poii/web test` fails when a document cannot be reached from this page or a link in it is broken.

## Start here

| You are | Read, in this order |
| --- | --- |
| New to POII | [Overview](docs/project/OVERVIEW.md), [glossary](docs/glossary.md), [architecture](docs/architecture/ARCHITECTURE.md) |
| A developer | [README](README.md), [development guide](docs/engineering/DEVELOPMENT.md), [testing](docs/engineering/TESTING.md), [CONTRIBUTING](CONTRIBUTING.md) |
| An AI agent | [AGENTS](AGENTS.md) (the rules), [agent guide](docs/lessons/AI_AGENT_GUIDE.md), [BUILD-BASELINE](BUILD-BASELINE.md) |
| Running POII | [Operations guide](docs/operations/OPERATIONS.md), [configuration](docs/engineering/CONFIGURATION.md), [troubleshooting](docs/engineering/TROUBLESHOOTING.md) |
| Taking POII over | [Knowledge transfer](docs/governance/KNOWLEDGE_TRANSFER.md), then the operations guide |
| Auditing POII | [Standards assessment](docs/governance/STANDARDS.md), [security and privacy](docs/security/SECURITY_AND_PRIVACY.md), [acceptance evidence](docs/release-one-status.md) |
| On another project | [What other teams can reuse](docs/governance/KNOWLEDGE_TRANSFER.md#for-other-teams), [lessons](LESSONS_LEARNED.md) |

## Which document wins

When two documents disagree, the one higher in this table is right and the other must be corrected.

| Subject | Master |
| --- | --- |
| What the software does | The code on `main`, with its tests |
| Scope and plan | [BUILD-BASELINE.md](BUILD-BASELINE.md). It is the only plan |
| Decisions | [docs/adr/](docs/adr/) |
| Rules for agents, and who may change what | [AGENTS.md](AGENTS.md), [release policy](docs/release-policy.md), [OWNERSHIP.md](OWNERSHIP.md), [SOURCE-OF-TRUTH.md](SOURCE-OF-TRUTH.md) |
| What was run, and when | [CURRENT-WORK.md](CURRENT-WORK.md) |
| What was seen running | [LIVE-ENVIRONMENT-FACTS.md](LIVE-ENVIRONMENT-FACTS.md), [infra/releases/](infra/releases/) |
| Which acceptance claims are proven | [release-one-status.md](docs/release-one-status.md) |
| Everything else, this index included | A guide. It explains and links |

## Labels

A claim that does not come straight from the code carries one of these.

| Label | Meaning |
| --- | --- |
| **VERIFIED** | Checked in code, in Git, by a test or by a recorded observation. Says where, and when if it can change |
| **HISTORICAL** | Was true at the date given. Not checked since |
| **INFERRED** | Our reasoning from facts. Could be wrong |
| **RECOMMENDED** | Advice. Nobody has decided it |
| **UNKNOWN** | Could not be found out. Says what would settle it |

[docs/lessons/](docs/lessons/README.md) uses three of its own: *fact* is VERIFIED, *conclusion* is INFERRED, *recommendation* is RECOMMENDED. [Quality checks](docs/quality/README.md) use *verified, failed, unknown, n/a* for results.

## Purpose, scope and history

| Question | Document |
| --- | --- |
| What is POII, for whom, and why? | [docs/project/OVERVIEW.md](docs/project/OVERVIEW.md) |
| What is in release one, and what is not? | [BUILD-BASELINE.md](BUILD-BASELINE.md) §3 and §4 |
| What is planned for after the launch? | [ADDITIONS_AFTER_LAUNCH.md](docs/project/ADDITIONS_AFTER_LAUNCH.md), approved for the plan and mostly not built |
| Where does it stand? | [Overview, status](docs/project/OVERVIEW.md#status), [release-one-status.md](docs/release-one-status.md), [CURRENT-WORK.md](CURRENT-WORK.md) |
| What is happening right now? | [LAUNCH_STATUS.md](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md), the live status record, on its own branch because every merge to `main` deploys |
| How did it get here? | [PROJECT_HISTORY.md](docs/lessons/PROJECT_HISTORY.md), [PROJECT_RETROSPECTIVE.md](docs/lessons/PROJECT_RETROSPECTIVE.md) |
| What do the words mean? | [glossary.md](docs/glossary.md) |

## Technical knowledge

| Question | Document |
| --- | --- |
| How is it built, and from what? | [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) |
| What is stored, and under which rules? | [docs/architecture/DATABASE.md](docs/architecture/DATABASE.md) |
| How does information move through it? | [docs/architecture/DATA_FLOWS.md](docs/architecture/DATA_FLOWS.md) |
| What does it connect to? | [docs/architecture/INTEGRATIONS.md](docs/architecture/INTEGRATIONS.md) |
| Which endpoints are there? | [docs/api.md](docs/api.md) |
| Conversation import, capture and export | [conversation-import.md](docs/conversation-import.md), [claude-code-hook.md](docs/claude-code-hook.md), [agent-instructions-export.md](docs/agent-instructions-export.md) |
| AI models and prices | [ai-models.md](docs/ai-models.md) |
| The local MCP server | [apps/mcp/README.md](apps/mcp/README.md) |
| The backup file | [backup-format.md](docs/backup-format.md) |
| The contract for MindMesh | [mindmesh-adapter-contract.md](docs/mindmesh-adapter-contract.md) |
| Which clients were really tried? | [compatibility-matrix.md](docs/compatibility-matrix.md) |

## Development, testing and delivery

| Question | Document |
| --- | --- |
| How do I work on it? | [docs/engineering/DEVELOPMENT.md](docs/engineering/DEVELOPMENT.md), [CONTRIBUTING.md](CONTRIBUTING.md) |
| Which settings exist? | [docs/engineering/CONFIGURATION.md](docs/engineering/CONFIGURATION.md) |
| How is it tested? | [docs/engineering/TESTING.md](docs/engineering/TESTING.md), [fixtures](fixtures/README.md) |
| How does a change reach a server? | [docs/engineering/CI_CD.md](docs/engineering/CI_CD.md), [release-policy.md](docs/release-policy.md) |
| Something does not work | [docs/engineering/TROUBLESHOOTING.md](docs/engineering/TROUBLESHOOTING.md) |
| What makes a page good enough? | [docs/quality/README.md](docs/quality/README.md), [experience-audit.md](docs/quality/experience-audit.md), [page-budgets.md](docs/quality/page-budgets.md), [lighthouse.md](docs/lighthouse.md) |
| Accessibility | [accessibility-audit.md](docs/accessibility-audit.md), [screen-reader pass](docs/runbooks/screen-reader-pass.md) |
| Watching a newcomer use it | [first-use-test.md](docs/first-use-test.md), [record sheet](docs/first-use-test/record-sheet.md), [sample conversation](docs/first-use-test/sample-conversation.md) |

## Operations and security

Start with the [operations guide](docs/operations/OPERATIONS.md) and [security and privacy](docs/security/SECURITY_AND_PRIVACY.md). To report a weakness: [SECURITY.md](SECURITY.md).

| Procedure | Runbook | Has it been done? |
| --- | --- | --- |
| Set up the owner's accounts and the bot | [owner-setup](docs/runbooks/owner-setup.md), [bot-identity-switchover](docs/runbooks/bot-identity-switchover.md) | Yes |
| Deploy to staging | [staging-deploy](docs/runbooks/staging-deploy.md) | Yes, on most merges since 2026-11-24 |
| Deploy to production | [production-deploy](docs/runbooks/production-deploy.md) | **Never** |
| Someone lost their second step | [second-step-lost](docs/runbooks/second-step-lost.md) | In tests only |
| Roll back, or restore data | [rollback-and-restore](docs/runbooks/rollback-and-restore.md) | The restore steps, in drills. No recorded real use |
| Back up, and practise restoring | [backup-and-restore-drill](docs/runbooks/backup-and-restore-drill.md) | Yes: in CI, at full size locally, and on staging |
| Rebuild on a new server | [rebuild-on-new-server](docs/runbooks/rebuild-on-new-server.md) | **Never rehearsed** |
| Monitoring and errors | [monitoring](docs/runbooks/monitoring.md), [error-tracking](docs/runbooks/error-tracking.md), [uptime-and-disk-alert](docs/runbooks/uptime-and-disk-alert.md), [rules and metrics](infra/monitoring/README.md) | Staging only |
| Check headers, images and dependencies | [security-checks](docs/runbooks/security-checks.md) | In CI |
| Put Cloudflare in front | [cloudflare](docs/runbooks/cloudflare.md) | See the runbook's status line |
| Register with AccessLobby | [accesslobby-client-registration](docs/runbooks/accesslobby-client-registration.md) | On staging |
| Measure search and import at full size | [search-speed](docs/runbooks/search-speed.md), [big-import](docs/runbooks/big-import.md) | On a development computer only |
| Read a release record | [infra/releases/README.md](infra/releases/README.md) | Yes |

## Decisions

The records are in [docs/adr/](docs/adr/). [docs/governance/DECISIONS.md](docs/governance/DECISIONS.md) lists all of them with what was built and what still carries an old status line. [TECHNICAL_DECISIONS.md](docs/lessons/TECHNICAL_DECISIONS.md) says how each looks in hindsight, including decisions that have no record.

## Risks, debt and what comes next

| Question | Document |
| --- | --- |
| What could go wrong? | [docs/governance/RISKS.md](docs/governance/RISKS.md) |
| What is broken, unproven or unfinished? | [KNOWN_ISSUES_AND_TECHNICAL_DEBT.md](docs/lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) (KI numbers) |
| What is advised next? | [RECOMMENDATIONS.md](docs/lessons/RECOMMENDATIONS.md) (R numbers) |
| What is being built now? | [Open pull requests](https://github.com/WB-DevWorld/POII/pulls), [issues](https://github.com/WB-DevWorld/POII/issues) |
| How does POII measure against known standards? | [docs/governance/STANDARDS.md](docs/governance/STANDARDS.md) |

## Lessons

[LESSONS_LEARNED.md](LESSONS_LEARNED.md) explains how lessons are kept and how to add one. The lessons themselves are in [docs/lessons/](docs/lessons/README.md): [the numbered list](docs/lessons/LESSONS_LEARNED.md) and [what we would do differently](docs/lessons/WHAT_WE_WOULD_DO_DIFFERENTLY.md).

## Where a usual document name lives here

Some documents that projects often have are part of another one here, so that each fact has one home.

| Looking for | It is in |
| --- | --- |
| Vision, objectives, requirements, status | [Overview](docs/project/OVERVIEW.md), [BUILD-BASELINE.md](BUILD-BASELINE.md) |
| System design, tech stack | [Architecture](docs/architecture/ARCHITECTURE.md) |
| Coding standards | [Development guide](docs/engineering/DEVELOPMENT.md#conventions) |
| Dependency management | [CI and delivery](docs/engineering/CI_CD.md#dependencies) |
| Build, deployment, backup, disaster recovery, incident response | [Operations guide](docs/operations/OPERATIONS.md) |
| Roadmap, backlog | [BUILD-BASELINE.md](BUILD-BASELINE.md) and open issues. There is no other plan |
| Changelog, release notes | Merged pull requests, [CURRENT-WORK.md](CURRENT-WORK.md) and [infra/releases/](infra/releases/). POII has no numbered releases yet |
| Best practices, reusable patterns | [Knowledge transfer](docs/governance/KNOWLEDGE_TRANSFER.md) |

## What is not in this repository

The repository is public, so some knowledge is held elsewhere on purpose. A new owner needs it from the present owner.

| Held privately | Why it matters |
| --- | --- |
| The owner's decisions in their own words | The ADRs apply them. They win if an ADR misreads one |
| Exported working conversations and reviews from October to December 2026 | Reasons behind early choices |
| Server access, deploy tool settings, all keys, the private backup key | Nobody can run or restore POII without them |
| The monitoring server and its alert routing | Kept in a separate private repository |
