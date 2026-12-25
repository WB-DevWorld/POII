# Configuration

Every setting POII reads. **VERIFIED** against the code on 2026-12-24; a test keeps the names complete. Longer explanations stand beside each line of [.env.example](../../.env.example).

**How to read "On the server".** The deploy file, `compose.dokploy.yaml`, passes settings to the containers by name. A setting it does not name never arrives, however it is set in the deploy tool. "No" means exactly that: the default applies on staging and in production.

## Needed

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `DATABASE_URL` | none; the API stops | Fixed | PostgreSQL address |
| `POSTGRES_PASSWORD` | none | Required | Password of the database |
| `WEB_BASE_URL` | `http://localhost:3000` | Required | Public address of the web app. Decides cookies and HSTS |
| `API_INTERNAL_URL` | `http://localhost:3001` | Fixed | Where the web server finds the API |
| `POII_SESSION_SECRET` | none | Required | Signs sessions; 32 characters or more. Needed for password sign-in. Changing it signs everyone out, and makes every [second step](../runbooks/second-step-lost.md) unreadable |
| `API_IMAGE`, `WEB_IMAGE`, `GIT_SHA` | — | Required | Set by the deploy workflow |

`POII_IDENTITY_ADAPTER` must be `local-signin` on any server. The default, `local-owner`, signs every visitor in as the owner. POII refuses it on a public address unless `POII_ALLOW_LOCAL_OWNER_REMOTE=true`. **Never set that on a server.**

## Sign-in

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_IDENTITY_ADAPTER` | `local-owner` | Yes | `local-owner` or `local-signin` |
| `POII_ALLOW_LOCAL_OWNER_REMOTE` | `false` | Yes | See the warning above |
| `POII_OWNER_LOGIN` | `owner` | Yes | Fixed once the owner exists |
| `POII_OWNER_BOOTSTRAP_PASSWORD` | none | Yes | First start only. Remove it afterwards |
| `POII_OWNER_DISPLAY_NAME` | `Owner` | No | Name shown |
| `POII_SESSION_TTL_HOURS` | 336 | No | A session never lasts longer |
| `POII_API_BASE_URL` | `http://localhost:3001` | Yes | The API's own address. Public only with the connector |
| `POII_TRUST_PROXY` | `false`, on the server `true` | Yes | Take the visitor's address from the proxy |
| `POII_CLIENT_IP_HEADER` | none | Yes | `cf-connecting-ip`, behind Cloudflare only |
| `BETTER_AUTH_TELEMETRY` | none | No | Must stay off. The API refuses to start with it on |

### AccessLobby

Off unless the issuer is set. Then the client id, the API address and the encryption key are needed too. A wrong value turns off AccessLobby only; `/health/version` names it.

| Setting | Default | On the server |
| --- | --- | --- |
| `POII_ACCESSLOBBY_ISSUER`, `POII_ACCESSLOBBY_CLIENT_ID`, `POII_ACCESSLOBBY_API_URL` | none | Yes |
| `POII_ACCESSLOBBY_ENCRYPTION_KEY` | none; `openssl rand -base64 32` | Yes |
| `POII_ACCESSLOBBY_CLIENT_SECRET` | none; without it a sign-in cannot renew | Yes |
| `POII_ACCESSLOBBY_WEB_URL` | none | Yes |
| `POII_ACCESSLOBBY_API_AUDIENCE` | `accesslobby-api` | No |
| `POII_ACCESSLOBBY_REDIRECT_URI`, `POII_ACCESSLOBBY_POST_LOGOUT_REDIRECT_URI` | from `WEB_BASE_URL` | No |
| `POII_ACCESSLOBBY_TIMEOUT_MS` | 5000 | No |

