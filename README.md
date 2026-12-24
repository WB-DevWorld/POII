# POII

POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.

Personal/Organizational Intelligence Infrastructure: an owner-controlled record of evidence, decisions, authority, change history and current state. It gives a person, or any AI, the relevant current context with exact sources: who decided what, what it replaced, what was actually built or observed, and what is still unknown.

> **Launch status (26 December 2026):** updated about every 15 minutes in [LAUNCH_STATUS.md](https://github.com/WB-DevWorld/POII/blob/claude/project-thread-58023b/docs/status/LAUNCH_STATUS.md), on the branch `claude/project-thread-58023b`. It is kept off `main` because every merge to `main` deploys staging.

Own the knowledge, rent the intelligence. AI providers are replaceable workers; POII keeps the record.

- **[PROJECT_KNOWLEDGE_INDEX.md](PROJECT_KNOWLEDGE_INDEX.md) leads to everything**: overview, architecture, guides, runbooks, decisions, risks and lessons.
- Building POII? Start with [BUILD-BASELINE.md](BUILD-BASELINE.md): scope, journeys, data model, ports, acceptance and release policy.
- Decisions are in [docs/adr/](docs/adr/). What is run and tested is in [CURRENT-WORK.md](CURRENT-WORK.md). What is deployed is in [LIVE-ENVIRONMENT-FACTS.md](LIVE-ENVIRONMENT-FACTS.md).
- Agents read [AGENTS.md](AGENTS.md) first.
- What we learned, what went wrong and what we would do differently is in [docs/lessons/](docs/lessons/README.md). It is written for the owner's other projects too.

## Run locally

Requirements: Node 24 LTS, pnpm 11, Docker. More in the [development guide](docs/engineering/DEVELOPMENT.md); when it does not work, [troubleshooting](docs/engineering/TROUBLESHOOTING.md).

```bash
pnpm install --frozen-lockfile
docker compose up -d postgres
cp .env.example .env
set -a; . ./.env; set +a
pnpm --filter @poii/api migrate
pnpm dev
```

Nothing reads `.env` by itself: `set -a; . ./.env; set +a` loads it into the terminal (bash, or Git Bash on Windows). Run that line again in every new terminal before `migrate`, `dev` or `start`; without it the API stops with `Missing DATABASE_URL`.

The web app is on http://localhost:3000 and the API on http://localhost:3001. The default local identity adapter signs you in as the single owner; AI is off until providers are configured.

## Security

How to report a weakness: [SECURITY.md](SECURITY.md).

## Licence

All rights reserved. No licence has been granted yet; the owner will decide later.
