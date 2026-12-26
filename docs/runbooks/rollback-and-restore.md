# Rollback and restore

Two separate procedures. Rolling back the application does not touch data; restoring the database replaces data. Never combine them without reading both.

When the server itself is lost or cannot be trusted, follow [rebuild on a new server](rebuild-on-new-server.md) instead.

## 1. Roll back the application (one step)

Use when a deployed digest misbehaves and the previous digest ran correctly.

It is also the way back when a release's migration fails. A release with a migration takes the environment offline while `migrate` runs: `api` waits for `migrate` to finish successfully and `web` for `api`, so the old containers are already gone. If `migrate` fails, no version runs until the steps below are done. A migration also waits without limit for a database lock, so no backup, `pg_dump` or open database session may be running when it starts. Note the running `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` before such a release ([production-deploy.md, Releases with a migration](production-deploy.md#releases-with-a-migration)). This was seen in a rehearsal with empty containers in the shape of `compose.dokploy.yaml`, not through Dokploy; Dokploy's own behaviour is not yet observed. After a failed migration, wait for the Dokploy deployment to end before step 2, and never cancel it.

1. Read the previous digest pair (API and web) from `infra/releases/` or the publish workflow summary of the earlier commit.
2. In Dokploy, set `API_IMAGE` and `WEB_IMAGE` of the affected environment to the previous digests and redeploy. The `migrate` service runs again and is a no-op for migrations already applied. An image built before the containers ran as a normal user runs as root again; that is harmless, and the next deploy's `storage-init` gives whatever it wrote back to the app user ([staging-deploy.md, The Compose service](staging-deploy.md#the-compose-service)).
3. Check `GET /health/ready` reports the previous `version` (SHA) and `status: ready`.
4. Record the observation in `LIVE-ENVIRONMENT-FACTS.md` with the time and digests.
5. If the newer version ran migrations, the previous version refuses to make backups until you roll forward (`database_newer`; the scheduled run shows `failed`). That is on purpose: its backup would leave the newer data out. Keep the newer version's last backup, take a `pg_dump -Fc` and a copy of the storage volume while you stay on the previous version, and make a new backup after rolling forward ([backup-and-restore-drill.md](backup-and-restore-drill.md)). A version older than this check makes such a backup without saying so: never count one made after a rollback as good.

Expand/contract migrations (ADR-0003) mean the previous application runs against the newer schema. A contract migration is only shipped after the previous digest is no longer a rollback target.

## 2. Restore the workspace from a backup

Use only for data loss or corruption, after the owner's explicit go-ahead in chat. Never cancel a running migration. This is the procedure the restore drill proves (`backup-and-restore-drill.md` §6): a `poii.backup` file sent through the resumable upload and restored by the restore job into an empty database. The file carries the original bytes, so the storage volume needs no separate restore. Backups are `.ndjson.gz` files (format v2, `docs/backup-format.md`); an older `.json` backup (v1) restores the same way. Backups from the scheduled runner are encrypted (`.ndjson.gz.age`, ADR-0015 §8): the owner decrypts the chosen one on their own computer with the private key kept offline (step 3), and POII only ever receives the decrypted `.ndjson.gz`. The private key never goes to the server, to Dokploy or into a chat.

