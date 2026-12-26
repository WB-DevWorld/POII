# Staging deploy

How `.github/workflows/deploy-staging.yml` puts a published digest on staging (release policy steps 1–3), what the owner has to set up first, and what to do when it fails. Decisions behind it: [ADR-0010](../adr/0010-staging-deploy-mechanics.md).

**Status: in use since 2026-11-24.** Staging runs on Dokploy and every successful publish run on `main` deploys to it (`LIVE-ENVIRONMENT-FACTS.md`, 2026-11-24 and 2026-11-25). The dry run, the deploy, the wait and the smoke have run against the real Dokploy. The rules for [overlapping merges](#overlapping-merges), added on 2026-12-01, deployed the built commit for two overlapping merges that same day. Not yet run for real: a rollback, a "Skipped" or "Refused" outcome of those rules, and anything else in [When it fails](#when-it-fails) beyond a failed smoke step and a refused gate. The Dokploy calls are based on its documentation and source code as read on 2026-10-10 (see [Dokploy API used](#dokploy-api-used)).

## What happens on merge

Since 2026-11-24 the repository variable `POII_STAGING_ENABLED` is `true`, so every merge to `main` ends in a staging deploy of that commit. While the variable is not `true`, nothing happens: the workflow starts after every successful `Publish immutable images` run on `main`, but its first job stops with a step summary saying staging deploys are switched off, until the **repository variable** `POII_STAGING_ENABLED` is `true`. The `deploy` job, which is the only job that uses the `staging` environment and its secrets, is skipped. No Dokploy request is made. The only exception is a manual dispatch with `dry_run`, which reads Dokploy and changes nothing.

## What one run does

1. **Gate** (no secrets). Checks `POII_STAGING_ENABLED`, then runs `infra/scripts/staging-release.mjs resolve` (tests: `staging-release.test.mjs`). Finds the release to deploy:
   - after a publish run: the run's single unexpired artifact `poii-release-<sha>`. If the publish run has none (its images job was skipped), the run ends as a no-op.
   - manual dispatch from `main` with `source_sha` (40 lowercase hex): the newest unexpired artifact of that name. Artifacts are kept 90 days; older SHAs cannot be redeployed this way (use the rollback runbook instead).
   - Either way the producing run must be a successful `main` run of `.github/workflows/publish.yml` in this repository.

   The commit deployed is the one the artifact names, not the commit GitHub labels the publish run with (see [Overlapping merges](#overlapping-merges)). Before it is accepted:
   - a successful CI run on `main` must exist for exactly that commit, started by a push or a dispatch in this repository (the runs `publish.yml` builds from);
   - the commit must be on `main`, and the publish run's own commit must be that commit or a later one;
   - **never backwards:** no later `main` commit may already have published images, and `main` may be at most 30 commits past it. Otherwise a later commit's deploy replaces this one: after a publish run the gate ends as a no-op with "Skipped: …" in its summary; a manual dispatch is refused. A dry run only notes it.
2. **Deploy job** in the `staging` environment, concurrency group `deploy-staging`, `cancel-in-progress: false`: one deploy at a time. A newer run waiting for the group replaces an older one that is still waiting (GitHub keeps one pending run); a running deploy is never cancelled. Because of that replacement, the gate skips a commit that a later published commit replaces before it reaches the group: otherwise a late run for an older commit could push out the waiting deploy of a newer one.
3. Checks the secrets and variables exist (names only; values are never printed).
4. **Recheck inside the group**, before anything is downloaded or Dokploy is touched (`staging-release.mjs recheck`). The gate may have looked many minutes earlier, while another deploy held the group. The commit must still be on `main`; if a later `main` commit has been published since, or staging already serves a later commit (the `version` that `GET <API health base>/health/live` reports), this run deploys nothing. After a publish run that is a skip: the job succeeds, every later step is skipped, no manifest is written, and `Deploy production` finds nothing to promote. A manual dispatch is refused. Staging serving this same commit is not a reason to stop (a re-run after a failure deploys it again). If staging cannot be read (down, an error page), only the published releases decide. If staging reports a commit that is neither earlier nor later than this one on `main`, or one GitHub does not know, the run stops for a person to look. The run still appears as a deployment to `staging` in GitHub's environment list; its summary says nothing was deployed.
5. Downloads the artifact, parses `release.txt`, requires `Source:` to equal the SHA and both image references to match `ghcr.io/wb-devworld/poii-{api,web}@sha256:<64 hex>`. Cross-checks that the GHCR tags `sha-<sha>` currently point at the same digests (`docker buildx imagetools inspect`, logged in with the job's `GITHUB_TOKEN`, `packages: read`). A mismatch fails the run.
6. `infra/scripts/dokploy-deploy.mjs`:
   1. reads the Compose service (`compose.one`) and masks every value of its environment except the three it manages;
   2. replaces exactly `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` in the environment, keeping every other line byte for byte (a managed key defined twice stops the run; a missing one is appended);
   3. writes it back (`compose.update`), reads the service again and requires `env` to be stored exactly as sent and every other field (except timestamps and status) to be unchanged;
   4. starts a deployment (`compose.deploy`) with a unique title `POII staging <sha> run <run id>.<attempt>`;
   5. polls `deployment.allByCompose` for the new deployment with that title (or, with a warning, the single new deployment if Dokploy did not keep the title) until it is `done` (success), `error` or `cancelled` (failure), with a 20-minute limit. On timeout it fails **without cancelling** anything in Dokploy: a running migration is never cancelled.
   The previous `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` are printed and kept as step outputs for the failure summary.
7. `staging-smoke.sh wait`: polls `GET <API health base>/health/ready` every 10 s until it answers 200 with `status: ready` and `version` equal to the SHA; hard limit 10 minutes.
8. `staging-smoke.sh check`: `/health/live` 200 `ok` with the SHA, `/health/ready` 200 `ready` with the SHA, the web root answers 200 or redirects to `/signin` on the same host and that page answers 200, an unknown path answers 404 or redirects to `/signin` on the same host (an instance that requires sign-in redirects every signed-out request, so it reveals no route). The origin must not offer HTTP/3: an `Alt-Svc` response header that names `h3` fails the check (see step 7 of the Dokploy setup below), unless the answer came through Cloudflare's proxy (a `server: cloudflare` and a `cf-ray` header) and the offer is for the same host on port 443. Behind the proxy the browser speaks HTTP/3 only to Cloudflare, which reaches the server over TCP (`docs/runbooks/cloudflare.md`). The Playwright core-journey smoke is **skipped with a printed reason**: staging requires sign-in, and no credential for an automated browser is approved. The hook is `run_core_journey_smoke` in the script, switched by the staging variable `POII_STAGING_E2E_AUTH`; setting it today fails the smoke on purpose, because `apps/web/playwright.config.ts` can only start local servers.
9. Writes the release manifest (format in `infra/releases/README.md`) to the step summary and as the artifact `poii-staging-manifest-<sha>-<attempt>` (kept 90 days). The file name is `staging-<UTC yyyymmddThhmmssZ>-<sha12>.json`; `previous` is the newest `infra/releases/staging-*.json` on `main` at run time, or `null`.

Production promotion is not in this workflow; it is `deploy-production.yml` ([production-deploy.md](production-deploy.md)), which starts from this workflow's manifest artifact. Permissions: `contents: read`, `packages: read`, `actions: read`.

**Dry run.** A manual dispatch with `dry_run: true` reads the Compose service and its deployments, validates the token, the compose id and the response shapes, and prints which of the three variables would change. It changes nothing and skips steps 7–9. The gate and the recheck still check the release; their "never backwards" rules only add a note, because nothing changes. It is allowed while `POII_STAGING_ENABLED` is off. Use it first.

### Overlapping merges

`publish.yml` runs when CI finishes on `main` and builds the commit CI ran for (`github.event.workflow_run.head_sha`). GitHub labels the publish run itself, and so its artifact's `workflow_run.head_sha`, with the head of `main` at the moment it starts. When the owner merges again while the previous merge is still in CI, the label is the later commit. Until 2026-12-01 the gate required the label to equal the commit the artifact names and refused otherwise ("refusing to guess"); that refused two good builds on 2026-12-01 (run 46542050050: publish labelled `00dc782` built `a6680ae`; run 46542834459: labelled `8f6d2b9` built `00dc782`).

The gate now follows the artifact, because that is the commit that was built and scanned, with a CI run of its own, and the commit `release.txt` and the GHCR `sha-<sha>` tags name. The label only has to be that commit or a later one. What keeps it safe when deploys arrive out of order:

- CI can finish out of order, so an older commit's publish can finish after a newer one's. Its deploy is skipped at the gate (a later commit has published images) or at the recheck (a later commit was published while it waited, or staging already serves one).
- GitHub keeps one waiting run per concurrency group and drops the older one when another arrives. The gate's skip keeps a late run for an older commit from reaching the group and dropping the waiting deploy of a newer one. Between the gate and the group there are only the seconds GitHub takes to start the deploy job, while a newer commit's deploy needs its own gate run first.
- If a newer deploy failed after Dokploy was changed, staging may serve that newer commit or nothing healthy. An older commit is still skipped, because the newer one is published: going back is the rollback runbook's job, not this workflow's.
- A commit that `main` has moved more than 30 commits past is not deployed automatically, so a CI re-run of an old commit never reaches staging.
- Auto-merged commits are walked one by one by `main-ci-catchup.sh` and dispatch this workflow for the head of `main` only; the same rules apply to them, as to every manual dispatch.

Seen on GitHub on 2026-12-01, right after this change was merged:

| Deploy staging run | Publish run labelled | Built and deployed | Staging before |
| --- | --- | --- | --- |
| 46639954300 | `09f0522` | `31fe436` | `91dca6d` |
| 46641422079 | `4cc363b` | `d3dc768` | `31fe436` |

Each gate summary said the publish run "is labelled `…`, the head of main when it started" and named the commit it built. Each recheck found staging on an earlier commit, so both deploys moved staging forward. A real skip or refusal has not happened yet. The mocked tests use the response shapes GitHub returned for these runs and the refused ones above.

## Owner setup (before switching it on)

These extend [owner setup §5](owner-setup.md#5-dokploy-on-the-existing-hetzner-capacity).

### In Dokploy

1. **Compose service** for staging from `compose.dokploy.yaml`, Isolated Deployment off (why: [The Compose service](#the-compose-service)), source = this repository, branch `main`. Turn **Autodeploy off** (otherwise every push to `main` would also redeploy staging outside this workflow, with whatever images the environment names). The script warns if it sees autodeploy on.
2. **Environment** of the Compose service: `POSTGRES_PASSWORD`, `POII_SESSION_SECRET`, `WEB_BASE_URL=https://<staging host>`, and initial `API_IMAGE`, `WEB_IMAGE`, `GIT_SHA` (any published pair, e.g. from the latest publish run summary). The workflow only ever changes those last three. Memory and CPU limits need no entry: the defaults in [The Compose service](#the-compose-service) apply unless a variable listed there is set. Backups add `POII_BACKUP_TARGET`, `POII_BACKUP_S3_*` and `POII_BACKUP_AGE_RECIPIENTS` (the owner's age public key), which the `api` service passes into its container ([backup-and-restore-drill.md](backup-and-restore-drill.md) §4 and §7).
3. **Domains** (Compose service → Domains):
   - `<staging host>`, path `/`, service `web`, container port `3000`, HTTPS (Let's Encrypt).
   - `<staging host>`, path `/health`, service `api`, container port `3001`, HTTPS, **Strip Path: disabled** (the API expects the `/health` prefix). Dokploy turns this into the Traefik rule ``Host(`<staging host>`) && PathPrefix(`/health`)``, which outranks the plain host rule because Traefik prefers longer rules. Only the API's `/health/live` and `/health/ready` become reachable from outside; the rest of the API stays internal. The web app has no `/health` route, so nothing is shadowed.
   - Alternative, not recommended: a separate API hostname with path `/`. It would publish the whole API, which today has no authentication of its own. If chosen anyway, set the staging variable `STAGING_API_BASE_URL` to that origin.
   - Only once the connector is switched on: its paths, the same way as `/health` ([The connector](#the-connector)).
4. **API key** (profile → API/CLI). Generate it as a Dokploy member that can only see the POII project and may read and update the Compose service and create deployments. Which permissions Dokploy actually checks, and whose rights a key carries, are listed with their sources and confidence under [Dokploy API used](#dokploy-api-used); confirm them when the key is created. If the member permissions cannot be narrowed that far on this installation, say so before using an admin key.
5. **GHCR pull credentials** as in owner setup §5.4.
6. **The compose id**: open the staging Compose service in the Dokploy panel; the id is the last segment of the page URL (or `composeId` in `GET /api/project.all`).
7. **HTTP/3 off in Traefik** (once per Dokploy server, not per service). Dokploy's Traefik enables HTTP/3 on its HTTPS entry point by default and advertises it with an `Alt-Svc: h3` header. On the staging server this made a signed-in browser session stall for a minute at a time (`LIVE-ENVIRONMENT-FACTS.md`, 2026-11-25). In Dokploy open Traefik File System, the file `traefik.yml`, Unlock, remove the two lines `http3:` and `advertisedPort: 443` under `entryPoints.websecure`, Update; then Settings → Web Server → Traefik → Reload. Check: `curl -sI https://<staging host>/signin` shows no `Alt-Svc` header; `staging-smoke.sh check` fails every deploy while the server itself offers HTTP/3 (an offer made by Cloudflare's proxy passes; the repository variable `POII_STAGING_ALLOW_HTTP3=true` switches that check off, for a server where HTTP/3 is proven to work). The setting lives on the server and applies to every application behind that Traefik; a new server or a Dokploy reinstall brings the default back. The alternative, not tried here, is to make UDP 443 really reachable.

**Blocker to resolve first.** With a non-loopback `WEB_BASE_URL` the API refuses to start under the local-owner identity unless `POII_ALLOW_LOCAL_OWNER_REMOTE=true` (ADR-0004, `apps/api/src/adapters/local-owner.identity.ts`). Until local sign-in (#14) ships, a staging deploy therefore either never becomes ready (step 7 times out) or, with that flag set, exposes an unauthenticated owner workspace on a public hostname. That is the owner's decision; see the open question in the PR.

### In GitHub (Settings → Secrets and variables, and Settings → Environments → `staging`)

| Where | Name | Value |
|---|---|---|
| Repository variable | `POII_STAGING_ENABLED` | `true` to switch deploys on; anything else (or unset) keeps the workflow a no-op |
| `staging` environment secret | `DOKPLOY_URL` | Dokploy panel origin, `https://…` (a trailing `/api` is accepted). Plain `http` is refused. |
| `staging` environment secret | `DOKPLOY_TOKEN` | the Dokploy API key |
| `staging` environment secret | `DOKPLOY_COMPOSE_ID` | the staging Compose service id |
| `staging` environment variable | `STAGING_WEB_BASE_URL` | `https://<staging host>` (origin only, no path) |
| `staging` environment variable | `STAGING_API_BASE_URL` | optional; only if the API health is not routed on the web host |
| `staging` environment variable | `POII_STAGING_E2E_AUTH` | leave unset until a staging sign-in method is approved |

The staging hostname is not a secret: it appears in the logs and summary of this public repository the first time the workflow runs (environment URL, smoke output).

### First switch-on

1. **Prerequisite: lock the `staging` environment to `main`.** Settings → Environments → `staging` → Deployment branches and tags → **Selected branches and tags**, with exactly one rule, `main`. No required reviewers (staging deploys are automatic). This is what keeps the Dokploy secrets away from other branches. The branch check inside the workflow is not a substitute: a workflow dispatched from another branch runs that branch's copy of the file, which could drop the check.
2. Set the secrets and variables above, leave `POII_STAGING_ENABLED` unset.
3. Actions → Deploy staging → Run workflow on `main` with the latest published SHA and `dry_run` ticked. Expect a green run whose summary lists the current and target values of the three variables. Confirm on the run page that the `deploy` job ran under the `staging` environment (it is listed as a deployment to `staging`); if it did not, the secrets were not available and the branch rule needs checking.
4. Set `POII_STAGING_ENABLED=true`, then either run it again without `dry_run` or wait for the next published `main` commit. From then on every published `main` commit deploys to staging.

## The Compose service

What `compose.dokploy.yaml` runs in each environment (ADR-0015 §8, Security). `infra/scripts/check_compose.py` checks every point below in CI (tests: `infra/scripts/check-compose.test.mjs`).

| Service | When it runs | User | Memory limit (variable, default) | CPU limit (variable, default) |
|---|---|---|---|---|
| `db` | always | the PostgreSQL image's own (its entry point starts as root and runs the server as `postgres`) | `POII_DB_MEMORY_LIMIT`, `1g`; shared memory `POII_DB_SHM_SIZE`, `256m` | `POII_DB_CPUS`, `1.0` |
| `storage-init` | once per deploy, before `api` | root, no network, only the `CHOWN` and `DAC_OVERRIDE` capabilities | `POII_JOB_MEMORY_LIMIT`, `256m` | `POII_JOB_CPUS`, `0.5` |
| `migrate` | once per deploy, before `api` | `node` (uid 1000), from the API image | `POII_JOB_MEMORY_LIMIT`, `256m` | `POII_JOB_CPUS`, `0.5` |
| `api` | always | `node` (uid 1000) | `POII_API_MEMORY_LIMIT`, `1g` | `POII_API_CPUS`, `1.0` |
| `web` | always | `node` (uid 1000) | `POII_WEB_MEMORY_LIMIT`, `768m` | `POII_WEB_CPUS`, `1.0` |

**Limits.** The defaults need no setting; to change one, add the variable to the environment of the Compose service in Dokploy and redeploy. Memory is written like `512m`, `1g` or `1536m`; CPU as a number of cores, like `0.5` or `2`. Docker refuses to start a container whose CPU limit is above the server's number of cores, so the defaults stay at one core or less. Together the long-running services of one environment may use 2.75 GB (staging and production: 5.5 GB). Dokploy runs a Compose service of type Docker Compose with `docker compose up`, which enforces `mem_limit`, `cpus` and `shm_size`; the Stack type (Docker Swarm) would ignore them, so keep the type Docker Compose. To see them on the server: `docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}}' <container>`. A container that goes over its memory limit is stopped by the kernel and started again (`docker inspect` then shows `"OOMKilled": true`). Node takes about half of its container's limit as heap (measured with the API image: 560 MiB at `1g`, 432 MiB at `768m`, 259 MiB at `512m`). `web` gets `768m` rather than `512m` because restore and conversation import hold an uploaded file of up to 64 MB as text, parsed and serialised again in one server action. PostgreSQL's parallel queries use `/dev/shm`, which Docker sizes at 64 MB unless told otherwise; what it uses there counts against the memory limit.

**Restart.** `db`, `api` and `web` have `restart: always`; `storage-init` and `migrate` run once per deploy and never restart.

- **Why not `unless-stopped`.** When Docker alone crashes, the containers live on. Docker stops them when it comes back and notes each one as stopped by hand, so `unless-stopped` leaves them down until somebody starts them. This took down most apps on another server on 2026-12-24. After a power cut or an orderly restart of Docker, both settings bring them back.
- **A container you stopped by hand comes back** the next time Docker or the server restarts, for example after a system update. To keep POII down for longer, switch the restart off for the container as well, on the server: `docker update --restart no <container> && docker stop <container>`. Undo it with `docker update --restart always <container> && docker start <container>`; the next deploy with a new image also sets it back for `api` and `web`, not for `db`.
- **During a restore** ([rollback-and-restore.md](rollback-and-restore.md) §2) `web`, and for a while `api`, are stopped on purpose: use the same commands there, so that a Docker restart doesn't start them half way, and switch the restart on again afterwards.
- **Order after a crash:** Docker starts all three at once and doesn't wait for the database, so `api` can fail its first tries until the database answers.

**Logs.** Every container keeps at most five log files of 20 MB, so one environment's three long-running services keep 300 MB at most. The oldest lines are dropped first. A new container starts with an empty log, and every release makes new `api` and `web` containers: copy lines you still need before you deploy. To see the setting on the server: `docker inspect -f '{{json .HostConfig.LogConfig}}' <container>`. The first deploy after the log limit and the restart setting were added also makes a new `db` container, because Compose replaces a container whose settings changed. The data stays in `poii_data`, but the database is away for some seconds and its old log goes with the old container.

**Normal user and the storage volume.** Both app images run as the image's user `node` (uid 1000); their code stays owned by root, and the only place the API writes is `/data/storage` (the `poii_storage` volume). The web server writes nothing while it runs: every route is rendered on demand. A volume created while the images still ran as root holds root-owned files, and Docker never re-owns an existing volume, so `storage-init` runs before `api` on every deploy, with the API image (nothing new to pull), and gives every file and directory not yet owned by uid 1000 to it (`find /data/storage ( ! -user 1000 -o ! -group 1000 ) -exec chown -h 1000:1000 {} +`). The first deploy after the change re-owns everything; later ones find nothing to do. `api` starts only if it succeeded. A new volume starts with the right owner, because the API image creates `/data/storage` as `node`. Rolling back to an image built before the change runs that image as root again; the next deploy re-owns whatever it wrote. A Dokploy schedule that runs `node dist/backup-cli.js` in the `api` container runs as `node` too: an `s3` target writes nothing on the server; a `local` target must be a directory under `/data/storage`.

**Names and networks: keep Isolated Deployment off.** What Dokploy does to the file (its source on the `canary` branch, read on 2026-11-30: [utils/docker/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/domain.ts), [collision/root-network.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/collision/root-network.ts); [docs](https://docs.dokploy.com/docs/core/docker-compose/domains)):

- **Off:** every service that has a domain (`web`, and `api` for `/health`) also joins the shared network `dokploy-network` and the project's `default` network; its own networks are kept. `db`, `migrate` and `storage-init` stay where the file puts them. Every Compose app on the server whose services have domains is on `dokploy-network`, under its own service names, and Docker may answer a name from that shared network instead of the private one (in the local test below it did, every time). With the previous file, `api` and `web` looked up the plain names `db` and `api`, so they could reach another app's container of that name, including the other POII environment's `api` once production runs on the same server.
- **On:** Dokploy adds a network named after the Compose service to every service, `db` and `migrate` included, and connects Traefik to it. The database would then share a network with Traefik that is not internal.

So the setting stays off, and the services find each other only through aliases that exist on the internal `backend` network alone: `poii-db-internal` (in both `DATABASE_URL`s) and `poii-api-internal` (`API_INTERNAL_URL`, and the default `POII_API_BASE_URL`). Nothing POII looks up depends on `dokploy-network`. Checked locally on 2026-11-30 with a decoy container answering to `api` and `db` on a network joined the way Dokploy joins `dokploy-network`: with the previous file the API resolved `db` to the decoy only and `web` reached the decoy for `api` in 4 of 6 requests; with this file every lookup and request reached POII's own containers. One thing remains: Compose still registers `web` and `api` under those plain names on `dokploy-network`, so another app on the server that looks up `api` or `web` can reach POII's containers. POII no longer depends on those names; the fix for such an app is on its side (unique names, or Isolated Deployment for that app). To check on the server: `docker exec <web container> node -e "require('dns').promises.lookup('poii-api-internal',{all:true}).then(a=>console.log(a))"` prints exactly one address, the `api` container's on the backend network.

## The connector

The connector lets claude.ai or ChatGPT reach POII as a remote MCP server after a person allows it (ADR-0015 §13; what it does and every path: [`docs/api.md`, "Connector"](../api.md#connector-adr-0015-13)). It is **off** until the owner switches it on. `compose.dokploy.yaml` passes its settings to `api` alone, off and with registration closed by default (`check_compose.py` fails the build otherwise); the public routes are Dokploy domains, as for `/health`. Switching it on needs no new image and no PR. Staging must already run local sign-in (`POII_IDENTITY_ADAPTER=local-signin`).

1. **[Dokploy] Environment** of the Compose service. Add both in the same save, then Deploy:

   ```
   POII_CONNECTOR_ENABLED=true
   POII_API_BASE_URL=https://<staging host>
   ```

   `POII_API_BASE_URL` is the same origin as `WEB_BASE_URL`: https, no path, no trailing slash. With the connector on, the API refuses to start under local-owner or without an https `POII_API_BASE_URL`, and staging then stays down until it is fixed. Optional, each empty or unset keeps the API's default: `POII_CONNECTOR_ACCESS_TOKEN_MINUTES` (15), `POII_CONNECTOR_REFRESH_TOKEN_DAYS` (30), `POII_CONNECTOR_RATE_LIMIT_PER_MINUTE` (60). `POII_CONNECTOR_OPEN_REGISTRATION` stays `false` unless the owner decides otherwise (step 5).
2. **[Dokploy] Domains**, one per path. Each: host `<staging host>`, service `api`, container port `3001`, HTTPS, **Strip Path: disabled**, exactly like the `/health` domain (the same certificate provider too: after [cloudflare.md](cloudflare.md) step 4, Custom with `cloudflare-dns`). Dokploy turns each into ``Host(`<staging host>`) && PathPrefix(`<path>`)``, which outranks the web app's `/`; the web app has no route under any of them. Each is also a Traefik router of its own, which matters behind Cloudflare (step 3).

   | Path | Who calls it |
   |---|---|
   | `/v1/mcp` | the assistant's server: the MCP endpoint |
   | `/v1/auth/oauth2/authorize` | the person's browser: starts sign-in and consent, then goes on to the web app's `/connector/authorize` |
   | `/v1/auth/oauth2/token` | the assistant's server: exchanges the code, refreshes |
   | `/v1/auth/oauth2/revoke` | the assistant's server: revokes a token |
   | `/.well-known/oauth-protected-resource` | discovery; covers `…/oauth-protected-resource/v1/mcp` too |
   | `/.well-known/oauth-authorization-server` | discovery; covers `…/oauth-authorization-server/v1/auth` |
   | `/v1/auth/oauth2/register` | only while `POII_CONNECTOR_OPEN_REGISTRATION=true` |

   Do not route `/v1/auth` or `/v1` as a whole: sign-in, sessions and the rest of the API stay reachable only through the web app. `/v1/connector/…` stays internal too; the web app's consent page and its Assistants page call it. A domain added while the connector is off answers the API's `404`, which is harmless. Then Deploy; if authenticated origin pulls are on, do step 3 before this Deploy.
3. **[Dokploy] Only if authenticated origin pulls are already on** ([cloudflare.md](cloudflare.md) step 15 done; otherwise skip this, and that runbook's steps 10 and 15 cover these routers when their turn comes). Traefik keeps origin pulls for the host only while every router of the host names the option, so each new domain needs its label in the same Deploy that brings the domain in:
   1. Staging Compose service → Preview Compose: under `api`, the name of each new router, `traefik.http.routers.<name>.rule` with the new path, `<name>` ending in `-websecure` ([cloudflare.md](cloudflare.md) step 10).
   2. Environment: one line per new router, each in a free slot (`POII_TRAEFIK_API_LABEL_2` to `POII_TRAEFIK_API_LABEL_8`; `/health` already holds one):

      ```
      POII_TRAEFIK_API_LABEL_2=traefik.http.routers.<router of /v1/mcp>.tls.options=poii-origin-pull@file
      ```

      and so on for each new path. Then Deploy, once, for the domains and their labels together.
   3. Check: the `curl` loop of [cloudflare.md](cloudflare.md) step 15 prints `000` on every line, the connector's paths included. A number on any line means a router lacks its label and the whole host takes direct connections again: fix it before anything else.
4. **Check**, from any computer, with no sign-in:

   ```
   curl -s https://<staging host>/.well-known/oauth-protected-resource/v1/mcp
   curl -s https://<staging host>/.well-known/oauth-authorization-server/v1/auth
   curl -si -X POST https://<staging host>/v1/mcp
   ```

   The first answers JSON with `"resource":"https://<staging host>/v1/mcp"` and `"authorization_servers":["https://<staging host>/v1/auth"]`. The second names `"issuer":"https://<staging host>/v1/auth"` and authorize, token and revocation endpoints on the same host. The third answers `401` with the header `www-authenticate: Bearer resource_metadata="https://<staging host>/.well-known/oauth-protected-resource/v1/mcp", scope="read propose"`. A redirect to `/signin` or an HTML page means that path still reaches the web app (its domain is missing or mistyped); a JSON `404` with `"error":"not_found"` means the API answered but the connector is off.
5. **Registering an assistant**, in POII itself: signed in as the owner, open **Assistants** in the menu (`/settings/connector`; the menu offers it only while the connector is on). Register the assistant with its name and the callback URL it uses (the form lists the known ones; also `docs/api.md`, "Exposing it"). The page then shows its client ID once, and a secret only if "Give it a client secret as well" was ticked (copy it then: it is not shown again). In the assistant, add a custom connector with the address the page shows (`https://<staging host>/v1/mcp`) and that client ID; when it connects, POII asks the owner to sign in and allow it, and the connection is listed on the same page, where it can be revoked or the assistant disabled. Registration stays closed (`POII_CONNECTOR_OPEN_REGISTRATION=false`). Opening it is still possible, for an assistant that can only register itself: `true` with the `register` domain (and its label as in step 3 if origin pulls are on), then back to `false`; a client already registered keeps working; anyone can register a client while it is open, but only a person holding `manage_connectors` can allow one; POII's tests cover only that it is closed by default, not a real assistant registering itself.
6. **Switching it off:** `POII_CONNECTOR_ENABLED=false` (or remove it), Deploy. Every connector path then answers `404`, so every connection stops at once; connections and registered clients stay in the database for the next switch-on. `POII_API_BASE_URL` can be removed again (back to the internal default); the domains can stay, with their labels. A domain deleted has its label slot cleared in the same Deploy.

**Behind Cloudflare later** ([cloudflare.md](cloudflare.md)): every Dokploy domain is a Traefik router of its own, and Traefik applies a TLS option to a host only when every router of that host names it. When one does not, the host falls back to Traefik's default options and the server accepts direct connections again, with nothing visibly broken. So authenticated origin pulls (that runbook's step 15) take one label per router: `POII_TRAEFIK_WEB_LABEL` for `web`, and on `api` one of the eight slots `POII_TRAEFIK_API_LABEL`, `POII_TRAEFIK_API_LABEL_2` … `POII_TRAEFIK_API_LABEL_8` per domain (`/health` and up to seven connector paths). `compose.dokploy.yaml` renders each unset slot as an inert label, and `check_compose.py` allows nothing in a slot but the origin-pull option. The order does not matter: with the connector on first, cloudflare.md steps 10 and 15 list all the routers; with origin pulls on first, step 3 above adds the new ones. Either way, the proof is cloudflare.md step 15's `curl` loop, which asks every path, the connector's included, without Cloudflare's certificate and must get no answer on any. The proxy must also not cache these paths, nor block Anthropic's or OpenAI's servers on them, discovery included.

## Saving chats from connected tools

POII can save chats from Claude Code, Claude and ChatGPT while they happen (ADR-0026; routes and limits: [`docs/api.md`](../api.md)). It is **off** until the owner switches it on, and switching it on needs no new image and no PR. Claude Code sends to one public path of its own; Claude and ChatGPT save through the connector, so they need the section above first.

1. **[Dokploy] Environment** of the Compose service: `POII_CAPTURE_ENABLED=true`. Optional, each empty or unset keeps the API's default: `POII_CAPTURE_MAX_MESSAGE_CHARS` (200000), `POII_CAPTURE_MAX_CHAT_CHARS` (5000000), `POII_CAPTURE_RATE_LIMIT_PER_MINUTE` (120).
2. **[Dokploy] Domains**, for Claude Code: host `<staging host>`, path `/v1/captures/messages`, service `api`, container port `3001`, HTTPS, **Strip Path: disabled**, exactly like the `/health` domain. Route nothing else of `/v1/captures`: the rest is for the signed-in owner, through the web app. If authenticated origin pulls are on, the new router needs its label in the same Deploy ("The connector", step 3); with six connector paths and `/health`, it takes the last of the eight slots. Then Deploy.
3. **Check**, from any computer, with no sign-in:

   ```
   curl -si -X POST https://<staging host>/v1/captures/messages -H 'content-type: application/json' -d '{}'
   ```

   It answers `401` with a JSON body. A redirect to `/signin` means the path still reaches the web app; a JSON `404` means saving is off.
4. **Connect Claude Code**, in POII itself: signed in as the owner, open **Assistants**, choose whether its chats may be sent to AI, and press **Connect Claude Code**. The page shows, once, the text to paste into a project on your computer ([`docs/claude-code-hook.md`](../claude-code-hook.md)). Then send Claude Code one prompt: the page counts it.
5. **Switching it off:** `POII_CAPTURE_ENABLED=false`, Deploy. Nothing more is saved, and what was saved stays readable. To stop one tool only, press **Stop saving** on the Assistants page.

## After a successful deploy

The workflow never pushes to `main` (the ruleset forbids it). The agent then opens a normal PR that:

- adds the manifest from the run's summary or artifact as `infra/releases/<name>.json` (a gated path: waits for the owner's approval phrase);
- adds the observation to `LIVE-ENVIRONMENT-FACTS.md`: time, environment, both digests, the SHA reported by `/health/ready`, and the run link;
- records the run in `CURRENT-WORK.md`.

## When it fails

Nothing is rolled back automatically. The run's summary says which step failed and, if the Dokploy environment had already been changed, the previous `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` (the one-step rollback target).

- **Gate or configuration step:** nothing touched Dokploy. Fix the variable, secret or artifact and rerun.
- **"Skipped: …" (a green run that deployed nothing):** not a failure. A later `main` commit already has published images, or staging already serves a later commit; that commit's own deploy is the one that counts. Nothing to do unless that later deploy failed: then deal with it (fix forward, or the rollback runbook).
- **"Refused: …" (a manual dispatch):** the commit asked for is older than what staging serves or than a published later commit. Staging does not move backwards through this workflow; to go back on purpose, follow [rollback and restore §1](rollback-and-restore.md#1-roll-back-the-application-one-step). "Staging serves `…`, which is neither an earlier nor a later commit" means staging runs something that is not on `main`'s line: find out what before deploying anything.
- **"No successful CI run on main exists", "is not on main", "does not contain":** the release does not belong to a passed `main` commit. Nothing is deployed; investigate, do not rerun.
- **Digest verification:** nothing touched Dokploy. A tag/artifact mismatch means the registry and the publish record disagree; investigate before deploying anything.
- **Dokploy step:** read the message (HTTP status and Dokploy's error code; bodies are never printed). An "unexpected shape" or "did not store the environment exactly" error means Dokploy's API differs from what this runbook assumes: stop and compare with the references below. A deployment `error` means `docker compose up` failed; read the deployment log in Dokploy.
- **Timeout:** the Dokploy deployment was not cancelled and may still finish, including a migration. Watch it in Dokploy; do not cancel a running migration.
- **Readiness or smoke:** the new containers run but do not report the SHA or fail a check. Decide whether to roll back with [rollback and restore §1](rollback-and-restore.md#1-roll-back-the-application-one-step). Never restore the database as part of an application rollback.

Logs of this public repository are public. The scripts print status codes, SHAs, image references and variable names only; every value of the Dokploy environment other than the three managed ones is masked before any request that could echo it.

## Dokploy API used

All read on 2026-10-10. Base: `<DOKPLOY_URL>/api/<router>.<procedure>`; queries are `GET` with query-string input, mutations `POST` with a JSON body; authentication is the header `x-api-key: <token>`.

| Call | Used for | Source | Confidence |
|---|---|---|---|
| header `x-api-key`, base `/api` | authentication | [docs.dokploy.com/docs/api](https://docs.dokploy.com/docs/api) | high (documented with an example) |
| `GET /api/compose.one?composeId=` | read the environment (`env`), `sourceType`, flags | [API reference: compose](https://docs.dokploy.com/docs/api/reference-compose); router source [compose.ts](https://github.com/Dokploy/dokploy/blob/canary/apps/dokploy/server/api/routers/compose.ts) | medium: the docs show the response only as `{}`; the source returns the stored compose row, which has an `env` text column |
| `POST /api/compose.update` `{composeId, env}` | write the environment | same docs page; [services/compose.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/services/compose.ts) `updateCompose` | medium-high: the source sets the given columns, so `env` replaces the whole stored string (hence the script sends the full rewritten string and reads it back) |
| `POST /api/compose.deploy` `{composeId, title}` | start a deployment | same docs page and router source | high on the request; the router queues the job and returns `{success: true, message, composeId}` (self-hosted) or `true` (Dokploy Cloud); both are accepted |
| `GET /api/deployment.allByCompose?composeId=` | find our deployment and its status | [API reference: deployment](https://docs.dokploy.com/docs/api/reference-deployment); schema [deployment.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/db/schema/deployment.ts) | medium: the docs show `{}`; the schema has `deploymentId`, `title`, `status` (`running`, `done`, `error`, `cancelled`), `createdAt`, `errorMessage` |
| Domains with a path | route `/health` to the API | [utils/docker/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/domain.ts) builds ``Host(…) && PathPrefix(`<path>`)``; [API reference: domain](https://docs.dokploy.com/docs/api/reference-domain) lists `path`, `stripPath`, `serviceName`, `port` | medium-high (source, not prose docs) |
| networks Dokploy adds to the file (read 2026-11-30) | why Isolated Deployment stays off and the services use `poii-*-internal` aliases ([The Compose service](#the-compose-service)) | [utils/docker/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/domain.ts) (off: `dokploy-network` and `default` added to each service with a domain), [collision/root-network.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/collision/root-network.ts) (on: an external network named after the service added to every service), [docs: domains](https://docs.dokploy.com/docs/core/docker-compose/domains), [docs: utilities](https://docs.dokploy.com/docs/core/docker-compose/utilities) | medium-high (source and docs agree; the installed version may differ) |
| router names per domain (read 2026-12-05) | the origin-pull label of each router ([The connector](#the-connector) step 3, [cloudflare.md](cloudflare.md) steps 10 and 15) | [utils/docker/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/domain.ts): `createDomainLabels` names the router `<appName>-<uniqueConfigKey>-websecure` for each HTTPS domain, `removeDomainLabels` removes only labels with those prefixes; [schema domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/db/schema/domain.ts): `uniqueConfigKey` is a serial number per domain; [docs: domains](https://docs.dokploy.com/docs/core/docker-compose/domains): Preview Compose shows the added labels | medium-high (source and docs agree; the installed version may differ) |
| deploy runs `docker compose … up -d --build --remove-orphans` after writing `.env` beside the compose file | why changing `env` and deploying is enough | [utils/builders/compose.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/builders/compose.ts) | medium-high (source) |
| permission checks | what the key's member needs | router source [compose.ts](https://github.com/Dokploy/dokploy/blob/canary/apps/dokploy/server/api/routers/compose.ts): `compose.one` checks service access `read`; `compose.update` checks `service: create`; `compose.deploy` checks `deployment: create` | medium (`canary` source, not docs; the installed version may differ). The check for `deployment.allByCompose` was not read: **unverified; confirm when the key is created** |
| whose rights a key carries | scoping the key | [docs.dokploy.com/docs/api](https://docs.dokploy.com/docs/api): keys are generated per user profile; that a key acts with exactly that user's project access is inferred, not stated | **unverified; confirm when the key is created** (a dry run with the member's key shows it) |

**Not clear from the documentation, handled by failing loudly:**

- Response bodies are undocumented (`{}` in the reference). The script checks every field it uses (`composeId` matches, `env` is a string or null, the deployment list is an array of objects with string `deploymentId` and `status`) and stops otherwise.
- Whether `compose.update` stores `env` verbatim (line endings, trailing newline) and touches nothing else. The script reads the service back and stops before deploying if `env` differs from what it sent, or if any other field differs from before the update ("compose.update changed fields other than env"); timestamps and status fields are ignored because they move on their own.
- How deployments are ordered in `deployment.allByCompose`, and whether the `title` sent to `compose.deploy` is stored. The script does not rely on order; it matches its own unique title among deployments that did not exist before the call. If no new deployment carries the title but exactly one new deployment appeared, it tracks that one with a warning ("Dokploy did not echo our title"); more than one new deployment without a match stops the run. A timeout reports how many new deployments were seen.
- Unknown deployment statuses stop the run instead of being treated as success.
- `compose.deploy` re-fetches the configured Git source before `compose up`; `compose.redeploy` would not. `deploy` is used so a merged change to `compose.dokploy.yaml` reaches staging. The compose file therefore comes from the head of the configured branch at deploy time, not necessarily the exact source SHA; the window is small because compose changes are gated and deploys run one at a time.
- The Dokploy source was read on its `canary` branch; the installed version may differ. Check with a dry run after any Dokploy upgrade.