## AI

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_AI_ENABLED` | `false` | Yes | The main switch |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | none | Yes | A provider without a key is off |
| `POII_AI_MONTHLY_CAP_USD_ANTHROPIC`, `POII_AI_MONTHLY_CAP_USD_OPENAI` | 20 and 30 | Yes | Starting caps. One set in POII wins |
| `POII_AI_DAILY_CAP_USD_ANTHROPIC`, `POII_AI_DAILY_CAP_USD_OPENAI` | 2 and 2 | Yes | The same, for a day (UTC) |
| `POII_AI_PROVIDER_DEFAULT` | none | No | `anthropic` or `openai` |
| `POII_AI_ANTHROPIC_MODEL_SMALL`, `POII_AI_ANTHROPIC_MODEL`, `POII_AI_ANTHROPIC_MODEL_TOP` | [ai-models.md](../ai-models.md) | No | A model without a known price cannot be used |
| `POII_AI_OPENAI_MODEL_SMALL`, `POII_AI_OPENAI_MODEL`, `POII_AI_OPENAI_MODEL_TOP` | the same | No | |
| `POII_AI_PREVIEW_TTL_SECONDS` | 900 | No | How long a preview can be sent |
| `POII_AI_MAX_INPUT_CHARS`, `POII_AI_MAX_OUTPUT_TOKENS` | 100000 and 8000 | No | |
| `POII_AI_WORK_TURN_LIMIT_USD` | 1.00 | No | "Work with a model" ([ADR-0024](../adr/0024-ask-poii-work-with-a-model.md)): the most one question may cost in a new chat |
| `POII_AI_WORK_MAX_ROUNDS`, `POII_AI_WORK_MAX_REQUESTS` | 5 and 12 | No | The same: calls to the provider, and reads the model may ask for, for one question |
| `POII_AI_WORK_MAX_READ_CHARS`, `POII_AI_WORK_MAX_INPUT_CHARS` | 250000 and 500000 | No | The same: characters in one read, and in one request |
| `POII_AI_TIMEOUT_MS`, `POII_AI_ASK_TIMEOUT_MS` | 600000 and 120000 | No | Waiting for the provider |
| `POII_AI_LOG_REQUEST_TEXT` | `false` | No | Keep the sent text in the audit log |

## Connector

Off by default. Needs password sign-in and a public https `POII_API_BASE_URL`.

| Setting | Default | On the server |
| --- | --- | --- |
| `POII_CONNECTOR_ENABLED` | `false` | Yes |
| `POII_CONNECTOR_OPEN_REGISTRATION` | `false` | Yes |
| `POII_CONNECTOR_ACCESS_TOKEN_MINUTES` | 15 | Yes |
| `POII_CONNECTOR_REFRESH_TOKEN_DAYS` | 30 | Yes |
| `POII_CONNECTOR_RATE_LIMIT_PER_MINUTE` | 60 | Yes |

## Saving chats from connected tools

Off by default: while off, its routes answer 404 ([ADR-0026](../adr/0026-capture-from-connected-tools.md)). How to switch it on: [the staging runbook](../runbooks/staging-deploy.md).

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_CAPTURE_ENABLED` | `false` | Yes | Chats are saved as they happen |
| `POII_CAPTURE_MAX_MESSAGE_CHARS` | 200000 | Yes | A longer message is kept as a note of its size |
| `POII_CAPTURE_MAX_CHAT_CHARS` | 5000000 | Yes | Saving a chat stops here |
| `POII_CAPTURE_RATE_LIMIT_PER_MINUTE` | 120 | Yes | Requests from one connection |

## The public page

