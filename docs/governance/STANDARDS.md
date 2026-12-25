# Standards assessment

How POII compares with known standards. **POII holds no certificate and claims no compliance.** This is a self-assessment from the repository on 2026-12-24, `main` `a5994aa`; the figures were checked again on 2026-12-25, `5f56648`. Nobody independent has checked it.

**Met**: evidence exists for what matters here. **Partly**: a named gap. **Not met**: little or nothing. **Priority** is **RECOMMENDED**.

## Security

| Standard | Why it matters here | Status and evidence | Gap | Improve | Priority |
| --- | --- | --- | --- | --- | --- |
| [OWASP Top 10:2025](https://owasp.org/Top10/2025/) | POII is a web application with private data | **Partly.** Table below | Some open points, held privately; no outside test | Close them; one outside test | High |
| OWASP ASVS 5.0 | A checklist deep enough for sign-in and sessions | **Not assessed.** Many controls exist | No line-by-line check | Check level 1, then 2 for sign-in and access | Medium |
| Secure development (NIST SSDF, DevSecOps) | Agents write most of the code | **Partly.** Gated paths, CodeQL, secret, dependency and image scans in CI | No written threat model; some supply-chain steps are still to come | A two-page threat model first | Medium |
| ISO/IEC 27001 | Only if customers ask for it | **Not met** as a management system. Some controls exist: access, change control, backup, logging | No policy, asset list, supplier review or responsible roles beyond the owner | Decide first whether it is wanted | Low |
| Data protection (GDPR and similar) | Conversations can concern other people | **Partly.** Export, deletion, never-send, few outside parties | No legal documents; deletion leaves copies | Settle both before wider use | High |

### OWASP Top 10:2025, line by line

Where a line says only "Partly", the open point is [held privately](../security/SECURITY_AND_PRIVACY.md#open-points) until it is fixed.

| Risk | What POII has | Judgement |
| --- | --- | --- |
| Broken access control | One authorization path, workspace on every query, a test for every write route and role | Met |
| Security misconfiguration | Header grade in CI, Compose check, limits | Partly: settings are listed by hand in several places |
| Supply chain failures | Exact versions, audits, scans, digests | Partly |
| Cryptographic failures | Hashed tokens, encrypted backups, HTTPS | Partly: the application's part is met |
| Injection | Parameters, schemas, plain-text display, strict CSP | Met |
| Insecure design | Decision records before large parts | Partly: no threat model |
| Authentication failures | Better Auth, limits, fixed session end | Partly |
| Integrity failures | Images by digest, protected `main` | Partly |
| Logging and alerting failures | Audit log, metrics, 18 alerts | Partly: delivery to be proven |
| Mishandled exceptions | One error shape, time limits, failure tests | Met, after several lessons |

## Quality and process

| Standard | Why it matters here | Status and evidence | Gap | Improve | Priority |
| --- | --- | --- | --- | --- | --- |
| ISO/IEC 25010:2023 | A common list of quality characteristics | **Partly.** Table below | Reliability and speed in production are unknown | Measure once it exists | Medium |
| ISO/IEC/IEEE 12207 | Names the life-cycle processes | **Partly.** Requirements, design, building, testing, delivery and upkeep are recorded | Handover and retirement not planned | [Knowledge transfer](KNOWLEDGE_TRANSFER.md) covers the first | Low |
| WCAG 2.2 AA | The project's own target | **Partly.** Every criterion has a check or a result ([audit](../accessibility-audit.md)) | No person with a screen reader has tried it | Do [the pass](../runbooks/screen-reader-pass.md) | High |
| Automated testing | Agents need a net | **Met.** [Testing](../engineering/TESTING.md) | One slow job; Chromium only | Split it; add WebKit | Medium |
| CI and delivery | Frequent safe changes | **Met to staging** | Production never deployed; 30 to 40 minutes | [R-01](../lessons/RECOMMENDATIONS.md), [R-08](../lessons/RECOMMENDATIONS.md) | High |

### ISO/IEC 25010:2023 by characteristic

| Characteristic | Judgement |
| --- | --- |
| Functional suitability | Most claims proven. Four release-one items unfinished ([overview](../project/OVERVIEW.md#scope)) |
| Performance efficiency | Budgets exist. Not timed on staging behind sign-in |
| Compatibility | Works beside others, optional connections, open formats |
| Interaction capability | Strong by automated checks. No newcomer watched |
| Reliability | Backups drilled. One four-day staging outage. One process, one server |
| Security | Above |
| Maintainability | Clear edges, many tests. Some very large files |
| Flexibility | Ports for sign-in, AI and storage. S3 for originals is not built |
| Safety | Little physical risk. Harm would come from wrong records, which the approval model addresses |

## Engineering practice

| Practice | Status | Note |
| --- | --- | --- |
| Twelve-Factor App | **Partly** | Settings from the environment, logs as streams, same image everywhere. Originals sit on a local volume, and jobs share the API process on purpose |
| Infrastructure as code | **Partly** | Compose and workflows are in Git. The deploy tool's own settings, domains and schedules are set by hand |
| Semantic Versioning | **Not used** | No releases with numbers. Useful once others depend on the API |
| Conventional Commits | **Not used** | Titles begin with an area. Consistent enough; no reason to change now |
| GitHub practice | **Partly** | Protected branch, code owners, template, Dependabot. Missing: licence (the owner's choice), private vulnerability reporting, release tags |
| SOLID, DRY, KISS | **Partly** | Ports and one contract package follow them. The largest page has 1,590 lines ([KI-19](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-19)) |
| Linting and formatting | **Not met** | Type check only |
