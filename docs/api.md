# POII HTTP API — release one

Base path `/v1`. JSON in and out. Schemas live in `packages/contracts/src/api.ts`; the API validates every request with them and the web app types every response with them. Errors are `{ error, message, requestId, details? }` with `x-request-id` echoed. Every response is `cache-control: no-store`.

Authorization goes through the identity port on every request, and every check asks `authorization.ts` for a capability; no check compares an actor with "the owner". A person's capabilities come from the **role** of their active membership in the workspace (ADR-0016 slice 1, "People and invitations" below): `owner`, `approver` or `viewer`. The membership is read on every request, so a change takes effect on the next one; a person without an active membership holds nothing. An agent token holds what its scopes allow. "A person with authority" below means the owner or an approver (their approvals carry authority `owner` or `delegated`).

| Capability | owner | approver | viewer | agent token | AI actor |
| --- | --- | --- | --- | --- | --- |
| `read` | yes | yes | yes | yes (`read` or `propose` scope) | no (AI never calls the API) |
| `propose` (create sources, candidates, evidence, edits of candidates, projects, folders, filing, labels, links) | yes | yes | no | `propose` scope | no |
| `confirm` (confirm, reject, supersede-and-confirm, set status of confirmed records; confirm or reject label and link suggestions; accept export projects, which makes and applies that project's rule) | yes | yes, recorded with authority `delegated` | no | **no** | no |
| `delete` (delete, change `aiAllowed`, archive, loosen a project's never-send default, remove a backup file) | yes | no | no | **no** | no |
| `ai_execute` (send text to an AI provider) | yes | no | no | **no** | no |
| `backup` (make, list, download and read back backups) | yes | no | no | **no** | no |
| `restore` | yes | no | no | **no** | no |
| `manage_tokens` (owner tokens) | yes | no | no | **no** | no |
| `manage_people` (people and invitations) | yes | no | no | **no** | no |
| `oversee_work` (see and cancel everyone's jobs, uploads and import batches; without it, one's own) | yes | no | no | **no** | no |
| `manage_organising` (create, change, run, undo and remove rules; merge labels; archive or restore labels) | yes | no | no | **no** | no |
| `share` (create, list and revoke share links, and see their views; a link that includes never-send material also needs `delete`) | yes | no | no | **no** | no |

A person whose role does not hold the capability gets `403 role_not_allowed` with `details: { role, capability }` (for example `{ role: 'approver', capability: 'manage_organising' }` on `POST /v1/rules`). A viewer may still change their own display settings (`PATCH /v1/me/settings`), note a visit (`POST /v1/me/visit`), and use the read-class POSTs: context packs, the agent-instructions export and a conversation-import preview, which store an export record or nothing.

Mutating requests may send `Idempotency-Key: <opaque>`; a retry with the same key and body returns the first response. Different body with the same key is `409 idempotency_mismatch`.

## Identity

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/v1/me` | → `MeResponse` (`role`: the person's role, null for a token; `allowed`: every capability this actor holds; `capabilities` as before) |
| GET | `/v1/actors` | → `ActorView[]` |
| POST | `/v1/actors` | `CreateActorRequest` → `ActorView` (persons created here have no authority) |

## Sources

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/sources` | `CreateSourceRequest` → `SourceView` | 201. If `(workspace, originKey)` or `(workspace, sha256(content))` already exists, returns 200 with the existing source and `deduplicated: true`. The strictest never-send setting wins (ADR-0015 §6): if the content arrives with `aiAllowed: false` and the existing source is allowed, the existing source becomes never-send, every record quoting it is recomputed, and the reply adds `neverSendTightened: true`; an allowed arrival never loosens a never-send source. Tightening needs only the `propose` scope. Every call is recorded as an arrival. The original bytes go to the storage port. A new revision is cut into passages and gets its normalised hash in the same transaction (see "Passages" below). |
| GET | `/v1/sources` | `ListSourcesQuery` → `SourceView[]` | |
| GET | `/v1/sources/:id` | → `SourceDetail` | Current revision with content. |
| GET | `/v1/sources/:id/revisions/:revisionId` | → `RevisionView` | |
| POST | `/v1/sources/:id/revisions` | `AddRevisionRequest` → `RevisionMeta` | Identical content is a no-op (200, existing revision). New content re-anchors every evidence locator and records `exact`, `moved` or `lost`, and is cut into passages in the same transaction. |
| PATCH | `/v1/sources/:id` | `UpdateSourceRequest` → `SourceView` | Changing `aiAllowed` recomputes `aiAllowed` on every derived record. |
| DELETE | `/v1/sources/:id` | `DeleteSourceRequest` → 204 | Hard delete: content and search entries (its passages) go; a `source_tombstone` stays; evidence rows keep `originalSourceId` and become `available: false`. |
| GET | `/v1/sources/:id/records` | → `RecordSummary[]` | Records citing this source. |
| GET | `/v1/sources/:id/arrivals` | → `SourceArrivalView[]` | Every arrival of content for this source, oldest first (ADR-0015 §6): `created`, `same_origin` (origin key matched), `same_content` (identical text) or `revision_added`, with who, when, kind, the title and file name it came with, its never-send request and whether it tightened the source. `POST /v1/sources/:id/revisions` is recorded too. Arrivals go with the source when it is deleted; backups carry them (`sourceArrivals`). Arrivals of sources that existed before migration 0006 are reconstructed once, marked `backfilled: true`. |
| GET | `/v1/sources/:id/reading?revisionId=` | → `ReadingView` | ADR-0015 §3. One revision (the current one unless `revisionId` names another) laid out for reading, with the source (`SourceView`), the revision and its text, and `layout`: `kind` `conversation` or `document`, `format` `conversation_import`, `claude_code_hook` or `plain`, and `blocks` (`message` with index, role, speaker and time; `heading`; `paragraph`; `note`). Every block lists the `[start, end)` slices of the raw text a reader shows, one per line or paragraph; the text itself is never changed or rendered as HTML. A conversation layout is used only when its headers number the messages 1, 2, 3 … without a gap. `marks`: every record quoting this revision, with `startChar`, `endChar`, `anchorResult` (`exact`, `moved`, or `lost` when not found again in a newer revision) and its `RecordSummary`, ordered by position. `elsewhere`: records quoting this source in another revision. In AI context a never-send source is `409 ai_not_allowed`, and records that may not go to AI are left out and counted in `X-POII-Withheld`. |
| GET | `/v1/sources/:id/recognition?revisionId=` | → `RecognitionView` | ADR-0015 §6, recognition levels 1, 2, 4 and 5 for one revision (the current one unless `revisionId` names another of this source; another source's revision is `404`). `sameBytes`: other sources with a revision of exactly these bytes (`contentSha256`). `sameText`: other sources with a revision of the same normalised text (`normalisedSha256`), not already in `sameBytes`. Each match names the source, its title and its newest matching revision (`revisionNo`, `isCurrentRevision`). `overlap`: `passageCount` (all passages of this revision), `comparedPassageCount` (messages and paragraphs of at least `minPassageChars` = 40 characters; headings, the importer's or hook's own note lines and short replies such as "Yes, go ahead." are not compared), `sharedPassageCount` (compared passages whose normalised hash a passage of another source holds, in any of its revisions), `share` = shared / compared (0 when nothing was compared: "82% already in POII" is `share` 0.82), `sourceCount` and `sources` (at most 100: source, title, `sharedPassageCount`, most first). `identifiers` (level 5): what identifies this revision. These are cleaned links (no scheme, `www.`, fragment, default port, trailing slash or tracking parameters such as `utm_*`, `fbclid` and `gclid`; the rest of the query sorted), DOIs (lowercased), ISBNs (as ISBN-13, valid check digit only), and title with author (when the origin names an author). They come from the origin (`url`, `canonicalUrl`, `sourceUrl`, `link`, `doi`, `isbn`, `author`/`authors`, `title`) and, for a document but never a conversation, from DOIs and ISBNs in its first 3,000 characters. `sameSource`: other sources with any of those identifiers in any of their revisions (at most 100, most shared first, each with what it shares). `normalisedSha256` is null and `indexed` false while the revision waits for the backfill; levels 2, 4 and 5 are then empty. Read only: recognition links; it never merges, deletes or changes anything, and it never looks outside the workspace. In AI context a never-send source is `409 ai_not_allowed`, and never-send sources are left out of every list and of the share, with no count (see below). |

### Passages (ADR-0015 §8)

Every revision is cut into passages (`source_passage`, `apps/api/src/domain/passages.ts`): one per block of the reading layout (a message of a conversation; a heading, paragraph or note of a document), at most 2,000 UTF-16 code units each. A longer block is cut at a blank line if there is one, else at a line break, else after a sentence, else after a space, else (one long word) at the limit without splitting a surrogate pair. Message header lines, the importer's `> ` quote markers and blank lines are in no passage. `start_char` / `end_char` are UTF-16 offsets into the stored text, like every locator, and the passage's text is exactly that slice. Each passage stores the SHA-256 of its normalised text as a reader sees it, and a `tsvector`.

Normalised text (`normaliseText`, `apps/api/src/domain/normalise.ts`): `\r\n` and a lone `\r` become `\n`, Unicode NFC, every run of spaces and tabs becomes one space, spaces at the end of lines go, blank lines at the start and end go. `source_revision.normalised_sha256` is its SHA-256 for the whole revision.

Revisions stored before passages existed are indexed by a backfill: the API starts it in the background once it listens (readiness never waits for it), and `pnpm --filter @poii/api passages:backfill [--batch-size N]` (`node dist/ops/passages-backfill.js` in the image) runs the same one. It takes revisions whose `normalised_sha256` is null in batches (50 by default), indexes each in its own transaction under a row lock, and is idempotent. A restore indexes the restored revisions in its transaction; backups carry neither passages nor normalised hashes.

`source_revision.search_vector`, the old whole-text index, is no longer read by search. A `tsvector` holds at most 1 MB, so it used to refuse a long text with many distinct words outright; since migration 0007 it is null for such a text instead (`poii_revision_tsvector`). It is removed by a later contract migration.

## Records

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/records` | `CreateRecordRequest` → `RecordDetail` | 201, `reviewState = candidate`. The API builds locators from the revision text (lines, excerpt, hash). `statementMode = ai_extracted` is refused for human callers. |
| GET | `/v1/records` | `ListRecordsQuery` → `RecordSummary[]` | |
| GET | `/v1/records/:id` | → `RecordDetail` | Evidence, approvals, versions, supersession both ways. |
| PATCH | `/v1/records/:id` | `UpdateRecordRequest` → `RecordDetail` | Appends a version. Editing a confirmed record's title, body, kind or attribution is refused (`409 confirmed_record_immutable`): supersede instead. Status and times may change. |
| POST | `/v1/records/:id/evidence` | `EvidenceInput` → `RecordDetail` | |
| DELETE | `/v1/records/:id/evidence/:evidenceId` | → `RecordDetail` | A record keeps at least one evidence row. |
| POST | `/v1/records/:id/confirm` | `ConfirmRecordRequest` → `RecordDetail` | Requires authority. Creates an `approval`; `antecedentRecordId` defaults to `supersedesRecordId`. Refused for rejected records and for token actors (`403 authority_required`). |
| POST | `/v1/records/:id/reject` | `RejectRecordRequest` → `RecordDetail` | Requires authority. |
| POST | `/v1/records/:id/status` | `SetStatusRequest` → `RecordDetail` | Lifecycle status and observed time. |
| POST | `/v1/records/:id/supersede` | `SupersedeRecordRequest` → `RecordDetail` | Creates a new candidate with `supersedesRecordId = :id`. The old record is unaffected until the successor is confirmed. |
| DELETE | `/v1/records/:id` | → 204 | Requires authority. Refused when a confirmed successor cites it as antecedent. |

## Views

| Method | Path | Response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/decisions/current?asOf=&projectId=` | `CurrentDecision[]` | Confirmed decisions with no confirmed successor. Derived on every call; nothing stores "current". `staleness.label` is `observed` when observed within 30 days, `stale` when older, `unknown` when never observed. `filedIn` (`RecordPlace[]`): where the sources each decision quotes are filed now (projects that are not archived, with the folder path joined by ` › `; home projects first, then by project name and folder path; empty when filed nowhere). ADR-0015 §3, the picture's view: `asOf` (ISO time) gives the decisions as they stood at that moment, rebuilt from the record history (each version keeps a full snapshot): confirmed and not yet replaced then, with the title, stage and successor they had then, the approval given by then, and staleness measured from then; records made later are left out; filing stays as it is now. `projectId` (an area) keeps the decisions quoting a source filed in that project. A malformed `asOf` or `projectId` is `400 validation_failed`. |
| GET | `/v1/questions/open?asOf=&projectId=` | `RecordSummary[]` | ADR-0015 §3, "what is still open": questions that are not rejected and that no confirmed record has replaced, newest first, suggested ones included, at most 200. `asOf` and `projectId` as for `/v1/decisions/current`. |
| GET | `/v1/records/:id/known-by` | `RecordKnownBy` | ADR-0015 §3, "Do your AI tools know?". Read only; it compares stored exports with the record's history and builds nothing. `lastChangedAt`: the record's last version, or the confirmation of a record that replaced it if later. `counts`: confirmed and not replaced now. `agentFiles`: the newest files for coding agents (null when never made) with `state`; `packs`: the newest `KNOWN_BY_PACKS` (3) context packs made for AI whose stored file can still be read, each with its title and `state`. `state` (`KnownByState`): `up_to_date` (made after `lastChangedAt` and presenting the record as counting exactly when it counts), `out_of_date`, `withheld` (left out as never-send), `not_included` (not in it: a pack that did not select it, or a kind the agent files never hold; agent files that leave out a record that no longer counts are `up_to_date`). `liveReaders`: tokens that work now (not revoked or expired, actor not revoked), newest use first, named only for the owner; `liveReaderCount` for everyone. `404` for an unknown record. |
| GET | `/v1/changes?since=&limit=` | `ChangeView[]` | ADR-0015 §3, "what changed since": every record version from `since` (ISO time, required) on, newest first (`limit` 1–200, default 100), with the kind of change, its time, who made it, its note and the record as it is now. In AI context records that may not go to AI are left out. |
| GET | `/v1/search?q=` | `SearchResponse` | PostgreSQL `websearch_to_tsquery` over the passages of current source revisions, and over records (their own index). A source matches when one of its passages (a message or paragraph) matches the whole query; it appears once, as its best passage by `ts_rank`. Matches are ranked and limited before `ts_headline` builds snippets, for the returned hits only, from the passage's text (highlights as `<b>`, everything else HTML-escaped). Source hits carry `passage` (`revisionId`, `ordinal`, `startChar`, `endChar`, `startLine` of the best passage, for opening the reading view there), `matchingPassages` (how many passages of the current revision match) and `span` (the first query word inside that passage, as offsets into the whole revision; null when only a stem matched). Records carry `passage: null` and `matchingPassages: null`. Deleted sources never appear. |

## Exports and backup

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/exports/context-pack` | `ContextPackRequest` → `ContextPackResponse` | Markdown and JSON from one manifest. `destination: ai` excludes never-send-to-AI material; excluded and unavailable sources are listed with reasons. Stored as an `export_run`. |
| GET | `/v1/exports` | → `ExportRunView[]` | |
| GET | `/v1/exports/:id` | → `ContextPackResponse` or the backup JSON | A v2 backup is a file: `409 backup_is_a_file`, download it from `/v1/backups/:id/download`. |
| POST | `/v1/backups` | → `JobView` | 202. Requires `backup` (the owner). Starts the `backup.create` job, which writes a `poii.backup` v2 file (`docs/backup-format.md`) to the storage port at `backups/<id>.poii-backup.ndjson.gz` and records it as an `export_run` (`formatVersion` 2). Watch it at `/v1/jobs/:id`: `progress.message` says which kind of rows it is saving; `result` is a `BackupJobResult` (`backupId`, `fileName`, `byteLength`, `sha256` of the file, `contentSha256`, `counts`). Asking again while one waits or runs returns that job. |
| GET | `/v1/backups` | → `BackupView[]` | Requires `backup`. The workspace's backups, v2 and v1, newest first (at most 100): file name, size and SHA-256 (v2), counts, and `available` (the file is kept in this install's storage). Backups written by the backup runner go to its target and are listed with their `destination`, not `available`. |
| GET | `/v1/backups/:id/download` | → the file | Requires `backup`. Streamed: `application/gzip` for v2 (`application/json` for v1), `content-disposition: attachment`, `content-length`, `cache-control: private, no-store`. `404` when the file is not kept here. |
| DELETE | `/v1/backups/:id/file` | 204 | Removes a backup's file from this install's storage, so backups made from the Backup page do not pile up. The record that the backup was made stays: `GET /v1/backups` shows it with `available: false` and `fileRemovedAt`. Audited as `backup.file_removed`. Only files POII keeps under `backups/`. A backup written elsewhere by the scheduled runner is `409 backup_file_not_kept_here`; a file already removed is `409 backup_file_removed`. Requires `delete` (the owner), because the file may be the only copy. |
| POST | `/v1/backup` | → `poii.backup` v1 JSON | Kept for compatibility. Requires `backup`. Complete workspace with identical ids, original bytes inlined base64, built in memory: use `POST /v1/backups` instead. |
| POST | `/v1/restore` | `RestoreRequest` → `RestoreResponse` or `JobView` | Requires `restore` (the owner). Only into an empty workspace (`409 workspace_not_empty`); ids kept; restoring the same backup twice changes nothing (`alreadyRestored: true`). `{ backup }`: a v1 document in the body, restored at once (200; bodies up to 100 MB). `{ uploadId }`: a completed resumable upload (below) of a backup file of any size, v2 or v1, restored by the `backup.restore` job (202, the job; `404` unknown upload, `409 upload_not_complete`). The job checks the whole file first (every line, every original's SHA-256, the trailer's counts and SHA-256) and writes nothing if anything is off; then it restores in one transaction and writes the originals back through the storage port. Its `result` is a `RestoreJobResult` (`restored` counts as before, `workspaceId`, `formatVersion`, `backupSha256`, `tables`). Refusals fail the job without a retry, with codes `truncated`, `hash_mismatch`, `count_mismatch`, `original_mismatch`, `damaged`, `not_a_backup`, `unsupported_version`, `unknown_table`, `unknown_column`, `too_large` (a v1 file over 512 MB), `encrypted` (an age-encrypted file from the scheduled runner: POII never holds the private key, so the owner decrypts it on their own computer and uploads the `.ndjson.gz`; `docs/backup-format.md`), `workspace_not_empty`, `workspace_exists`. The empty workspace the job started in is replaced, so the job moves with it to the restored workspace and owner and stays visible at `/v1/jobs/:id`. Backups hold no memberships or invitations (ADR-0016 slice 1): the restored owner (the backup's person with authority `owner`) gets the owner membership; anyone else must be invited again. |

## Health

`GET /health/live` → `{ status, version }`. `GET /health/ready` → `{ status, version, aiEnabled }`, 503 when the database is unavailable.

<!-- #16 ops -->
`GET /health/version` → `HealthVersion`: `{ version, builtAt, node, migrations: { applied, latest }, backup }`. `version` is `GIT_SHA`; `builtAt` is `BUILD_TIME` or null; `migrations.applied` is the newest migration recorded in the database and `migrations.latest` the newest one shipped with the image (names without `.sql`; null when unknown); `backup` is `{ lastRunAt, lastTarget, lastStatus }` of the most recent backup run (`local` or `s3`; `running`, `succeeded` or `failed`) or null when none is recorded. Always 200 and `cache-control: no-store`; readiness never depends on any of it. See `docs/runbooks/backup-and-restore-drill.md`.
<!-- /#16 ops -->

`GET /health/disk` → `{ status }`: 200 `ok` while the filesystem holding `POII_STORAGE_LOCAL_DIR` is less full than `POII_DISK_ALERT_PERCENT` (default 75, from 1 to 100; counted as `df` counts it), 503 `low` at or above it and also when the free space cannot be read. The body never carries numbers or paths; the API logs them (`health.disk_low` at warn level, `health.disk_unreadable` at error level). Always `cache-control: no-store`; readiness never depends on it. For the external uptime monitor: `docs/runbooks/uptime-and-disk-alert.md`.

For the monitoring agent only, not part of the public API (ADR-0015 §8, `docs/runbooks/monitoring.md`):

| Method | Path | Response | Notes |
| --- | --- | --- | --- |
| GET | `/metrics` | Prometheus text (`text/plain; version=0.0.4`) | Needs `Authorization: Bearer <POII_METRICS_TOKEN>`, compared in constant time: `401 unauthorized` without it or with another value, `404 not_found` while the variable is unset. No signed-in person; outside `/v1`; never routed by Dokploy (only `/health` is) and never forwarded by the web app (which reaches only `/v1` and `/health`). Labels are route templates (`/v1/sources/:id`), methods, status classes, job kinds and states, error codes and AI providers: never a path, an id, a title, a query, a body or source text. Always `cache-control: no-store`. Metric names and alert rules: `infra/monitoring/README.md`. |

## Attribution rules and error codes

- `statedRole: owner` requires `statedByActorId` to be the workspace owner, the person with the active owner membership (it defaults to the owner when the owner creates the record and omits it). `statedRole: assistant` requires an `ai_assistant` actor, and an `ai_assistant` actor can only be cited with role `assistant`. Violations return `400 attribution_mismatch`. `statementMode: ai_extracted` from a human caller returns `400 ai_extracted_not_allowed`.
- `timeConflicts` is one list per record; the web app tags each note with `effective:` or `observed:` to show the conflict next to the right time.
- Codes beyond those in the tables: `validation_failed` (400, zod issues in `details`), `not_found` (404), `authority_required`, `role_not_allowed` (with `details.role` and `details.capability`, one of the capabilities in the table above) and `forbidden` (403), `membership_removed` and `not_a_member` (401), `already_confirmed`, `record_rejected`, `cannot_supersede_rejected`, `confirmed_record_immutable`, `record_has_confirmed_successor`, `last_evidence`, `revision_content_exists`, `idempotency_mismatch`, `workspace_not_empty`, `conflict` (all 409), `invalid_backup` (400).
- Changing `aiAllowed`, archiving and deleting require the `delete` capability; restoring needs `restore`; backing up, listing and downloading backups need `backup`. All three are the owner's only (ADR-0016).

<!-- #13 AI -->
## AI-assisted extraction (M2, optional)

ADR-0007. Off unless `POII_AI_ENABLED=true` **and** a provider key is set (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) **and** the model is in the price table (`apps/api/src/ai/pricing.ts`). While off, every endpoint below answers `503 ai_disabled` and the manual path is unaffected; `MeResponse.aiEnabled` says whether AI is usable.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/ai/status` | → `AiStatusResponse` | Enabled, default provider, each provider's configured state (or why not), model, cap and list price. Never keys. Capability `read`. |
| GET | `/v1/ai/usage` | → `AiUsageResponse` | Current calendar month (UTC): per provider `capUsd`, `spentUsd` (settled from reported usage), `reservedUsd` (calls in flight), `remainingUsd`, `calls`. Capability `read`. |
| POST | `/v1/ai/preview` | `AiPreviewRequest` → `AiPreviewResponse` | 201. Sends nothing. `promptText` is exactly the text `execute` will send, as the single user message; the request carries only that text plus a fixed output schema (`CANDIDATES_JSON_SCHEMA`), the model id and the output-token limit, and no other text. Default span: the whole current revision; at most `POII_AI_MAX_INPUT_CHARS` characters (`400 span_too_large`). `recordIds` adds existing records as "already recorded" context. A never-send source or a record derived from one is `409 ai_not_allowed` (before anything is built). The preview stores the prompt's sha256, not its text, and expires after `POII_AI_PREVIEW_TTL_SECONDS`. Capability `propose`. |
| GET | `/v1/ai/previews/:id` | → `AiPreviewResponse` | The stored preview with its text rebuilt and verified, for showing it again. Same refusals as execute (`409 preview_used`, `preview_expired`, `preview_stale`, `ai_not_allowed`). Sends nothing. Capability `read`. |
| POST | `/v1/ai/execute` | `AiExecuteRequest` → `AiExecuteResponse` | 200. Single use. Re-runs disclosure, rebuilds the prompt and refuses unless its sha256 equals the preview's (`409 preview_stale`); `409 preview_expired`, `409 preview_used`. Reserves the preview's upper cost estimate against the provider's monthly cap: at or over the cap, or when the estimate would exceed it, `409 cap_reached` and nothing is sent. Then sends a request carrying exactly the previewed text plus the fixed output schema, model id and output-token limit (no other text), reconciles the cost from the provider's reported usage (a non-2xx answer with the provider's error envelope, including 5xx and 529, releases the reservation; a transport failure or timeout keeps it counted), and creates candidate records (`reviewState candidate`, `statementMode ai_extracted`, `statedRole assistant`, stated by the `ai_assistant` actor for provider and model, one evidence span each). Nothing is confirmed. A malformed or refused answer is `outcome` `malformed`/`refused` with zero records and readable `errors`, never a 5xx. OpenAI error codes `credit_balance_exhausted` and `insufficient_quota` (HTTP 429, the organization has no API credit left) are `outcome` `out_of_credit`: nothing billed, the reservation released, and the page points to the manual path. Any other 429 is a rate limit, `outcome` `provider_error`, also not billed. POII never retries a provider call by itself; sending again needs a new preview. Requires a person with authority (capability `ai_execute`, see below). |

- Every candidate's span is checked against the sent text: the model's `quote` must occur there (wrong offsets are repaired from the quote; an invented quote drops the candidate with an error).
- The audit log records `ai.previewed`, `ai.preview_refused`, `ai.execute_refused`, `ai.cap_reached` and `ai.executed` with the prompt sha256 and the ids, never prompt or answer text. With `POII_AI_LOG_REQUEST_TEXT=true` the `ai.previewed` event also stores the prompt text (only ever AI-allowed material reaches a prompt).
- Caps: `POII_AI_MONTHLY_CAP_USD_ANTHROPIC`, `POII_AI_MONTHLY_CAP_USD_OPENAI` (default USD 20 for Anthropic, USD 30 for OpenAI; the OpenAI cap was raised from 20 to 30 by the owner on 2026-11-27), per provider per calendar month in UTC, across the instance. A reservation that is never settled (process killed mid-call) keeps counting.
- Capability: executing spends provider budget. `ai_execute` is a capability in `authorization.ts`: only the owner's role holds it (not an approver, until a per-person AI allowance exists); agent tokens (any scope) do not (`403 authority_required`), so a token may preview but never execute.
- `POST /v1/ai/preview` is never stored as an Idempotency-Key replay (its reply carries source text); `POST /v1/ai/execute` is.
- Known limits: `ai_preview` is outside backup and restore; `ai_usage` is in v2 backups (a v2 restore keeps the month's ledger; a v1 restore starts it from zero); expired and unused previews are not pruned yet; a reservation left by a process killed mid-call keeps counting until the month ends.
- Error codes: `ai_disabled` (503), `ai_not_allowed`, `cap_reached`, `preview_expired`, `preview_used`, `preview_stale`, `provider_unavailable` (409), `invalid_span`, `span_too_large`, `too_many_records` (400).
<!-- end #13 AI -->
<!-- #14 auth and tokens -->
## Sign-in and owner tokens (ADR-0009)

The identity adapter is chosen with `POII_IDENTITY_ADAPTER`: `local-owner` (default; every request without credentials is the owner) or `local-signin` (password sign-in backed by Better Auth; every `/v1` request outside `/v1/auth` needs a session cookie or a token, else `401 unauthenticated`). Owner tokens work with both adapters.

**Sessions (local-signin).** `/v1/auth/*` is Better Auth 1.7 itself (mounted with `toNodeHandler`), not a Nest controller, so its bodies and errors are Better Auth's: errors are `{ code, message }` (`AuthErrorBody`), not POII's `{ error, message, requestId }`. Under `local-owner` nothing is mounted there (404). Sign-in sets `poii.session_token` (`__Secure-poii.session_token` with the `Secure` flag unless `WEB_BASE_URL` is loopback; HttpOnly, SameSite=Lax, Path=/, Max-Age = `POII_SESSION_TTL_HOURS`); the value is Better Auth's signed session token. Sessions live in PostgreSQL and are read on every request (no cookie cache), so sign-out and revocation take effect on the next request; a session is never extended by use. Better Auth refuses a cookie-carrying `/v1/auth` POST whose `Origin` is missing or not `WEB_BASE_URL`'s origin (`403 INVALID_ORIGIN` / `MISSING_OR_NULL_ORIGIN`). Every cookie-authenticated mutation of a POII endpoint must send `x-poii-csrf: 1`; a request whose `Origin` is not `WEB_BASE_URL`'s origin, or whose `Sec-Fetch-Site` is `cross-site` or `same-site`, is refused with `403 csrf_rejected`. Any `/v1/auth` request carrying an `Authorization` header is `403 TOKEN_NOT_ALLOWED`.

Rate limiting (Better Auth, in process memory): per client address, sign-in and change-password allow 3 requests per 10 s (then `429` with `X-Retry-After` seconds), every other `/v1/auth` path 100 per 10 s. The client address is the TCP peer, or the right-most `X-Forwarded-For` entry only when `POII_TRUST_PROXY=true`. Behind Cloudflare's proxy, `POII_CLIENT_IP_HEADER=cf-connecting-ip` (which needs `POII_TRUST_PROXY=true`) takes the address from `CF-Connecting-IP` instead, but only when that peer address is one of Cloudflare's published ranges (`apps/api/src/adapters/identity-cloudflare-ranges.ts`); from any other peer the header is ignored ([Cloudflare runbook](runbooks/cloudflare.md)).

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/auth/sign-in/username` | `SignInRequest` `{ username, password }` → `SignInResponse` + `Set-Cookie` | `401 INVALID_USERNAME_OR_PASSWORD` (wrong password or unknown username; the username is case-insensitive); `401 MEMBERSHIP_REMOVED` (the person was removed) or `401 NOT_A_MEMBER` (the sign-in user has no person in this workspace, for example after a restore): no session is created; `409 SIGNIN_NOT_CONFIGURED` while the owner's sign-in user does not exist; `429` when rate limited. |
| POST | `/v1/auth/sign-out` | `{}` → `{ success: true }`, cookie cleared | Deletes this session. |
| POST | `/v1/auth/revoke-sessions` | `{}` → `{ status: true }` | Deletes every session of the signed-in person, this one included. `401` without a session. |
| POST | `/v1/auth/change-password` | `ChangePasswordRequest` `{ currentPassword, newPassword, revokeOtherSessions: true }` → `{ token, user }` + `Set-Cookie` | `400 INVALID_PASSWORD` (current password wrong), `400 PASSWORD_TOO_SHORT` (under 12) / `PASSWORD_TOO_LONG` (over 128). Every session is deleted and the caller gets a fresh one in `Set-Cookie`. |
| GET | `/v1/auth/get-session` | → `{ session, user }` or `null` | The current session. |
| GET/POST | `/v1/auth/list-sessions`, `/v1/auth/revoke-session`, `/v1/auth/revoke-other-sessions` | Better Auth's bodies | Available; not used by the web app. |
| POST | `/v1/auth/sign-up/email` | → `403 SIGN_UP_DISABLED` | The owner is created by the bootstrap and everyone else by accepting an invitation (`POST /v1/invitations/:secret/accept`), never by sign-up. |

Every other Better Auth endpoint (email sign-in, social sign-in, password reset, email verification, user update or deletion, account linking) answers `404`.

**Owner tokens.** Present as `Authorization: Bearer poii_…`. A token acts as its own `agent_token` actor (attribution) tied to the owner. Scopes: `read` (sources, records, views, search, actors, context packs) and `propose` (also create sources, revisions, candidates, evidence, edits of candidates and superseding candidates). A token never confirms, rejects, deletes, restores, backs up, changes `aiAllowed` or archives (`403 authority_required`), manages tokens (`403 owner_required`, also for approvers and viewers) or signs in or manages sessions (`403 TOKEN_NOT_ALLOWED` on `/v1/auth`). A `read` token calling a propose route gets `403 scope_required`. An unknown or malformed token is `401 invalid_token`, an expired one `401 token_expired`, a revoked one `401 token_revoked`; an `Authorization` header never falls back to the owner.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/tokens` | `CreateTokenRequest` → `CreatedTokenResponse` | 201. Owner only. The secret appears in this response only; it is stored as SHA-256 and never kept in the Idempotency-Key store. `expiresAt` must be at least a minute and at most 366 days ahead (`400 invalid_expiry`). |
| GET | `/v1/tokens` | → `TokenView[]` | Owner only. `status`: active, expired, revoked. |
| DELETE | `/v1/tokens/:id` | → 204 | Owner only. Immediate; revoking twice is a no-op. |
<!-- end #14 auth and tokens -->
<!-- #19 agent instructions export -->
## Agent instructions export (#19)

The current-decisions view as `AGENTS.md` and `CLAUDE.md`, with citations, for a coding agent in another repository. Format, determinism, citations and the withholding rule: [agent-instructions-export.md](agent-instructions-export.md).

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/exports/agent-instructions` | `AgentInstructionsRequest` (`{}`) → `AgentInstructionsResponse` | 201. Selection is fixed: confirmed `decision` and `requirement` records with an approval and no confirmed successor (the rule of `GET /v1/decisions/current`, with requirements added). Response: `{ format: "poii.agent-instructions", formatVersion: 1, exportRunId, generatedAt, workspace, contentSha256, files: [{ name: "AGENTS.md", bytes, sha256 }, { name: "CLAUDE.md", bytes, sha256 }], included: [{ recordId, kind, title, citations }], withheld: [{ recordId, kind, title, reason: "never_send_to_ai" }] }`. Both files and the response are stored through the storage port; an `export_run` row records the manifest and `content_sha256`. Audit action `export.agent_instructions`. Any other body field is `400 validation_failed`. Capability `read`, the same rule as context packs. |
| GET | `/v1/exports/:id` | → `AgentInstructionsResponse` | The stored run document (existing route). |
| GET | `/v1/exports/:id/files/:name` | → `text/markdown; charset=utf-8` | `name` is `AGENTS.md` or `CLAUDE.md`. `404 not_found` for other names, for runs that are not agent instructions and for other workspaces. Capability `read`. |

- `contentSha256` is the SHA-256 of the canonical body (the file from the `<!-- poii:body -->` line on). It does not depend on the run, the time or the file name: exporting unchanged decisions twice gives the same value. `files[].sha256` covers the whole file, header included, and differs per run.
- Never-send content: a record whose stored `aiAllowed` is false, or that cites any live source with `aiAllowed = false`, appears only as its title, kind and record id with "content withheld: never-send source"; no statement, excerpt or source title. This applies whoever exports, because the files are meant for an AI coding agent.
- Storage: the `export_kind` database enum has only `context_pack` and `backup`, so these runs are stored with `kind = context_pack` and are identified by `manifest.format = "poii.agent-instructions"` (`GET /v1/exports` shows both). No schema change.
<!-- end #19 agent instructions export -->
<!-- #18 read-only API and MCP -->
## Read-only API for external clients (M3)

External clients read POII over the same `/v1` endpoints, authenticated with an owner token of scope `read` (`Authorization: Bearer poii_…`, see above). There is no separate read API and no bundle endpoint; a thin client needs these routes, all capability `read`:

| Method | Path | Response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/me` | `MeResponse` | Who the token is and what it may do. |
| GET | `/v1/decisions/current` | `CurrentDecision[]` | |
| GET | `/v1/search?q=&limit=` | `SearchResponse` | |
| GET | `/v1/records`, `/v1/records/:id` | `RecordSummary[]`, `RecordDetail` | |
| GET | `/v1/sources`, `/v1/sources/:id`, `/v1/sources/:id/records` | `SourceView[]`, `SourceDetail`, `RecordSummary[]` | |
| GET | `/v1/sources/:id/revisions/:revisionId` | `RevisionView` | The whole revision text. |
| GET | `/v1/sources/:id/revisions/:revisionId/span?startChar=&endChar=` | `SourceSpanView` | **New in #18.** `[startChar, endChar)` in UTF-16 code units, as in evidence locators, with `startLine`, `endLine`, `text`, `textSha256` (equal to a locator's `excerptSha256` for the same span), `revisionNo`, `isCurrentRevision` and `revisionContentSha256`. At most `MAX_SPAN_CHARS` (200 000) characters (`400 span_too_large`); an empty, out-of-range or surrogate-splitting span is `400 invalid_span`. |
| GET | `/v1/exports`, `/v1/exports/:id` | `ExportRunView[]`, `ContextPackResponse` | Stored context packs. A backup document needs `backup` (`403`). |

### AI context: `X-POII-AI-Context: 1`

A client that is itself an AI (an MCP server, Claude, ChatGPT, Cursor or any agent) sends `X-POII-AI-Context: 1` (`AI_CONTEXT_HEADER` in contracts). The read endpoints then apply the never-send-to-AI rule of ADR-0007 to what they return, so an AI never receives content from a source with `aiAllowed = false` or from a record derived from one. The POII MCP server (`apps/mcp`) always sends it. Absent or `0`: nothing changes. Any other value: `400 invalid_ai_context_header`. The rule is enforced on the server; it does not depend on the token, and a client that omits the header is treated as a person-facing client (owner tokens are issued by the owner, who decides where they go).

"Derived" means: the record's stored `aiAllowed` is false, or any of its live evidence cites a never-send source (checked independently on every request, so marking a source never-send takes effect at once).

| Endpoint | In AI context |
| --- | --- |
| `GET /v1/sources/:id`, `/revisions/:revisionId`, `/revisions/:revisionId/span`, `/records`, `/arrivals`, `/recognition` | A never-send source answers `409 ai_not_allowed` with `details: { sourceId }`. |
| `GET /v1/sources/:id/recognition` (allowed source) | Never-send sources are left out of `sameBytes`, `sameText`, `sameSource` and `overlap` (its counts and `share` too), with no `X-POII-Withheld` count: the revision's text can be chosen by the caller (a pasted source), so a count would tell an AI whether never-send material holds that text, as a search count would. |
| `GET /v1/sources` | Never-send sources are left out; the response header `X-POII-Withheld: <n>` (`WITHHELD_HEADER`) counts them for the same filter, ignoring paging. |
| `GET /v1/records/:id` | A derived record returns `WithheldRecord`: `{ id, kind, title, supersedesRecordId, supersededByRecordId, contentWithheld: true, reason: 'never_send_to_ai' }`, nothing else. Any other record is served in full except that every `versions[].snapshot` is `{}` (an earlier version can hold content of evidence that has since been removed). |
| `GET /v1/records`, `GET /v1/sources/:id/records` | Derived records appear as `WithheldRecord` in place (`AiRecordSummary`). |
| `GET /v1/decisions/current` | A derived decision appears as `{ record: WithheldRecord, contentWithheld: true }` (`AiCurrentDecision`): it is current, but its approval, evidence and staleness are not shown. The same with `asOf` and `projectId`. |
| `GET /v1/questions/open` | Derived questions appear as `WithheldRecord` in place (`AiRecordSummary`). |
| `GET /v1/records/:id/known-by` | Unchanged: it holds no source or record content, only states, times, pack titles and (for the owner) token names. |
| `GET /v1/search` | Never-send sources and derived records are not searched at all. No count is given: a count would tell an AI whether its query matches never-send content. |
| `GET /v1/exports` | Only context packs built with `destination: ai` whose included sources and records are all still AI-allowed are listed; `X-POII-Withheld` counts the rest (person packs, backups, packs touching material marked never-send since). |
| `GET /v1/exports/:id` | Anything else answers `409 ai_not_allowed` with `details: { exportRunId, reason }`, `reason` one of `not_an_ai_pack`, `source_now_never_send`, `record_now_never_send`. |
| `POST /v1/exports/context-pack` | The body must say `destination: "ai"` explicitly; otherwise `409 ai_not_allowed`. |
| `GET /v1/me`, `GET /v1/actors` | Unchanged (no source content). |

Titles of derived records are shown so an AI can say that a relevant record exists and is withheld; the title of a never-send source is never shown. Write and confirm rules are unchanged by the header: a `read` token gets `403 scope_required` on propose routes, and no token confirms, rejects, deletes or changes `aiAllowed` (`403 authority_required`).

Known limits: an `Idempotency-Key` replay of `POST /v1/exports/context-pack` is answered by the interceptor before the AI-context check, so a client that reuses a key the owner used for a person pack in the same workspace would get that stored reply; keys are client-chosen secrets in practice, but the interceptor does not yet look at the header.

### MCP server

`apps/mcp` (`@poii/mcp`) is a stdio MCP server with six read tools, each a thin wrapper over one GET above: `poii_current_decisions`, `poii_search` (`query`, `limit?`), `poii_record` (`id`), `poii_source_span` (`sourceId`, `revisionId`, `startChar`, `endChar`), `poii_context_packs` and `poii_context_pack` (`id`). It reads `POII_API_URL` and `POII_TOKEN` from the environment, always sends `X-POII-AI-Context: 1`, returns JSON text, and returns API errors as tool errors with the API's code and status, never retried and never with another credential. There are no write tools (release-one scope). Client configuration: `apps/mcp/README.md`. Tested clients: `docs/compatibility-matrix.md`.
<!-- end #18 read-only API and MCP -->
<!-- #20 conversation import -->
## Conversation import (M3, #20)

Selected conversations from the official ChatGPT and Claude.ai data exports become sources. Details, formats and limits: [conversation-import.md](conversation-import.md). The export's `conversations.json` travels as parsed JSON in `file`; the request is bounded by the API's JSON body limit (100 MB; the web page caps the file at 50 MB). There is no multipart variant. Nothing in this section creates records or approvals.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/imports/conversations/preview` | `ConversationPreviewRequest` `{ file, fileName? }` → `ConversationPreviewResponse` | 200. Capability `read`. Stores nothing. Lists every conversation: `id`, `originKey` (`chatgpt:<id>` / `claude:<uuid>`), `title`, `messageCount`, `firstMessageAt`/`lastMessageAt` (null when unknown), `unknownTimeCount`, `skippedMessageCount`, `otherBranchMessageCount`, and `importState` against this workspace: `new`, `unchanged`, `changed` (would add a revision), `older` (equals an earlier revision), `deleted` (a tombstone exists; will be skipped). `400 unsupported_export` for anything that is not one of the two export shapes (zod issues as `{ path, message }` in `details`, never message text). |
| POST | `/v1/imports/conversations` | `ConversationImportRequest` `{ file, fileName?, conversationIds (1–50, unique), exportedAt?, aiAllowed = true }` → `ConversationImportResponse` | 200 with one result per selected conversation, in request order. Capability `propose`. `400 conversation_not_found` (`details.missing`) when any id is not in the file; nothing is imported then. Outcomes: `created`, `revised` (new revision, evidence re-anchored as for `POST /v1/sources/:id/revisions`), `unchanged` (no-op), `older_revision` (content equals an earlier revision; no-op), `deleted_skipped` (the owner deleted that conversation's source), `duplicate_content` (identical text already stored under another source). `assistantActor` is the provider's `ai_assistant` actor ("ChatGPT (imported)" / "Claude (imported)", created once per workspace, keyed by `details.importedFrom`). Each result lists the per-message attribution of the content it describes. |
| GET | `/v1/imports/conversations/attribution?sourceId&revisionId?&startChar&endChar` | → `MessageAttributionResponse` | Capability `read`. For an imported conversation (any revision): the message blocks the span overlaps and the attribution a candidate citing it should carry: `{ statedRole: 'assistant', statedByActorId: <provider actor>, statementMode: 'quoted' }` for assistant text, `{ statedRole: 'unknown', statedByActorId: null, statementMode: 'quoted' }` for the export's user. `suggestion` is null when the span crosses roles (`reason: mixed_roles`) or touches no message (`outside_messages`). `400 not_a_conversation_import`, `400 span_out_of_range`. |

Imported sources have `kind: import`, `mediaType: text/markdown`, `originKey` as above, and `origin`: `{ provider, conversationId, importedFrom: 'chatgpt-export' | 'claude-export', exportedAt?, fileName?, format: 'poii.conversation-import', formatVersion: 1, conversationTitle, conversationCreatedAt, conversationUpdatedAt, firstMessageAt, lastMessageAt, linearisation, skippedMessageCount, otherBranchMessageCount, attribution: { assistant: { actorKind: 'ai_assistant', actorName, actorId }, user: { statedRole: 'unknown', note } }, messagesContentSha256, messages: [{ index, role, timestamp, startChar, endChar, messageId }] }` (the `origin.messages`/`origin.attribution` shape is shared with the #21 hook capture; `messageId` is an addition). `origin.messages` describes the revision whose SHA-256 is `messagesContentSha256`; later revisions are read from their block headers by the attribution endpoint.
<!-- end #20 conversation import -->

## AccessLobby sign-in and account linking (ADR-0012)

Present only under `local-signin` with `POII_ACCESSLOBBY_ISSUER` set; otherwise every path below answers `404`. These are Better Auth plugin endpoints, so errors are `{ code, message }` (`AuthErrorBody`) and cookie-carrying POSTs need the web app's `Origin`, like the rest of `/v1/auth`. Schemas: the `AccessLobby*` block at the end of `packages/contracts/src/api.ts`. Built to the AccessLobby consumer contract v0.1; AccessLobby's registration of POII is `docs/runbooks/accesslobby-client-registration.md`.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/auth/accesslobby/status` | → `AccessLobbyStatus` | Public. With a session also `link` (`issuer`, `personId`, `linkedAt`, `lastSignInAt`) and `sessionVia` (`accesslobby` or `password`). |
| POST | `/v1/auth/accesslobby/sign-in` | `AccessLobbySignInRequest` `{ next? }` → `AccessLobbyFlowStarted` `{ url, binding }` | Authorization Code + PKCE S256, `state`, `nonce`, scope `openid`, the registered redirect URI. Keep `binding` in the browser's own HttpOnly cookie and send it back with the callback. `503 ACCESSLOBBY_UNAVAILABLE` when discovery fails (checked fresh at every start). |
| POST | `/v1/auth/accesslobby/link` | `{}` → `AccessLobbyFlowStarted` | Needs a session (`401` otherwise) of the owner's sign-in user: an invited person gets `403 OWNER_ONLY` (ADR-0016 slice 1). Sends `prompt=login`. `409 ALREADY_LINKED` when a link exists. |
| POST | `/v1/auth/accesslobby/callback` | `AccessLobbyCallbackRequest` `{ state, binding, code?, iss?, error? }` → `AccessLobbyCallbackResponse` | Consumes the flow once. Sign-in: `{ intent: "signin", next }` + `Set-Cookie` (Better Auth session). Link: `{ intent: "link" }`, the current session continues; the request must carry the session that started the link. Errors: `400 INVALID_FLOW` (unknown, expired, used, other browser), `400 ACCESSLOBBY_DENIED` (`error` from AccessLobby), `400 ISSUER_MISMATCH`, `400 CODE_REJECTED`, `400 INVALID_ID_TOKEN`, `400 INVALID_ACCESS_TOKEN`, `400 ACCESSLOBBY_TOKEN_REJECTED` (`/v1/me` 401), `403 PERSON_SUSPENDED`, `403 NOT_LINKED` (sign-in of an identity that is not linked; nothing is created), `409 IDENTITY_CONFLICT` (linked `sub`, different `person.id`), `401 LINK_SESSION_MISMATCH`, `409 IDENTITY_ALREADY_LINKED` / `PERSON_ALREADY_LINKED` / `ALREADY_LINKED`, `503 ACCESSLOBBY_UNAVAILABLE`. |
| POST | `/v1/auth/accesslobby/unlink` | `AccessLobbyUnlinkRequest` `{ password }` → `{ unlinked: true }` | Needs a session and the local password (`400 INVALID_PASSWORD`; 3 attempts per 10 s per address). Ends the other sessions that came from AccessLobby. `409 NO_LINK`. |
| POST | `/v1/auth/accesslobby/sign-out-all` | `{}` → `AccessLobbySignOutAllResponse` `{ endSessionUrl }` | "All connected apps": ends every POII session of the owner and clears the cookie, then returns AccessLobby's end-session URL (`id_token_hint` when this session came from AccessLobby, `client_id`, `post_logout_redirect_uri`), or `null` when AccessLobby cannot be reached. "This app only" is `/v1/auth/sign-out`. |
| POST | `/v1/auth/accesslobby/backchannel-logout` | `AccessLobbyBackchannelLogoutRequest` `logout_token` (form or JSON) → `200 {}` | OpenID Connect Back-Channel Logout 1.0. No cookie, no CSRF header, no Origin needed. The token must verify against AccessLobby's JWKS (RS256, issuer, `aud` = client ID, at most 5 minutes old, exactly the back-channel logout event, `jti`, `sub` and/or `sid`, no `nonce`); each `jti` once. Invalid or replayed: `400 INVALID_LOGOUT_TOKEN`, nothing revoked. Valid: `200` whether or not the subject is known; for the linked owner every POII session ends. `cache-control: no-store`. |

The web app serves AccessLobby's registered URLs on its own origin under `/signin/accesslobby/` (outside the request proxy): `GET /signin/accesslobby/callback` relays to `/callback` with the binding from its `poii_accesslobby_flow` cookie, `POST /signin/accesslobby/backchannel-logout` relays only `logout_token` (no cookies) and answers just the status, and `GET /signin/accesslobby/signed-out` is the post-logout landing page.
<!-- end #17 AccessLobby OIDC -->

<!-- ADR-0016 slice 1 people and invitations -->
## People and invitations (ADR-0016 slice 1)

The owner invites people by a one-time link and gives each one a role: `approver` (read, propose, confirm and reject; their approvals are recorded with authority `delegated` and name them) or `viewer` (read only). The owner is never invited and cannot be removed; the database allows exactly one active owner membership per workspace (`workspace_member_one_owner`). Schemas: the people block at the end of `packages/contracts/src/api.ts`.

A link is `/invitations/<secret>` on the web app (`poii_inv_` and 32 random bytes, base64url). It is valid for 7 days and for one use, and the owner can withdraw it. POII stores only the SHA-256 of the secret; the secret appears once, in the response that creates it, and never in a list, an audit event, a log line or the Idempotency-Key store. Accepting needs `local-signin`: an invited person signs in with their own login and password, under the same rules as the owner's (login of 3 to 30 letters, digits, `_` or `.`, unique and case-insensitive; password of 12 to 128 characters). Under any other identity adapter every invitation call answers `409 invitations_need_local_signin`.

Removal sets `removedAt` on the membership and keeps it, the person actor and everything they did. In the same transaction their sign-in sessions are deleted and any owner token or share link they made is revoked (each link audited as `share_link.revoked`), so their next request is `401`; signing in again is refused with `401 MEMBERSHIP_REMOVED`. A request that still carries a person whose membership ended is `401 membership_removed`, and a job they asked for fails with that code. Invited people cannot connect AccessLobby (`403 OWNER_ONLY`). Memberships and invitations are not part of a backup: after a restore only the owner has access, and everyone else is invited again.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/people` | → `PeopleResponse` | `manage_people` (the owner); everyone else gets `403 role_not_allowed`. The stricter of the two visibility options: approvers and viewers do not see the member list (names of the people who did things stay visible through `/v1/actors` and on records). `members`: every membership, removed ones too (`removedAt`), oldest first, with `role`, `invitedByActorId` and `joinedAt`. `invitations`: the links that can still be used, newest first, without their secret. |
| POST | `/v1/people/invitations` | `CreateInvitationRequest` `{ role }` → `CreatedInvitationResponse` `{ invitation, path }` | 201. `manage_people`. `role` is `approver` or `viewer`. `path` holds the secret, shown this once. Never stored for Idempotency-Key replay. Audited as `invitation.created` (role and expiry only). |
| DELETE | `/v1/people/invitations/:id` | → 204 | `manage_people`. Withdraws the link: it answers `410 invitation_revoked` from then on. Revoking twice is a no-op; a used invitation is `409 invitation_used` (remove the person instead). Audited as `invitation.revoked`. |
| DELETE | `/v1/people/:actorId` | → 204 | `manage_people`. Removes the person, as above. The owner: `409 owner_cannot_be_removed`. Unknown: `404`. Removing twice is a no-op. Audited as `member.removed` with the number of sessions ended. |
| GET | `/v1/invitations/:secret` | → `InvitationCheck` `{ role, expiresAt }` | Public (no session). Says whether the link can be used and for which role; nothing about the workspace. `404 invitation_not_found` (unknown or malformed), `410 invitation_used`, `410 invitation_revoked`, `410 invitation_expired`. |
| POST | `/v1/invitations/:secret/accept` | `AcceptInvitationRequest` `{ login, password, displayName }` → `AcceptInvitationResponse` `{ actorId, displayName, role, signedIn }` + `Set-Cookie` | 201. Public, but sets a session, so it needs `x-poii-csrf: 1` and the web app's `Origin` like every cookie-authenticated change (`403 csrf_rejected`). Creates the person's sign-in user, then in one transaction their person actor (no `authority` on the actor: the role lives in the membership), their membership and the invitation's use; the invitation row is locked, so two accepts of one link at once give one person and one `410 invitation_used`. Then signs the person in as a password sign-in would (`signedIn: false` if only that step failed; they can sign in with their password). Errors as for the check, plus `409 login_taken`, `400 validation_failed` (login or password rules). Audited as `invitation.used`, `member.joined`, `member.role_set` and `auth.signed_in`. |

Roles are fixed at join in this slice: there is no call to change one (remove and invite again). Admin and contributor are designed (ADR-0016) but not offered.
<!-- end ADR-0016 slice 1 people and invitations -->

<!-- ADR-0016 slice 2 share links -->
## Share links (ADR-0016 slice 2)

The owner shares one item, read only, with someone who has no account (ADR-0016 §6, ADR-0015 §9): a conversation with its marks, a record's story, the current picture, or a stored context pack. Schemas: the share-links block at the end of `packages/contracts/src/api.ts`. Code: `apps/api/src/modules/sharing`.

A link is `/s/<secret>` on the web app (`poii_shr_` and 32 random bytes, base64url). POII stores only the SHA-256 of the secret; the secret appears once, in the response that creates it, and never in a list, an audit event, a log line (the logged path reads `/v1/shared/:secret`), error tracking (which sends the route template only) or the Idempotency-Key store. A link expires after 30 days unless `expiresAt` names another time (in the future, at most 365 days ahead, else `400 invalid_expiry`); it can be revoked; revoking it, letting it expire or removing the person who made it stops it on the next request. Links and their views are not part of a backup.

**Never-send.** A link leaves never-send material out unless the owner includes it for that link (`includeNeverSend: true`, which needs `delete` as well as `share`, so it stays the owner's even if `share` is widened). Stricter than the AI context: "derived" is the same (the record's stored flag, or any live evidence citing a never-send source, checked on every read), but a derived record, a never-send source and their quoted passages are **left out entirely**, never shown as a title, and counted in the item's `withheld`. A target that is itself never-send is refused when the link is made (`409 share_never_send`, `details.reason`: `never_send_source` with `sourceId`; `derived_record` with `recordId`; `pack_touches_never_send` with `exportRunId`, `sourceIds` and `recordIds`, for a pack that includes a source, or names one by title, that is never-send now, or holds a derived record). If it becomes never-send later, the link answers `410 share_link_withheld` from the next read on, and reopens if it is allowed again. A link that includes never-send material shows everything.

| Method | Path | Body → Response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/share-links` | `CreateShareLinkRequest` `{ kind, targetId?, projectId?, expiresAt?, includeNeverSend? }` → `CreatedShareLinkResponse` `{ link, path }` | 201. `share`. `kind`: `conversation` (`targetId` a source), `story` (a record), `picture` (no `targetId`; `projectId` limits it to one project) or `context_pack` (an export run). The target must exist in the workspace (`404`). A `context_pack` must be a stored context pack: a backup or the agent-instructions export is `409 not_a_context_pack`. A story needs a confirmed record: a candidate or a rejected record is `409 not_confirmed` with `details: { recordId, reviewState }` (a candidate is not shown outside until a person confirms it). `path` holds the secret, shown this once. Never stored for Idempotency-Key replay. Audited as `share_link.created` (kind, target, project, expiry, `includeNeverSend`). |
| GET | `/v1/share-links?kind=&targetId=` | → `ShareLinkView[]` | `share`. Newest first (at most 500), never the secret. `state` is `active`, `expired` or `revoked`; `viewCount` and `lastViewedAt` come from the view log. |
| GET | `/v1/share-links/:id/views?limit=` | → `ShareViewEntry[]` | `share`. The views of one link, newest first (`limit` 1–500, default 100): `viewedAt` and `client` only. Unknown: `404`. |
| DELETE | `/v1/share-links/:id` | → 204 | `share`. Revokes the link: it answers `410 share_link_revoked` from then on. Revoking twice is a no-op. Unknown: `404`. Audited as `share_link.revoked`. |
| GET | `/v1/shared/:secret` | → `SharedItem` | Public (no session; any credential sent is ignored). Reads inside the link's workspace only. `404 share_link_not_found` (unknown or malformed), `410 share_link_revoked`, `410 share_link_expired`, `410 share_link_target_gone` (the item was deleted), `410 share_link_withheld` (see above), `429 rate_limited`. |

**The public read.** Every answer of `/v1/shared/*`, refusals included, carries `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`. It is rate-limited in memory, per process, in fixed windows of one minute: **30 reads per client address** over all links (unknown secrets count too) and **120 reads per link** from all addresses together. Over either limit it answers `429 rate_limited` with `Retry-After` (seconds until the window ends). The client address is found as for sign-in: the socket address, or with `POII_TRUST_PROXY=true` the right-most `X-Forwarded-For` entry, or with `POII_CLIENT_IP_HEADER=cf-connecting-ip` that header for a request from a Cloudflare address; so the web app's shared page must forward the visitor's address as its sign-in page does, or every visitor shares one bucket. Each successful read writes one `share_link_view` row: the link, the time and a client class, `browser_desktop`, `browser_mobile`, `bot` (crawlers and chat apps' link previews) or `other`, worked out from the header **`x-poii-viewer-agent`** (`SHARE_VIEWER_AGENT_HEADER`; the web app forwards the visitor's `User-Agent` in it), else from the request's own `User-Agent`. The user agent and the address are never stored; the viewer is anonymous, so the row has no actor.

**The answer** is a `SharedItem`, one of four shapes by `kind`, each with `expiresAt` and `withheld`. It holds what the page shows and nothing for workspace navigation: no workspace name, no actor ids (people by display name only), no ids of sources, revisions, evidence, records or projects (a context pack keeps the ids it was written with, which are part of the pack). Who said something (`statedRole`, `statementMode`, `statedByDisplayName`) stays apart from who confirmed it (`approvedByDisplayName`, `authority`).

| `kind` | Holds |
| --- | --- |
| `conversation` | The source's title, kind, media type and time; its current revision (`revisionNo`, time, text) and `layout`, as `GET /v1/sources/:id/reading` lays it out; `marks`: the **confirmed** records quoting that revision (candidates, AI output among them, are left out until a person confirms them, and are not counted as withheld), each with its body, its latest approval and its `spans` (`startChar`, `endChar`, `anchorResult`, `role`) in that revision, ordered by the first span. A record quoting only another revision is not shown. |
| `story` | The record as `GET /v1/records/:id` gives it, without ids: body, attribution, times, time conflicts (value and note), rejection, `evidence` (source title, revision number, role, anchor, lines and the quoted text; a deleted source says so), `approvals` and `versions` (kind of change, who by name, when, note; no snapshots). `replaced`: the records it replaced, nearest first (by `supersedes` or the approval's antecedent); `replacedBy`: the confirmed records that replaced it, nearest first; both as summaries. Any record state can be shared; the page shows it. |
| `picture` | Computed when the page is read. `decisions`: the current decisions, by the rule of `GET /v1/decisions/current` (limited to the link's project when it has one), each with its approval, the titles of the records it replaced, its primary evidence and staleness, without `filedIn`. `openQuestions`: the confirmed questions still open, by the rule of `GET /v1/questions/open` without suggestions, newest first, at most 200. `project`: `{ name }` of the link's project, or null. A project that no longer exists is `410 share_link_target_gone`. |
| `context_pack` | `pack`: the stored pack as `GET /v1/exports/:id` returns it (manifest, Markdown and JSON), with the actor ids taken out of its JSON (`statedByActorId`, `approvedByActorId`). A pack whose stored file cannot be read is `410 share_link_target_gone`. |
<!-- end ADR-0016 slice 2 share links -->

## Background jobs and resumable uploads (ADR-0017)

| Method | Path | Body → response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/jobs?kind=&status=&limit=` | → `JobView[]` | Newest first. People see their own jobs; `oversee_work` (the owner) sees every job of the workspace. The same goes for uploads and import batches. A job asked for by a person who has since been removed fails with `membership_removed`. |
| GET | `/v1/jobs/:id` | → `JobView` | `status` `queued`, `running`, `succeeded`, `failed` or `cancelled`; `progress` `{ done, total, message }`; `result` when it succeeded; `error` `{ code, message }` of the last failure. |
| POST | `/v1/jobs/:id/cancel` | → `JobView` | A queued job is cancelled at once; a running one is asked to stop and stops at its next step. Audited. |
| POST | `/v1/uploads` | `CreateUploadRequest` → `UploadView` | 201. Announces a file: name, media type, size and optionally its SHA-256. The answer gives `chunkSize` and `chunkCount`. Larger than `POII_UPLOAD_MAX_BYTES` (4 GiB by default) is `400 upload_too_large`. |
| PUT | `/v1/uploads/:id/parts/:n` | raw bytes (`application/octet-stream`) → `UploadView` | Part `n` (from 0), exactly `chunkSize` bytes except the last. Any order; sending a part again replaces it. `400 part_size_mismatch`, `part_out_of_range`, `part_not_binary`; `409 upload_not_receiving`, `upload_expired`. |
| GET | `/v1/uploads/:id` | → `UploadView` | `received` lists the parts that arrived, so a page can resume. |
| POST | `/v1/uploads/:id/complete` | → `UploadView` | 202. Starts the `upload.assemble` job (`jobId`): size and SHA-256 checked, the whole file stored once under its hash, the parts removed. `409 upload_incomplete` with `details.missing`. Calling it again returns the same job. A wrong SHA-256 fails the job with `sha256_mismatch` and the upload with a readable `error`. |
| DELETE | `/v1/uploads/:id` | → `UploadView` | Stops an upload and removes its parts. |

## Import library (ADR-0015 §4)

A batch reads completed uploads (above) in a background job: a ChatGPT or Claude export (a ZIP with `conversations.json`, or `conversations.json` itself) becomes one item per conversation, read one at a time and kept byte for byte; Markdown and text files become document items; everything else is listed under "not read" in plain groups. Nothing is imported until items are marked "bring in" and the import job runs, through the same importer as `POST /v1/imports/conversations`, so re-importing an unchanged conversation changes nothing. Batches and items are a staging area, never part of a backup; what they import becomes ordinary sources. People see their own batches; a person with authority sees all. Capability `propose`.

| Method | Path | Body → response | Notes |
| --- | --- | --- | --- |
| POST | `/v1/import-batches` | `CreateImportBatchRequest` → `ImportBatchView` | 202. `uploadIds` of completed uploads (`409 upload_not_complete` otherwise). Starts the `import.read` job (`readJobId`). |
| GET | `/v1/import-batches` | → `ImportBatchView[]` | Newest first. |
| GET | `/v1/import-batches/:id` | → `ImportBatchView` | `status` `reading`, `ready` or `failed`; `counts` (conversations, documents, unreadable); `notRead` (`{ kind, count, examples }`); `problems` (unreadable conversations by position, the first 50); `projects` (ChatGPT `g-p-…` ids, Claude project uuids, the provider, names when the export has them, item counts, and `poiiProject`: the POII project that stands for it, or null while it is only a suggestion); `progress` (undecided, bring in, skip, later, imported, failed, reviewed). |
| DELETE | `/v1/import-batches/:id` | 204 | Removes the batch and its stored items; imported sources stay. `409 batch_reading` while it is read. |
| GET | `/v1/import-batches/:id/items?q=&project=&from=&to=&decision=&state=&kind=&importStatus=&offset=&limit=` | → `ImportItemList` | In export order, with `total`. `q` searches the title and the first lines; `project` an id or `none`; `from`/`to` days (UTC) the conversation started; `state` how it relates to what the workspace held when read (`new`, `unchanged`, `changed`, `older`, `deleted`). |
| GET | `/v1/import-batches/:id/items/:itemId` | → `ImportItemPreview` | The item before it is imported: the exact text an import would store and its reading layout (as `GET /v1/sources/:id/reading`). |
| POST | `/v1/import-batches/:id/decisions` | `DecideImportItemsRequest` → `{ changed }` | Marks `bring_in`, `skip`, `later` or `undecided`: the listed `itemIds`, or every item matching `filter` ("select all"). |
| POST | `/v1/import-batches/:id/projects` | `AcceptExportProjectsRequest` → `AcceptExportProjectsResponse` | Files and folders (ADR-0015 §5): the owner accepts export projects as POII projects. Each one goes to `projectId` when given. Otherwise it goes to the project that already stands for it, or to a project with the same name (ignoring case), or to a new project named after it. The project remembers the export project in `externalRefs`. Each accepted export project gets a rule (see "Labels, assignments and rules"). That rule files the batch's items from it that are in POII, every source whose origin names that export project, and everything that arrives from it later. Undoing the rule takes them out again. Accepting again changes nothing. Needs a person with authority. `400 unknown_export_project`, `409 batch_not_ready`. |
| POST | `/v1/import-batches/:id/import` | `ImportBatchItemsRequest` → `{ jobId, queued }` | 202. Imports every "bring in" item not imported yet (or the listed ones) in the `import.items` job; `aiAllowed: false` imports them as never send to AI. `400 nothing_to_import`. Per item: `importStatus`, `sourceId`, `importOutcome` (the importer's outcome) or `importError`; a cancelled job puts the rest back. |
| GET | `/v1/import-batches/:id/review` | → `ImportReviewView` | The review queue: imported items not yet reviewed, in export order (`next`), with `total` and `reviewed`. |
| POST | `/v1/import-batches/:id/items/:itemId/reviewed` | → `ImportReviewView` | Marks an imported item reviewed and returns the next one. `409 item_not_imported`. |


## Files and folders (ADR-0015 §5)

A way to find things, laid over the same sources. Projects sit at the top and folders nest inside a project. A source can be filed in several projects and several folders, and exactly one of its projects is its home: the first one it was filed in, unless another is marked `home`. Filing a source, moving it or taking it out never changes the source, its revisions or its records, and each of those actions is audited. When a project is marked never-send, the strictest setting wins (ADR-0015 §6): every source already filed in it, and every source filed in it later, is marked never send to AI. Turning the mark off loosens nothing, and only a person with authority may do it (`403 authority_required` for a token). Everything else here needs capability `propose`; reading needs `read`. These tables are workspace data, and will be part of a backup (see the backup format).

| Method | Path | Body → response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/projects?archived=` | → `ProjectView[]` | By name. Archived projects only with `archived=true`. `sourceCount` and `folderCount`. |
| POST | `/v1/projects` | `CreateProjectRequest` → `ProjectView` | 201. Names are unique, ignoring case, among projects that are not archived: `409 project_name_taken` with `details.projectId`. `externalRefs`: the export projects it stands for (`{ provider: 'chatgpt' \| 'claude', id }`). |
| PATCH | `/v1/projects/:id` | `UpdateProjectRequest` → `ProjectView` | Rename, describe, archive (`archived`), or set `neverSendDefault`. Setting it to false loosens the project's never-send rule and needs `delete` (the owner); an approver may only make it stricter. Setting it to true tightens every source already filed (one `source.updated` audit each, `cause: project_never_send`). |
| GET | `/v1/projects/:id/folders` | → `FolderView[]` | Every folder of the project, by name. The tree comes from `parentFolderId`. |
| POST | `/v1/folders` | `CreateFolderRequest` → `FolderView` | 201. `parentFolderId` null puts it at the top of the project. A parent folder from another project: `400 folder_other_project`. |
| PATCH | `/v1/folders/:id` | `UpdateFolderRequest` → `FolderView` | Rename, or move within its project. A move into the folder itself or one of its own folders: `409 folder_cycle`. |
| DELETE | `/v1/folders/:id` | 204 | Removes the folder and the folders inside it. Their sources stay, and stay in the project. |
| POST | `/v1/filing` | `FilingRequest` → `{ filed, tightened }` | Files `sourceIds` in a project (`projectId`) or a folder (`folderId`, which files them in its project too); give one of the two. `home: true` makes that project their home. Filing again changes nothing, except that a person filing what a rule filed takes it over, so undoing the rule leaves it. `tightened` counts the sources a never-send project marked. |
| POST | `/v1/filing/remove` | `UnfilingRequest` → `{ removed }` | Takes sources out of one folder, or out of a project and all its folders. The sources stay. A source left without a home project gets its earliest remaining project as home. |
| GET | `/v1/sources/:id/filing` | → `SourceFiling` | Its projects (home first) and its folders, each with its path from the project down. |
| GET | `/v1/browse?projectId=&folderId=&scope=&view=&q=&offset=&limit=` | → `BrowseResponse` | Sources, newest first, each with its filing, and `total`. `folderId` gives what is filed directly in that folder. `projectId` with `scope=top` (the default) gives what is in the project but in none of its folders; `scope=all` gives everything in the project. The saved views fill themselves: `decided_now` (quoted by a decision in force), `waiting` (quoted by a candidate), `replaced` (quoted by a confirmed record that a confirmed one replaced), `never_sent`, `unfiled`. `labelId` gives sources with that label confirmed on them or on one of their passages. `q` matches the title. In AI context (`X-POII-AI-Context: 1`), never-send sources are left out and counted in `X-POII-Withheld`. |
| GET | `/v1/me/settings` | → `PersonSettings` | This person's own settings in this workspace. `openingScreen`: `start` (the default), `files` or `ask`. |
| PATCH | `/v1/me/settings` | `UpdatePersonSettings` → `PersonSettings` | Audited as `settings.updated`. |
| POST | `/v1/me/visit` | `{}` → `VisitResponse` | 200. Notes that this person is here now, for Start's "What changed since your last visit" (ADR-0015 §3). A visit continues while calls come less than `VISIT_GAP_MINUTES` (30) apart; after a longer gap a new one starts and remembers when the last one ended. `visitStartedAt`: when this visit started; `previousVisitAt`: the last moment of the previous visit, null on the first. Atomic (one statement), stored as the person's `visit` setting, not audited. The web app calls it once per page. |

## Labels, assignments and rules (ADR-0015 §6)

Topics, tags and mentions share one table with a `kind`:
- **Topics** form one shared tree (`parentLabelId`), with synonyms. The tree can be exported as SKOS.
- **Tags** are personal labels. They can be merged, and promoted to a topic.
- **Mentions** name a person, app, technology, organisation, link or publication (`mentionType`).

Names are unique, ignoring case, per kind, among labels that are neither merged nor archived (`409 label_name_taken`). A merge keeps ids stable: the merged label stays readable and its `mergedIntoLabelId` leads to the label it went into.

An assignment attaches a label to a source, to a passage (a revision and exact `[startChar, endChar)`), or to a record:
- A person with authority attaches it: `confirmed`, `madeBy: person`.
- An owner token suggests it: `suggested`, `madeBy: agent`.
- A rule attaches it: `confirmed`, `madeBy: rule`, with its `ruleId`.
- `ai` is kept for release one's step 7.

Only a person with authority confirms or rejects. A rejected suggestion stays, so the same suggestion is refused (`409 suggestion_rejected`). A person can still attach it.

Rules look at a source (`exportProject` from its origin, `titleContains`, `sourceKind`; every condition given must hold). They file it in a project or folder and/or attach a label:
- They apply at once to every source they match, then to each new source, never to a duplicate or a restore.
- What they did is marked "by rule".
- A rule that files into a never-send project tightens the source, and the answer to the call that created the source already says so.
- Rules are the owner's: creating, changing, running, undoing or removing one needs `manage_organising` (an approver gets `403 role_not_allowed`). Accepting an export project (`confirm`) makes and applies that project's rule, so an approver may do that.

None of this changes a source, a revision or a record, and every change is audited.

| Method | Path | Body → response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/labels?kind=&q=&archived=&limit=` | → `LabelView[]` | By name. `q` matches the name or a synonym (for suggestions while typing). Merged labels are not listed. `assignmentCount` counts confirmed assignments; `suggestionCount` counts waiting ones. |
| GET | `/v1/labels/:id` | → `LabelView` | Also a merged label. |
| GET | `/v1/labels/topics.ttl` | → `text/turtle` | The topic tree as SKOS: one `skos:ConceptScheme`, and per topic `skos:prefLabel`, `skos:altLabel` (synonyms), `skos:definition` (description), and `skos:broader` or `skos:topConceptOf`. Ids are `urn:poii:topic:<id>`. |
| POST | `/v1/labels` | `CreateLabelRequest` → `LabelView` | 201. A mention needs `mentionType`; only topics take `parentLabelId` (`400 parent_not_topic`). |
| PATCH | `/v1/labels/:id` | `UpdateLabelRequest` → `LabelView` | Rename, describe, set synonyms or `url`, or move a topic (`409 label_cycle` when it would sit under itself). `kind: 'topic'` promotes a tag (`400 label_not_promotable` for a mention). Archiving or restoring needs `manage_organising` (the owner; an approver gets `403 role_not_allowed`). `409 label_merged`. |
| POST | `/v1/labels/:id/merge` | `MergeLabelRequest` → `LabelView` | Merges into a label of the same kind (`400 label_kind_mismatch`), and returns the label it went into. Assignments move over; where both labels were on the same target, one stays, and it is confirmed if either was. Narrower topics and rules follow. The old name and synonyms become synonyms. Merging a topic into one of its own narrower topics is refused (`409 label_cycle`). Needs `manage_organising` (the owner; an approver gets `403 role_not_allowed`). |
| GET | `/v1/assignments?labelId=&sourceId=&recordId=&state=&limit=` | → `AssignmentView[]` | Newest first. In AI context, assignments on a never-send source or record are left out and counted in `X-POII-Withheld`. |
| POST | `/v1/assignments` | `CreateAssignmentRequest` → `AssignmentView` | `target` is `{ sourceId }`, `{ sourceId, revisionId, startChar, endChar }` or `{ recordId }`. 201 when attached or suggested. 200 when it was already there, or when a person confirmed a waiting suggestion or took back a rejection. `400 passage_out_of_range`, `409 label_merged`, `409 label_archived`, `409 suggestion_rejected`. |
| PATCH | `/v1/assignments/:id` | `DecideAssignmentRequest` → `AssignmentView` | `state` `confirmed` or `rejected`. Needs a person with authority. |
| DELETE | `/v1/assignments/:id` | 204 | Takes the label off. Removing a rejection lets the label be suggested there again. Needs a person with authority. |
| GET | `/v1/rules` | → `RuleView[]` | Oldest first. `applied` counts what each rule did that still stands. |
| GET | `/v1/rules/:id` | → `RuleView` | |
| POST | `/v1/rules` | `CreateRuleRequest` → `RuleRunResponse` | 201. Creates the rule and applies it at once: `matched`, `filed`, `labelled`. The project, folder (which must sit in that project when both are given) and label must exist and be usable. |
| PATCH | `/v1/rules/:id` | `UpdateRuleRequest` → `RuleView` | Rename, or turn on or off. A rule that is off does nothing to new sources. |
| POST | `/v1/rules/:id/run` | → `RuleRunResponse` | Turns the rule on and applies it again to every source it matches. What it already did stays. |
| POST | `/v1/rules/:id/undo` | → `RuleUndoResponse` | Takes out exactly what the rule filed and attached, and turns it off. Filings a person took over stay, and so do assignments a person decided. Sources left without a home project get their earliest remaining project as home. |
| DELETE | `/v1/rules/:id` | 204 | Undoes the rule, then removes it. |

## Typed links between sources (ADR-0015 §6, recognition level 7)

Kinds: `same_as`, `replaces`, `supports`, `contradicts`, `mentions`, `comes_from`. Every kind except `same_as` reads "from … to …": the from-source replaces, supports or contradicts the to-source, or mentions it, or comes from it. `same_as` has no direction and is stored once per pair.

Who makes links:
- A person with authority links: `confirmed`, `madeBy: person`.
- An owner token suggests: `suggested`, `madeBy: agent`.
- When a new source arrives, recognition suggests `same_as` (`madeBy: recognition`, `basis.level` 2 or 5, with the shared identifiers) to every source with the same normalised text or the same identifiers.

Only a person with authority confirms or rejects. A rejected suggestion stays, so the same suggestion is refused (`409 suggestion_rejected`). A person can still link. A link never merges, changes or deletes a source, and every change is audited.

| Method | Path | Body → response | Notes |
| --- | --- | --- | --- |
| GET | `/v1/sources/:id/links?state=` | → `LinkView[]` | Both ways, newest first, each with both sources' ids and titles. In AI context a never-send source is `409 ai_not_allowed`, and links to never-send sources are left out and counted in `X-POII-Withheld`. |
| POST | `/v1/links` | `CreateLinkRequest` → `LinkView` | 201 when linked or suggested. 200 when it was already there, or when a person confirmed a waiting suggestion or took back a rejection. A source does not link to itself (`400`). |
| PATCH | `/v1/links/:id` | `DecideLinkRequest` → `LinkView` | `state` `confirmed` or `rejected`. Needs a person with authority. |
| DELETE | `/v1/links/:id` | 204 | Removing a rejection lets the link be suggested again. Needs a person with authority. |
