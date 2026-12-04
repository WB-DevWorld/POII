# Search speed at full size

How to check the ADR-0015 target **search p95 ≤ 500 ms with 2,000 sources and 1 GB of text**: build a synthetic workspace of that size in a database of its own, time a fixed set of searches through the real API, and drop the database again. The figures measured so far and the verdict are in [`docs/release-one-status.md`](../release-one-status.md), row "Search".

Nothing here runs in CI at size. CI runs only `apps/api/test/synthetic-workspace.api.test.ts` (20 sources, about 1 MB) and `apps/api/test/synthetic-text.unit.test.ts`.

## 1. What the two tools do

**`synthetic-workspace`** (`apps/api/src/ops/synthetic-workspace.ts`, text from `synthetic-text.ts`) fills a fresh, migrated database with made-up sources, deterministically from a seed:

- About 85% imported conversations, rendered exactly as the conversation importer stores them; the rest pasted or uploaded Markdown documents. Sizes follow a log-normal spread (many short sources, a few long ones, at most 20 times the mean), scaled so the current revisions add up to the size asked for.
- Ordinary English words, their inflections and invented words in a Zipf-like spread, so a common word is in about one passage in ten. Each source has two of 24 topics whose words come up often there and nowhere else. Fixed phrases, code blocks with fixed function names, and numbers.
- Every source has an invented code name of its own (it matches exactly one source); some share one with about 1% of the sources. About one source in ten is never-send. One conversation in twelve has a second revision (a re-import with more messages). Records cite spans of the current text.
- Nothing is real: no conversations of anyone, no names, no e-mail addresses.

It writes to the same tables and indexes as an import: the source, its revisions (with the generated whole-text tsvector), the passages and identifiers through the same `writePassages` (so PostgreSQL builds the passage tsvectors and the GIN index as for any import), an arrival per revision, and records with one piece of evidence each. It leaves out what search never reads: the stored original bytes, audit events, record versions, folders and labels. It ends with `VACUUM (ANALYZE)`, as autovacuum would after a large import.

It **refuses any database that already has a workspace**, so it cannot write into a real one, and it records its seed and size in `instance_info` (key `poii.synthetic-workspace`).

**`search-speed`** (`apps/api/src/ops/search-speed.ts`) starts its own API in the same process, on `127.0.0.1` only, against that database: the local-owner identity, AI off, no background jobs, none of the environment's other settings. It refuses a database without a complete synthetic workspace. Then it runs a fixed set of 41 queries, built from the workspace's seed and size:

| Group | What | Example (seed `poii`, 2,000 sources) |
| --- | --- | --- |
| `common` | One of the 20 most common content words | `need`, `cost`, `design`, `plan`, `time`, `change` |
| `common-pair`, `common-phrase` | Two or three common words; two as a phrase | `need cost`, `time change version`, `"version team"` |
| `topic` | A word of one topic (in about 8% of the sources) | `plums`, `sensor`, `grout`, `actuator` |
| `shared-name`, `rare-name` | A code name of about 1% of the sources; of exactly one | `vybbzand`; `zoirquex` |
| `phrase` | A fixed phrase in quotes | `"time zone"`, `"error message"` |
| `or`, `exclude` | `a or b`; `a -b` | `need or gambit`; `cost -design` |
| `code` | A function name from the code blocks | `countSeedlingTrays` |
| `question` | A sentence typed as a question | `when is the … for the …` |
| `no-match` | Words that are in no source | `zoruoquex`, `zorupquex need` |

Most run at `limit=50`, as the web search page asks; one each at 20 (the MCP tool and the links panel) and 30 (find in the reading view), and three with the AI-context header (never-send left out). `GET /v1/search` takes no folder, label or kind filter, so none is measured.

Every query runs once to warm up (not counted), then `--rounds` times (default 5) in a seeded order, one request at a time. A time runs from sending the request to having read the whole answer. The report gives p50, p95 and max over every counted request, per group, and the ten slowest queries with how many passages and sources they match; `--explain N` adds `EXPLAIN (ANALYZE, BUFFERS)` of the exact SQL the API runs for the N slowest (`sourceHitsQuery` and `recordHitsQuery` in `apps/api/src/modules/search/search.service.ts`). It exits 1 when an expectation of the query set fails (a code name not found, a no-match query finding something). The target is met when p95 ≤ 500 ms.

## 2. Run it locally

