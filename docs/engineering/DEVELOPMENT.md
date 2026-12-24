# Development guide

Everything needed to change POII, after [reading how to start it](../../README.md#run-locally). Rules for agents are in [AGENTS.md](../../AGENTS.md).

## What you need

| Tool | Version | Note |
| --- | --- | --- |
| Node.js | 24 LTS | Installing works on 22, but CI, the images and the types are for 24 |
| pnpm | 11.19.0 | Named in `package.json` |
| Docker | with Compose | For PostgreSQL 17 on port 5433 |
| Chromium | from Playwright | Only for browser tests: `pnpm --filter @poii/web exec playwright install chromium` |

**VERIFIED 2026-12-24** on Linux with Node 24.24.0: the README's six commands, run in order on an empty database, applied 24 migrations and served the API (`/health/ready` said `ready`) and the web app. Windows with Git Bash is what the project was built on; it was not repeated that day.

## Everyday commands

Run them from the top folder. Load the settings first in each new terminal: `set -a; . ./.env; set +a`.

| To | Command |
| --- | --- |
| Start both apps | `pnpm dev` (web 3000, API 3001) |
| Check types | `pnpm typecheck` |
| Run unit and API tests | `pnpm test` (needs PostgreSQL) |
| Build everything | `pnpm build` |
| Check the release policy | `pnpm policy:check` (needs Docker) |
| Run browser tests | `pnpm --filter @poii/web smoke`, after a build |
| Measure page scripts | `pnpm --filter @poii/web page-weight`, after a build |
| Apply migrations | `pnpm --filter @poii/api migrate` |
| Make a migration | `pnpm --filter @poii/api migrate:generate` |
| Make a backup | `pnpm --filter @poii/api backup:run` |
| Make or use backup keys | `pnpm --filter @poii/api backup:age` |
| Rebuild the app icons | `pnpm --filter @poii/web icons` |
| Fill a large test workspace | `pnpm --filter @poii/api synthetic:workspace` ([guide](../runbooks/search-speed.md)) |

`pnpm lint` runs the same type check as `typecheck`. **There is no linter and no formatter.** Style is kept by review.

`next dev` changes `apps/web/next-env.d.ts` and writes `apps/web/AGENTS.md`. Neither belongs in a commit.

## Where to start for a change

| Change | Begin in |
| --- | --- |
| A page | `apps/web/src/app/<route>`, shared parts in `apps/web/src/components` |
| An endpoint | its shape in `packages/contracts/src/api.ts`, then `apps/api/src/modules` |
| A table | `apps/api/src/db/schema` ([steps](../architecture/DATABASE.md#migrations)) |
| A permission | `apps/api/src/authorization/authorization.ts` |
| A setting | [all four places](CONFIGURATION.md#adding-a-setting) |

After changing `packages/contracts` or `packages/mcp-tools`, run `pnpm run contracts`. The apps use the built files.

## Conventions

These are followed in the code. The first four are enforced by tests or checks.

- **TypeScript everywhere**, strict. Tests are type-checked too.
- **Sensitive code lives in gated paths.** `pnpm policy:check` fails otherwise.
- **Pages work without JavaScript**, at 320 px, in both themes, by keyboard.
- **Words on screen are plain.** Codes and ids go under "Technical details" ([ADR-0014](../adr/0014-language-and-screens.md), [glossary](../glossary.md)).
- **Every query names the workspace.** Every permission check asks for a capability.
- **No request for each row.** Batch in the API; at most 6 calls in 2 rounds for a page ([budgets](../quality/page-budgets.md)).
- **Every list is paged and capped**, and says when it was cut.
- **Saving can be repeated safely.** Send an `Idempotency-Key`.
- **Every call that waits has a time limit.**
- **A comment says why**, and names the decision it follows, for example `ADR-0015 §8`.
- **Choose a library before writing your own** ([L-39](../lessons/LESSONS_LEARNED.md#l-39)). A large new dependency gets an ADR.

## Branches, commits and pull requests

- Work on a branch from `main`. One subject for each pull request.
- Titles start with the area: `web: …`, `api: …`, `docs: …`, `ci: …`. This is the habit in the history, not Conventional Commits, and nothing checks it.
- Pull requests are squashed. `main` cannot be pushed to.
- Agents work as the bot, never as the owner ([setup](../runbooks/owner-setup.md)).
- Update the documents in the same pull request ([which ones](../../DOCUMENTATION_MAINTENANCE.md#which-change-needs-which-document)).
- What happens next is in [CI and delivery](CI_CD.md).
