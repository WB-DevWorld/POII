# Backup and restore drill

How POII is backed up, how to run a backup by hand or on a schedule, how backups are encrypted before they leave the server, and how to prove a backup restores. Issue #16 and ADR-0015 §8. Restoring for real after data loss is `rollback-and-restore.md` §2 and needs the owner's go-ahead in chat. The owner's one-time steps for encrypted backups in a bucket off the server are in §7.

## 1. What a backup is

A backup is one `poii.backup` version 2 file (`docs/backup-format.md`): a gzip-compressed stream of JSON lines, named `….ndjson.gz`. It holds the complete workspace with identical ids: actors, sources, every revision, the **original bytes** of each (read from the storage port, written once per SHA-256 in parts of 4 MiB), tombstones, arrivals, records, versions, evidence, approvals, audit events, export-run metadata and the AI spending ledger, then a trailer with the row counts and the SHA-256 of everything before it. Restoring it into an empty install reproduces the workspace, including history and approvals (BUILD-BASELINE.md §8, item 2). It is written and restored as a stream, so its size is not limited by memory or by the 100 MB request cap.

**What changes for the owner (from the PR that adds v2):** backups are now `.ndjson.gz` files, made in the background from the Backup page ("Make a backup", then "Download" in the list) or by the scheduled runner. Older `.json` backups (v1) still restore, from the same Backup page. A restore sends the file in parts (a dropped connection resumes) and runs in the background; the page shows how far it got.