On a development machine with the local PostgreSQL from `compose.yaml`. The full size needs about 5 GB of free disk for the database (4.8 GB on 2026-12-04) and took 26 minutes to build with three writers on a shared 16-thread development machine; 200 sources and 100 MB take under 2 minutes. The measurement takes about 20 minutes at full size, mostly in the common-word queries.

```bash
cd apps/api
# A database of its own on the local PostgreSQL (compose.yaml), never your working one. PGPASSWORD as in your .env.
export PGPASSWORD=<the local password>
docker compose exec postgres createdb -U poii poii_search_speed
export DATABASE_URL=postgres://poii@localhost:5433/poii_search_speed
pnpm migrate
pnpm synthetic:workspace --sources 2000 --mb 1000 --seed poii --workers 3
pnpm search:speed --port 4979 --rounds 5 --explain 3 --out "${TMPDIR:-/tmp}/search-speed-report.json"
# Drop it afterwards (about 5 GB at full size).
docker compose exec postgres dropdb -U poii --force poii_search_speed
```

`--sources` and `--mb` set the size (`--mb` counts the current revisions, in millions of characters of mostly ASCII text; earlier revisions add about 5% on top). The same `--seed`, `--sources` and `--mb` give the same texts, titles, and source, revision and record ids (passage ids and times differ). The report file goes outside the repository: it is a run's output, not source.

## 3. Run it on the staging server (not done yet)

Staging's database runs with 1 CPU and 1 GB of memory (`POII_DB_CPUS`, `POII_DB_MEMORY_LIMIT`), so its figures are the ones that count; a development machine with more cores and memory is not the same. **Not run yet**: no one has run this on staging. Ask the owner first: it puts several GB on the server's disk, and the build keeps staging's database busy for an hour or more.

All of it runs in the existing containers, in a database of its own (`poii_search_speed`) next to staging's `poii` database, which it never touches. `<api container>` and `<db container>` are the staging containers whose names end in `-api-1` and `-db-1` (`docker ps`).

1. **Check the disk.** `docker exec <db container> df -h /var/lib/postgresql/data`. The full size needs about 5 GB, and the disk alert fires at 75% (`docs/runbooks/uptime-and-disk-alert.md`). Production shares the server: if 5 GB would cross 75%, use `--sources 2000 --mb 500` and say so with the figures, or stop.
2. **Make the database and migrate it** with the API image's own migrations:

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'CREATE DATABASE poii_search_speed'
   docker exec -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> node dist/migrate.js
   ```

   The API container already holds the database password (`PGPASSWORD`); the address above carries none. Never type the password into a command.
3. **Fill it**, in the background inside the API container, with two writers (the database has one CPU):

   ```bash
   docker exec -d -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> \
     sh -c 'node dist/ops/synthetic-workspace.js --sources 2000 --mb 1000 --seed poii --workers 2 > /tmp/synthetic.log 2>&1'
   docker exec <api container> tail -f /tmp/synthetic.log     # Ctrl-C stops watching, not the fill
   ```

   It prints a line every 5% and `synthetic.fill.finished` at the end. Staging stays up meanwhile, slower.
4. **Measure**, on a port inside the container only:

   ```bash
   docker exec -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> \
     node dist/ops/search-speed.js --port 4979 --rounds 5 --explain 3 --out /tmp/search-speed.json
   ```

   It prints the summary and the plans; `/tmp/search-speed.json` has every time (`docker cp` it out if wanted). Run it at a quiet time: staging's own traffic shares the database's one CPU.
5. **Drop the database and the files**, always, also after a failure:

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'DROP DATABASE IF EXISTS poii_search_speed WITH (FORCE)'
   docker exec <api container> rm -f /tmp/synthetic.log /tmp/search-speed.json
   ```

6. **Record** the figures, the date, the image's commit and "staging, 1 CPU and 1 GB for the database" in the Search row of `docs/release-one-status.md`.

## 4. Reading the result

- Times grow with **how many passages a query matches**, not with how many it returns: every matching passage of a current revision is read and ranked before the best one per source is chosen. The report's `passages in sources` column shows it.
- A miss on `common` queries alone with the others far below 500 ms means the search is fine for specific words and slow for very common ones. `docs/release-one-status.md` says what was found at full size and what would fix it.
- `no-match` and `rare-name` times are the floor: an HTTP round trip and two index lookups.
