# poii.backup v2: the backup file format

Status: in use from the PR that adds it (ADR-0015 §8, "Backups at any size"). It replaces v1, one JSON document built in memory, for every new backup. v1 documents still restore (`POST /v1/restore` with `{ backup }` in the body up to 100 MB, or any size through an upload).

A backup holds the complete workspace with identical ids and every original byte for byte, and restores into an empty install. It is written and read as a stream: memory stays flat whatever the size of the workspace.

## The file

One gzip-compressed stream of newline-delimited JSON (`application/gzip`), named `poii-backup-<workspace id>-<time>.ndjson.gz`, with `<time>` an ISO time whose `:` and `.` are `-` (`2026-12-01T14-52-52-363Z`). Every line is one JSON object and ends with `\n`; JSON escapes the newlines inside values.

```
{"format":"poii.backup","formatVersion":2,"workspace":{"id":"0199…","name":"Workspace","createdAt":"2026-10-09T…Z"},"generatedAt":"2026-12-01T14:52:52.363Z","poiiVersion":"3f3e68f","backupId":"01a2…","tables":["actor","source","source_revision","source_tombstone","source_arrival","record","record_version","record_evidence","approval","audit_event","export_run","ai_usage"],"originalPartBytes":4194304}
{"t":"actor","r":{"id":"0199…","workspaceId":"0199…","kind":"person","displayName":"Owner","authority":"owner","details":{},"createdAt":"…","revokedAt":null}}
{"t":"source","r":{"id":"01a2…","workspaceId":"0199…","title":"decision-chain","kind":"paste",…}}
{"t":"source_revision","r":{"id":"01a2…","sourceId":"01a2…","revisionNo":1,"contentText":"…","contentSha256":"9f86…","storageKey":"sources/01a2…/01a2…",…},"o":"9f86…"}
{"o":"9f86…","part":0,"of":1,"b":"IyBEZWNpc2lvbi…"}
…
{"trailer":{"counts":{"actor":3,"source":3,"source_revision":3,…,"ai_usage":0},"originals":{"count":3,"byteLength":5120},"lines":63,"sha256":"5d1e…"}}
```

- **Header** (first line): `format` `poii.backup`, `formatVersion` 2, the workspace (id, name, created), `generatedAt`, `poiiVersion` (the build's `GIT_SHA`), `backupId` (the `export_run` id of this backup), the tables in the order their rows follow, and `originalPartBytes`.
- **Rows**: `{ "t": <table>, "r": <row> }`, one line per row. Column names are the API's camelCase names, times are ISO strings, everything else as stored. Generated columns (search vectors) and derived ones (a revision's `normalisedSha256`) are left out and rebuilt on restore. Rows are grouped by table, in the header's order, which is the order a restore inserts them: every foreign key points at an earlier table, or at the same table (a record it supersedes), which is linked once every row exists.
- **Originals**: a row whose table keeps original bytes in storage (`source_revision.storageKey`) names their SHA-256 in `o`. The first time a SHA-256 appears, its bytes follow at once as `{ "o": <sha256>, "part": n, "of": <parts>, "b": <base64> }` lines, `part` 0 to `of - 1`, at most `originalPartBytes` (4 MiB) of bytes each. Each original is written once per SHA-256, however many rows name it; a row naming one already written has no parts after it.
- **Trailer** (last line): rows per table (every table of the header, zero included), the number and size of distinct originals, the number of lines before it, and the SHA-256 (hex) of every uncompressed byte before the trailer line. The trailer is not part of its own hash.

The trailer's SHA-256 identifies the backup: it is `export_run.content_sha256` and the `backupSha256` of the `workspace.restored` audit event, so the same lines compressed differently are the same backup.

## What is in it, and what is not

