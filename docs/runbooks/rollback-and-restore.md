# Rollback and restore

Two separate procedures. Rolling back the application does not touch data; restoring the database replaces data. Never combine them without reading both.

When the server itself is lost or cannot be trusted, follow [rebuild on a new server](rebuild-on-new-server.md) instead.

## 1. Roll back the application (one step)

Use when a deployed digest misbehaves and the previous digest ran correctly.

1. Read the previous digest pair (API and web) from `infra/releases/` or the publish workflow summary of the earlier commit.
2. In Dokploy, set `API_IMAGE` and `WEB_IMAGE` of the affected environment to the previous digests and redeploy. The `migrate` service runs again and is a no-op for migrations already applied. An image built before the containers ran as a normal user runs as root again; that is harmless, and the next deploy's `storage-init` gives whatever it wrote back to the app user ([staging-deploy.md, The Compose service](staging-deploy.md#the-compose-service)).
3. Check `GET /health/ready` reports the previous `version` (SHA) and `status: ready`.
4. Record the observation in `LIVE-ENVIRONMENT-FACTS.md` with the time and digests.

Expand/contract migrations (ADR-0003) mean the previous application runs against the newer schema. A contract migration is only shipped after the previous digest is no longer a rollback target.

## 2. Restore the workspace from a backup

Use only for data loss or corruption, after the owner's explicit go-ahead in chat. Never cancel a running migration. This is the procedure the restore drill proves (`backup-and-restore-drill.md` §6): a `poii.backup` file sent through the resumable upload and restored by the restore job into an empty database. The file carries the original bytes, so the storage volume needs no separate restore. Backups are `.ndjson.gz` files (format v2, `docs/backup-format.md`); an older `.json` backup (v1) restores the same way. Backups from the scheduled runner are encrypted (`.ndjson.gz.age`, ADR-0015 §8): the owner decrypts the chosen one on their own computer with the private key kept offline (step 3), and POII only ever receives the decrypted `.ndjson.gz`. The private key never goes to the server, to Dokploy or into a chat.

1. Pause the Dokploy backup schedule of the environment, so no run backs up the broken or empty state and retention never prunes good backups during the window.
2. Stop `web` (Dokploy → service → stop). If the database is still readable, keep a copy of the current state first, inside the running `api` container: `POII_BACKUP_TARGET=local POII_BACKUP_LOCAL_DIR=/data/storage/pre-restore-<UTC timestamp> node dist/backup-cli.js` (this writes to the storage volume, not to the backup target, so `latest.json` there is untouched). With `POII_BACKUP_AGE_RECIPIENTS` set in the container, this copy is encrypted to the owner's key as well (`.ndjson.gz.age`).
3. Choose the backup: by default the object named by `latest.json` at the backup target (an older `poii-backup-*.ndjson.gz.age` if the newest already holds the damage; in a B2 bucket, older and hidden versions are listed under "Show all versions"). Download it and check its SHA-256 against the pointer's `sha256` (`sha256sum`, or `Get-FileHash` in PowerShell), and note the pointer's `counts`. The owner then decrypts it on their own computer, giving the private key only at that moment (`backup-and-restore-drill.md` §7, step 5: `age -d -i <key file> -o backup.ndjson.gz <file>.age`, or `pnpm --filter @poii/api backup:age decrypt …`, which also checks every line). For an older file, take its counts from the `backup.written` line of that run's log, or from the last line of the decrypted file (`zcat backup.ndjson.gz | tail -n 1`: the trailer's `counts`, per table).
4. Stop `api`. Empty the database, leaving `db` running: `docker exec -i <db container> psql -U poii -d poii -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'`. Move the storage volume's contents aside (do not delete them until the restore is verified).
5. Run the `migrate` service once (Dokploy redeploy runs it before `api`), so the schema matches the running digest.
6. Start `api` and `web`, with the backup schedule still paused. Check `GET /health/ready` answers `ready`.
7. Sign in as the owner (on an empty install the bootstrap password applies), open **Backup**, choose the decrypted `.ndjson.gz` file under **Restore** and press **Restore** (given a `.age` file, the page says to decrypt it first and sends nothing). The file goes up in parts (a dropped connection resumes where it stopped), then the restore runs in the background and the page shows how far it got. The whole file is checked before anything is written: a cut or changed file is refused and nothing changes. Expect "Restore finished into workspace `<id>`" with counts equal to the pointer's `counts` and the workspace equal to the pointer's `workspaceId`. Any difference: stop and tell the owner. (Without the page: `POST /v1/uploads`, the parts, `POST /v1/uploads/:id/complete`, then `POST /v1/restore { uploadId }` and poll `/v1/jobs/:id`; `docs/api.md`.)
8. Check `GET /health/ready` again and `GET /health/version` (`migrations.applied` equals `migrations.latest`). Open a known source and record and verify the span resolves. Then start `web` and resume the backup schedule; run it once by hand and check `backup.lastStatus` is `succeeded`.
9. Record what was restored (object key, its SHA-256, counts, time, digest) in `LIVE-ENVIRONMENT-FACTS.md`. Delete the moved-aside storage contents and the pre-restore copy only after the owner agrees. The owner deletes the decrypted copy and any key file used for it from their computer.

Size: no request cap applies; an upload takes up to 4 GiB by default (`POII_UPLOAD_MAX_BYTES`; see the drill runbook for measured memory). No `pg_dump` is taken: the encrypted v2 file carries every row and every original (the builder's resolution in `backup-and-restore-drill.md` §1, for the owner to confirm). Should the owner add one later, a dump of the same night could be restored with `pg_restore --clean --if-exists --no-owner` into the `poii` database plus the storage volume of the same point in time instead of steps 4 to 7; the backup-file path above stays the primary one.

## 3. Restore drill (before production activation)

How backups are taken, what they contain and the local restore drill (`bash infra/scripts/restore-drill.sh`, run in CI on every pull request) are in [backup-and-restore-drill.md](backup-and-restore-drill.md). The local drill proves the format and the runner on the public fixtures; it does not replace this one.

Before production activation: restore the latest staging backup (the file named by `latest.json` at the staging target, decrypted on the owner's computer with the private key given at that moment, as in `backup-and-restore-drill.md` §7, step 5) into an empty, isolated environment (fresh database, migrations applied, restored as in §2 step 7), check the restored counts against the pointer's counts, then run the Playwright smoke and the context-pack export against it. Record pass/fail, measured time and the backup object key in `CURRENT-WORK.md`. The drill is a prerequisite for the owner's activation phrase.
