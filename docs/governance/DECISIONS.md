# Decisions

Every decision record, and what became of it. The records in [docs/adr/](../adr/) win. How each looks in hindsight is in [TECHNICAL_DECISIONS.md](../lessons/TECHNICAL_DECISIONS.md).

**Read this first.** Records from 0010 on often begin with "proposed" or "design only". That line was written before the owner's review and was not changed afterwards. "Approved" below means **VERIFIED**: the owner approved the pull request on GitHub that brought the record in (read on 2026-12-24). "Built" was checked on `main` `a5994aa`.

| Record | Decision | Approved | State |
| --- | --- | --- | --- |
| [ADR-0001](../adr/0001-ownership.md) | One writable master for each record | Record says accepted | In use |
| [ADR-0002](../adr/0002-stack-and-repository-layout.md) | One TypeScript monorepo: NestJS, Next.js, PostgreSQL | Record says accepted | In use |
| [ADR-0003](../adr/0003-drizzle-and-expand-contract-migrations.md) | Drizzle, and migrations that add before they remove | Record says accepted | In use |
| [ADR-0004](../adr/0004-identity-port-and-adapters.md) | Sign-in behind a port | Record says accepted | In use |
| [ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md) | Who said it, who approved it, what it replaced and when are separate | Record says accepted | In use |
| [ADR-0006](../adr/0006-continuous-deployment-and-risk-classes.md) | Deploy continuously; approve by risk of the path | Record says accepted | In use up to staging |
| [ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md) | AI is optional, previewed and capped | Record says accepted | In use |
| [ADR-0008](../adr/0008-search-and-context-pack-format.md) | PostgreSQL full-text search and a versioned context pack | Record says accepted | In use |
| [ADR-0009](../adr/0009-local-signin-and-owner-tokens.md) | Better Auth for the password sign-in; scoped tokens | Record says accepted | In use |
| [ADR-0010](../adr/0010-staging-deploy-mechanics.md) | Staging by image digest through Dokploy | [#30](https://github.com/WB-DevWorld/POII/pull/30) | In use since 2026-11-24. Its status line still says it never ran |
| [ADR-0011](../adr/0011-mindmesh-execution-adapter-contract.md) | A contract for MindMesh as an AI router | [#42](https://github.com/WB-DevWorld/POII/pull/42) | Contract only. No code |
| [ADR-0012](../adr/0012-accesslobby-oidc-adapter.md) | AccessLobby sign-in with explicit linking | [#47](https://github.com/WB-DevWorld/POII/pull/47) | Built. On staging since 2026-12-21 |
| [ADR-0013](../adr/0013-production-promotion-mechanics.md) | Promote to production what staging served | [#85](https://github.com/WB-DevWorld/POII/pull/85) | Built, switched off, never run |
| [ADR-0014](../adr/0014-language-and-screens.md) | Plain words for people, codes for programs | [#109](https://github.com/WB-DevWorld/POII/pull/109) | In use |
| [ADR-0015](../adr/0015-release-one-widened.md) | A wider release one | Record says accepted | Built, except the parts ADR-0023 added |
| [ADR-0016](../adr/0016-many-users.md) | Built for many users, switched on later | [#115](https://github.com/WB-DevWorld/POII/pull/115) | People, invitations and share links are built. Team administration is on branches |
| [ADR-0017](../adr/0017-background-jobs-and-resumable-uploads.md) | Jobs in PostgreSQL; uploads that resume | [#126](https://github.com/WB-DevWorld/POII/pull/126) | In use |
| [ADR-0018](../adr/0018-ai-models-per-task.md) | AI models by task, with versioned prices | [#182](https://github.com/WB-DevWorld/POII/pull/182) | Built |
| [ADR-0019](../adr/0019-ai-consent-modes.md) | Three ways to consent to AI | [#195](https://github.com/WB-DevWorld/POII/pull/195) | Built |
| [ADR-0020](../adr/0020-ask-poii.md) | Ask POII answers from confirmed records first | [#203](https://github.com/WB-DevWorld/POII/pull/203) | Built |
| [ADR-0021](../adr/0021-ai-organising-suggestions.md) | AI suggests how to organise; a person accepts | [#200](https://github.com/WB-DevWorld/POII/pull/200) | Built |
| [ADR-0022](../adr/0022-approver-ai-allowance.md) | An approver's own AI allowance, off by default | [#216](https://github.com/WB-DevWorld/POII/pull/216) | Built |
| [ADR-0023](../adr/0023-new-look-is-release-one.md) | The New look is release one; memory, context and decisions together | Record says accepted | The look is built, apart from a few pages in open pull requests. The five memory items are built; [what is still open](../project/OVERVIEW.md#scope) |
| [ADR-0024](../adr/0024-ask-poii-work-with-a-model.md) | Ask POII, "Work with a model" | [#285](https://github.com/WB-DevWorld/POII/pull/285) | Built. Not yet run with a real provider |
| [ADR-0025](../adr/0025-files-that-are-not-text.md) | Files that are not text | [#283](https://github.com/WB-DevWorld/POII/pull/283) | Built for PDF, Word, Excel and PowerPoint. Scans are kept, not read |
| [ADR-0026](../adr/0026-capture-from-connected-tools.md) | Saving chats from connected tools | [#305](https://github.com/WB-DevWorld/POII/pull/305) | Built, off by default. No live chat saved yet |
| [ADR-0027](../adr/0027-features-beyond-release-one-off-by-default.md) | Features beyond release one are built now, each off by default; release one is accepted with all of them off | [#403](https://github.com/WB-DevWorld/POII/pull/403) | The rule only. The features are open pull requests |
| [ADR-0028](../adr/0028-search-by-meaning.md) | Search by meaning beside the search by words, with a small model on the server | [#409](https://github.com/WB-DevWorld/POII/pull/409) | Built, off by default (`POII_MEANING_SEARCH_ENABLED`) |
| [ADR-0029](../adr/0029-meetings-and-past-chats.md) | Meetings from transcripts and recordings, and past chats sent in by a script | [#415](https://github.com/WB-DevWorld/POII/pull/415) | Built, off by default (`POII_MEETINGS_ENABLED`, `POII_PAST_CHATS_ENABLED`) |

Records 0028 and 0029 exist only on open pull requests: search by meaning ([#409](https://github.com/WB-DevWorld/POII/pull/409)), and meetings and past chats ([#415](https://github.com/WB-DevWorld/POII/pull/415)).

## The owner's decisions behind them

The owner decided in five rounds, recorded privately: 9 October (scope, identity, ownership, delivery, delegation), 30 November (a wider release one), 6 December (the New look, and memory, context and decisions together), 11 December (launch as soon as possible) and 23 December (extra features now, each off by default). [BUILD-BASELINE §2](../../BUILD-BASELINE.md) applies the first three.

## Decisions without a record

They shape the code and stand only in a pull request or a guide.

| Decision | Where |
| --- | --- |
| The API stays REST. A page that needs much gets one combined endpoint | [#379](https://github.com/WB-DevWorld/POII/pull/379) |
| Page budgets: 6 calls, 2 rounds, 150 KB; lists of 50, at most 100 | [page-budgets.md](../quality/page-budgets.md) |
| A refused AccessLobby setting turns off only AccessLobby | [#383](https://github.com/WB-DevWorld/POII/pull/383) |
| Lessons are reviewed every three days | [docs/lessons/](../lessons/README.md#keeping-it-current) |
| Documentation is maintained with the code | [DOCUMENTATION_MAINTENANCE.md](../../DOCUMENTATION_MAINTENANCE.md) |

**RECOMMENDED:** give the first two a short record.

## Making a new one

1. Take the next free number. Look at open pull requests too.
2. Half a page: context, decision, consequences. Say what it changes in earlier records.
3. The owner reviews it, because `docs/adr/` is gated.
4. Add its row here in the same pull request.
5. When it is built, or replaced, correct its status line and its row. Never delete a record.