1. Pause the Dokploy backup schedule of the environment, so no run backs up the broken or empty state and retention never prunes good backups during the window.
2. Stop `web` (Dokploy → service → stop). It starts again by itself when Docker or the server restarts; to rule that out, switch its restart off, and for `api` too when step 4 stops it ([staging-deploy.md, Restart](staging-deploy.md#the-compose-service)). If the database is still readable, keep a copy of the current state first, inside the running `api` container: `POII_BACKUP_TARGET=local POII_BACKUP_LOCAL_DIR=/data/storage/pre-restore-<UTC timestamp> node dist/backup-cli.js` (this writes to the storage volume, not to the backup target, so `latest.json` there is untouched). With `POII_BACKUP_AGE_RECIPIENTS` set in the container, this copy is encrypted to the owner's key as well (`.ndjson.gz.age`). Then save the list of deletions and never-send marks, as [Do deletions and never-send marks again](#do-deletions-and-never-send-marks-again), part A, says. (After step 4 it can still be made from `poii_before_restore`, but not when the old database had to be emptied.)
3. Choose the backup: by default the object named by `latest.json` at the backup target (an older `poii-backup-*.ndjson.gz.age` if the newest already holds the damage; in a B2 bucket, older and hidden versions are listed under "Show all versions"). Download it and check its SHA-256 against the pointer's `sha256` (`sha256sum`, or `Get-FileHash` in PowerShell), and note the pointer's `counts`. The owner then decrypts it on their own computer, giving the private key only at that moment (`backup-and-restore-drill.md` §7, step 5: `age -d -i <key file> -o backup.ndjson.gz <file>.age`, or `pnpm --filter @poii/api backup:age decrypt …`, which also checks every line). Do not start step 4 before this file is decrypted without an error. Prefer POII's tool: `age` alone checks that the file is whole and unchanged, not what its lines say. For an older file, take its counts from the `backup.written` line of that run's log, or from the last line of the decrypted file (`zcat backup.ndjson.gz | tail -n 1`: the trailer's `counts`, per table).
4. Stop `api`. Leave `db` running, put the old database aside under another name and make a new, empty one in its place:

   ```bash
   docker exec -i <db container> psql -U poii -d postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE poii RENAME TO poii_before_restore' \
     -c 'CREATE DATABASE poii OWNER poii'
   ```

   The old database stays whole until step 9, so a restore that fails can be taken back ([below](#take-a-restore-back)). "Is being accessed by other users" means that `api` or a backup run is still connected: stop it and run the command again; nothing has changed yet. "Already exists" means that an earlier restore left its old database: stop and ask the owner. First check that the server has room for a second database (`docker system df -v` shows the size of the `poii_data` volume) next to what "Size" below names. Without that room, and only when the copy from step 2 is safe outside the server or the old database cannot be read, empty it instead: `docker exec -i <db container> psql -U poii -d poii -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'`. That cannot be taken back. Never restore over a database that still holds tables.

   Move the storage volume's contents aside (do not delete them until the restore is verified).
5. In Dokploy, set `POII_AI_ENABLED=false` and `POII_CONNECTOR_ENABLED=false` for this environment and note what they were: the restored workspace must not be able to send anything to an AI provider yet. Then run the `migrate` service once (Dokploy redeploy runs it before `api`), so the schema matches the running digest.
6. Start `api` and `web`, with the backup schedule still paused, and switch their restart on again if you switched it off. Check `GET /health/ready` answers `ready` with `aiEnabled: false`. If it says `true`, stop: fix step 5 before anything is restored.
7. Sign in as the owner (on an empty install the bootstrap password applies), open **Backup**, choose the decrypted `.ndjson.gz` file under **Restore** and press **Restore** (given a `.age` file, the page says to decrypt it first and sends nothing). The file goes up in parts (a dropped connection resumes where it stopped), then the restore runs in the background and the page shows how far it got. The whole file is checked before anything is written: a cut or changed file is refused and nothing changes. Expect "Restore finished into workspace `<id>`" with counts equal to the pointer's `counts` and the workspace equal to the pointer's `workspaceId`. Any difference, or a refused file: stop, tell the owner, and [take the restore back](#take-a-restore-back) if the old database was usable. (Without the page: `POST /v1/uploads`, the parts, `POST /v1/uploads/:id/complete`, then `POST /v1/restore { uploadId }` and poll `/v1/jobs/:id`; `docs/api.md`.) A large workspace restores for a long time after the upload (about 40 minutes for 1 GB of text). Should the page lose its connection meanwhile, it says the file could not be sent, but a restore that had started goes on: check `GET /v1/jobs?kind=backup.restore` before sending the file again.
8. First do the deletions and never-send marks again ([part C](#do-deletions-and-never-send-marks-again)); AI and the connector stay off, nobody else is invited and no backup runs until that is finished. Then compare the old and the new data: run `select count(*) from source` and the same for `record` in `poii` and in `poii_before_restore`, when that one can be read. The difference must be what was added or deleted after the backup, and nothing else. Then check `GET /health/ready` again and `GET /health/version` (`migrations.applied` equals `migrations.latest`). Open a known source and record and verify the span resolves. Then resume the backup schedule; run it once by hand and check `backup.lastStatus` is `succeeded`. (`web` has been running since step 6: the Backup page in step 7 needs it.) Before the next release goes to this environment, rehearse it on restored data (§3, step 4).
9. Record what was restored (object key, its SHA-256, counts, time, digest) in `LIVE-ENVIRONMENT-FACTS.md`. Delete the moved-aside storage contents, the pre-restore copy and the old database only after the owner agrees: `docker exec -i <db container> psql -U poii -d postgres -c 'DROP DATABASE poii_before_restore'`. Ask for that within a week: the old database still holds everything that the restore was meant to leave behind, and no deletion in POII reaches it. The owner deletes the decrypted copy and any key file used for it from their computer.
10. The uploaded file stays on the server: an upload is kept in the storage volume under its SHA-256, so the decrypted backup (the whole workspace, readable, as large as the file) is now `/data/storage/originals/<SHA-256>` in the `api` container, where `<SHA-256>` is the `decrypted.sha256` that `backup:age decrypt` printed (`sha256sum backup.ndjson.gz` gives the same). No row of the restored workspace points at it, backups do not carry it, and nothing removes it by itself. Once the restore is verified and the owner agrees, delete it: `rm /data/storage/originals/<SHA-256>` in the `api` container.

Size: no request cap applies; an upload takes up to 4 GiB by default (`POII_UPLOAD_MAX_BYTES`; see the drill runbook for measured memory). Disk: while the file is put together the server holds its parts and the whole file at once (twice its size, briefly), then the file once (step 10), next to the restored database and originals, and next to the old database until step 9. Time: the restore job checks the whole file first, then writes the rows and originals in one transaction, then indexes the texts for search one at a time; the workspace is complete when the job ends. At 1 GB of text the job took 40.6 minutes on a development machine, and the whole of steps 3 to 7 about 44 (`backup-and-restore-drill.md` §9), most of it indexing the texts (26 minutes) and writing the rows and originals (12 minutes); expect longer on a smaller server. No `pg_dump` is taken: the encrypted v2 file carries every row and every original (the builder's resolution in `backup-and-restore-drill.md` §1, for the owner to confirm). Should the owner add one later, a dump of the same night could be restored, with the storage volume of the same point in time, instead of steps 5 to 7: into the new, empty database of step 4, with `pg_restore --exit-on-error --single-transaction --no-owner` (POII has not tried this path: rehearse it before relying on it). Never use `--clean` on a database that holds data: it removes the old tables before it is known that the file is good, and it leaves tables made after the dump, which can stop the next release. The backup-file path above stays the primary one.

### Take a restore back

This works while `poii_before_restore` exists and the old data was usable. It drops what was restored, and anything added since.

1. Stop `web` and `api`.
2. Swap the names back:

   ```bash
   docker exec -i <db container> psql -U poii -d postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE poii RENAME TO poii_failed_restore' \
     -c 'ALTER DATABASE poii_before_restore RENAME TO poii'
   ```

3. Move the storage contents of step 4 back in place of the new ones.
4. Start `api` and `web`, and switch their restart on again if you switched it off. Check that `GET /health/ready` answers `ready`, and open a known source.
5. Drop `poii_failed_restore` when the owner agrees. Put the settings of step 5 back and resume the backup schedule.

### Do deletions and never-send marks again

A restore gives back exactly what the backup held. So everything done after that backup is undone: a source or record deleted since is back, with its text in search, and a source marked "Never send to AI" since may be sent again. The people who did it were told that it was done. POII does not find or repeat these changes by itself, and it does not warn about them. This part does it by hand, before AI, the connector or anybody else can reach the restored workspace.

The restore itself brings back no AI consent, AI allowance, connector connection, owner token, share link or other member, so nothing is sent on its own. With AI on, though, the owner could send a source that should be withheld. That is why steps 5 and 6 switch AI off.

**A. Before step 4, from the old database (the normal case).** On the server, with `web` stopped and right after the copy in step 2, so that nobody deletes or marks anything afterwards:

```bash
rm -f reapply.txt
docker exec -i <db container> psql -U poii -d poii -v ON_ERROR_STOP=1 -At -F ' ' > reapply.part <<'SQL' && mv reapply.part reapply.txt
SELECT 'delete_source', id FROM source_tombstone
UNION SELECT 'delete_record', target_id FROM audit_event WHERE action = 'record.deleted'
UNION SELECT 'never_send_source', s.id FROM source s LEFT JOIN chat c ON c.source_id = s.id
  WHERE NOT coalesce(c.ai_allowed_requested, s.ai_allowed)
UNION SELECT 'never_send_project', id FROM project WHERE never_send_default;
SQL
wc -l reapply.txt
```

Note the number of lines: part C must show the same one. The file holds ids only, no titles and no text. It lists every deletion and every mark in force, old ones too; part C leaves out what the backup already had. Keep it outside the storage volume, which step 4 moves aside. `reapply.txt` is there only when the whole list was made. An error, no `reapply.txt`, or an empty one for a workspace where something was deleted or marked, means the list was not made: do not go on to step 4 on the strength of it.

**B. When the old database cannot be read.** POII keeps no second list: these changes are recorded only in the database and in backups made after them.

- If a **newer backup** than the chosen one can still be read, take the list from it. The owner decrypts it on their own computer (step 3) and runs the lines below there, then puts `reapply.txt` on the server. This finds the changes up to the time of that newer backup and none after it.

```bash
rm -f reapply.txt
( set -o pipefail; zcat newer-backup.ndjson.gz | jq -r '
  if .t == "source_tombstone" then "delete_source " + .r.id
  elif .t == "audit_event" and .r.action == "record.deleted" then "delete_record " + .r.targetId
  elif .t == "source" and .r.kind != "chat" and (.r.aiAllowed | not) then "never_send_source " + .r.id
  elif .t == "chat" and (.r.aiAllowedRequested | not) then "never_send_source " + .r.sourceId
  elif .t == "project" and .r.neverSendDefault then "never_send_project " + .r.id
  else empty end' > reapply.part ) && mv reapply.part reapply.txt
wc -l reapply.txt
```

  Run it in `bash`. As in part A, `reapply.txt` is there only when the whole backup was read: a missing or cut file leaves none. Note the number of lines.

- For the time that no readable database or backup covers, **the changes cannot be listed**, and nothing in POII can tell which sources they concern. Tell the owner so, with the two times: when the last readable copy was made (`generatedAt` in the backup's first line) and when the data was lost. The owner, and anyone else who used the workspace, says what they deleted or marked in between. AI and the connector stay off until the owner has answered in writing that the list is complete or that they accept the gap. Write that answer down in step 9.

**C. After step 7, on the restored workspace.** Put the list next to the restored data. The command prints only what is still to do, with the page to open:

```bash
if [ ! -r reapply.txt ]; then echo 'STOP: there is no reapply.txt here'; else
{ echo "CREATE TEMP TABLE reapply (what text, id uuid); COPY reapply FROM STDIN WITH (DELIMITER ' ');"
  awk 1 reapply.txt
  echo '\.'
  cat <<'SQL'
SELECT 'Delete source: /sources/' || s.id || '/read' FROM reapply r JOIN source s ON s.id = r.id WHERE r.what = 'delete_source'
UNION ALL SELECT 'Delete record: /records/' || x.id FROM reapply r JOIN record x ON x.id = r.id WHERE r.what = 'delete_record'
UNION ALL SELECT 'Never send to AI: /sources/' || s.id || '/read' FROM reapply r JOIN source s ON s.id = r.id
  LEFT JOIN chat c ON c.source_id = s.id WHERE r.what = 'never_send_source' AND coalesce(c.ai_allowed_requested, s.ai_allowed)
UNION ALL SELECT 'Never-send project: ' || p.id FROM reapply r JOIN project p ON p.id = r.id
  WHERE r.what = 'never_send_project' AND NOT p.never_send_default
ORDER BY 1;
SELECT 'Changes in the list: ' || count(*) FROM reapply;
SELECT 'Still to do: ' || count(*) FROM reapply r
  LEFT JOIN source s ON s.id = r.id LEFT JOIN chat c ON c.source_id = s.id LEFT JOIN record x ON x.id = r.id LEFT JOIN project p ON p.id = r.id
  WHERE (r.what = 'delete_source' AND s.id IS NOT NULL) OR (r.what = 'delete_record' AND x.id IS NOT NULL)
    OR (r.what = 'never_send_source' AND coalesce(c.ai_allowed_requested, s.ai_allowed)) OR (r.what = 'never_send_project' AND NOT p.never_send_default);
SQL
} | docker exec -i <db container> psql -U poii -d poii -v ON_ERROR_STOP=1 -q -At
fi
```

1. The owner, signed in, opens each page and does what its line says:
   - **Never send to AI:** in the source's details, under "AI and this source", press **Never send to AI**. It also covers every record made from that source.
   - **Delete source:** in the source's details, press **Delete source**, with the reason "Deleted before the restore of <date>".
   - **Delete record:** on the record's page, press **Delete record**. A record that a confirmed record replaces cannot be deleted; tell the owner which one it is.
   - **Never-send project:** no page changes this for an existing project. Send `PATCH /v1/projects/<id>` with `{"neverSendDefault": true}` (`docs/api.md`); it also marks the sources filed in it.
2. Do this in POII and never with SQL. POII also removes the text from search and the stored original, marks the records that quote it, and writes the audit log.
3. Run the command again. It must end with `Still to do: 0`, and `Changes in the list` must be the number of lines noted in part A or B. No output, an error or another number is not a pass: the list was not read whole. Anything else goes to the owner before AI is switched on.
4. In Dokploy, set `POII_AI_ENABLED` and `POII_CONNECTOR_ENABLED` back to what they were and redeploy. Then go on with step 8.
5. In step 9, also record the number of changes done again, and any gap from part B. Delete `reapply.txt` when the owner agrees that the pre-restore copy can go.

Records confirmed, rejected or replaced after the backup are undone by a restore too. They are not in this list, because putting them back is a decision about each record: tell the owner the time of the backup, so they can go through them. The copies of deleted text in older backups, and in packs and answers given out before, are not touched by any of this.

## 3. Restore drill (before production activation)

How backups are taken, what they contain and the local restore drill (`bash infra/scripts/restore-drill.sh`, run in CI on every pull request) are in [backup-and-restore-drill.md](backup-and-restore-drill.md). The local drill proves the format and the runner on the public fixtures; it does not replace this one.

Before production activation:

1. Restore the latest staging backup (the file named by `latest.json` at the staging target, decrypted on the owner's computer with the private key given at that moment, as in `backup-and-restore-drill.md` §7, step 5) into an empty, isolated environment: fresh database, migrations applied, restored as in §2 step 7, with `POII_AI_ENABLED` and `POII_CONNECTOR_ENABLED` left off, because it is real data.
2. Check the restored counts against the pointer's counts.
3. Run the Playwright smoke and the context-pack export against it.
4. Rehearse the next release on the restored data: set `API_IMAGE` and `WEB_IMAGE` of the isolated environment to the next release's digests and redeploy. `migrate` must end without an error, `GET /health/version` must show `migrations.applied` equal to `migrations.latest`, the counts must be unchanged, and a known source and record must open. A restore can look complete and still stop the release after it. When no newer release exists yet, write that down and do this step with the first one that brings a migration.

Record pass/fail, measured time, both releases and the backup object key in `CURRENT-WORK.md`. The drill is a prerequisite for the owner's activation phrase.

## 4. Check that each record was replaced once

POII refuses a confirmation that would replace a record a second time or close a loop of replacements. Data from before that rule, or from a backup made before it (a restore brings back exactly what the file held), can still hold such cases. This command lists them. It only reads, in a read-only transaction, and changes nothing:

- Locally: `pnpm --filter @poii/api replacements:check`.
- On the server, in the running `api` container: `node dist/ops/replacements-check.js`.

It reads `DATABASE_URL` and prints one JSON line per case, with ids only: `replacements.check.more_than_once` (`workspaceId`, `recordId`, `replacedBy`: the confirmed records that each replaced it) and `replacements.check.loop` (`workspaceId`, `recordIds`: records that replaced each other in a circle). The last line, `replacements.check.finished`, gives both counts. `--workspace <id>` checks one workspace only.

Exit code: `0` no case, `2` at least one case, `1` the check could not run (nothing is known then). A case is not repaired by the command: the owner opens `/records/<id>` for each id and decides. Of several replacements in force, a new decision that replaces one of them can be written; a confirmed record itself is never changed.
