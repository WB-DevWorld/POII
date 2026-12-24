# Database

PostgreSQL 17, one database for each environment. The schema is `apps/api/src/db/schema/`; the migrations are `apps/api/drizzle/`. **VERIFIED** on 2026-12-24: migrations 0000 to 0029, applied to an empty database, make the 77 tables below and `poii_migrations`, which records them. No PostgreSQL extension is needed.

## The core

```mermaid
erDiagram
  workspace ||--o{ source : holds
  workspace ||--o{ record : holds
  source ||--o{ source_revision : "has versions"
  source_revision ||--o{ source_passage : "is cut into, for search"
  record ||--o{ record_evidence : cites
  source_revision ||--o{ record_evidence : "at an exact place"
  record ||--o{ record_version : "keeps every change"
  record ||--o{ approval : "is confirmed by"
  record ||--o| record : replaces
  actor ||--o{ record : stated
  actor ||--o{ approval : gave
```

A **source** is original material. A **record** is a fact, requirement, decision or question that cites it. An **approval** is the only way a record becomes confirmed. An **actor** is a person, an AI assistant, a token or the system.

## Every table

| Area (schema file) | Tables |
| --- | --- |
| Workspace and record (`index.ts`) | `instance_info`, `workspace`, `actor`, `source`, `source_revision`, `source_revision_part`, `source_passage`, `source_tombstone`, `source_arrival`, `record`, `record_version`, `record_evidence`, `approval`, `audit_event`, `idempotency_key`, `export_run` |
| People (`people.ts`) | `workspace_member`, `invitation`, `member_ai_allowance`, `member_ai_cap` |
| Sign-in (`auth.ts`, `identity.ts`) | `auth_user`, `auth_session`, `auth_account`, `auth_verification`, `identity_link`, `accesslobby_session`, `owner_token` |
| Connector (`connector.ts`) | `auth_oauth_client`, `auth_oauth_resource`, `auth_oauth_client_resource`, `auth_oauth_refresh_token`, `auth_oauth_access_token`, `auth_oauth_consent`, `auth_oauth_client_assertion`, `connector_grant` |
| Saved chats (`capture.ts`) | `capture_connection`, `capture_chat`, `capture_message` |
| Files and organising (`organise.ts`, `labels.ts`, `suggestions.ts`, `recognition.ts`) | `project`, `folder`, `source_project`, `folder_source`, `organise_rule`, `person_setting`, `label`, `label_assignment`, `organise_suggestion`, `organise_passage_done`, `source_identifier`, `source_link` |
| Import and jobs (`library.ts`, `work.ts`) | `import_batch`, `import_item`, `job`, `upload`, `upload_part` |
| AI (`ai.ts`) | `ai_preview`, `ai_usage`, `ai_cap`, `ai_consent`, `ai_result`, `ai_result_input` |
| Ask POII (`chat.ts`) | `chat`, `chat_turn`, `chat_material`, `chat_citation`, `chat_proposal`; for "Work with a model", `chat_scope`, `chat_scope_item`, `chat_key`, `chat_attachment`, `chat_instruction`, `chat_round`, `chat_round_reply`, `chat_read` |
| Sharing (`share-links.ts`) | `share_link`, `share_link_view` |
| Operations (`ops.ts`) | `ops_backup_run` |
| Features beyond release one, off by default (`index.ts`, ADR-0027) | `record_review`, `record_poll`, `record_poll_vote`, `meaning_item`, `meaning_vector`, `connector_app` |

## Rules

| Rule | Where it comes from |
| --- | --- |
| Ids are UUIDv7, made by the API | [BUILD-BASELINE §5](../../BUILD-BASELINE.md) |
| Every new table has a workspace and the actor who made the row. Every query is limited to the workspace | [ADR-0016](../adr/0016-many-users.md), [AGENTS.md](../../AGENTS.md) |
| Source text never changes. Different content makes a new revision | [ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md) |
| `record_version`, `approval` and `audit_event` only grow | the same |
| "Current" is not a column. It is worked out from approvals and replacements | the same |
| A time carries its own state: known, unknown, not applicable or conflicting | the same |
| Deleting a source removes its content and leaves a tombstone, so later exports can say "deleted" | [BUILD-BASELINE §5](../../BUILD-BASELINE.md) |
| A file that is not text keeps its bytes as the revision's original. `source_revision_part` says where each page, sheet, slide or heading sits in its text | [ADR-0025](../adr/0025-files-that-are-not-text.md) |
| Text is searched by passage, because PostgreSQL limits a search vector to 1 MB | [ADR-0015 §8](../adr/0015-release-one-widened.md) |

What deletion leaves in older exports and stored replies is an open question ([KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12)).

## Migrations

1. Change the schema files, then run `pnpm --filter @poii/api migrate:generate`.
2. Read the SQL. Add only; remove in a later release, once the previous version is no longer needed for a rollback ([ADR-0003](../adr/0003-drizzle-and-expand-contract-migrations.md)).
3. `pnpm --filter @poii/api migrate` applies it. The project has its own runner, `apps/api/src/migrate.ts`, not Drizzle's.
4. Commit the SQL with its snapshot and journal files. CI migrates from empty and from the previous release, and fails if a snapshot is missing.

Two branches that each add a migration clash in the journal and snapshot. Merge one, then generate the other again ([L-12](../lessons/LESSONS_LEARNED.md#l-12)). Schema changes are gated: the owner approves each one.

## Copies

A backup is one file holding the workspace and the original bytes ([backup-format.md](../backup-format.md)). Sign-in secrets and sessions are not in it.