`/about` says what POII is, to anyone, signed in or not. It shows nothing of this POII. Every answer of the web app tells search engines `noindex`; this setting lifts that for `/about` alone. It then also appears in `/sitemap.xml`, which otherwise answers 404. `/robots.txt` forbids nothing, because a robot that may not open a page never sees its `noindex`.

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_PUBLIC_PAGE_INDEXED` | `false` | No | `true`: search engines may list `/about`. Read by the web app. Needs `WEB_BASE_URL` for the sitemap |

## Storage, uploads and search

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_STORAGE_ADAPTER` | `local` | Yes | Only `local` exists |
| `POII_STORAGE_LOCAL_DIR` | `.poii-storage` | Fixed | Where originals are kept |
| `POII_DISK_ALERT_PERCENT` | 75 | No | When `/health/disk` says `low` |
| `POII_UPLOAD_MAX_BYTES` | 4 GiB | No | Largest upload |
| `POII_UPLOAD_CHUNK_BYTES` | 8 MiB | Yes | Size of a part |
| `POII_FILE_MAX_BYTES` | 200 MB | No | Largest PDF, office file or picture kept as a source ([ADR-0025](../adr/0025-files-that-are-not-text.md)) |
| `POII_FILE_READ_…` | [`file-reading/limits.ts`](../../apps/api/src/file-reading/limits.ts) | No | The limits on reading one such file: size, pages, sheets, cells, slides, time and memory |
| `POII_UPLOAD_EXPIRE_HOURS` | 24 | No | When an unfinished upload is dropped |
| `POII_JOBS_POLL_MS` | 1000 | No | How often jobs are looked for |
| `POII_SEARCH_RANK_LIMIT` | 5000 | Yes | Passages ranked for one search ([why](../runbooks/search-speed.md)) |

### Database time limits

How long PostgreSQL lets the work of one request run, in milliseconds. 0 turns a limit off. Over a limit, the request answers `503 database_timeout` ([API](../api.md)).

| Setting | Default | On the server | Limits |
| --- | --- | --- | --- |
| `POII_DB_STATEMENT_TIMEOUT_MS` | 30000 | No | One statement |
| `POII_DB_LOCK_TIMEOUT_MS` | 25000 | No | One wait for a lock |
| `POII_DB_IDLE_TRANSACTION_TIMEOUT_MS` | 60000 | No | A transaction left open with nothing running |

- **No limit:** background jobs, migrations, the backup runner, the drill and the other command-line tools. The same holds for a few routes that rightly take long: new sources and revisions, deleting a source, conversation import, whole backup and restore, exports, and applying a rule (`@LongDatabaseWork()` in the controllers).
- **Two pools:** long work has its own connections, up to 10, beside the 10 for requests. PostgreSQL must allow 20 for the API.
- **In the address:** a limit set in `DATABASE_URL` (`?statement_timeout=…`, or in its `options`) or in `PGOPTIONS` wins over these. It then applies to everything that uses that address, jobs too.

### Reading files that are not text

No format is connected on `main` yet, so these have no effect today. Defaults are in `apps/api/src/file-reading/limits.ts`. None is passed on the server.

| Limits | Settings |
| --- | --- |
| The process | `POII_FILE_READ_TIME_MS`, `POII_FILE_READ_HEAP_MB`, `POII_FILE_READ_RSS_MB`, `POII_FILE_READ_DATA_MB`, `POII_FILE_READ_WATCH_MS` |
| Any file | `POII_FILE_READ_MAX_INPUT_BYTES`, `POII_FILE_READ_MAX_TEXT_CHARS`, `POII_FILE_READ_MAX_MAP_BYTES` |
| PDF | `POII_FILE_READ_MAX_PDF_BYTES`, `POII_FILE_READ_MAX_PDF_PAGES` |
| Office files | `POII_FILE_READ_MAX_OFFICE_BYTES`, `POII_FILE_READ_MAX_OFFICE_ENTRIES`, `POII_FILE_READ_MAX_OFFICE_PART_BYTES`, `POII_FILE_READ_MAX_OFFICE_UNPACKED_BYTES`, `POII_FILE_READ_MAX_SHEETS`, `POII_FILE_READ_MAX_ROWS`, `POII_FILE_READ_MAX_CELLS`, `POII_FILE_READ_MAX_SLIDES` |

## Backups

All reach the server. [Runbook](../runbooks/backup-and-restore-drill.md).

