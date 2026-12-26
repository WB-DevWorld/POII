# Project history

From the first commit on 2026-10-09 to 2026-12-25. Unless marked otherwise, statements here are **facts** taken from the linked pull request, the [ledger](../../CURRENT-WORK.md) or the [live facts](../../LIVE-ENVIRONMENT-FACTS.md). The labels are explained in the [README](README.md).

## In one page

| | |
| --- | --- |
| Pull requests | On 2026-12-25: 427 opened, 370 merged. 354 of the merged ones were opened by the project's bot, 11 by Dependabot, 5 from the owner's account |
| Days with a merge | 28 of the 78 days |
| Code on `main` (2026-12-23) | About 85,000 lines of TypeScript source and 64,000 lines of tests, in 274 test files |
| Staging | Live since 2026-11-24 |
| Production | **Does not exist.** Its workflow has never deployed anything |
| Open | 30 pull requests on 2026-12-23, 19 on 2026-12-25. Nine of them are optional features |

## Timeline

| When | What | Merges |
| --- | --- | --- |
| 9 to 13 October | Foundation, manual journey, release rules, sign-in, AI port, backups, imports, AccessLobby adapter | 31 |
| 14 October to 23 November | No merges. The ledger has one entry for the whole period, so the reason is not established here | 0 |
| 24 to 28 November | First staging deploy, automatic release chain, image scanning, plain words on screen | 41 |
| 30 November to 7 December | Release one widened, then built: reading, import library, folders, labels, people, offline, connector, Ask POII, organising, measurements | 165 |
| 8 to 11 December | No merges | 0 |
| 12 to 18 December | The New look, AccessLobby's newer contract, fewer API calls | 83 |
| 17 to 21 December | Staging's API was down for about four days | |
| 21 to 23 December | Recovery, page budgets, launch audit, nine optional features built on branches | 21 |
| 24 December | The launch changes merged in groups, the knowledge base, page budgets in CI | 29 |
| 25 December | No merges. Seven changes waited for approval, and the computer that merges was offline | 0 |

## Task by task

Each entry uses the same headings: what it was, why, how, what changed, what was hard, how it was solved, the result, what is left, and what we would improve.

### T1 · Foundation and the manual journey

