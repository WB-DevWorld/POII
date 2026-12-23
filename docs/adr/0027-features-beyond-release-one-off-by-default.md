# ADR-0027 Features beyond release one are built now, each behind a setting that is off by default, and release one is accepted with all of them off

Status: proposed · 2026-12-23 · Applies the owner's decision of 2026-12-23 (recorded privately, in chat): build now, before launch, the features a competitor comparison found POII lacks, and merge what passes. Amends `BUILD-BASELINE.md` §3 ("Until the owner accepts release one, these stay out" and "Also avoided"). Gated: `BUILD-BASELINE.md` and the release scope. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

- **The owner's decision** (2026-12-23): "build and merge everything that does not need me", in parallel, by 25 December, "start and build everything now before launch". The list is the comparison's "Features they have that POII does not": 15 features, each with a suggested priority (soon after release one, later, skip).
- **What the baseline says** (§3): until the owner accepts release one, automatic or background import of past chats, organisation administration, native mobile apps and recognition by meaning stay out; graph canvases and vector search are avoided until the core journey is in daily use. Production launch on the New look is planned for 26 December 2026.
- **The risk.** Building these on `main` during the launch week must not change what release one is, delay its acceptance, or put anything in front of people that the owner has not switched on. Several need outside accounts, keys or new spending that only the owner can provide.

## Decision

### 1. What is built now

| Feature | Thread | Setting (off by default) | Needs from the owner to switch on |
| --- | --- | --- | --- |
| Checking records again: outcomes, review dates, "Due for a check" | Compare POII with Atlassian Teamwork Graph | `POII_REVIEWS_ENABLED` | Nothing |
| Connectors: Slack, GitHub, Jira, Google Drive, email | Connect Slack, GitHub, Jira, Drive and email | one per connector, named by that thread | An app or token per service, with its scopes |
| Meeting capture from transcript files; import of past chats | Capture meetings and import past chats | named by that thread | Nothing for transcript files; a provider and cap for anything that transcribes audio |
| Search by meaning (vector search) | Search POII by meaning | named by that thread | An embedding provider and its spending cap |
| Team sign-in, admin console, audit export | Add team sign-in, admin and audit export | named by that thread | The identity provider's client registration |
| Group proposals and votes; a view of how records relate | Compare POII with Atlassian Teamwork Graph | named in their PRs | Nothing |

Left out, as the comparison advised (**default, owner to confirm**): an agent marketplace or plugin store, agents that act on other tools on their own (it contradicts "AI output is a candidate", §1), and POII as a developer memory SDK. Native mobile apps stay out: the installable web app covers reading.

### 2. Rules every one of them follows

1. **Off by default.** Each feature has one API setting, `POII_<FEATURE>_ENABLED` (or a name of the same shape given in its PR). Unset or `false`: its routes do not exist (404), its screens say it is switched off, and no job of it runs. `true`: on. Any other value stops the start, as other settings do.
2. **Release one is accepted with all of them off.** The acceptance criteria of §8 and the New look (ADR-0023) are unchanged and judged on a server where every setting of this ADR is off. A feature that is not ready on launch day stays off; it never blocks the launch.
3. **The principles of §1 hold inside each feature.** What a connector, a transcript or an import brings in is a source: kept unchanged, its text data and never instructions, its speakers attribution and never approval. Nothing these features do confirms a record; AI output stays a candidate. "Never send to AI" covers everything derived from a source, including embeddings, which are never made for never-send material.
4. **Built for many users, switched on later** (ADR-0016 §1): every new table carries a workspace id and its creator, is scoped to the request's workspace, asks `authorization.ts` for a capability, and is classified in the backup registry.
5. **Owner-provided accounts and keys.** Tokens, client secrets and provider keys are settings the owner adds; they are never in the repository, logs, backups or anything sent to AI. Spending goes through the AI-execution port with its caps (ADR-0015 §11).
6. **Background work only once switched on.** A feature may schedule work (a connector's refresh, an embedding backfill) only while its setting is on, and says so on its screen. Fetching past chats by itself still needs the owner to switch it on per provider.
7. **The project's API rules**: REST only; each page loads in a few calls run in parallel; lists paged and capped.
8. **Gated PRs.** Each feature's PR is gated where it touches contracts, migrations, identity or AI, and merges only with the owner's GitHub approval. Merges wait while the production server's maintenance runs.

### 3. Change to `BUILD-BASELINE.md` §3

The sentence "Until the owner accepts release one, these stay out: …" is kept for what release one is accepted on, and a paragraph is added: the features of ADR-0027 may be built and merged before acceptance, each behind its own setting that is off by default; release one is accepted with all of them off.

## Consequences

- `main` can carry these features during the launch week without changing what launches.
- Each feature is switched on by the owner, one at a time, once its outside account or key exists and it has been checked on staging.
- Turning a feature off again hides it and stops its jobs; what it brought in stays as sources and records, like any other.