**What changes for the owner (from the PR that adds encryption, ADR-0015 §8 step 3):** the scheduled runner encrypts each backup with [age](https://age-encryption.org/v1) before it leaves the server, to a public key you made on your own computer. The file is then named `….ndjson.gz.age`. The server holds only the public key: it can lock backups but never open one. Only your private key, kept offline, opens them. To restore one, you decrypt it on your own computer first (§7, step 5) and give the Backup page the decrypted `.ndjson.gz`; POII never asks for the private key, and the page says so if it is given a `.age` file. Backups made from the Backup page stay on the server and are not encrypted.

Only this file is backed up. That is deliberate: it is restored through the API's own checks into any install running the same or a later schema, and it carries the originals, so the storage volume does not need a separate copy. One registry in the code lists what it carries and what it leaves out, and a test fails when a new table is in neither list.

Not in the file, by design: jobs and uploads in progress, the backup run history (`ops_backup_run`), idempotency keys, sign-in users, sessions and owner tokens, AI previews (single use, minutes long), the import library's staging area, passages rebuilt from the texts, the migration ledger (the schema comes from the migrations of the image), and generated context-pack files in storage (regenerate them; their metadata is in the export runs).

**No separate `pg_dump` (the builder's resolution; for the owner to confirm).** ADR-0015 §8 names "nightly `pg_dump` plus a copy of stored originals off the server". The v2 file already is both: it carries every row of workspace data and every original byte, it restores through the API's checks into any install with the same or a later schema, and it is what the drill proves. A `pg_dump` would add a second copy of the same rows, tied to one schema version, holding sessions and job tables the backup leaves out on purpose and none of the originals; it would need its own encryption, bucket space and drill. So the nightly off-server backup is the encrypted v2 file alone. If you want a `pg_dump` as well (it restores faster for a very large install), say so: it would be a second scheduled command, encrypted the same way, not a replacement.

Each backup run produces, at the target:

- `poii-backup-<workspaceId>-<time>.ndjson.gz`, or `….ndjson.gz.age` when it is encrypted: the backup. `<time>` is the ISO 8601 UTC start time with `:` and `.` replaced by `-` (valid on every filesystem; sorts by time), e.g. `poii-backup-0199…-2026-12-01T03-15-00-123Z.ndjson.gz.age`. Without `.age`, the same name a download from the Backup page has.
- `latest.json`: a pointer (`format: "poii.backup-pointer"`, `formatVersion: 2`) naming the newest backup with its byte length, two hashes, row counts (`counts`, in the words a restore reports), rows per table (`tables`), its originals and its encryption. The counts are the manifest a restore is checked against. `sha256` is the SHA-256 of the file's bytes as stored (encrypted, when it is: check a download against it); `contentSha256` is the trailer's SHA-256 of the uncompressed lines, the value stored in `export_run.content_sha256` and the `workspace.backup` audit event (it does not depend on how the file was compressed or encrypted). `encryption` is `{ "scheme": "age", "format": "age-encryption.org/v1", "recipients": ["age1…"] }`, naming the public keys it is encrypted to, or `null`.

The runner backs up the install's only workspace; if there is none, or more than one, the run fails and says so. The file streams to the target before its export run and audit event are committed, so a failed upload leaves no history claiming a backup happened (and if that commit fails, the uploaded object is removed again). Memory stays flat: the runner never holds the file, a page of rows or an original whole, and encryption works in age's own chunks of 64 KiB.

Each run also writes one row to `ops_backup_run` (start, finish, target, object key, byte length, SHA-256, status `running`/`succeeded`/`failed`, error), records a `workspace.backup` audit event (`via: backup-cli`) and an `export_run` whose manifest names the target, the object key and the encryption. `GET /health/version` shows the last run as `backup: { lastRunAt, lastTarget, lastStatus }`. Readiness never depends on it.

**A database newer than the running version (after a rollback).** A backup copies only the tables and columns its own version knows. So when the database has a migration this version does not ship, a table it neither backs up nor leaves out on purpose (`NOT_BACKED_UP` in `apps/api/src/modules/backup/registry.ts`, each with its reason), or a column it does not know on a table it backs up, the backup is refused before anything is written (`database_newer`, `apps/api/src/modules/backup/newer-database.ts`). There is no file, no `export_run` and no audit event. The scheduled run is marked `failed` (alert `PoiiBackupFailed`, and `PoiiBackupMissing` after 26 hours). `latest.json` keeps pointing at the last good backup, and retention deletes nothing, so no older good backup is pushed out. The message names what it found. What to do:
1. Keep the last backup made by the newer version, and leave it out of any clean-up.
2. Until the newer version is deployed again, take a full PostgreSQL dump (`pg_dump -Fc`) and a copy of the storage volume, and keep them with that backup.
3. After rolling forward, make a new backup and check that it succeeded.

## 2. Configuration

| Variable | Meaning |
| --- | --- |
| `POII_BACKUP_TARGET` | `local` (default) or `s3`. |
| `POII_BACKUP_LOCAL_DIR` | Directory for `local`. Required when the target is `local`. |
| `POII_BACKUP_KEEP` | How many backups to keep (default 30, at least 1). |
| `POII_BACKUP_AGE_RECIPIENTS` | The age **public** keys (`age1…`) every backup is encrypted to, separated by commas, spaces or new lines; any one matching private key opens it. Required for `s3`: the runner refuses to send a readable backup to a bucket. Optional for `local`. Public keys are not secret. A private key (`AGE-SECRET-KEY-…`) here, or in any `POII_BACKUP_*` variable, stops the API and the runner from starting; the message never repeats it. |
| `POII_BACKUP_S3_ENDPOINT` | S3-compatible endpoint URL, e.g. `https://s3.eu-central-003.backblazeb2.com`. Path-style addressing: `<endpoint>/<bucket>/<key>`. |
| `POII_BACKUP_S3_BUCKET` | Bucket name. |
| `POII_BACKUP_S3_ACCESS_KEY`, `POII_BACKUP_S3_SECRET_KEY` | Credentials (for Backblaze B2: the key ID and the application key). Secrets: Dokploy environment only, never in the repository. |
| `POII_BACKUP_S3_REGION` | Signing region (default `us-east-1`; Backblaze B2 needs its own, e.g. `eu-central-003`, the part of the endpoint after `s3.`). |
| `POII_BACKUP_S3_TIMEOUT_MS` | Per-request timeout in milliseconds for every S3 request (at least 1000). Unset: 10 minutes for the upload, 60 s for list, get and delete. |
| `POII_BACKUP_S3_PREFIX` | Key prefix inside the bucket (default `poii/`), so a shared bucket stays tidy. Retention only ever deletes `poii-backup-*.ndjson.gz`, `poii-backup-*.ndjson.gz.age` (and older `poii-backup-*.json`) objects directly under this prefix. |

The runner also reads `DATABASE_URL` (plus whatever the database connection needs, as for the API) and `POII_STORAGE_ADAPTER`/`POII_STORAGE_LOCAL_DIR` (the originals). It builds only the storage adapter, not the identity adapter, so it needs no web URL, session or token settings. S3 requests are signed with AWS Signature Version 4 using `node:crypto` and `fetch`; there is no SDK. The runner needs outbound HTTPS to the endpoint. For `s3` the file is first spooled to a temporary file (the operating system's temporary directory; it is removed afterwards), because S3 needs the length and the payload hash before the body, then sent from disk in one PUT. With encryption on, what is spooled is already encrypted. In the `api` container that directory is `/tmp`, in the container's own writable layer on the server's disk, not the storage volume: a run needs free space there as large as one backup file (1.03 GB for the workspace of 1 GB of text in §9). One PUT takes up to 5 GiB; multipart uploads are not built yet. In §9 the file was about as large as the workspace's text (1.03 GB for 1.07 GB of made-up text whose originals are the same bytes), which puts the limit near 5 GB of such text; real originals such as PDFs or images compress less, so check the first real file's size (`latest.json`'s `byteLength`) against the limit.

Encryption uses the `age-encryption` package (typage, by age's author Filippo Valsorda, BSD-3-Clause, pinned to 0.3.1), which streams on web streams. Its dependencies are the audited `@noble/*` and `@scure/base` libraries (MIT). Any age tool opens the files: `age`, `rage`, or POII's own `backup:age` (§7).

## 3. Run a backup locally

With PostgreSQL running and `.env` loaded (see `.env.example`):

```bash
set -a; . ./.env; set +a
pnpm --filter @poii/api backup:run
```

It prints one JSON line per step (`backup.started` with whether it encrypts, `backup.written` with size, SHA-256, `encrypted` and counts, `backup.pruned` if retention deleted anything, `backup.finished`; the file a run has just written is never pruned) and exits 1 if anything failed. With the `.env.example` defaults the files land in `apps/api/artifacts/backups/` (gitignored). To try encryption locally, make a throwaway key pair (`pnpm --filter @poii/api backup:age keygen <path outside the repository>`) and set `POII_BACKUP_AGE_RECIPIENTS` to the public key it prints.

From a built image or `dist`: `node dist/backup-cli.js` in `apps/api` (the container's working directory).

## 4. Run it from Dokploy (scheduled)

The command runs inside the running `api` container, so it uses that container's environment and its storage volume. It runs as that container's user, `node` (uid 1000), which can write only to `/data/storage`: an `s3` target writes nothing on the server (except the temporary spool file, removed afterwards), and a `local` target would have to be a directory under `/data/storage`.

1. The `api` service passes the `POII_BACKUP_*` variables from the environment into the container (`compose.dokploy.yaml`, since the PR that adds encryption); for `s3` it needs outbound network access to the endpoint.
2. Dokploy → the POII Compose service of the environment → **Schedules** → add:
   - Service: `api`
   - Schedule (cron, UTC): `15 3 * * *` (daily at 03:15)
   - Shell: `sh`
   - Command: `node dist/backup-cli.js`
3. In the environment's variables set `POII_BACKUP_TARGET=s3`, the `POII_BACKUP_S3_*` values and `POII_BACKUP_AGE_RECIPIENTS` (§7, step 4), and optionally `POII_BACKUP_S3_PREFIX`, `POII_BACKUP_KEEP`. Redeploy so the container sees them.
4. Run the schedule once by hand ("Run now"), then check `GET /health/version`: `backup.lastStatus` is `succeeded` and `backup.lastTarget` is `s3`; the schedule's log shows `"encrypted":true` and an object key ending in `.ndjson.gz.age`. Record the observation in `LIVE-ENVIRONMENT-FACTS.md`.

A `local` target inside the container only protects against application mistakes, not against losing the host; use `s3` for staging and production.

Watching it: alert when `backup.lastStatus` is `failed` or `backup.lastRunAt` is older than 26 hours. The schedule's own log in Dokploy shows the JSON lines.

## 5. Retention

After a successful upload and pointer update the runner lists the target, sorts the backups (`poii-backup-*.ndjson.gz` and `….ndjson.gz.age` as one series, and the `poii-backup-*.json` documents written before v2) by the time in their names and deletes all but the newest `POII_BACKUP_KEEP`. `latest.json` and any other object are never touched. If pruning fails the backup still counts: the run is `succeeded` with the pruning error recorded, and the command exits 1 so the schedule shows it.

In a Backblaze B2 bucket set up as in §7, "delete" only hides a file: the runner deletes by name, which B2 records as a new hidden version, and the stored version stays until the bucket's lifecycle rule removes it (30 days later with the setting in §7). The runner's key cannot remove a stored version itself, so a stolen server key can hide or overwrite backups but not destroy them, and you have those 30 days to notice and recover any version from the B2 web interface.

## 6. The restore drill

```bash
set -a; . ./.env; set +a          # needs TEST_DATABASE_URL: a role allowed to create databases
bash infra/scripts/restore-drill.sh
```

What it does, start to finish, on fresh databases it creates and drops itself (`poii_drill_<random>_src` and `_dst`):

1. Creates and migrates the source database and starts the API from source on a random port.
2. Loads the three public fixtures through the API, with a small history: two assistant statements (one confirmed, one rejected), a decision that is superseded by a confirmed successor, a requirement, an observation and a price decision.
3. Makes a **test key pair** for this run only (ADR-0015 §8: "CI uses a test key pair"). The script keeps it in a shell variable: the private key is never written to disk, exported, logged or committed. It takes a backup with the backup runner into a temporary local directory, encrypted to the test public key, exactly as the schedule encrypts to yours.
4. Creates and migrates a second, empty database and starts a second API on another random port.
5. Gives the test private key to the check on standard input, as you give yours at that moment in a real drill. The check reads the encrypted file's size and SHA-256 against the pointer while decrypting it in a stream into a temporary file, then checks that file on its own, without POII's reader: it decompresses line by line, the SHA-256 of every line before the trailer matches the trailer and the pointer, and the rows per table match both. Then it sends the decrypted file through the resumable upload API (`/v1/uploads`, in parts), restores it with the restore job (`POST /v1/restore { uploadId }`, polled at `/v1/jobs/:id`) and checks: the job's counts equal the pointer's counts and its `backupSha256` the pointer's `contentSha256`; the same counts again straight from the restored database; the known successor decision resolves to its exact span (text and excerpt hash); it keeps its approval and antecedent; it is current and its predecessor is not; `/health/ready` answers `ready`. The temporary decrypted file is removed.
6. Stops both APIs, drops both databases, removes its temporary directory, prints `RESTORE DRILL PASSED in <seconds> s`.

`POII_DRILL_ENCRYPT=0 bash infra/scripts/restore-drill.sh` runs the same drill without encryption. The check step on its own: `node --import tsx src/ops/drill.ts verify <api> <backup dir> <state file> <database url> --identity-file <path>` (or `--identity-stdin`), from `apps/api`. With `-` for the state file it restores and checks any workspace, not only the seeded fixtures (the drill at real size, §9), and every run prints each step and each phase of the restore job with its seconds. A job may take `POII_DRILL_JOB_SECONDS` (default 900); a restore at real size needs more.

**Passing means** a backup taken by the same runner the schedule uses, encrypted the same way, opens with the matching private key and restores into an empty install with every row, the original bytes, history and approvals intact, and the restored install serves the journey. Any mismatch prints the failed check and exits non-zero; the API logs are printed on failure.

Measured on 2026-10-10 on a developer machine (Windows, PostgreSQL 17 in Docker): 15 to 18 s end to end; with v2 on 2026-12-01: 14 s; on 2026-12-02, 20 to 22 s with encryption and 17 s without (`POII_DRILL_ENCRYPT=0`). CI runs it on every pull request (since #83), encrypted since the PR that adds encryption.

This proves the format, the encryption and the runner locally. It does not prove the staging bucket, the Dokploy schedule or a restore of a real staging backup with your own key: that is the first real drill (§7, step 5) and the pre-activation drill in `rollback-and-restore.md` §3.

Size: the 100 MB request cap no longer limits a restore. The file goes through the resumable upload (parts of 8 MiB, up to 4 GiB by default, `POII_UPLOAD_MAX_BYTES`) and the restore reads it as a stream. Measured with a synthetic workspace of 320 MB of text and originals (a 75 MB file), the API's resident memory grew by about 76 MB while backing up and 104 MB while restoring, and by about the same with 640 MB (76 MB and 90 MB): it does not grow with the workspace (`apps/api/test/backup-v2.large.test.ts`, `POII_BACKUP_LARGE_MB`). The same test runs the scheduled runner with encryption on and then decrypts the file in a stream: 77 to 79 MB while encrypting and 8 to 18 MB while decrypting (§7, step 5). The runner's log shows the file size on every run.

## 7. Encrypted backups off the server: the owner's steps

ADR-0015 §8: "Backups go to a bucket off the server with versioning, encrypted with public-key encryption (for example age): the server holds only the key that locks, the owner holds the key that unlocks." These are the one-time steps. Do them for staging first; production gets its own prefix (or bucket) and its own application key, and the same public key.

**Why Backblaze B2, in the EU, and not Cloudflare R2.** The bucket must not be at Hetzner, where the server is: one account problem or outage would take the data and its backup together. Of the two providers you named, B2 keeps every version of a file by default (a lifecycle rule decides how long), and it lets a key write files without being allowed to remove stored versions. R2 has no object versioning: whatever a stolen key overwrites or deletes there is gone, unless separate bucket lock rules hold it. So B2 with versioning and a key that cannot delete is the recommendation. B2 has an EU region (EU Central, Amsterdam).

### Step 1. Make the key pair on your own computer

On your own computer, never on the server, and in a folder outside `C:\dev\poii` (a key must never end up in the repository). Either tool works and writes the same kind of file:

- With age (install once: `winget install FiloSottile.age`, or from https://github.com/FiloSottile/age/releases): `age-keygen -o poii-backup-key.txt`
- With POII, from `C:\dev\poii`: `pnpm --filter @poii/api backup:age keygen C:\full\path\poii-backup-key.txt` (use a full path; it never overwrites an existing file)

It prints the **public key** (`age1…`). That line is the only thing POII gets. The file holds the **private key** (`AGE-SECRET-KEY-1…`, one line of 74 characters) after two comment lines.

### Step 2. Keep the private key offline

- Put the whole file into your password manager as a secure note, for example "POII backup private key (age)", with the public key in its title or notes.
- Make a paper copy of the `AGE-SECRET-KEY-1…` line and keep it with your important papers. Check the copy once: type it into a new file and run `age-keygen -y <file>` (or `pnpm --filter @poii/api backup:age public-key <file>`); it must print the same public key. Then delete that file.
- Then delete `poii-backup-key.txt` from the computer (or move it to a USB stick kept offline).
- Never paste it into Dokploy, a chat, an email, an issue or a pull request. POII refuses to start if it ever appears in a backup setting.
- If you lose every copy, no backup can ever be opened again. Optionally make a second key pair the same way, kept somewhere else, and give POII both public keys separated by a comma: either private key then opens every backup.
- If it ever leaks: make a new pair, put the new public key in Dokploy, and treat the backups made before as readable by whoever has the old key.

### Step 3. Create the bucket in Backblaze B2 (EU)

1. Create the Backblaze account with the region **EU Central** (B2 fixes an account's region when the account is created).
2. **Buckets → Create a Bucket**: a name such as `poii-backups-<something unique>`, Files in Bucket **Private**, Default Encryption **Enable** (B2's own encryption at rest; POII's age encryption is the one that protects you), Object Lock **Disable** (see the note below).
3. On the new bucket, **Lifecycle Settings → Keep prior versions for this number of days: 30**. B2 keeps every version of every file; this rule removes a hidden or replaced version 30 days after it was hidden or replaced, which is what really frees the space POII's retention gives up (§5). Those 30 days are also how long you have to notice if something hid your backups.
4. Note the bucket's **Endpoint**, such as `s3.eu-central-003.backblazeb2.com`; the region is the part after `s3.` (`eu-central-003`).
5. Make the **application key that can write but not delete**. The web interface offers fixed key types, and the one that can both list and write files ("Read and Write") can also remove versions. So make this key with the B2 command line tool, once, on your computer (a single download for Windows: https://www.backblaze.com/docs/cloud-storage-command-line-tools):

   ```
   b2 account authorize
   b2 key create --bucket <bucket name> --name-prefix staging/ poii-staging-backups listBuckets,listFiles,writeFiles
   ```

   `b2 account authorize` asks for your account's master application key (B2 web interface → Application Keys); it stays on your computer. The second command prints the new key's ID and its application key; the application key is shown once. `writeFiles` lets POII upload and "delete by name" (which only hides a file in B2), `listFiles` lets retention see the backups, and there is no `deleteFiles`, so the key can never remove a stored version. It cannot read files either: the server never needs to read a backup back. If the first run fails listing the bucket, add `listAllBucketNames` to the capabilities and make the key again.

Object Lock (a fixed period during which no one can remove a version, even you) is the stronger alternative B2 offers. It is not tried with POII's upload yet; ask before turning it on.

### Step 4. Set the variables in Dokploy

In the environment of the POII Compose service (staging):

```
POII_BACKUP_TARGET=s3
POII_BACKUP_S3_ENDPOINT=https://s3.eu-central-003.backblazeb2.com
POII_BACKUP_S3_REGION=eu-central-003
POII_BACKUP_S3_BUCKET=<bucket name>
POII_BACKUP_S3_PREFIX=staging/
POII_BACKUP_S3_ACCESS_KEY=<key ID from step 3>
POII_BACKUP_S3_SECRET_KEY=<application key from step 3>
POII_BACKUP_AGE_RECIPIENTS=<the age1… public key from step 1; two separated by a comma if you keep a second key>
POII_BACKUP_KEEP=30
```

Use the endpoint and region of your bucket, and the same prefix as the key's `--name-prefix`. Redeploy, then add the schedule (§4). For production, repeat with `POII_BACKUP_S3_PREFIX=production/` and a second key made with `--name-prefix production/`.

### Step 5. The first run, and the first real drill with your key

1. Dokploy → Schedules → **Run now**. The schedule's log shows `backup.written` with `"encrypted":true` and an object key ending in `.ndjson.gz.age`; `GET /health/version` shows `backup.lastStatus` `succeeded` and `backup.lastTarget` `s3`; the B2 bucket shows the `.age` file and `latest.json` under the prefix.
2. On your own computer, download `latest.json` and the `.age` file it names from the B2 web interface. Check the download: `Get-FileHash <file>.age` (PowerShell) or `sha256sum <file>.age` (Git Bash) equals the pointer's `sha256`, in lower case.
3. Only now, take the private key out of your password manager into a key file (or paste it at the prompt; see below), and decrypt:
   - with age: `age -d -i <key file> -o backup.ndjson.gz <file>.age`
   - or with POII, which also checks every line against the trailer before it keeps the output: `pnpm --filter @poii/api backup:age decrypt C:\full\path\<file>.age C:\full\path\backup.ndjson.gz --identity-file C:\full\path\<key file>`. Without `--identity-file` it reads the key from standard input (paste it, then Ctrl+D in Git Bash).

   A wrong key, a cut download or a changed file is refused and nothing is kept. Delete the key file as soon as the file is decrypted.
4. Restore `backup.ndjson.gz` into an empty, isolated install from the Backup page (`rollback-and-restore.md` §3) and check the restored counts against the pointer's `counts`.
5. Delete the decrypted `backup.ndjson.gz` when you are done: it is the whole workspace, readable. Record date, object key, its SHA-256, duration and outcome in `LIVE-ENVIRONMENT-FACTS.md` (never the key).

Measured with encryption on, on 2026-12-02 on a developer machine (`apps/api/test/backup-v2.large.test.ts`: the scheduled runner encrypting to a local directory, then decryption in a stream, as the drill does). With 320 MB of text and originals (a 75 MB file) the runner's resident memory grew by 77 MB (82 MB for the same workspace unencrypted) and decryption by 18 MB; with 640 MB (a 151 MB file), by 79 MB and 8 MB. Encryption added about a tenth to the backup's time (15 s against 14 s; 33 s against 30 s); decryption took 1 s and 2.3 s. Memory does not follow the size of the workspace.

## 8. What still needs the owner

- Confirming the builder's resolution that the encrypted v2 file replaces a separate `pg_dump` (§1).

Done on staging (the facts are in `LIVE-ENVIRONMENT-FACTS.md`, "Backups on staging, and the first restore drill"):

- Steps 1 to 4 of §7: the key pair, kept offline, the B2 bucket, the application key and the variables in Dokploy. Backups reach the real bucket: the first ran by hand on 2026-12-12 at 19:43 UTC.
- The Dokploy schedule (§4). It first ran by itself on 2026-12-13 at 03:15 UTC. On 2026-12-17 at 13:06 UTC staging's `/health/version` said `lastRunAt` `2026-12-17T03:15:01.884Z`, `lastTarget` `s3`, `lastStatus` `succeeded`.
- The first real drill with your own key, against a real staging backup (§7, step 5, and `rollback-and-restore.md` §3): it passed on 2026-12-12. `LIVE-ENVIRONMENT-FACTS.md` says when it is run again.

## 9. Drill at real size

ADR-0015 §8 asks for a monthly restore drill that passes at real size. The drill in §6 restores the three fixtures; this one backs up and restores a workspace of the size release one is built for (2,000 sources and 1 GB of text, the search target's size), with the same commands as the schedule and the restore runbook, and checks the result against the original.

**Run on 2026-12-05, once, on a shared development machine, not staging.** Windows 11, 16 threads, 32 GB; PostgreSQL 17 in Docker Desktop with default settings and 4 CPUs; other helpers' test runs alongside, and for most of the fill a second full-size fill. Staging's database has 1 CPU and 1 GB of memory, and its disk and network differ, so staging will be slower; these figures say what the code does at this size, not how long staging takes. Memory figures are Windows peak working sets of each process (`process.resourceUsage().maxRSS`), which run higher than Linux resident memory.

### What it covered

- **The workspace**: made up by `synthetic:workspace` (`docs/runbooks/search-speed.md`) with `--originals`, which also stores every revision's original bytes as an import does, so the backup carries originals: 2,000 sources (207 never-send), 2,154 revisions with 1.07 GB of text, 2,154 originals (1.07 GB), 6,006 records with one piece of evidence each, 2,154 arrivals, 1,450,093 passages; database 4.8 GB. It has no approvals, record versions, folders, labels or links: those are proven by the drill in §6 and `apps/api/test/backup-v2.api.test.ts` on small data.
- **The backup**: exactly the schedule's command, `node dist/backup-cli.js` from `apps/api` of a build, with only `NODE_ENV=production`, `DATABASE_URL`, `POII_STORAGE_LOCAL_DIR` and `POII_BACKUP_*` set (the run started from an empty environment, which confirms §2: no web URL, session or token settings are needed), encrypted with age to a throwaway key. The target was a local folder. An `s3` target runs the same code up to the file and then spools it to a temporary file and sends it in one PUT (§2); no bucket, real or local, was used.
- **The restore**: `rollback-and-restore.md` §2 steps 3 to 8 against an empty database and an empty storage folder: the file's SHA-256 against the pointer, `backup:age decrypt`, an empty database migrated with `node dist/migrate.js`, the API started on it with `node --disable-sigusr1 dist/main.js`, then the upload and the restore job through the API the Backup page calls.
- **The checks**: `drill.ts verify … -` (the file on its own against the pointer and its trailer, the restore job's counts and SHA-256 against the pointer, the counts again from the restored database, `/health/ready`) and `drill.ts compare` (every main table in digests against the backed-up database, in key order: ids, never-send flags of sources and records, text hashes, storage keys, evidence excerpt hashes; every original byte for byte; the passages rebuilt to the same number; an allowed and a never-send source read plainly and in AI context, a never-send record withheld in AI context, and code-name searches with and without the AI-context header).

### The commands

From a checkout with dependencies installed, in Git Bash, `<folder>` outside the repository (it ends up holding the key and two readable copies of the workspace):

```bash
pnpm run contracts && pnpm --filter @poii/api build && cd apps/api
# The workspace, in a fresh database (DROP it afterwards: about 5 GB)
DATABASE_URL=<source db> node dist/migrate.js
DATABASE_URL=<source db> POII_STORAGE_LOCAL_DIR=<folder>/storage-src \
  node dist/ops/synthetic-workspace.js --sources 2000 --mb 1000 --seed poii --workers 3 --originals
# A throwaway key pair (§7 step 1, with POII's tool); prints the public key
node dist/backup-age-cli.js keygen <folder>/drill-key.txt
# The backup, as the schedule runs it (§4)
NODE_ENV=production DATABASE_URL=<source db> POII_STORAGE_LOCAL_DIR=<folder>/storage-src POII_BACKUP_TARGET=local \
  POII_BACKUP_LOCAL_DIR=<folder>/target POII_BACKUP_AGE_RECIPIENTS=<age1… public key> node dist/backup-cli.js
# rollback-and-restore.md §2 step 3: the file against the pointer, then decrypted with the key given now
sha256sum <folder>/target/<objectKey from latest.json>      # equals latest.json's sha256
node dist/backup-age-cli.js decrypt <folder>/target/<objectKey> <folder>/backup.ndjson.gz --identity-file <folder>/drill-key.txt
# Steps 4 to 6: an empty database, migrated, and the API on it with an empty storage folder
DATABASE_URL=<restore db> node dist/migrate.js
NODE_ENV=production DATABASE_URL=<restore db> POII_STORAGE_LOCAL_DIR=<folder>/storage-dst PORT=4986 \
  POII_IDENTITY_ADAPTER=local-owner POII_AI_ENABLED=false node --disable-sigusr1 dist/main.js &
# Step 7 through the API, and the checks (verify decrypts the file again on its own, into the temporary directory)
POII_DRILL_JOB_SECONDS=10800 node dist/ops/drill.js verify http://127.0.0.1:4986 <folder>/target - <restore db> --identity-file <folder>/drill-key.txt
node dist/ops/drill.js compare <source db> <restore db> http://127.0.0.1:4986 <folder>/storage-src <folder>/storage-dst
# Then stop the API, DROP both databases and delete <folder>
```

`apps/api/test/backup-drill-size.api.test.ts` runs the same steps at 30 sources in CI (with the runner called in process), and fails when a never-send flag is lost.

### Figures

The first run was cut off during the restore job's indexing: the machine went to sleep for almost eight hours, and the drill's own time limit, which counted the sleep, stopped it. The restore part (steps 4 to 8 and the checks) then ran again on the same backup file into a new empty database and storage folder, and passed. The figures are from that second run, with the first run's where it got that far; the backup, `sha256sum` and decryption ran once.

| Step | Time | Size | Peak memory |
| --- | --- | --- | --- |
| Fill the workspace (3 writers, another full-size fill alongside) | 29.7 min, then 14 s `VACUUM (ANALYZE)` | database 4.8 GB, originals 1.07 GB in 2,154 files | |
| Backup: `node dist/backup-cli.js`, encrypted | **3.2 min** (192 s) | file 1.03 GB (1,030,626,031 bytes) | runner 416 MB (241 MB for a 2 MB workspace) |
| `sha256sum` of the file against the pointer | 8 s | | |
| `backup:age decrypt` (with its check of every line) | 79 s | plain file 1.03 GB | 319 MB |
| Empty database migrated | 10 s (5 s in the first run) | | |
| API started on it | 26 s (8 s in the first run) | | |
| `verify`'s own decryption, then its check of the file on its own (not runbook steps) | 51 s, then 80 s | 20,494 lines, 2,154 originals | |
| Upload through `/v1/uploads` in 8 MiB parts, put together and checked on the server | 69 s (33 s of it putting together) | the file kept at `originals/<SHA-256>`, 1.03 GB | |
| Restore job: checking the whole file | 2.4 min (146 s; 61 s in the first run) | | |
| Restore job: rows and originals, in one transaction | 12.2 min (730 s; 719 s in the first run), 11.4 min of it the texts and originals | | |
| Restore job: indexing the texts for search | **26 min** (1,559 s) | 1,450,093 passages | |
| Restore job, in all | **40.6 min** (2,435 s) | database 4.7 GB; storage 2.1 GB (originals 1.07 GB, the upload 1.03 GB) | API 530 MB |
| The rest of `verify` (counts from the restored database, `/health/ready`) | 56 s | | |
| **Restore, end to end** (sha256sum, decrypt, migrate, start, upload, restore job) | **about 44 min** (2,627 s) | | |
| `compare`: 13 table digests | 2.4 s | | |
| `compare`: every original byte for byte | 97 s | 2,154 files, 1,074,764,645 bytes | |
| `compare`: reads and searches through the API | 0.8 s | 4 searches | |

Disk at peak: 15.8 GB (15,771,732,965 bytes, sampled every 5 s) for the drill's own files and databases together (the source database, its originals, the encrypted file, the hand-decrypted copy, `verify`'s own decrypted copy, the upload and the restored database and originals). A restore on a server needs much less than that: the restored database and originals, plus the file twice while its upload is put together, then once (`rollback-and-restore.md` §2, step 10): here 4.7 GB, 1.07 GB and 2.06 GB at most, about 7.8 GB.

### What it found

- **It passes.** All 13 table digests equal the backed-up database's, every original is the same byte for byte, and the 1,450,093 passages were rebuilt. The never-send flags of 207 sources and 571 records survived: a never-send source is refused in AI context and its record withheld (`never_send_to_ai`), and a search for a source's own code name finds exactly that source, while in AI context it leaves out the never-send one.
- **The time is the database's work.** Of about 44 minutes end to end, the restore job took 40.6: indexing the texts for search 26 minutes, writing rows and originals 12.2, checking the file 2.4. Decryption (79 s) and the upload (69 s) are small. The 2-hour target is met here with about 75 minutes to spare. The job works on one database connection, so it uses about one CPU at a time however many the machine has; staging's single CPU also serves everything else the database does, and its disk differs, so only the staging drill (§8) says how long it takes there.
- **The whole-text search column costs time and space for nothing.** `source_revision.search_vector` is computed from the whole text whenever a text is written; search reads the passages instead since migration 0011, which announced dropping the column in a later contract migration. Computing it for all 2,154 texts took 5.5 minutes in a query of its own, so it is a large part of the 11.4 minutes of writing texts and originals; it holds 226 MB and a 68 MB index. Indexing does not compute it again (PostgreSQL recomputes a stored generated column only when a column it reads changes; checked on PostgreSQL 17). Dropping it changes the data model and is the owner's call (gated).
- **Indexing said nothing for 26 minutes.** The job showed 0 of 1 until it finished. Fixed: it now counts the texts waiting and reports how many are done after every batch, which the Backup page shows as a share (`apps/api/src/modules/backup/backup-jobs.ts`).
- **Watching a long restore.** `drill.ts` waited at most 15 minutes for a job; the wait is now `POII_DRILL_JOB_SECONDS`. Five of its status checks failed while the job went on (four connections that failed, one HTTP 500 when the API's database pool timed out under the load); it now tries again up to five failures in a row. The Backup page already tries again after a failed answer, but a lost connection (a computer that sleeps, a dropped network) makes it say the file could not be sent while the restore goes on on the server; `rollback-and-restore.md` §2 step 7 now says how to check. The page is not changed here.
- **The uploaded file stays.** The decrypted file sent in step 7 is kept on the storage volume under its SHA-256 (1.03 GB here), readable. Only the upload's own row, left over from the empty install, names it; backups carry the originals of source texts only, so later backups do not carry it, and nothing removes a finished upload. `rollback-and-restore.md` §2 now has a step 10 to delete it once the restore is verified.
- **Space and memory on the server.** With an `s3` target the runner spools the file in the `api` container's `/tmp`, on the server's disk outside the storage volume (§2 now says so). The scheduled runner peaked at 416 MB here and runs inside the `api` container, under the same memory limit as the API (1 GB by default, `POII_API_MEMORY_LIMIT`); §7 measured its growth at under 80 MB for up to 640 MB of text, while here it peaked 175 MB above its peak for a tiny workspace, so whether both fit is for the first scheduled run at size on staging to show.
