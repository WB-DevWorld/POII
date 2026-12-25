# Risks

What could hurt POII, and what is done about it. Faults that exist already are in the [known issues](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md). Likelihood and harm are our judgement (**INFERRED**), 2026-12-25. Numbers do not change.

| Risk | Likely | Harm | What is done | Still to do |
| --- | --- | --- | --- | --- |
| <a id="rk-01"></a>**RK-01** First production start fails or is rushed, just before the launch | High | High | Written runbook; the same path works for staging | An empty start, a backup and a restore first ([R-01](../lessons/RECOMMENDATIONS.md)) |
| <a id="rk-02"></a>**RK-02** Only one person can approve, change servers and open backups | Medium | High | The steps are written down | A second trusted person, and a second safe place for the private backup key |
| <a id="rk-03"></a>**RK-03** An outage goes unnoticed | Medium | High | Alerts and an uptime check exist | Prove one from start to end ([KI-10](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-10)) |
| <a id="rk-04"></a>**RK-04** The server is lost | Low | High | Nightly backup elsewhere, a plan. Since 2026-12-24 it repeats deletions after a restore | Rehearse the plan; its times are guesses |
| <a id="rk-05"></a>**RK-05** Another product's release on the shared server stops POII, or the reverse | Medium | Medium | Limits for each container; times agreed by message | One calendar ([D-20](../lessons/WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-20)) |
| <a id="rk-06"></a>**RK-06** Private material reaches an AI provider | Low | High | Never-send on every route, preview, consent, tests | Keep a test for each new route |
| <a id="rk-07"></a>**RK-07** Private material reaches this public repository | Medium | High | Scans, forbidden names, written rule | Scans do not see names or quotes. A person or agent must read each document |
| <a id="rk-08"></a>**RK-08** A wrong decision is recorded as approved | Low | High | Only a person can confirm; history kept | Watch a newcomer use it |
| <a id="rk-09"></a>**RK-09** Too much unmerged work: conflicts, stale approvals | High | Medium | One merge at a time, launch work first | A limit on open work ([D-04](../lessons/WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-04)) |
| <a id="rk-10"></a>**RK-10** An AI provider changes a price, model or interface | High | Low | Versioned prices, caps, two providers, works without AI | Check prices when a model changes |
| <a id="rk-11"></a>**RK-11** Release one is never accepted because its scope is larger than what is built | Medium | Medium | The gap is listed in the [overview](../project/OVERVIEW.md#scope) | Decided 2026-12-24: the four items are finished before the launch, so its date depends on them. They wait in [#426](https://github.com/WB-DevWorld/POII/pull/426) and [#442](https://github.com/WB-DevWorld/POII/pull/442) ([KI-27](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-27)) |
| <a id="rk-12"></a>**RK-12** Duties under data-protection law are missed | Unknown | High | Few outside parties; export and deletion exist | The owner settles the legal side before wider use |
| <a id="rk-13"></a>**RK-13** Knowledge sits in chats and one person's head | Medium | Medium | This documentation and its checks | The monthly review in [DOCUMENTATION_MAINTENANCE.md](../../DOCUMENTATION_MAINTENANCE.md#reviews) |
| <a id="rk-14"></a>**RK-14** The only computer that can merge is offline or lost | High | Medium | Branches are on GitHub, so work is not lost | A second place with the bot's identity ([KI-30](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-30)). It happened on 2026-12-25 |

## Decisions that only the owner can make

| Question | Why now |
| --- | --- |
| Who else may approve and hold access? | RK-02 |
| What should happen to deleted text in old packs and stored answers? | [KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12) |
| Which hardening points come first? | [Open points](../security/SECURITY_AND_PRIVACY.md#open-points) |
| Switch on private vulnerability reporting? | [SECURITY.md](../../SECURITY.md) |
| Licence | The code is public and all rights are reserved |
