# Rebuild on a new server

What to do when the app server that runs POII is gone, cannot be trusted, or is being replaced: start again on a fresh server from the images, the code, the release manifests and the newest backup. ADR-0015 §8 asks for this plan: "Production stays on the shared server with memory and CPU limits per container, and a written plan for rebuilding on a new server." Each step links to the runbook that holds the detail instead of copying it.

**Status: written, never run and never rehearsed.** As of 2026-12-02 only staging exists, and no scheduled backup has left the server yet (`CURRENT-WORK.md`). Where a detail is not in this repository, the step says so and points at the nearest instruction. The times in §9 are guesses.

Each step is marked with who does it, or where:

- **[Owner]**: only the owner: decisions, accounts, keys, the password manager, and the server's own shell.
- **[Dokploy]**: the Dokploy panel on the new server, including Traefik's files and settings.
- **[POII]**: POII's own settings in the Environment tab of a POII Compose service, or POII's own pages.
- **[GitHub]**: this repository's settings, environments and Actions.

Do not go on from a step until its check passes.

## 1. When to use it

Use it when the app server:

- is lost: deleted, its disk failed, or the provider cannot bring it back;
- cannot be trusted, for example after a suspected compromise;
- is being moved, to a bigger server or another provider.

It is not for a bad release ([rollback and restore §1](rollback-and-restore.md#1-roll-back-the-application-one-step)) or for damaged data on a server that still works ([§2 there](rollback-and-restore.md#2-restore-the-workspace-from-a-backup)).

What a new server can start from, and what goes with the old one:

| Kept, because it is not on the server | Lost with the server |
| --- | --- |
| The images in GHCR, pinned by digest (`ghcr.io/wb-devworld/poii-api@sha256:…`, `poii-web@sha256:…`) | Dokploy and all its settings: the project, the Compose services, each environment's settings, domains, schedules, registry credentials, API keys |
| The code and `compose.dokploy.yaml`, in this repository | Traefik's certificates and its edited files (`traefik.yml` without HTTP/3; the Cloudflare files, if they were added) |
| The release manifests: `infra/releases/`, and the manifest artifacts of the deploy runs (kept 90 days) | Both Docker volumes of each environment: the database (`poii_data`) and the uploaded originals stored locally (`poii_storage`) |
| GitHub's secrets and variables | Staging's data, if no backup left the server |
| Off-server backups in the bucket, once the schedule runs ([backup-and-restore-drill.md §7](backup-and-restore-drill.md#7-encrypted-backups-off-the-server-the-owners-steps)) | Backups made on the Backup page and never downloaded |
| Backups the owner downloaded from the Backup page | Everything entered after the newest backup that survives |
| The age private key, kept offline by the owner | The monitoring agent and its relays on the app server |
| DNS and Cloudflare settings, the monitoring server and its heartbeat, the uptime monitors | Container and deployment logs |

Other applications on the shared server go with it too. They are not covered here.

**Until scheduled off-server backups run, the last backup the owner made on the Backup page is the only copy of the data, and only if it was downloaded.** A backup made on the Backup page stays on the server until someone downloads it. On 2026-12-02 this is the case for staging: no scheduled backup has gone to the bucket yet. With no downloaded backup either, the rebuilt environment starts empty and the data is gone.

## 2. Before anything

1. **[Owner] Decide the target.** The same provider or another one, and the server's size. The memory limits in `compose.dokploy.yaml` add up to 2.75 GB per environment, 5.5 GB for staging and production together ([staging-deploy.md, The Compose service](staging-deploy.md#the-compose-service)). Add Dokploy, Traefik, the monitoring agent and any other application on the shared server, and leave room. Each CPU limit is one core or less by default; Docker refuses a limit above the server's number of cores. The old server's size is not recorded in this repository. Keep the hostnames `poii-staging.cetechbpa.com` and `poii.cetechbpa.com` unless there is a reason not to: most of §6 then has nothing to change.
   Check: the provider, the size and the hostnames are written down.
2. **[Owner] Decide what to tell the people who use it.** Say that it is down and since when, when it should be back, from which time work must be entered again (step 5), that everyone signs in again, and that owner tokens are issued again (§5 step 6). The agent may draft the message; the owner sends it.
   Check: sent, or decided that nobody needs to be told.
3. **[GitHub] Switch automatic deploys off.** Set the repository variables `POII_STAGING_ENABLED` and `POII_PRODUCTION_ENABLED` to anything other than `true`. Otherwise the first merge after the new Dokploy's secrets are in place deploys in the middle of the restore. They go back on in §7.
   Check: the next `Deploy staging` run's summary says that staging deploys are switched off.
4. **[Owner] If the old server still runs:**
   - **Moving:** ask the people who use it to stop, then make the final backup. With a backup schedule: stop `web` (Dokploy → the service → stop) and switch its restart off ([Restart](staging-deploy.md#the-compose-service)), so nobody adds data, not even after the old server restarts, then press the schedule's **Run now**. Without one: make the backup on the Backup page, **Download** it, then stop `web`. That backup is the one to restore. Then remove the old server's backup schedule and delete its bucket key in B2, so it can never write to the bucket again: otherwise its nightly run replaces `latest.json` with a backup of the old server.
   - **Suspected compromise:** cut it off from the network in the provider's console. Keep its disk if it should be examined later. Do now the parts of §8 step 1 that do not need the new server, at least deleting its bucket key and revoking the AI provider keys. Take no new backup from it.
   Check: nobody can use the old server; when moving, the final backup has finished and the old schedule and key are gone.
5. **[Owner] Choose the backup.** By default the object that `latest.json` names in the bucket. After a suspected compromise, the newest one from before it: in the B2 bucket, hidden and replaced versions stay for 30 days ([backup-and-restore-drill.md §5](backup-and-restore-drill.md#5-retention)). Without off-server backups, the newest Backup-page download on the owner's computer.
   Check: the file is chosen and its time is noted. Everything after that time is lost (§5 step 6).
6. **[GitHub] Choose the manifest to restore**, that is the images the new server starts with.
   - By default the newest successful `Deploy staging` run. Its manifest is in that run's summary and in its artifact `poii-staging-manifest-<sha>-<attempt>` (kept 90 days). `infra/releases/` may be behind: recording a manifest is a gated PR, and on 2026-12-02 the newest recorded one was from 2026-11-27.
   - The images must be at least as new as the build that wrote the backup: a backup restores into the same or a later schema, never an older one ([backup-and-restore-drill.md §1](backup-and-restore-drill.md#1-what-a-backup-is)). The backup's first line names that build (`poiiVersion`); it can be read once the file is decrypted (§5 step 3).
   - For production: production's own newest manifest (`production-*.json`, or the artifact of the newest successful `Deploy production` run).
   Check: `sourceSha`, `api` and `web` are written down. Both digests still exist: `docker buildx imagetools inspect <api>` and the same for `<web>`, after `docker login ghcr.io` with a token that can read packages (the packages are private).
7. **[Owner] Gather what the rebuild needs**: the tables below.
   Check: for every row, the owner knows where its value comes from, or that it will be made new.

### What the rebuild needs, and where it lives today

Names only. Values never go into this repository, an issue, a pull request or a chat. A value that lives only in a Dokploy environment is gone with the server; the last column says what to do instead. Most can simply be made new.

**The Environment tab of each POII Compose service in Dokploy** (one set per environment):

| Setting | Where it lives today | On the new server |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Dokploy only | a new one: the database is new |
| `POII_SESSION_SECRET` | Dokploy only | a new one, never the other environment's |
| `WEB_BASE_URL` | Dokploy; not secret | the same `https://` host as before |
| `API_IMAGE`, `WEB_IMAGE`, `GIT_SHA` | Dokploy; the manifests | the manifest's `api`, `web` and `sourceSha` (step 6) |
| `POII_IDENTITY_ADAPTER`, `POII_OWNER_LOGIN` | Dokploy; not secret | as before: staging uses local sign-in (`local-signin`); the login only if it was not the default |
| `POII_OWNER_BOOTSTRAP_PASSWORD` | removed after the first sign-in (ADR-0009); the owner's POII password is the owner's to keep | set for the first start (§4), removed after the restore (§5) |
| `POII_AI_ENABLED`, `POII_AI_MONTHLY_CAP_USD_ANTHROPIC`, `POII_AI_MONTHLY_CAP_USD_OPENAI`, `POII_AI_DAILY_CAP_USD_ANTHROPIC`, `POII_AI_DAILY_CAP_USD_OPENAI` | Dokploy; not secret | `POII_AI_ENABLED` is `false` until §5 step 5 is done; the caps as before (caps the owner set in POII are not in a backup: set them again after the restore) |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Dokploy; the providers' consoles | new keys from the consoles if the server may be compromised (§8); otherwise the same keys from wherever the owner keeps them |
| `POII_METRICS_TOKEN` | Dokploy only: POII's environment, and the monitoring agent's settings, which are on the app server too | a new one, in both places ([monitoring.md §1](monitoring.md#1-set-the-token-in-dokploy)) |
| `POII_BACKUP_TARGET`, `POII_BACKUP_S3_ENDPOINT`, `POII_BACKUP_S3_REGION`, `POII_BACKUP_S3_BUCKET`, `POII_BACKUP_S3_PREFIX`, `POII_BACKUP_KEEP` | Dokploy; the bucket's page in B2; not secret | as before, with the same prefix |
| `POII_BACKUP_S3_ACCESS_KEY`, `POII_BACKUP_S3_SECRET_KEY` | Dokploy only (B2 shows an application key once) | a new write-only key, made as [backup-and-restore-drill.md §7, step 3](backup-and-restore-drill.md#step-3-create-the-bucket-in-backblaze-b2-eu) item 5, with the same prefix; delete the old key in B2 |
| `POII_BACKUP_AGE_RECIPIENTS` | Dokploy; the public key is also in the owner's password-manager entry for the private key; not secret | as before |
| `POII_CLIENT_IP_HEADER`, `POII_TRAEFIK_WEB_LABEL`, `POII_TRAEFIK_API_LABEL` (and `POII_TRAEFIK_API_LABEL_2` to `_8` where set) | Dokploy, only if [cloudflare.md](cloudflare.md) was followed | left out at first, set again in §6 step 2: the router names change on a new Dokploy |
| The limit variables (`POII_DB_MEMORY_LIMIT`, `POII_API_CPUS` and the others in [staging-deploy.md](staging-deploy.md#the-compose-service)), `POII_UPLOAD_CHUNK_BYTES` | Dokploy, only if set | as before, or left out: the defaults apply |

**Dokploy and the server, outside POII's settings:**

| Setting | Where it lives today | On the new server |
| --- | --- | --- |
| The Dokploy admin sign-in | the owner | a new one on the new Dokploy, kept in the password manager |
| A Dokploy API key per environment | Dokploy, and the GitHub secret `DOKPLOY_TOKEN` | new (§6 step 3) |
| The Compose service id per environment | Dokploy, and the GitHub secret `DOKPLOY_COMPOSE_ID` | new (§6 step 3) |
| The Dokploy panel's HTTPS address | the GitHub secret `DOKPLOY_URL` | the same if its name moves to the new server, otherwise new |
| GHCR pull credentials: a GitHub token that can only read packages | Dokploy | a new token; revoke the old one |
| HTTP/3 removed from `traefik.yml` | the old server | done again (§3 step 6) |
| `CF_DNS_API_TOKEN` in Traefik's environment, the `cloudflare-dns` resolver, the origin-pull files | the old server; the token also in the password manager ([cloudflare.md, Before you start](cloudflare.md#before-you-start)) | done again, only if the proxy was on (§6 step 2) |
| The backup schedule | Dokploy | added again after the restore (§5 step 5) |
| The SSH key for the server | the owner's computer | a key for the new server |

**GitHub**, which the loss does not touch; only the Dokploy values change:

| Setting | On the new server |
| --- | --- |
| Repository variables `POII_STAGING_ENABLED`, `POII_PRODUCTION_ENABLED` | off during the rebuild (step 3), on again in §7 |
| Repository variable `POII_STAGING_ALLOW_HTTP3` | stays unset |
| `staging` environment: secrets `DOKPLOY_URL`, `DOKPLOY_TOKEN`, `DOKPLOY_COMPOSE_ID` | new values (§6 step 3) |
| `staging` environment: variables `STAGING_WEB_BASE_URL`, `STAGING_API_BASE_URL` (optional), `POII_STAGING_E2E_AUTH` (unset) | unchanged while the hostname is |
| `production` and `production-gated` environments: the same three secrets | new values, the same in both (§6 step 3) |
| `production` and `production-gated` environments: variables `PRODUCTION_WEB_BASE_URL`, `PRODUCTION_API_BASE_URL` (optional) | unchanged while the hostname is |

**Only the owner:**

| What | Where it lives today | Used for |
| --- | --- | --- |
| The age private key | the owner's password manager and a paper copy ([backup-and-restore-drill.md §7, step 2](backup-and-restore-drill.md#step-2-keep-the-private-key-offline)) | decrypting the backup on the owner's computer, only at that moment (§5 step 3). It was never on the server. |
| The B2 account and its master application key | the owner's computer | making the new bucket key |
| The owner's POII password | the owner | the bootstrap password (§4 step 2) |
| The accounts: hosting provider, Cloudflare, GitHub, the AI providers, the uptime service, the monitoring repository | the owner | §3, §6 and §8 |

## 3. The new server

1. **[Owner] Create the server** with the size from §2 step 1, on a current long-term-support Linux release that Dokploy supports (Dokploy's documentation lists them; the old server's release is not recorded here).
   Check: the owner reaches it over SSH with a key.
2. **[Owner] Updates.** Install every update and reboot. Switch on automatic security updates (on Debian or Ubuntu, for example `unattended-upgrades`).
   Check: nothing is left to upgrade (`apt list --upgradable` on Debian or Ubuntu lists nothing).
3. **[Owner] SSH by key only.** Switch password sign-in off (`PasswordAuthentication no` in the SSH server's settings) and allow root only by key, or not at all. Keep the current session open while a second one is tested.
   Check: `ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password <user>@<new server IP>` is refused with `Permission denied (publickey)`; a normal sign-in with the key works.
4. **[Owner] Firewall.** Allow in TCP 80 and 443 from anywhere, and SSH only from the owner's address. Nothing else. UDP 443 stays closed, because HTTP/3 stays off (step 6). The monitoring agent only sends out, so it needs no open port ([monitoring.md §3](monitoring.md#3-nothing-here-opens-a-port)). Dokploy's panel answers on a port of its own until it has an HTTPS address (step 5): allow that port only from the owner's address, and only until then.
   Docker writes its own firewall rules for the ports its containers publish, and they get past a firewall on the server itself such as `ufw`. A firewall in the hosting provider's console, in front of the server, has no such gap. (This is general Docker behaviour, not checked on a POII server.)
   Check: from another network than the owner's, SSH times out, and so does every port other than 80 and 443.
5. **[Owner] Docker and Dokploy.** Install Dokploy with the installer from Dokploy's own documentation; it installs Docker and Traefik as well. Neither the install command nor the old server's Dokploy version is recorded in this repository. Create the Dokploy admin account and keep its password in the password manager. Give the panel an HTTPS address in Dokploy's settings (the menu is not recorded here): the deploy workflows refuse a plain `http` `DOKPLOY_URL` ([staging-deploy.md, Owner setup](staging-deploy.md#owner-setup-before-switching-it-on), the GitHub table). Then close the panel's own port in the firewall.
   Check: the panel opens at its `https://` address with a valid certificate; on the server, `docker ps` lists the Dokploy and Traefik containers.
6. **[Dokploy] HTTP/3 off in Traefik**, exactly as [staging-deploy.md, Owner setup, In Dokploy](staging-deploy.md#in-dokploy) step 7 says: Traefik File System → `traefik.yml` → Unlock → remove `http3:` and `advertisedPort: 443` under `entryPoints.websecure` → Update; then Settings → Web Server → Traefik → Reload. A fresh Dokploy always brings HTTP/3 back.
   Check: the `/signin` row of the health checks in §4 step 5 (no `Alt-Svc` header naming `h3`).
7. **[Dokploy] GHCR pull credentials**, as [owner setup](owner-setup.md) §5 step 4: a GitHub token that can only read packages (`read:packages`). Make a new one; the old server held the old one. The Dokploy menu for registries is not recorded here.
   Check: the first deploy (§4 step 4) pulls both images; otherwise it fails with an error that names `ghcr.io`.
8. **Memory and CPU limits: nothing to set.** `compose.dokploy.yaml` gives every service a memory and a CPU limit with a default, and `infra/scripts/check_compose.py` fails CI if one goes missing ([staging-deploy.md, The Compose service](staging-deploy.md#the-compose-service)). Keep the Compose service of type Docker Compose, not Stack, which ignores the limits. Set a limit variable only if the old environment had one.
   Check: after §4 step 4, `docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}}' <container>` shows two non-zero numbers for every POII container; for `api` with the defaults, `1073741824 1000000000`.

## 4. POII staging first, then production

Staging:

1. **[Dokploy] Project and Compose service.** The project `POII` ([owner setup](owner-setup.md) §5), and in it a Compose service for staging, as [staging-deploy.md, In Dokploy](staging-deploy.md#in-dokploy) step 1: this repository, branch `main`, the file `compose.dokploy.yaml`, type Docker Compose, Isolated Deployment off, **Autodeploy off**. The repository is public. How the old service reached it (a GitHub connection or a plain Git address) is not recorded here.
   Check: the service shows this repository, branch `main` and `compose.dokploy.yaml`; Autodeploy is off.
2. **[POII] Environment**, as [staging-deploy.md, In Dokploy](staging-deploy.md#in-dokploy) step 2, with the values from §2:
   - `POSTGRES_PASSWORD` and `POII_SESSION_SECRET`: new;
   - `WEB_BASE_URL=https://poii-staging.cetechbpa.com`;
   - `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA`: the manifest's `api`, `web` and `sourceSha`;
   - `POII_IDENTITY_ADAPTER=local-signin`, and `POII_OWNER_BOOTSTRAP_PASSWORD` for the owner's first sign-in (ADR-0009); `POII_ALLOW_LOCAL_OWNER_REMOTE` stays unset;
   - the AI settings, `POII_METRICS_TOKEN`, and the `POII_BACKUP_*` settings with the new bucket key. They start nothing by themselves: backups run only from the schedule, which comes in §5 step 5;
   - not yet: `POII_CLIENT_IP_HEADER`, `POII_TRAEFIK_WEB_LABEL`, `POII_TRAEFIK_API_LABEL` and `POII_TRAEFIK_API_LABEL_2` to `_8` (§6 step 2).
   Check: every name of the first table in §2 that this environment uses is there, once. No value anywhere starts with `AGE-SECRET-KEY-` (the API would refuse to start).
3. **[Dokploy] Domains**, as [staging-deploy.md, In Dokploy](staging-deploy.md#in-dokploy) step 3: `poii-staging.cetechbpa.com`, path `/`, service `web`, port `3000`, HTTPS; the same host, path `/health`, service `api`, port `3001`, HTTPS, Strip Path disabled. Let's Encrypt issues the certificates once DNS points at the new server (§6 step 1).
   Check: exactly these two domains. No other path of the API gets one (`/metrics` never does, [monitoring.md §3](monitoring.md#3-nothing-here-opens-a-port)).
4. **[Dokploy] Deploy** the service once from the panel. `storage-init` and `migrate` run first and stop. The migrations run on their own, through the `migrate` service, into the empty database. Then `api` and `web` start, and the API creates the owner's sign-in from the bootstrap password.
   Check: the Dokploy deployment ends `done`. On the server, `docker ps -a` shows `db`, `api` and `web` running, and `storage-init` and `migrate` exited with code 0. Each container has its limits (§3 step 8). `docker exec <web container> node -e "require('dns').promises.lookup('poii-api-internal',{all:true}).then(a=>console.log(a))"` prints exactly one address ([production-deploy.md, In Dokploy](production-deploy.md#in-dokploy) step 4).
5. **Health checks.** Until DNS points at the new server, ask the new server directly, for example `curl -sk --resolve poii-staging.cetechbpa.com:443:<new server IP> https://poii-staging.cetechbpa.com/health/ready` (`-k`, because the certificate cannot be issued yet). After §6 step 1, ask without `--resolve` and `-k`.

   | Address | Expected answer |
   | --- | --- |
   | `/health/live` | 200, `status` `ok`, `version` equal to the manifest's `sourceSha` |
   | `/health/ready` | 200, `status` `ready`, `version` equal to `sourceSha` |
   | `/health/version` | `migrations.applied` equal to `migrations.latest`; `backup` is `null`, since nothing has run here yet |
   | `/health/disk` | 200, `status` `ok` |
   | `/signin`, headers only (`curl -sI`) | no `Alt-Svc` header naming `h3` |

   Check: all five answer as in the table.

Production:

6. **Production, only if it existed on the old server**, and only after staging has passed §5 and §7 steps 1 to 5. Repeat steps 1 to 5 with [production-deploy.md, In Dokploy](production-deploy.md#in-dokploy) steps 1 to 8: a service of its own next to staging's, its own new values (never staging's), `WEB_BASE_URL=https://poii.cetechbpa.com`, the images of the production manifest, production's own bucket prefix and key, and the volume check of its step 3. If production never existed, there is nothing to rebuild: it is set up later through its [first activation](production-deploy.md#first-activation), unchanged.
   Check: the checks of steps 1 to 5 on `poii.cetechbpa.com`; the production `web` container resolves `poii-api-internal` to the production `api` container only.

## 5. The data

The procedure is [rollback and restore §2](rollback-and-restore.md#2-restore-the-workspace-from-a-backup). On a new server some of its steps fall away: there is no schedule to pause, no current state to keep, and the database is already empty. What is left:

1. **No backup schedule yet, and nothing added.** Do not add the Dokploy schedule until step 5. A scheduled run on the new, empty install would back up an empty workspace, point `latest.json` at it, and take a place among the backups that retention keeps ([backup-and-restore-drill.md §5](backup-and-restore-drill.md#5-retention)). Add no content either: a restore only goes into an empty workspace.
   Check: the Compose service has no schedule; nobody has signed in yet.
2. **[Owner] Download and check the backup** chosen in §2 step 5. From the bucket: `latest.json` and the `.age` file it names (or the older file chosen). Compare the file's SHA-256 with the pointer's `sha256` (`sha256sum` in Git Bash, `Get-FileHash` in PowerShell), and note the pointer's `counts` and `workspaceId`. A Backup-page download is a plain `.ndjson.gz` with no pointer: go to step 3's check.
   Check: the two hashes are equal (in lower case).
3. **[Owner] Decrypt it on the owner's own computer**, giving the private key only at that moment: [backup-and-restore-drill.md §7, step 5](backup-and-restore-drill.md#step-5-the-first-run-and-the-first-real-drill-with-your-key), item 3. Delete the key file as soon as the file is decrypted. A wrong key, a cut download or a changed file is refused.
   Check: `backup.ndjson.gz` exists. `zcat backup.ndjson.gz | head -n 1` shows `poiiVersion`, the build that wrote it: the running images must be that build or a later one (§2 step 6). `zcat backup.ndjson.gz | tail -n 1` shows the trailer's `counts`, equal to the pointer's.
4. **[POII] Restore.** Sign in as the owner with the bootstrap password, open **Backup**, choose the decrypted file under **Restore** and press **Restore**: [rollback and restore §2](rollback-and-restore.md#2-restore-the-workspace-from-a-backup), step 7. The file goes up in parts and is checked whole before anything is written.
   Check: the page says "Restore finished into workspace `<id>`", with counts equal to the pointer's `counts` (or the trailer's) and the workspace equal to `workspaceId`. On any difference: stop and tell the owner.
5. **Check, then switch backups on.**
   - **First, do the deletions and never-send marks again** that were made after the backup, with AI and the connector still off: [rollback and restore, Do deletions and never-send marks again](rollback-and-restore.md#do-deletions-and-never-send-marks-again). When moving, the final backup of §2 step 4 has them all and there is nothing to do. After a lost server the old database is gone, so use part B there: a newer readable backup if there is one, and otherwise the owner's own account of what was deleted or marked, because POII cannot list it. Then set `POII_AI_ENABLED` and `POII_CONNECTOR_ENABLED` back to what they were.
   - `/health/ready` answers `ready`; `/health/version` shows `migrations.applied` equal to `migrations.latest`.
   - Open a few known sources and records, and check that a record's evidence opens at its exact passage. Compare a count straight from the database with the pointer's rows per table (`tables`), for example `docker exec <db container> psql -U poii -d poii -c 'select count(*) from source'`.
   - **[POII]** Remove `POII_OWNER_BOOTSTRAP_PASSWORD` from the environment and deploy again (ADR-0009).
   - **[Dokploy]** Add the backup schedule as [backup-and-restore-drill.md §4](backup-and-restore-drill.md#4-run-it-from-dokploy-scheduled) says, and press **Run now**.
   Check: `/health/version` shows `backup.lastStatus` `succeeded` and `backup.lastTarget` `s3`; the new `latest.json` in the bucket has the restored counts. The owner deletes the decrypted file from their computer: it is the whole workspace, readable.
6. **What does not come back.**
   - Everything entered after the backup's time: sources, records, approvals, and originals uploaded since. It is gone, unless it still exists somewhere else, for example as files or conversation exports on someone's computer that can be imported again.
   - The originals inside the backup do come back. The file carries every original's bytes, so the storage volume needs no restore of its own.
   - Not in any backup, by design ([backup-and-restore-drill.md §1](backup-and-restore-drill.md#1-what-a-backup-is)): sign-in users, sessions, owner tokens, AccessLobby links, jobs and uploads in progress, the import library's staging area, AI previews, and generated context-pack files. So everyone signs in again, any other person's sign-in is set up again, every owner token is issued again and given to whatever used it, unfinished imports and uploads start again, and context packs are generated again.
   - AI spending: POII's monthly figures are those of the backup's time. Spending after it is missing, so POII's caps may allow that much more this month. The providers' own consoles show the real figure.
   - AI caps the owner set in POII (ADR-0015 §11) are not in a backup: POII starts from the settings (`POII_AI_MONTHLY_CAP_USD_*`, `POII_AI_DAILY_CAP_USD_*`) until the owner sets them again; the restored audit log shows the earlier values (`ai.cap_changed`).
   Check: the owner has the list of what to enter and issue again, and the message of §2 step 2 says so.

## 6. Outside the server

1. **[Owner] DNS.** Point the A records of `poii-staging.cetechbpa.com` and `poii.cetechbpa.com` (Cloudflare's DNS for the `cetechbpa.com` zone) at the new server. There are no AAAA records today. If the Dokploy panel's address is a name on the old server, move it too. Until the records move, Traefik cannot get its Let's Encrypt certificates, because the default HTTP challenge calls the name on port 80. Let's Encrypt allows 5 identical certificates a week: do not delete and add domains again and again. For a planned move, lower the records' time to live a day before, and move them only after the final backup is restored.
   Check: `nslookup poii-staging.cetechbpa.com 1.1.1.1` and the same with `8.8.8.8` answer with the new address (with the proxy off). `openssl s_client -connect poii-staging.cetechbpa.com:443 -servername poii-staging.cetechbpa.com </dev/null 2>/dev/null | openssl x509 -noout -issuer -dates` shows Let's Encrypt and a `notBefore` of today. The health checks of §4 step 5 pass without `--resolve`.
2. **[Owner] Cloudflare, only if the proxy was on** ([cloudflare.md](cloudflare.md)). The server's half went with the old server: the DNS token in Traefik's environment and the `cloudflare-dns` resolver (Part A, steps 2 and 3), the origin-pull certificate and TLS option (Part B, steps 7 and 8), and POII's origin-pull labels, one per router of the host (step 15), whose router names are new on a new Dokploy (step 10). Cloudflare's half stays: SSL mode Full (strict) (step 11), authenticated origin pulls switched on (step 9), and the settings of step 12.
   - **Simplest:** switch the records to DNS only ([cloudflare.md, Switching back](cloudflare.md#switching-back) step 2), point them at the new server, and finish §5 to §7 without the proxy. Then follow cloudflare.md again: steps 2 to 4 and 6 of [Part A](cloudflare.md#part-a-certificates-that-renew-behind-the-proxy), steps 7, 8 and 10 of [Part B](cloudflare.md#part-b-authenticated-origin-pulls-prepared), steps 13 to 16 of [Part C](cloudflare.md#part-c-switch-on-the-proxy-for-staging). Make a new token first (step 1) if the old server may be compromised.
   - **If the new address must not show** while the records are DNS only, for example after an attack: do Part A steps 2 to 4 on the new server before moving the records. The DNS challenge does not need the records to point at the server. Full (strict) needs a valid certificate on the new server before Cloudflare sends it any traffic; without one, visitors get Cloudflare's error 526.
   Check: the check of each cloudflare.md step, in particular step 14 (the site answers through Cloudflare) and step 15 (a direct connection to the server is refused).
3. **[GitHub] Secrets.** Settings → Environments → `staging`: replace `DOKPLOY_TOKEN` with a new Dokploy API key, made as [staging-deploy.md, In Dokploy](staging-deploy.md#in-dokploy) step 4 says and scoped as narrowly as the new Dokploy allows. Replace `DOKPLOY_COMPOSE_ID` with the new service's id (step 6 there), and `DOKPLOY_URL` if the panel's address changed. For production, the same three secrets in both `production` and `production-gated` ([production-deploy.md, In GitHub](production-deploy.md#in-github)), with production's own key and id. The variables stay as they are while the hostnames do. Each environment's branch rule (`main` only) is a GitHub setting and has not changed.
   Check: the dry run of §7 step 1. It is the only check: nobody can read the secrets back.
4. **[Owner] Sign-in addresses.** No POII client is registered with AccessLobby today (`LIVE-ENVIRONMENT-FACTS.md`), and `compose.dokploy.yaml` does not pass the `POII_ACCESSLOBBY_*` settings. Local sign-in takes its addresses from `WEB_BASE_URL`. So with the same hostnames nothing changes here. If a hostname changes, change it in: `WEB_BASE_URL` in Dokploy; `STAGING_WEB_BASE_URL` or `PRODUCTION_WEB_BASE_URL` in GitHub; the domains (§4 step 3); DNS; the uptime monitors; the monitoring server's probes. If AccessLobby is registered by then, send a new registration request with the new callback, post-logout and back-channel addresses ([accesslobby-client-registration.md](accesslobby-client-registration.md)); the owner applies it through AccessLobby's own process.
   Check: with the same hostnames, nothing to do. With a new one, sign-in completes and lands on the new host.
5. **[Owner] The monitoring agent.** The agent on the app server went with it: Prometheus in agent mode, cAdvisor, node-exporter and one relay per POII environment (`CURRENT-WORK.md`, 2026-12-02). Set it up again with steps 5 and 6 of the Monitoring-Stack repository's README. That repository is separate and private; nothing from it belongs here. POII's side is [monitoring.md](monitoring.md) §1 and §2: the new `POII_METRICS_TOKEN` goes to the agent through that repository's own secret handling, and each relay joins its environment's `backend` network. Docker names that network after the Compose project, which Dokploy names, so the name may differ from the old server's (`docker network ls --filter name=backend`). The monitoring server accepts the agent's data by password, not by the app server's address, so the new address changes nothing there.
   Check: [monitoring.md §4](monitoring.md#4-check-that-it-works): `up{job="poii-api"}` is `1` for each environment, `poii_build_info` shows the commit it serves, and `PoiiApiDown` and `PoiiMetricsMissing` have cleared. `PoiiBackupMissing` clears after the first scheduled run (§5 step 5).
6. **[Owner] The external uptime check** ([uptime-and-disk-alert.md](uptime-and-disk-alert.md)) calls the hostnames. With the same hostnames nothing changes: it alerted while the server was away, and it turns green once DNS points at the new server. With new hostnames, change each monitor's URL (steps 3 and 4 there).
   Check: every monitor is green, and an "up" email has arrived.
7. **The heartbeat: nothing to do.** The monitoring server sends it (its always-firing `Watchdog` alert, forwarded to an outside check), not the app server, so losing the app server does not touch it.
   Check: the heartbeat check stayed green throughout. If it alerted, the monitoring server has a problem of its own, outside this runbook.

## 7. Proving it

1. **[GitHub] Dry run.** Actions → Deploy staging → Run workflow on `main`, with `source_sha` the newest `main` commit that has published images (normally the head of `main`) and `dry_run` ticked, while `POII_STAGING_ENABLED` is still off. This is [staging-deploy.md, First switch-on](staging-deploy.md#first-switch-on) step 3. That commit's release artifact must be younger than 90 days.
   Check: a green run whose summary lists the current and target values of `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA`; the `deploy` job ran in the `staging` environment.
2. **[GitHub] A real deploy.** Set `POII_STAGING_ENABLED=true`, then run the workflow again without `dry_run`, or wait for the next merge. Staging moves from the restored images to the head of `main` by the normal path, migrations included. If they are the same commit, it is deployed again; that is allowed.
   Check: the Dokploy deployment ends `done`, `/health/ready` reports the new SHA, the run's smoke step passed, and the run uploaded a manifest artifact.
3. **Smoke checks.** The workflow's smoke step is the proof: live, ready, the web root, an unknown route, no HTTP/3 offer from the server. To run it by hand from any computer with bash, curl and node: `POII_WEB_BASE_URL=https://poii-staging.cetechbpa.com POII_EXPECTED_SHA=<sha> bash infra/scripts/staging-smoke.sh check`.
   Check: it ends with "All staging smoke checks passed". The Playwright core-journey smoke is skipped with its printed reason, as on every deploy.
4. **[Owner] The owner signs in** in their own browser and opens Start, a few sources and records, search, Current decisions and the Backup page.
   Check: every page loads completely; a known record's evidence opens at its passage.
5. **[Owner] A manual backup.** On the Backup page, **Make a backup**, then **Download**, and keep the file on the owner's computer. Then press the schedule's **Run now** once more.
   Check: `zcat <downloaded file> | tail -n 1` shows the trailer with the restored counts; `/health/version` shows `backup.lastStatus` `succeeded` and `backup.lastTarget` `s3`.
6. **Production, only if it existed** (§4 step 6), after steps 1 to 5 passed on staging. [production-deploy.md](production-deploy.md) describes a first activation, not a rebuild. What applies:
   1. Production's own data restored as in §5, from production's prefix and with its own counts.
   2. **The owner's phrase.** ADR-0013 and the release policy require `POII PRODUCTION ACTIVATION APPROVED` for the first activation. Neither says whether a rebuilt production counts as a new one. Until the owner decides otherwise, treat it as one: the owner gives the phrase in chat, and it is recorded in `CURRENT-WORK.md` with its date.
   3. **Dry run.** Actions → Deploy production → Run workflow on `main`, with the source production last served (its newest production manifest) and `dry_run` ticked, as in [first activation](production-deploy.md#first-activation) step 4. A manual run for the source production already runs is always gated (ADR-0013, "Same source again"), so the owner approves it in `production-gated`. If that source's staging manifest artifact has expired (90 days), use the source staging serves now: a normal gated promotion.
      Check: a green run in `production-gated`, without "does not have the WEB_BASE_URL expected for this environment".
   4. Set `POII_PRODUCTION_ENABLED=true` and run the workflow again without `dry_run`; the owner approves it.
      Check: the Dokploy deployment ends `done`, `https://poii.cetechbpa.com/health/ready` reports the SHA, every smoke check passed, and the manifest says `promotionClass: gated`.
   5. The owner signs in on production, `POII_OWNER_BOOTSTRAP_PASSWORD` is removed from production's environment ([first activation](production-deploy.md#first-activation) step 7), and a manual backup is made as in step 5.
      Check: as in steps 4 and 5, on the production host.

## 8. Afterwards

1. **[Owner] Change every secret the old server held**, if it may be compromised. After a planned move it does no harm either.
   - `POII_SESSION_SECRET` and `POSTGRES_PASSWORD` of each environment: already new if §4 was followed.
   - `POII_METRICS_TOKEN`: new, in POII's environment and in the monitoring agent's settings.
   - The Dokploy API keys: new on the new Dokploy. If the old Dokploy still runs, delete its keys there.
   - The AI provider keys in Dokploy (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`): revoke the old keys in the providers' consoles and put new ones in Dokploy, with the same spending limits as before ([owner setup](owner-setup.md) §3 and §4).
   - The bucket key (`POII_BACKUP_S3_ACCESS_KEY`, `POII_BACKUP_S3_SECRET_KEY`): delete the old key in B2.
   - The GHCR pull token and, if it was used, the Cloudflare DNS token: revoke or roll the old ones.
   - The Dokploy admin password, if the same one is used anywhere else.
   Not needed: the age private key, which was never on the server (the server held only the public key), and the GitHub App's key, which never was either.
   Check: each old key shows as deleted or revoked in its own console, and the new ones work: the dry run, the scheduled backup, `up` in monitoring, and an AI preview if AI is on.
2. **[POII] Record the rebuild through a pull request.** In `LIVE-ENVIRONMENT-FACTS.md`: the date and the reason, the backup restored (object key, its SHA-256, counts, its time), the window of data lost, and per environment the digests, the SHA that `/health/ready` reports and the run links. In `CURRENT-WORK.md`: what was run and what was not, and how long each part took (§9). Nothing that file's first paragraph rules out: no keys, tokens, Dokploy ids or bucket credentials. The new manifests go under `infra/releases/` in a gated pull request of their own, as after every deploy.
   Check: the pull request is merged.
3. **[Owner] The old server.** Delete it only after the new one has run for a day: its scheduled backup succeeded, the monitors stayed green, and the owner has worked on it. After a compromise, decide first whether its disk is kept for examination; until it is deleted, it stays cut off.
   Check: the old server is gone from the provider's console, and nothing alerts.

## 9. Time and practice

This has never been rehearsed. The times below are rough guesses from the linked runbooks. The restore drill takes about 20 s on a developer machine; downloading, decrypting and uploading a real backup take longer, and grow with the workspace. At release one's size (2,000 sources, 1 GB of text with its originals) the backup file is about 1 GB, and on a development machine decrypting it took 79 s and the restore about 44 min, 40.6 of them the restore job ([backup-and-restore-drill.md §9](backup-and-restore-drill.md#9-drill-at-real-size)); staging's database has one CPU, so expect it to be slower there.

| Part | Rough time | What it waits on |
| --- | --- | --- |
| Decide and gather (§2) | 30–60 min | finding every setting |
| Server, Docker, Dokploy, Traefik (§3) | 1–2 h | the provider; the Dokploy install |
| Staging service and first start (§4) | 45 min | pulling the images |
| DNS and certificates (§6 step 1) | 5 min to a few hours | the records' time to live |
| The data (§5) | 30–60 min today; at 1 GB of text about 45 min on a development machine plus the download, longer on staging | download, decrypt, upload; at size, the restore job (mostly indexing the texts for search) |
| GitHub secrets, dry run, real deploy, smoke (§6 step 3, §7 steps 1–3) | 30–45 min | one workflow run, about 10 min |
| Monitoring agent and uptime check (§6 steps 5–6) | about 1 h | the monitoring repository's steps |
| Cloudflare again, if the proxy was on (§6 step 2) | 1–2 h, then days before the proxy goes on again | cloudflare.md's own waits |
| Production, if it existed (§4 step 6, §7 step 6) | 1–2 h | the owner's phrase and approval |

Staging with its data could be back in about half a day; with production, Cloudflare and monitoring, about a working day.

What makes a rebuild shorter, or possible at all, if done now:

- Get the scheduled off-server backups running and do the first real drill ([backup-and-restore-drill.md §7](backup-and-restore-drill.md#7-encrypted-backups-off-the-server-the-owners-steps)). Until then, make a backup on the Backup page and download it after every working session.
- Keep a copy of each environment's settings (the lines of its Environment tab) in the password manager, and update it when one changes. Most values can be made new, but the copy saves time.
- Record the server's size, its Linux release and its Dokploy version (not its secrets) in `LIVE-ENVIRONMENT-FACTS.md`.
- **A dry rehearsal on a throwaway server, once production exists.** Rebuild staging there with this runbook, under a throwaway hostname, from a copy of staging's newest backup, and time each part. Deploy it from the Dokploy panel only: the GitHub secrets stay pointed at the real server, and the rehearsal gets no backup schedule on the real bucket prefix. Then delete the server, record the times in `CURRENT-WORK.md`, and correct this runbook wherever it was wrong.

## Not confirmed from this repository

- Dokploy: the install command, the old server's Dokploy version, and the menus for the panel's HTTPS address and for registry credentials. The nearest instructions are [staging-deploy.md, In Dokploy](staging-deploy.md#in-dokploy) and [owner setup](owner-setup.md) §5.
- How the old Compose service reached this repository, and which firewall the old server used.
- Whether a rebuilt production needs the activation phrase again: the owner's decision (§7 step 6).
- Whether the owner keeps copies of the Dokploy environment values.
