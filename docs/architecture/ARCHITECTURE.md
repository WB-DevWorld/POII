# Architecture

How POII is put together. The reasons are in the decision records linked here. **VERIFIED** against `main` `ac0db5d` on 2026-12-24; the changes to the API, the contracts and the deploy files up to `5f56648` were read on 2026-12-25, and the versions below corrected.

## The parts

```mermaid
flowchart LR
  person([Person in a browser])
  guest([Guest with a share link])
  local([AI client on a computer])
  remote([Claude or ChatGPT])
  subgraph server[One server, one Compose service]
    web[web · Next.js]
    api[api · NestJS<br/>also runs the jobs]
    db[(PostgreSQL 17)]
    files[(Storage volume<br/>originals)]
  end
  mcp[mcp · stdio server]
  ai[Anthropic or OpenAI<br/>off by default]
  lobby[AccessLobby<br/>off by default]
  bucket[(Backup bucket<br/>age-encrypted)]
  mon[Monitoring and<br/>error tracking]

  person --> web
  guest --> web
  web --> api
  local --> mcp --> api
  remote -- connector, off by default --> api
  api --> db
  api --> files
  api -.-> ai
  api -.-> lobby
  api -- backup command --> bucket
  mon -- reads metrics --> api
  api -.-> mon
```

| Part | Folder | Does |
| --- | --- | --- |
| Web app | `apps/web` | Pages, rendered on the server. The browser never calls the API directly; the web server does. The main journeys work without JavaScript |
| API | `apps/api` | All rules, all data access, background jobs, the connector, the backup command. A modular monolith |
| Local MCP server | `apps/mcp` | Runs next to an AI client on a person's computer and calls the API with a token |
| Contracts | `packages/contracts` | Request and response shapes as zod schemas, shared by all three |
| MCP tools | `packages/mcp-tools` | The tool definitions shared by the local server and the connector |
| Page-speed tool | `tools/lighthouse` | Pins Lighthouse for CI, apart from the shipped packages |

One TypeScript monorepo with pnpm workspaces ([ADR-0002](../adr/0002-stack-and-repository-layout.md)).

## Technology

| Layer | Choice | Version | Why |
| --- | --- | --- | --- |
| Runtime | Node.js | 24 LTS | One language for everything |
| Language | TypeScript | 5.9.3 | Shared types from database to screen |
| API | NestJS | 12.7.3 | Modules with clear edges in one process |
| Web | Next.js and React | 16.5.3 and 19.3.1 | Server rendering, works without scripts, installable |
| Database | PostgreSQL | 17 | Data, search and the job queue in one service |
| Schema and queries | Drizzle | 0.45.4 | Plain SQL migrations ([ADR-0003](../adr/0003-drizzle-and-expand-contract-migrations.md)) |
| Local sign-in | Better Auth | 1.7.31 | No home-made password code ([ADR-0009](../adr/0009-local-signin-and-owner-tokens.md)) |
| Validation | zod | 4.6.7 | The same rule on both sides |
| Assistants | MCP SDK | 1.32.3 | The common protocol for tools |
| Browser tests | Playwright with axe | 1.66.1 | Journeys, layout, accessibility |
| Delivery | GitHub Actions, GHCR, Dokploy | — | [CI and delivery](../engineering/CI_CD.md) |

Versions are the ones in the `package.json` files and the lockfile. There is no Redis, no message broker, no search server and no vector database.

## Inside the API

| Folder in `apps/api/src` | Holds |
| --- | --- |
| `modules/` | One folder for each capability: sources, records, views, search, import library, labels, organise, chats, AI, people, sharing, connector, exports, backup, uploads and jobs, plus `home` and `frame`, which answer a whole page in one call |
| `domain/` | Logic without a database: passages, exact places in text, context packs, reading exported conversations |
| `ports/`, `adapters/` | The replaceable edges, below |
| `authorization/` | The only place that decides who may do what |
| `auth/`, `ai/` | Sign-in and AI settings, prices, caps |
| `jobs/` | The job runner |
| `file-reading/` | A separate, locked-down process for reading PDF and office files. No format is connected yet |
| `db/` | Schema and queries |
| `metrics/`, `error-tracking/`, `ops/` | What the server says about itself |

### Ports and adapters

| Port | Adapters on `main` | Chosen by |
| --- | --- | --- |
| Identity | single local owner; password sign-in; AccessLobby on top of password sign-in; owner tokens | `POII_IDENTITY_ADAPTER`, `POII_ACCESSLOBBY_*` |
| AI execution | off; Anthropic; OpenAI | `POII_AI_ENABLED` and the keys |
| Storage of originals | local folder | `POII_STORAGE_ADAPTER` |

The baseline also names an S3 adapter for originals. **VERIFIED:** it is not built; `config.ts` refuses any value but `local`. Backups do go to S3.

### Background work

Jobs are rows in the `job` table, claimed with `FOR UPDATE SKIP LOCKED`, kept alive by a lease and retried after a failure ([ADR-0017](../adr/0017-background-jobs-and-resumable-uploads.md)). They run inside the API process. They put uploads together, read and import archives, make and restore backups, answer chats and run AI organising. Each job checks the person's permission again before it runs.

## Rules the design depends on

1. **Attribution is not approval.** They are separate rows ([ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md)).
2. **Current state is worked out, never typed in.**
3. **Sources do not change.** A new version is a new revision.
4. **One authorization path.** Code asks for a capability, never "is this the owner".
5. **The strictest never-send setting wins**, on every route out.
6. **Off means absent.** An optional part that is off answers 404 or 503 and needs no settings.
7. **Migrations only add first**, so the previous version still runs ([ADR-0003](../adr/0003-drizzle-and-expand-contract-migrations.md)).
8. **REST, a few calls for each page.** Lists are paged and capped. Pages that need much get one combined endpoint ([budgets](../quality/page-budgets.md)).

## On the server

`compose.dokploy.yaml` starts five services on a private network. `storage-init` and `migrate` run once and stop.

| Service | Memory | Reached from outside |
| --- | --- | --- |
| `db` | 1 GB | No |
| `storage-init`, `migrate` | 256 MB each | No |
| `api` | 1 GB | Only `/health`, and the connector's paths when it is on |
| `web` | 768 MB | Yes, through Traefik |

Limits are defaults and can be changed for each environment. Images are named by digest, and containers run as a normal user.

## Known limits

- One API process on one server. More than one has not been tried. (**INFERRED:** the job queue would allow it. The sign-in rate limits and connector limits would need checking first.)
- Search ranks at most 5,000 passages for a query and says when it cut the list.
- Originals live on one disk until the nightly backup.
- Several files are very large ([KI-19](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-19)).

See also [database](DATABASE.md), [data flows](DATA_FLOWS.md) and [integrations](INTEGRATIONS.md).
