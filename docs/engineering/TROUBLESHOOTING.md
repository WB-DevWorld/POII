# Troubleshooting

Symptoms that have happened, with their cause. Add a row when you solve a new one.

## On your computer

| Symptom | Cause | Do |
| --- | --- | --- |
| `Missing DATABASE_URL` | `.env` is not read by itself | `set -a; . ./.env; set +a` in this terminal |
| The API cannot reach the database | PostgreSQL is not running, or the port is wrong | `docker compose up -d postgres`. The port is 5433, not 5432 |
| Password refused by PostgreSQL after changing `.env` | The volume keeps the first password | Put the old one back, or make a new volume (this erases the local data) |
| A type from `@poii/contracts` is missing or old | The packages are not built | `pnpm run contracts` |
| Browser tests fail in odd places | The database holds an earlier run | Use a fresh, migrated database |
| `policy:check` fails in `artifact-scan` with "could not create the scanner container" | Docker is off, or the network blocks `ghcr.io` | Start Docker or allow the host. The other tests still count |
| `apps/web/AGENTS.md` appears, `next-env.d.ts` changes | `next dev` writes them | Do not commit them |

## Start and settings

| Symptom | Cause | Do |
| --- | --- | --- |
| A setting has no effect on the server | The deploy file does not pass it | Look at "On the server" in [CONFIGURATION](CONFIGURATION.md) |
| The API restarts again and again | A required setting is refused | The last log line names the setting, never its value |
| No AccessLobby button | It is off, or a value was refused | `/health/version`, field `accesslobby` |
| `ai_disabled` | `POII_AI_ENABLED` is not `true`, or there is no key | [CONFIGURATION](CONFIGURATION.md#ai) |
| `cap_reached` | The day's or month's cap is used up | Wait, or the owner raises it in POII |
| The connector's paths answer 404 | It is off | [Staging runbook, the connector](../runbooks/staging-deploy.md#the-connector) |
| `database_timeout` (503) | A statement, a wait for a lock or an idle transaction passed its limit | Send it again. If it returns, look for what holds the database; the limits are in [CONFIGURATION](CONFIGURATION.md#database-time-limits) |
| `/metrics` answers 404 | No `POII_METRICS_TOKEN` | [Monitoring](../runbooks/monitoring.md) |

## Delivery

| Symptom | Cause | Do |
| --- | --- | --- |
| `classify` fails on a gated pull request | The owner has not approved this commit | Ask once, after the last push |
| An approval disappeared | Something was pushed after it | Ask again. Finish first next time ([L-10](../lessons/LESSONS_LEARNED.md#l-10)) |
| "Data limit exceeded" while pulling an image | The public registry refuses for a while | Run the failed job again ([L-24](../lessons/LESSONS_LEARNED.md#l-24)) |
| Merged, but nothing deployed | GitHub starts nothing after an automatic merge | `main-ci-catchup` does it; it can be started by hand |
| A staging deploy fails with no message | Possibly the server's registry credential has expired | Check it in the deploy tool ([L-22](../lessons/LESSONS_LEARNED.md#l-22)) |
| Snapshot check fails after merging `main` | Two branches added migrations | Generate yours again ([steps](../architecture/DATABASE.md#migrations)) |

## In use

| Symptom | Cause | Do |
| --- | --- | --- |
| Pages hang in one browser only | Once, HTTP/3 at the proxy | Compare the network path first ([L-20](../lessons/LESSONS_LEARNED.md#l-20)) |
| Search misses something | More than 5,000 passages match, and the answer says it was cut; or the source is never-send and an AI is asking | Search for something narrower |
| The same text imported twice shows once | On purpose | The arrival is recorded on the source |
| An error with a request id | — | Find that id in the API's log |
| A page open during a deploy stops accepting a press | The page belongs to the previous version | Reload it |

Not here? Read `/health/ready` and `/health/version`, compare the last good commit with the first bad one, and follow the [agent guide's steps](../lessons/AI_AGENT_GUIDE.md#when-something-breaks).