- **What and why.** Record a source, propose a record from it, confirm it, replace it, find it, export it, all without AI. This is the core promise, so it came first.
- **How.** Domain model and HTTP contract first, then an API session and a web session working against the same written contract. [#10](https://github.com/WB-DevWorld/POII/pull/10), [#26](https://github.com/WB-DevWorld/POII/pull/26).
- **Where.** [packages/contracts/src/api.ts](../../packages/contracts/src/api.ts), [apps/api/src/domain](../../apps/api/src/domain), [apps/api/src/db/schema](../../apps/api/src/db/schema), [ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md).
- **Hard part.** [#10](https://github.com/WB-DevWorld/POII/pull/10) was a gated change and was merged without the owner's approval. The builder reasoned that a first implementation was already covered by the commission. It also attributed words to the owner that the commission does not contain.
- **Solved by.** The owner approved it afterwards, the record was corrected, and the rule became a technical check (T2).
- **Result.** Merged within two days, and the model has held since.
- **Left.** Several small follow-ups were listed and not all revisited, such as reverting a source to earlier content.
- **Improve.** Build the approval check before the first gated change ([L-01](LESSONS_LEARNED.md#l-01), [L-03](LESSONS_LEARNED.md#l-03)).

### T2 · Release rules, bot identity and risk classes

- **What and why.** Let agents merge safe changes alone, and stop them on sensitive ones.
- **How.** Changed file paths decide the class. The class is a required check, and a gated change needs the owner's GitHub review on the exact commit. [#28](https://github.com/WB-DevWorld/POII/pull/28), [#29](https://github.com/WB-DevWorld/POII/pull/29), [#35](https://github.com/WB-DevWorld/POII/pull/35), [#36](https://github.com/WB-DevWorld/POII/pull/36), [#41](https://github.com/WB-DevWorld/POII/pull/41), [#48](https://github.com/WB-DevWorld/POII/pull/48), [#196](https://github.com/WB-DevWorld/POII/pull/196), [#206](https://github.com/WB-DevWorld/POII/pull/206), [#281](https://github.com/WB-DevWorld/POII/pull/281), [#339](https://github.com/WB-DevWorld/POII/pull/339).
- **Where.** [.github/release-policy](../../.github/release-policy), [risk-classify.yml](../../.github/workflows/risk-classify.yml), [release-policy.md](../release-policy.md), [ADR-0006](../adr/0006-continuous-deployment-and-risk-classes.md).
- **Hard part.** The classifier had holes: `scripts/` was described as gated but matched no rule, a renamed file was judged by its new path only, AI limits lived in a routine file, and a re-run judged a pull request by its old labels. In the first days, agents also used the owner's login for some GitHub actions.
- **Solved by.** A check that every sensitive file is matched by a rule, tests of the classifier, reading the live state instead of the event, and removing the owner's credentials from agent sessions.
- **Result.** No gated change has merged without the owner's review since [#35](https://github.com/WB-DevWorld/POII/pull/35), as far as the record shows.
- **Left.** The chat phrase is still a rule and not a check. Dependency resolution alone is routine; the owner has not decided whether it should be.
- **Improve.** Start with the coverage check and separate credentials ([L-02](LESSONS_LEARNED.md#l-02), [L-04](LESSONS_LEARNED.md#l-04), [L-05](LESSONS_LEARNED.md#l-05)).

### T3 · Sign-in, owner tokens and people

- **What and why.** One owner first, then invited people with roles, without rewriting.
- **How.** Better Auth for passwords and sessions behind POII's own identity port. A first version written in-house was replaced on the owner's instruction before merging. [#32](https://github.com/WB-DevWorld/POII/pull/32), [#171](https://github.com/WB-DevWorld/POII/pull/171), [#173](https://github.com/WB-DevWorld/POII/pull/173), [#174](https://github.com/WB-DevWorld/POII/pull/174), [#175](https://github.com/WB-DevWorld/POII/pull/175), [#178](https://github.com/WB-DevWorld/POII/pull/178).
- **Where.** [better-auth.identity.ts](../../apps/api/src/adapters/better-auth.identity.ts), [authorization](../../apps/api/src/authorization), [ADR-0009](../adr/0009-local-signin-and-owner-tokens.md), [ADR-0016](../adr/0016-many-users.md).
- **Hard part.** After a correct password the form stayed on screen until a reload ([#82](https://github.com/WB-DevWorld/POII/pull/82)). A race refused the right person just after a restore ([#218](https://github.com/WB-DevWorld/POII/pull/218)).
- **Solved by.** Fixes with browser and API tests.
- **Result.** In use on staging since 24 November.
- **Left.** Team administration, the audit export and team sign-in are on branches ([#411](https://github.com/WB-DevWorld/POII/pull/411), [#412](https://github.com/WB-DevWorld/POII/pull/412), [#418](https://github.com/WB-DevWorld/POII/pull/418)), not merged.
- **Improve.** Choose the library before writing the first version ([L-39](LESSONS_LEARNED.md#l-39)).

### T4 · AI behind a port, with previews and caps

- **What and why.** AI is optional and replaceable. Nobody should be surprised by what was sent or spent.
- **How.** One port with adapters for two providers and "off". Each action is previewed, then sent. Caps are held inside POII. Later came models by task, consent modes, reuse of stored answers and an allowance per approver. [#33](https://github.com/WB-DevWorld/POII/pull/33), [#177](https://github.com/WB-DevWorld/POII/pull/177), [#184](https://github.com/WB-DevWorld/POII/pull/184), [#189](https://github.com/WB-DevWorld/POII/pull/189), [#197](https://github.com/WB-DevWorld/POII/pull/197), [#199](https://github.com/WB-DevWorld/POII/pull/199), [#202](https://github.com/WB-DevWorld/POII/pull/202), [#210](https://github.com/WB-DevWorld/POII/pull/210), [#217](https://github.com/WB-DevWorld/POII/pull/217).
- **Where.** [apps/api/src/ai](../../apps/api/src/ai), [ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md), [ADR-0018](../adr/0018-ai-models-per-task.md), [ADR-0019](../adr/0019-ai-consent-modes.md), [ADR-0022](../adr/0022-approver-ai-allowance.md).
- **Hard part.** One price was wrong and cache writes were counted at the wrong rate. Running out of provider credit looked like a fault that could be retried ([#105](https://github.com/WB-DevWorld/POII/pull/105)).
- **Solved by.** Versioned prices and a separate outcome for "out of credit".
- **Result.** The first real call, to Anthropic, ran on staging on 2026-11-25 and its cost matched the reported usage.
- **Left.** No real OpenAI call has run. The cost per 100 organised conversations has never been measured.
- **Improve.** Make one cheap real call per provider as soon as its adapter exists ([L-37](LESSONS_LEARNED.md#l-37)).

### T5 · Staging and the automatic release chain

- **What and why.** Every merge should reach staging without anyone pressing a button, by exact image digest.
- **How.** CI builds and scans images, a script points Dokploy at the digests, a smoke test checks the result, and a manifest records it. [#30](https://github.com/WB-DevWorld/POII/pull/30), [#75](https://github.com/WB-DevWorld/POII/pull/75), [#84](https://github.com/WB-DevWorld/POII/pull/84), [#86](https://github.com/WB-DevWorld/POII/pull/86), [#120](https://github.com/WB-DevWorld/POII/pull/120), [#162](https://github.com/WB-DevWorld/POII/pull/162), [#297](https://github.com/WB-DevWorld/POII/pull/297), [#370](https://github.com/WB-DevWorld/POII/pull/370), [#371](https://github.com/WB-DevWorld/POII/pull/371).
- **Where.** [publish.yml](../../.github/workflows/publish.yml), [deploy-staging.yml](../../.github/workflows/deploy-staging.yml), [main-ci-catchup.sh](../../infra/scripts/main-ci-catchup.sh), [dokploy-deploy.mjs](../../infra/scripts/dokploy-deploy.mjs), [ADR-0010](../adr/0010-staging-deploy-mechanics.md).
- **Hard part.** The script was written in October and first ran on 24 November. Then the chain broke in five ways in turn: automatic merges started no CI, automatic CI started no publish, the publish run carried the wrong commit's label, GitHub's run list lagged, and CI outgrew two time limits.
- **Solved by.** A script that walks the whole path itself, deploying the commit that was built, reading runs by id, and longer limits.
- **Result.** From merge to staging took about nine minutes in November. By late December it takes 40 to 50, mostly CI.
- **Left.** CI is one long job. Each merge waits for the one before it.
- **Improve.** [L-06](LESSONS_LEARNED.md#l-06), [L-07](LESSONS_LEARNED.md#l-07), [L-08](LESSONS_LEARNED.md#l-08).

### T6 · The pages that never finished loading

- **What and why.** On 2026-11-25 two staging pages hung for the owner and for nobody else.
- **How.** Time limits and request ids were added first ([#77](https://github.com/WB-DevWorld/POII/pull/77)). The hang came back without a time-out message, which showed that the request never reached POII. Watching the browser's connection then showed HTTP/3 stalling.
- **Where.** The server's proxy, not this repository. [staging-smoke.sh](../../infra/scripts/staging-smoke.sh) now fails if HTTP/3 is offered again ([#80](https://github.com/WB-DevWorld/POII/pull/80)).
- **Hard part.** It could not be reproduced locally, and every other tool on the same machine worked.
- **Solved by.** The owner removed HTTP/3 from the proxy. Why it stalled was never established.
- **Result.** No return recorded. The time limits stayed, because they were missing anyway.
- **Improve.** [L-20](LESSONS_LEARNED.md#l-20), [L-21](LESSONS_LEARNED.md#l-21).

### T7 · Widening release one: reading, importing, filing, labelling

- **What and why.** The owner found the screens worked but a newcomer would not know where to start. Release one was widened on 30 November ([ADR-0015](../adr/0015-release-one-widened.md)).
- **How.** Reading view with marks in place, an import library run by jobs, folders, labels and rules, recognition without AI. [#121](https://github.com/WB-DevWorld/POII/pull/121), [#123](https://github.com/WB-DevWorld/POII/pull/123), [#124](https://github.com/WB-DevWorld/POII/pull/124), [#126](https://github.com/WB-DevWorld/POII/pull/126), [#127](https://github.com/WB-DevWorld/POII/pull/127), [#130](https://github.com/WB-DevWorld/POII/pull/130) to [#133](https://github.com/WB-DevWorld/POII/pull/133), [#136](https://github.com/WB-DevWorld/POII/pull/136), [#143](https://github.com/WB-DevWorld/POII/pull/143), [#144](https://github.com/WB-DevWorld/POII/pull/144).
- **Where.** [apps/api/src/modules](../../apps/api/src/modules), [job-runner.ts](../../apps/api/src/jobs/job-runner.ts), [ADR-0017](../adr/0017-background-jobs-and-resumable-uploads.md).
- **Hard part.** A real fault in the first version: bringing in text again as "never send to AI" returned the old copy and silently dropped the choice ([#114](https://github.com/WB-DevWorld/POII/pull/114)).
- **Solved by.** The strictest setting now always wins, and every arrival is recorded.
- **Result.** Merged in about three days.
- **Left.** Many of these screens were redrawn two weeks later (T12).
- **Improve.** Test the first screens with a newcomer before building the next ten ([L-40](LESSONS_LEARNED.md#l-40)).

### T8 · Backups and restore

- **What and why.** The record is worthless if it can be lost.
- **How.** Format v2 made and restored by jobs, encryption with public keys only on the server, a drill in CI and one at full size. [#31](https://github.com/WB-DevWorld/POII/pull/31), [#83](https://github.com/WB-DevWorld/POII/pull/83), [#135](https://github.com/WB-DevWorld/POII/pull/135), [#153](https://github.com/WB-DevWorld/POII/pull/153), [#251](https://github.com/WB-DevWorld/POII/pull/251).
- **Where.** [backup-runner.ts](../../apps/api/src/ops/backup-runner.ts), [drill.ts](../../apps/api/src/ops/drill.ts), [restore-drill.sh](../../infra/scripts/restore-drill.sh), [the drill runbook](../runbooks/backup-and-restore-drill.md).
- **Hard part.** The small drill said nothing about time. At 1 GB a backup took 3.2 minutes and a restore 44.
- **Result.** The first staging backup ran on 2026-12-12, and a drill from it passed the same day. Backups run nightly, except while the API was down.
- **Left.** A backup target on staging came 18 days after staging went live.
- **Improve.** [L-26](LESSONS_LEARNED.md#l-26).

### T9 · Offline reading and installing as an app

- **What and why.** Read on a phone with no signal, and never lose a typed draft.
- **How.** A service worker, copies kept per device, drafts that wait. [#176](https://github.com/WB-DevWorld/POII/pull/176), [#180](https://github.com/WB-DevWorld/POII/pull/180), [#186](https://github.com/WB-DevWorld/POII/pull/186), [#190](https://github.com/WB-DevWorld/POII/pull/190), [#208](https://github.com/WB-DevWorld/POII/pull/208).
- **Where.** [service-worker.ts](../../apps/web/src/lib/service-worker.ts), [offline-drafts.ts](../../apps/web/src/lib/offline-drafts.ts).
- **Hard part.** The worker swallowed page timing reports ([#208](https://github.com/WB-DevWorld/POII/pull/208)). Much later an audit found that a mark whose answer was lost could be saved twice, and that the page said "Not sent" when nobody knew.
- **Solved by.** [#208](https://github.com/WB-DevWorld/POII/pull/208) is merged. The other two merged on 24 December ([#405](https://github.com/WB-DevWorld/POII/pull/405), [#408](https://github.com/WB-DevWorld/POII/pull/408)). A CI run then found a rarer way to the same double save ([#444](https://github.com/WB-DevWorld/POII/pull/444), merged on 26 December).
- **Improve.** Test the lost answer, not only the lost connection ([L-31](LESSONS_LEARNED.md#l-31), [L-43](LESSONS_LEARNED.md#l-43)).

### T10 · Connector, MCP and Ask POII

- **What and why.** Any assistant should be able to read the record. People should be able to ask it questions and get cited answers.
- **How.** Read tools over MCP, an OAuth connector that is off by default, then chats in seven steps with "never send" finished before any answer could be sent. [#45](https://github.com/WB-DevWorld/POII/pull/45), [#179](https://github.com/WB-DevWorld/POII/pull/179), [#185](https://github.com/WB-DevWorld/POII/pull/185), [#203](https://github.com/WB-DevWorld/POII/pull/203), [#214](https://github.com/WB-DevWorld/POII/pull/214), [#242](https://github.com/WB-DevWorld/POII/pull/242), [#244](https://github.com/WB-DevWorld/POII/pull/244), [#246](https://github.com/WB-DevWorld/POII/pull/246), [#255](https://github.com/WB-DevWorld/POII/pull/255), [#257](https://github.com/WB-DevWorld/POII/pull/257).
- **Where.** [connector](../../apps/api/src/modules/connector), [chats](../../apps/api/src/modules/chats), [ask-answer.ts](../../apps/api/src/ai/ask-answer.ts), [ADR-0020](../adr/0020-ask-poii.md).
- **Hard part.** Pressing Send twice could run twice, because the key that prevents repeats was stored at the end ([#275](https://github.com/WB-DevWorld/POII/pull/275)).
- **Solved by.** The key is claimed before any work starts.
- **Result.** Merged. The second mode, where the model asks for more material, has its adapters merged ([#309](https://github.com/WB-DevWorld/POII/pull/309)) and is not finished.
- **Improve.** [L-31](LESSONS_LEARNED.md#l-31). The order, protection before capability, is worth copying ([L-28](LESSONS_LEARNED.md#l-28)).

### T11 · Measuring instead of assuming

- **What and why.** ADR-0015 set numeric targets for speed, size, accessibility and recovery.
- **How.** A made-up workspace of 2,000 sources and 1 GB, a made-up 300 MB export, CI checks of page weight and layout, and real-user timing. [#183](https://github.com/WB-DevWorld/POII/pull/183), [#191](https://github.com/WB-DevWorld/POII/pull/191), [#193](https://github.com/WB-DevWorld/POII/pull/193), [#209](https://github.com/WB-DevWorld/POII/pull/209), [#225](https://github.com/WB-DevWorld/POII/pull/225), [#226](https://github.com/WB-DevWorld/POII/pull/226), [#249](https://github.com/WB-DevWorld/POII/pull/249), [#250](https://github.com/WB-DevWorld/POII/pull/250).
- **Where.** [synthetic-workspace.ts](../../apps/api/src/ops/synthetic-workspace.ts), [search-speed.ts](../../apps/api/src/ops/search-speed.ts), [release-one-status.md](../release-one-status.md).
- **Result.** Search met its 500 ms target at 100 MB and missed it at 1 GB, so ranking is capped at 5,000 passages and the page says when a list was cut. The import peaked at 566 MB against a limit of 1 GB.
- **Left.** Nothing behind sign-in has been timed on staging.
- **Improve.** [L-34](LESSONS_LEARNED.md#l-34), [L-35](LESSONS_LEARNED.md#l-35).

### T12 · The New look

- **What and why.** On 6 December the owner reviewed a clickable prototype and made it release one ([ADR-0023](../adr/0023-new-look-is-release-one.md)). The screens worked but read like a registry.
- **How.** Tokens first, then shared parts, then each page. Two lanes: one for the frame and folds, one for the pages. [#296](https://github.com/WB-DevWorld/POII/pull/296), [#299](https://github.com/WB-DevWorld/POII/pull/299), [#303](https://github.com/WB-DevWorld/POII/pull/303), [#314](https://github.com/WB-DevWorld/POII/pull/314), [#321](https://github.com/WB-DevWorld/POII/pull/321), [#324](https://github.com/WB-DevWorld/POII/pull/324), [#345](https://github.com/WB-DevWorld/POII/pull/345) to [#355](https://github.com/WB-DevWorld/POII/pull/355), [#358](https://github.com/WB-DevWorld/POII/pull/358) to [#363](https://github.com/WB-DevWorld/POII/pull/363), [#365](https://github.com/WB-DevWorld/POII/pull/365), [#369](https://github.com/WB-DevWorld/POII/pull/369), [#373](https://github.com/WB-DevWorld/POII/pull/373).
- **Where.** [globals.css](../../apps/web/src/app/globals.css), [AppNav.tsx](../../apps/web/src/components/AppNav.tsx), [home](../../apps/web/src/app/home).
- **Hard part.** Work stood still from 7 to 12 December: the instructions for the builder had been written and never delivered. Two pull requests ([#308](https://github.com/WB-DevWorld/POII/pull/308), [#312](https://github.com/WB-DevWorld/POII/pull/312)) were built twice and closed. When staging still looked wrong, twelve finished pull requests were simply waiting to be merged.
- **Solved by.** Agreeing lanes, and comparing rendered screenshots of the prototype and the app at three sizes.
- **Result.** On staging. The last two parts, the settings page ([#364](https://github.com/WB-DevWorld/POII/pull/364)) and the old source details page ([#407](https://github.com/WB-DevWorld/POII/pull/407)), followed on 24 December. [#448](https://github.com/WB-DevWorld/POII/pull/448) is the first of two that finish the details of every page, with a Timeline for projects.
- **Left.** The first-use test and the screen-reader pass have not been done by a person.
- **Improve.** [L-40](LESSONS_LEARNED.md#l-40), [L-41](LESSONS_LEARNED.md#l-41), [L-50](LESSONS_LEARNED.md#l-50), [L-51](LESSONS_LEARNED.md#l-51).

### T13 · Sign-in through AccessLobby

- **What and why.** One identity across the owner's products.
- **How.** An adapter in October ([#47](https://github.com/WB-DevWorld/POII/pull/47)), then a rebuild to the provider's newer contract: an amendment first ([#298](https://github.com/WB-DevWorld/POII/pull/298)), then server-side renewal ([#316](https://github.com/WB-DevWorld/POII/pull/316)), then the sign-in rules ([#372](https://github.com/WB-DevWorld/POII/pull/372)).
- **Where.** [accesslobby-oidc.identity.ts](../../apps/api/src/adapters/accesslobby-oidc.identity.ts), [ADR-0012](../adr/0012-accesslobby-oidc-adapter.md), [the registration runbook](../runbooks/accesslobby-client-registration.md).
- **Hard part.** Every test ran against a mock. The first real environment found two faults no test could: the settings never reached the API ([#378](https://github.com/WB-DevWorld/POII/pull/378)), and once they did, a refused value stopped the whole API (T14).
- **Result.** Switched on on staging on 2026-12-21. A person has connected, signed in and signed out both ways.
- **Left.** A client secret was set on staging on 24 December. To check: renewal, and that disconnecting ends the session. A clearer message after a refusal is prepared ([#433](https://github.com/WB-DevWorld/POII/pull/433)). There is no production registration.
- **Improve.** [L-16](LESSONS_LEARNED.md#l-16), [L-37](LESSONS_LEARNED.md#l-37), [L-38](LESSONS_LEARNED.md#l-38).

### T14 · Four days without a staging API

- **What happened.** From about 16:36 UTC on 2026-12-17 the API did not answer. The first build that passed the AccessLobby settings to it ([#378](https://github.com/WB-DevWorld/POII/pull/378)) had been deployed, and one value was refused at start. The process exited, as it was designed to.
- **Why it lasted.** Agents could not read the server's logs or settings, so the cause was inferred. The fix ([#383](https://github.com/WB-DevWorld/POII/pull/383)) needed an approval and merged on 21 December at 13:50 UTC. Then nothing could be published, because the image scan failed on a newly announced fault in the base image. [#388](https://github.com/WB-DevWorld/POII/pull/388) cleared that at 15:29.
- **Where.** [config.ts](../../apps/api/src/config.ts), [main.ts](../../apps/api/src/main.ts), [the API's Dockerfile](../../apps/api/Dockerfile).
- **Solved by.** A refused AccessLobby value now switches that feature off, and `/health/version` says which setting was refused and never its value. That message then let the owner fix the last wrong value within minutes.
- **Consequence.** No nightly backups while the API was down.
- **Unknown.** Whether the monitoring alerts fired, and who saw them.
- **Improve.** [L-15](LESSONS_LEARNED.md#l-15), [L-17](LESSONS_LEARNED.md#l-17), [L-18](LESSONS_LEARNED.md#l-18), [L-19](LESSONS_LEARNED.md#l-19).

### T15 · Fewer calls per page

- **What and why.** A review on 14 December found pages that called the API once per row. Search could make about 150 calls.
- **How.** First the worst pages ([#379](https://github.com/WB-DevWorld/POII/pull/379), [#382](https://github.com/WB-DevWorld/POII/pull/382)). Then the owner set a budget for every page: at most 6 calls, in 2 rounds, and 150 KB of JSON. Three stacked changes brought every page to it, merged together as [#395](https://github.com/WB-DevWorld/POII/pull/395).
- **Where.** [frame](../../apps/api/src/modules/frame), [apps/web/src/lib/frame.ts](../../apps/web/src/lib/frame.ts), [docs/api.md](../api.md).
- **Hard part.** The three parts could not be merged one by one: each squash would conflict with the next and need a new approval. CI also caught a real fault: signing in through an old address lost part of the menu.
- **Result.** In local tests search went from 116 calls to 4. Pages inside the budget went from 6 of 67 to all 72 for size, and 71 of 72 for calls.
- **Left.** Not timed on staging. The check that keeps it true runs in CI since 24 December ([#419](https://github.com/WB-DevWorld/POII/pull/419)). It does not yet test growth with data.
- **Improve.** [L-29](LESSONS_LEARNED.md#l-29), [L-30](LESSONS_LEARNED.md#l-30), [L-11](LESSONS_LEARNED.md#l-11).

### T16 · Quality audit

- **What and why.** Apply a shared quality standard to POII before launch.
- **How.** A design reference, an experience audit with numbered findings, and a gate for new pages. [#398](https://github.com/WB-DevWorld/POII/pull/398), then [#404](https://github.com/WB-DevWorld/POII/pull/404), [#405](https://github.com/WB-DevWorld/POII/pull/405), [#408](https://github.com/WB-DevWorld/POII/pull/408), [#420](https://github.com/WB-DevWorld/POII/pull/420).
- **Result.** It found the double save (T9), which more than 60,000 lines of tests had not. All of it merged on 24 December.
- **Improve.** Audit by asking "what if the answer is lost, late or wrong" earlier ([L-31](LESSONS_LEARNED.md#l-31)).

### T17 · Nine optional features in one evening

- **What and why.** On 23 December, after a comparison with 20 products, the owner chose to build the missing features before launch.
- **How.** Several threads in parallel, each feature off by default behind its own setting: record checks ([#402](https://github.com/WB-DevWorld/POII/pull/402)), votes ([#410](https://github.com/WB-DevWorld/POII/pull/410)), relations ([#416](https://github.com/WB-DevWorld/POII/pull/416)), search by meaning ([#409](https://github.com/WB-DevWorld/POII/pull/409)), audit export ([#411](https://github.com/WB-DevWorld/POII/pull/411)), team admin ([#412](https://github.com/WB-DevWorld/POII/pull/412)), team sign-in ([#418](https://github.com/WB-DevWorld/POII/pull/418)), work apps ([#414](https://github.com/WB-DevWorld/POII/pull/414)), meetings and past chats ([#415](https://github.com/WB-DevWorld/POII/pull/415)), with their decision record ([#403](https://github.com/WB-DevWorld/POII/pull/403)) and settings ([#406](https://github.com/WB-DevWorld/POII/pull/406)).
- **Hard part.** Two branches took the same migration number. Several change the same files, so they must be merged one at a time and updated in between. Two threads disagreed about whether a late migration would be skipped.
- **Solved by.** One place hands out numbers, one agreed merge order, and a test that settled the question ([#417](https://github.com/WB-DevWorld/POII/pull/417)).
- **Result.** **Built, not merged, not approved.** Their decision record and settings are on `main` since 24 December. Work apps were tested against simulated services, team sign-in against a mock, and transcription not at all.
- **Improve.** [L-12](LESSONS_LEARNED.md#l-12), [L-13](LESSONS_LEARNED.md#l-13), [L-55](LESSONS_LEARNED.md#l-55).

### T18 · Getting ready to launch

- **What and why.** The owner set 26 December as launch day and asked for an audit, a public status file and regular checks of the other teams.
- **How.** A status file on its own branch, so that updating it does not redeploy staging, and one thread that merges for everyone.
- **Hard part.** The first computer chosen for merging had no copy of the code and no bot identity. Merges stopped for about 50 minutes because another team was updating production through the same deploy server. CI failed on several branches when a public image registry refused downloads.
- **Result.** Every launch change approved up to 24 December, 20:11 UTC, is merged and on staging. Seven more passed their tests and waited for approval on 25 December, while the only computer that can merge was offline. It came back on 26 December, and merging began again at 11:00 UTC. The last four memory items of release one are in [#426](https://github.com/WB-DevWorld/POII/pull/426) and [#442](https://github.com/WB-DevWorld/POII/pull/442). **Production is not set up.**
- **Improve.** [L-23](LESSONS_LEARNED.md#l-23), [L-24](LESSONS_LEARNED.md#l-24), [L-53](LESSONS_LEARNED.md#l-53), [L-56](LESSONS_LEARNED.md#l-56), [L-61](LESSONS_LEARNED.md#l-61), [L-62](LESSONS_LEARNED.md#l-62).
