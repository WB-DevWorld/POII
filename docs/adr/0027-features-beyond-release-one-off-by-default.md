# ADR-0027 Features beyond release one are built now, each behind a setting that is off by default, and release one is accepted with all of them off

Status: proposed · 2026-12-23 · Applies the owner's decision of 2026-12-23 (recorded privately, in chat): build now, before launch, the features a competitor comparison found POII lacks, and merge what passes. Amends `BUILD-BASELINE.md` §3 ("Until the owner accepts release one, these stay out" and "Also avoided"). Gated: `BUILD-BASELINE.md` and the release scope. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

- **The owner's decision** (2026-12-23): "build and merge everything that does not need me", in parallel, by 25 December, "start and build everything now before launch". The list is the comparison's "Features they have that POII does not": 15 features, each with a suggested priority (soon after release one, later, skip).
- **What the baseline says** (§3): until the owner accepts release one, automatic or background import of past chats, organisation administration, native mobile apps and recognition by meaning stay out; graph canvases and vector search are avoided until the core journey is in daily use. Production launch on the New look is planned for 26 December 2026.
- **The risk.** Building these on `main` during the launch week must not change what release one is, delay its acceptance, or put anything in front of people that the owner has not switched on. Several need outside accounts, keys or new spending that only the owner can provide.

## Decision

### 1. What is built now

| Feature | Thread | Settings (off by default) | Needs from the owner to switch on |
| --- | --- | --- | --- |
| Checking records again: outcomes, review dates, "Due for a check" | Compare POII with Atlassian Teamwork Graph | `POII_REVIEWS_ENABLED` | Nothing |
| Group proposals and votes on records waiting for review | Compare POII with Atlassian Teamwork Graph | `POII_VOTES_ENABLED` | Nothing |
| Work apps: Slack, GitHub, Jira, Google Drive, email | Connect Slack, GitHub, Jira, Drive and email | `POII_WORK_APPS_ENABLED`, `POII_WORK_APPS_ENCRYPTION_KEY` | The encryption key; then each app connected on its settings page with that app's own key |
| Meetings from transcript files | Capture meetings and import past chats | `POII_MEETINGS_ENABLED` | Nothing |
| Transcribing meeting audio | Capture meetings and import past chats | `POII_AI_TRANSCRIPTION_PROVIDER` (`off`), `POII_AI_TRANSCRIPTION_MODEL`, `POII_AI_TRANSCRIPTION_MAX_MINUTES` | The provider choice, an OpenAI key and the existing OpenAI caps |
| Past chats sent in by a tool | Capture meetings and import past chats | `POII_PAST_CHATS_ENABLED` | A propose token, and the one public route `POST /v1/past-chats` |
| Search by meaning | Search POII by meaning | `POII_MEANING_SEARCH_ENABLED` | Raise `POII_API_MEMORY_LIMIT` to 1536m. The model runs on POII's own server: no key, no cost per use, no text sent out. It adds an optional part to search answers, so it has no route to answer 404 |
| Audit log: read and export | Add team sign-in, admin and audit export | `POII_AUDIT_LOG_ENABLED` | Nothing |
| Team administration: the admin role, changing roles, ending sign-ins | Add team sign-in, admin and audit export | `POII_TEAM_ADMIN_ENABLED` | Nothing |
| Team sign-in through AccessLobby | Add team sign-in, admin and audit export | `POII_TEAM_SIGNIN_ENABLED` | AccessLobby sign-in on already, and each person admitted to POII at AccessLobby |
| A view of how records relate | Compare POII with Atlassian Teamwork Graph | `POII_RELATED_RECORDS_ENABLED` | Nothing |

**Added 2026-12-24** (owner's approval of the same day; built on a branch, to merge after the launch):

| Feature | Settings (off by default) | Needs from the owner to switch on |
| --- | --- | --- |
| "Was this already ruled out, and why?" for connected assistants and programs: rejected records and replaced decisions, with the reason a person gave | `POII_RULED_OUT_ENABLED` | Nothing |
| What would reopen it: a rejection may also say what would make the record worth looking at again. "Already ruled out?" gives it too | `POII_REOPEN_WHEN_ENABLED` | Nothing |
| How exact a time is: year, month, day or minute. It cannot be added later, because nobody will remember which dates were rough | `POII_DATE_PRECISION_ENABLED` | Nothing |
| When a record ended, and until when it is meant to hold. The dates stand beside the record; only a confirmed replacement changes what counts as current | `POII_RECORD_END_ENABLED` | Nothing |
| What a deletion could not reach: earlier exports that still open, and chat answers that were given a passage of the deleted source. It lists and removes nothing | `POII_DELETION_REACH_ENABLED` | Nothing to switch it on. What to do with the copies is the owner's decision ([KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12)) |
| Is this pack still current: compares a context pack already made with the records as they are now, and never changes the pack | `POII_PACK_CHECK_ENABLED` | Nothing |
| A hand-over outline in a context pack: its records sorted under what was meant, decided and replaced, exists, was checked, is missing. An optional addition to version 1 of the format ([ADR-0008](0008-search-and-context-pack-format.md)) | `POII_HAND_OVER_ENABLED` | Nothing |

Every setting above is passed to the API service only, in `compose.dokploy.yaml`, and `infra/scripts/check_compose.py` fails if a switch is missing, on by default, or given to another service. Design details are in each feature's own ADR or amendment (team sign-in: an amendment to ADR-0016).

Left out, as the comparison advised (**default, owner to confirm**): an agent marketplace or plugin store, agents that act on other tools on their own (it contradicts "AI output is a candidate", §1), and POII as a developer memory SDK. Native mobile apps stay out: the installable web app covers reading.

### 2. Rules every one of them follows

1. **Off by default.** Each feature has an API switch, `POII_<FEATURE>_ENABLED`. Unset, empty or `false`: its routes do not exist (404) or, for a feature with no route of its own, its part of an answer is absent; its screens say it is switched off, with the setting's name under Technical details (ADR-0023 §6); no job of it runs. `true`: on. Any other value stops the start, as other settings do; a feature may instead stay off and say why in `/health/version` when a secret it needs is missing or wrong.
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