One registry (`apps/api/src/modules/backup/registry.ts`) lists every table of workspace data and its columns: `actor`, `source`, `source_revision` (with originals), `source_tombstone`, `source_arrival`, `record`, `record_version`, `record_evidence`, `approval`, `audit_event`, `export_run`, `ai_usage` (the AI cap ledger, new in v2: a restore in the middle of a month keeps counting what was spent; with the task, tier, price version and cache tokens of ADR-0018 and, since ADR-0019, the consent id and mode each call was sent under, `consentId` and `consentMode`, without a change of format version: a backup made before them restores its calls as `every_request`, which is how they were sent), files and folders (`project`, `folder`, `source_project`, `folder_source`, `person_setting`), labels and rules (`organise_rule`, `label`, `label_assignment`), and typed links between sources (`source_link`). Everything v1 carried is carried, with identical ids. Tables keyed by their columns together (a source filed in a project, a person's setting) carry no `id`; their rows are written in the order of that key.

Deliberately left out, each with its reason in the registry: operational tables (`job`, `upload`, `upload_part`, `ops_backup_run`, `idempotency_key`, `ai_preview`); the AI caps the owner stored (`ai_cap`: a restore starts from the settings, so a backup can never raise an install's caps); AI consents (`ai_consent`, ADR-0019: a restore never gives permission to spend, so a restored workspace starts with none, and "What was sent" shows no text for calls whose preview was not restored); stored AI results (`ai_result`, `ai_result_input`, ADR-0018 §6: a cache of provider answers that expires after 90 days, so a restored workspace starts with none and its next request calls the provider again); sign-in and access (`owner_token`, `auth_user`, `auth_session`, `auth_account`, `auth_verification`, `identity_link`, `accesslobby_session`); the import library's staging area (`import_batch`, `import_item`); derived data rebuilt from the texts (`source_passage`, `source_identifier`); and install metadata (`instance_info`). `test/backup-registry.test.ts` fails when a table that carries a `workspace_id`, or points at a backed-up table, is in neither list, against the schema and against a freshly migrated database, so a new table cannot silently go missing from backups.

## Reading and restoring

A reader checks, in one pass and one line at a time: the header first; rows grouped by table in the header's order; each original right after the first row naming it, in consecutive parts whose bytes hash to its name; and a trailer whose counts, line count and SHA-256 match what came before it, with nothing after it. A file cut short, edited, reordered or damaged is refused (`truncated`, `hash_mismatch`, `count_mismatch`, `original_mismatch`, `damaged`, `not_a_backup`); a table or column this POII does not know means a newer POII made the backup (`unknown_table`, `unknown_column`) and is refused rather than dropped. An age-encrypted file is refused as `encrypted`: decrypt it first (see Encryption below).

A restore reads the file twice. The first pass checks it whole and writes nothing. The second inserts the rows in one database transaction (in batches of at most 500 rows or 4 MB), writes the originals back through the storage port, links self-references, replaces the empty bootstrap workspace and records `workspace.restored`, checking every line again as it goes. Any mismatch rolls the transaction back and removes the originals written so far. The rules are v1's: only into an empty workspace, ids kept, and a second restore of the same backup changes nothing. Once the restore has committed, the restore job rebuilds the derived data one revision at a time: passages, normalised hashes and identifiers (ADR-0015 §6 and §8). The restored workspace is searchable and recognisable when the job ends; if the job stops before that, the API's indexer finishes it at its next start.

## Where it goes

The format writes and reads plain byte streams. Everything about the destination sits behind a sink and a source (`apps/api/src/modules/backup/backup-io.ts`): the storage port (`backups/<id>.poii-backup.ndjson.gz`, for backups made from the Backup page) and the backup runner's target (a local directory, or one PUT to an S3-compatible bucket after spooling to a temporary file).

## Encryption: a stage around the unchanged format

Step 3 of ADR-0015 §8. Backups that leave the server are encrypted with [age](https://age-encryption.org/v1) to one or more public keys. The server holds only those public keys (the key that locks); the owner keeps the private key (the key that unlocks) offline and gives it only where a backup is opened.

```
rows → lines → gzip → age encrypt (public keys, age1…) → sink        the backup runner, on the server
source → age decrypt (private key, AGE-SECRET-KEY-1…) → gunzip → lines → rows      on the owner's side only
```

- **The file.** An ordinary age v1 file (binary, not armored) whose plaintext is the `.ndjson.gz` file described above, byte for byte. Its name is the plain name with `.age` added: `poii-backup-<workspace id>-<time>.ndjson.gz.age`. Nothing inside the format changes: the same header, rows, originals and trailer, and the same `contentSha256`. Any age implementation opens it (`age -d -i <key file> -o backup.ndjson.gz <file>.age`), and so does POII's own `backup:age decrypt`.
- **Keys.** X25519 keys (`age1…`, from `age-keygen` or `pnpm --filter @poii/api backup:age keygen`) and age's post-quantum hybrid keys (`age1pq1…`) are accepted. With several public keys, any one of the matching private keys opens the file. A private key (`AGE-SECRET-KEY-…`) in any `POII_BACKUP_*` setting stops the API and the backup runner from starting, and no message ever repeats it.
- **When.** The scheduled runner encrypts when `POII_BACKUP_AGE_RECIPIENTS` holds public keys, and must for an `s3` target (the runner refuses a bucket without them). Backups made from the Backup page stay in the server's own storage, are not encrypted, and download as `.ndjson.gz`.
- **latest.json** says so: `encryption` is `{ "scheme": "age", "format": "age-encryption.org/v1", "recipients": ["age1…"] }` (public keys only, safe to store), or `null` for a plain file. Its `byteLength` and `sha256` are those of the file as stored (encrypted); `contentSha256` is still the trailer's hash of the uncompressed lines. The export run's manifest records the same `encryption` under `destination`.
- **Streaming.** Encryption and decryption run through the `age-encryption` package (typage, by age's author) on web streams, in age's own chunks of 64 KiB, each authenticated before its bytes are passed on. The source is read only as fast as the sink takes bytes, so memory stays flat at any size (`apps/api/test/backup-v2.large.test.ts`).
- **Refusals.** Decryption refuses a file that is not age-encrypted (`not_encrypted`), a private key that does not open it (`wrong_identity`), a file that ends early or whose last part fails its check (`truncated`), and a header or part that was changed (`damaged`). Only when it has ended without a refusal is the plaintext whole; the reader then checks the format as usual.
- **POII never decrypts on the server.** An age file sent to `POST /v1/restore` is refused with `encrypted` before anything is written, and the Backup page says to decrypt it first when a file's name ends in `.age`. The restore drill decrypts on the side that runs it, with the key given at that moment (`docs/runbooks/backup-and-restore-drill.md`).
