# Technical decisions, looking back

The decisions themselves are in [docs/adr/](../adr/), and those files win. This page adds one thing they cannot have: **how each one looks now**. The "Looking back" column is our **conclusion**. The rest is **fact**.

"Merged" means the main part is on `main`. The status line inside some records is out of date ([KI-24](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-24)).

## Decision records

| Decision | Main reason | State | Looking back |
| --- | --- | --- | --- |
| [0001](../adr/0001-ownership.md) One writable master per record | No two systems arguing about a fact | In use | Keep. It also settles questions between teams |
| [0002](../adr/0002-stack-and-repository-layout.md) One TypeScript monorepo, Next.js and NestJS | One language and one shared contract | In use | Keep |
| [0003](../adr/0003-drizzle-and-expand-contract-migrations.md) Drizzle, plain SQL migrations that only add first | Old and new code can run side by side | In use | Keep. Numbered files clash between branches ([L-12](LESSONS_LEARNED.md#l-12)) |
| [0004](../adr/0004-identity-port-and-adapters.md) Identity behind a port | Works alone and with the company sign-in | In use | Keep. Three adapters now sit behind it |
| [0005](../adr/0005-record-model-attribution-approval-and-time.md) Who said, who approved, what replaced it, and when, all separate | The core promise | In use | The best early decision |
| [0006](../adr/0006-continuous-deployment-and-risk-classes.md) Deploy continuously, approve by risk | Agents move fast on safe changes only | In use to staging | Keep. Needs a shorter CI |
| [0007](../adr/0007-ai-execution-port-disclosure-and-caps.md) AI optional, previewed, capped | No surprise in what is sent or spent | In use | Keep |
| [0008](../adr/0008-search-and-context-pack-format.md) PostgreSQL full-text search and a versioned export | No extra service | In use | Enough at 100 MB. At 1 GB it needed a cap on ranking ([#250](https://github.com/WB-DevWorld/POII/pull/250)) |
| [0009](../adr/0009-local-signin-and-owner-tokens.md) Better Auth for local sign-in | No home-made password code | In use | Right, one step late ([#32](https://github.com/WB-DevWorld/POII/pull/32)) |
| [0010](../adr/0010-staging-deploy-mechanics.md) Staging by digest through Dokploy | Exactly what was tested gets deployed | In use | Keep. The chain around it needed five repairs |
| [0011](../adr/0011-mindmesh-execution-adapter-contract.md) A contract for a future AI router | Settle the shape early | Interface only | Perhaps too early: no one uses it yet |
| [0012](../adr/0012-accesslobby-oidc-adapter.md) AccessLobby with explicit account linking | One identity, nobody linked by accident | On staging | Good rules, but built before the other side was stable |
| [0013](../adr/0013-production-promotion-mechanics.md) Promote what staging served | No rebuild for production | Merged, never run | Unproven. Should have been tried in November |
| [0014](../adr/0014-language-and-screens.md) Plain words for people, codes for programs | Readable by a newcomer | In use | Keep, and test it, because it slips |
| [0015](../adr/0015-release-one-widened.md) A wider release one | A newcomer did not know where to begin | Merged | Right about the problem. Too much at once |
| [0016](../adr/0016-many-users.md) Built for many users, switched on later | Avoid a rewrite | First parts merged | Paid off when people and share links came |
| [0017](../adr/0017-background-jobs-and-resumable-uploads.md) Jobs in PostgreSQL | No queue service to run | In use | Keep |
| [0018](../adr/0018-ai-models-per-task.md) Models by task, versioned prices | Cost follows the task | Merged | Keep. It also exposed a wrong price |
| [0019](../adr/0019-ai-consent-modes.md) Three ways to consent to AI | Previewing every message is tiring | Merged | Too early to say |
| [0020](../adr/0020-ask-poii.md) Ask POII answers from confirmed records first | Trustworthy answers with sources | Merged | Good order: protection before answers |
| [0021](../adr/0021-ai-organising-suggestions.md) AI suggests, a person accepts | A person decides | Merged | Too early to say |
| [0022](../adr/0022-approver-ai-allowance.md) A separate AI allowance per approver, off | Shared spending without risk | Merged, off | No one has needed it yet |
| [0023](../adr/0023-new-look-is-release-one.md) The New look is release one | The screens undersold the product | Merged | Right, and it should have come first |
| [0024](../adr/0024-ask-poii-work-with-a-model.md) The model may ask to read more | Better answers, every read listed | Partly merged | Unfinished |
| [0025](../adr/0025-files-that-are-not-text.md) Keep the original file, read text from it | PDF and office files | Partly merged | Reading in a locked-down process is worth copying |
| [0026](../adr/0026-capture-from-connected-tools.md) Save chats from connected tools as they happen | Less manual work | Partly merged | Too early to say |
| [0027](../adr/0027-features-beyond-release-one-off-by-default.md) Extra features now, each off by default | Close gaps to other products | The rule is merged. The features are not | "Off by default" is a good rule. The timing was not |
| 0028 Search by meaning with a small local model | No provider, no key, nothing leaves the server | On [#409](https://github.com/WB-DevWorld/POII/pull/409) | Promising. Costs memory. Not tried on staging |
| 0029 Meetings and past chats | Capture where talk happens | On [#415](https://github.com/WB-DevWorld/POII/pull/415) | Not tested with a real recording |

## Decisions that have no record of their own

These shape the code and are written down only in pull requests or in the project's instructions. **Recommendation:** give the first two a short record.

| Decision | Where it can be seen | Looking back |
| --- | --- | --- |
| The API stays REST. Pages get combined endpoints, not a query language | [#379](https://github.com/WB-DevWorld/POII/pull/379), [docs/api.md](../api.md) | Works well. The problem was the calls, not REST |
| Page budgets: 6 calls, 2 rounds, 150 KB of JSON, lists of 50 and at most 100 | [#395](https://github.com/WB-DevWorld/POII/pull/395), [#419](https://github.com/WB-DevWorld/POII/pull/419) | Should have existed from the first page |
| A refused optional setting switches off its feature | [#383](https://github.com/WB-DevWorld/POII/pull/383) | Extend it to every optional feature |
| One merge at a time, each checked on staging | [CURRENT-WORK.md](../../CURRENT-WORK.md) | Right while staging is the only proof. Slow |
| The launch status lives on a branch, not on `main` | [#399](https://github.com/WB-DevWorld/POII/pull/399) | Right, because each merge to `main` deploys |

## Tools

| Tool | Used for | Would we choose it again? |
| --- | --- | --- |
| PostgreSQL 17 | Data, search, jobs | Yes |
| Next.js 16 | Web app that works without JavaScript | Yes. Watch the order of CSS ([L-45](LESSONS_LEARNED.md#l-45)) |
| NestJS 12 | API | Yes |
| Drizzle with an own runner | Schema and migrations | Yes, with the snapshot check from the start |
| Better Auth | Local sign-in | Yes |
| Playwright with axe | Journeys, layout, accessibility | Yes, split into parallel parts |
| `node --test` | Unit and API tests | Yes. Type-check the tests separately ([L-46](LESSONS_LEARNED.md#l-46)) |
| GitHub Actions | CI and release | Yes. Learn its token and event rules first ([L-06](LESSONS_LEARNED.md#l-06)) |
| Dokploy | Deploys | Works. One shared instance ties teams together ([L-23](LESSONS_LEARNED.md#l-23)) |
