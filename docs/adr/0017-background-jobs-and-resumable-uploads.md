# ADR-0017 Background jobs and resumable uploads

Status: proposed · 2026-12-01 · Applies ADR-0015 §8 ("Background jobs", "Large content") and the Cloudflare preconditions in ADR-0015 §8 (no request waits longer than about 100 seconds; uploads in pieces well under 100 MB). Replaces "Queue: none (synchronous)" in `BUILD-BASELINE.md` §6, as ADR-0015 announced; ADR-0002 allowed a queue "once a measured need appears", and these two limits and the size of a full-account export are that need.

## Context

Imports, AI calls, exports and backups ran inside one request. A full-account ChatGPT export is larger than the 100 MB request cap and takes longer than any proxy waits. People on phones and weak networks lose a whole upload when the connection drops. POII runs as one API process on a shared server, and adding Redis or another queue service would add infrastructure for the owner to run.

## Decision

### Jobs (required)

- **A job is a row in PostgreSQL** (`job`): kind, payload, status (`queued`, `running`, `succeeded`, `failed`, `cancelled`), progress (`done` of `total`, a plain message), result, error, attempts, the time it may run again, a lease, and who asked for it. No new service.
- **Claiming:** a runner takes the oldest due job with `FOR UPDATE SKIP LOCKED`, so two runners never take the same job. It holds a 60-second lease, renewed by a heartbeat and by every progress update. A job whose lease lapsed (its runner died) is taken over.
- **Retries:** a failure is retried after 5, 10, 20 … seconds (at most 10 minutes), up to `maxAttempts` (3 by default). A `JobFailed` (bad input, something missing) and a refused permission are never retried. A cancelled job stops at its next step and is never retried.
- **Who it runs as:** the actor who asked for it, in its workspace. The handler's capability is checked again when the job runs, so revoking a token stops its queued jobs.
- **Who sees it:** people see their own jobs; a person with authority sees every job of the workspace (ADR-0016 §1). `GET /v1/jobs`, `GET /v1/jobs/:id`, `POST /v1/jobs/:id/cancel`.
- **Where it runs:** the API process starts the runner (`main.ts`); command-line tools and the test helper do not, unless a test starts it. On shutdown a running job gets a few seconds to finish, then is handed back with its attempt count unchanged.
- **Operational, not workspace data:** jobs carry the workspace and actor ids without foreign keys (like `ops_backup_run`) and are never part of a backup.
- **Fairness between workspaces** is not needed with one workspace; ordering by due time is kept simple until ADR-0016's quotas arrive.

### Resumable uploads (required)

- `POST /v1/uploads` announces a file (name, type, size, optionally its SHA-256) and gets back the part size (8 MiB by default, `POII_UPLOAD_CHUNK_BYTES`) and the number of parts. Files up to 4 GiB are accepted by default (`POII_UPLOAD_MAX_BYTES`).
- `PUT /v1/uploads/:id/parts/:n` sends one part as `application/octet-stream`. Parts arrive in any order; sending one again replaces it, so a retry after a dropped connection is safe. `GET /v1/uploads/:id` lists the parts that arrived, so a page can resume.
- `POST /v1/uploads/:id/complete` (202) starts the `upload.assemble` job: it checks the size and the SHA-256 (against the announced one, when given), stores the whole file once under its hash at `originals/<sha256>`, and removes the parts. The same bytes sent twice are stored once (recognition level 1, ADR-0015 §6).
- An upload still receiving after 24 hours (`POII_UPLOAD_EXPIRE_HOURS`) is removed with its parts. Uploads are operational like jobs. A completed upload creates nothing by itself: an import or a restore uses it.
- **Storage port:** `putStream`, `openRead` and `exists` join `put`, `get` and `delete`, so large objects never sit in memory. An S3 adapter will use multipart uploads behind the same calls.

### What later work does with this

The export library (ADR-0015 §4), backups at any size, AI calls and the context-pack export become jobs that a page starts and checks on. Cloudflare's proxy can then be switched on without cutting any of them.

## Consequences

- One more thing to watch: a job stuck `queued` means the runner is not running; the API logs `job.succeeded`, `job.retry`, `job.failed` and `job.cancelled`, and, while the database cannot be reached, `job.runner.tick_failed`, `job.lease.renew_failed` and `job.lease.release_failed` (the runner keeps polling and tries again on the next tick).
- Completed originals under `originals/` that no import or restore uses stay on disk until a later cleanup job removes them.
- Redis or BullMQ remain possible if PostgreSQL ever stops being enough; nothing outside `apps/api/src/jobs/` knows how jobs are stored.