| Setting | Default | Meaning |
| --- | --- | --- |
| `POII_BACKUP_TARGET` | none | `local` or `s3` |
| `POII_BACKUP_LOCAL_DIR` | none | Folder, for `local` |
| `POII_BACKUP_KEEP` | 30 | How many to keep |
| `POII_BACKUP_AGE_RECIPIENTS` | none | **Public** keys that lock the backup. Needed for `s3`. A private key here stops the start |
| `POII_BACKUP_S3_ENDPOINT`, `POII_BACKUP_S3_BUCKET`, `POII_BACKUP_S3_REGION`, `POII_BACKUP_S3_PREFIX` | prefix `poii/` | The bucket |
| `POII_BACKUP_S3_ACCESS_KEY`, `POII_BACKUP_S3_SECRET_KEY` | none | |
| `POII_BACKUP_S3_TIMEOUT_MS` | 600000 for uploads, 60000 otherwise | |

## Watching

| Setting | Default | On the server | Meaning |
| --- | --- | --- | --- |
| `POII_METRICS_TOKEN` | none; `/metrics` answers 404 | Yes | 32 characters or more |
| `POII_ERROR_TRACKING_DSN`, `POII_ERROR_TRACKING_ENVIRONMENT` | none; nothing is sent | Yes, to both apps | |

## Server size

Read by Compose only: `POII_DB_MEMORY_LIMIT` (1g), `POII_DB_CPUS`, `POII_API_MEMORY_LIMIT` (1g), `POII_API_CPUS`, `POII_WEB_MEMORY_LIMIT` (768m), `POII_WEB_CPUS`, `POII_JOB_MEMORY_LIMIT` (256m), `POII_JOB_CPUS`, and the Traefik labels described in the [Cloudflare runbook](../runbooks/cloudflare.md).

## Set by the platform, or for tools and tests

| Setting | Used by |
| --- | --- |
| `PORT`, `NODE_ENV`, `NEXT_RUNTIME`, `BUILD_TIME` | Set by the image, Node or Next.js |
| `POII_MIGRATIONS_DIR` | The migration runner, when the files are elsewhere |
| `POII_API_URL`, `POII_TOKEN` | The local MCP server ([guide](../../apps/mcp/README.md)) |
| `TEST_DATABASE_URL` | Tests and the restore drill |
| `POII_DRILL_JOB_SECONDS`, `POII_BIG_IMPORT_SAMPLE_MS` | The restore drill and the big-import measurement |
| `POII_E2E_IDENTITY`, `SMOKE_API_PORT`, `SMOKE_WEB_PORT` | Browser tests |
| `POII_AGENT_*` | The bot's token script ([setup](../runbooks/owner-setup.md)) |
| `POII_HOOK_DEBUG`, `POII_HOOK_TIMEOUT_MS` | The Claude Code hook ([guide](../claude-code-hook.md)) |
| `POII_STAGING_ENABLED`, `POII_PRODUCTION_ENABLED` | GitHub variables that switch deploys on |
| `POII_REQUIRE_IMAGE_PROVENANCE` | GitHub variable: `true` makes the provenance check of a deploy required ([security checks](../runbooks/security-checks.md), section 7) |

## Adding a setting

Change these together ([L-16](../lessons/LESSONS_LEARNED.md#l-16)):

1. The code. AI settings in `apps/api/src/ai/settings.ts` and sign-in settings in `apps/api/src/auth/settings.ts`, both gated. Others in `apps/api/src/config.ts`.
2. `compose.dokploy.yaml`, and `infra/scripts/check_compose.py` so that CI notices if it is lost.
3. `.env.example`.
4. This page.

A wrong value of an optional setting should switch off its feature, not the product ([L-17](../lessons/LESSONS_LEARNED.md#l-17)). Only AccessLobby does this today ([KI-21](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-21)).

`.env.example` leaves out `POII_ALLOW_LOCAL_OWNER_REMOTE` on purpose, and the `POII_FILE_READ_*` limits until a format uses them.
