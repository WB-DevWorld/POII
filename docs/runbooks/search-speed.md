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

Every query runs once to warm up (not counted), then `--rounds` times (default 5) in a seeded order, one request at a time. A time runs from sending the request to having read the whole answer. The report gives p50, p95 and max over every counted request, per group, and the ten slowest queries with how many passages and sources they match and whether the answer was cut (`truncated`, marked `(cut)`); `--explain N` adds `EXPLAIN (ANALYZE, BUFFERS)` of the exact SQL the API runs for the N slowest (`sourceHitsQuery` and `recordHitsQuery` in `apps/api/src/modules/search/search.service.ts`). It exits 1 when an expectation of the query set fails (a code name not found, a no-match query finding something). The target is met when p95 ≤ 500 ms. `--rank-limit N` runs the API with `POII_SEARCH_RANK_LIMIT=N` (the most passages holding the words, and separately records, one search looks at; default 5,000, see §5), to compare limits on the same workspace; the report's `context.searchRankLimit` says which limit was used.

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

Before you start: work as root on the server (`sudo -i` first; `sudo docker run … <( … )` fails, because sudo closes the extra file the password comes through), and inside `tmux`, so a dropped SSH connection does not end a long step. **Pick the staging pair, not production's**: both have names ending in `-api-1`. `for c in $(docker ps --format '{{.Names}}' | grep -E -- '-api-1$'); do echo "$c $(docker exec "$c" printenv WEB_BASE_URL)"; done` shows each with its address; then `API=<the name whose address is staging's>` (typed without the `< >`) and `DB=${API%-api-1}-db-1`, so the two belong together. A new terminal forgets these names: set them again there.

**Hold merges until step 5 is done.** Every merge to `main` deploys to staging by itself, and a deploy recreates the API container: that ends a fill or a measurement running in it and deletes `/tmp/synthetic.log`. Ask the agent that merges to hold.

1. **Check the disk.** `docker exec <db container> df -h /var/lib/postgresql/data`. The full size needs about 5 GB, and the disk alert fires at 75% (`docs/runbooks/uptime-and-disk-alert.md`). Production shares the server: if 5 GB would cross 75%, use `--sources 2000 --mb 500` and say so with the figures, or stop.
2. **Make the database and migrate it** with the API image's own migrations:

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'CREATE DATABASE poii_search_speed'
   docker exec -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> node dist/migrate.js
   ```

   The API container already holds the database password (`PGPASSWORD`); the address above carries none. Never type the password into a command. If `CREATE DATABASE` says `already exists`, an earlier run was not cleaned up: do step 5, then this step again.
3. **Fill it**, in the background inside the API container, with two writers (the database has one CPU):

   ```bash
   docker exec -d -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> \
     sh -c 'node dist/ops/synthetic-workspace.js --sources 2000 --mb 1000 --seed poii --workers 2 > /tmp/synthetic.log 2>&1'
   docker exec -it <api container> tail -f /tmp/synthetic.log     # Ctrl-C stops watching, not the fill
   ```

   It prints a line every 5% and `synthetic.fill.finished` at the end. Staging stays up meanwhile, slower. Keep the `-it`: without it, Ctrl-C leaves `tail -f` running inside the live API container. If the log ends in `synthetic.fill.error`, or in a `Node.js v24…` line, instead of `synthetic.fill.finished`, the fill failed: do step 5.
4. **Measure**, on a port inside the container only:

   ```bash
   docker exec -it -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_search_speed <api container> \
     node dist/ops/search-speed.js --port 4979 --rounds 5 --explain 3 --out /tmp/search-speed.json
   ```

   Keep the `-it`: without it, Ctrl-C leaves the measurement running inside the API container. It prints about 35 lines of summary and then the plans, about 370 lines in all; copy everything from `Workspace:` to the end. The figure that counts is the `Overall:` line (p95 over all requests, and whether the target is MET); the floor is the `rare-name` line under "By group". The `Context:` line describes the server, not the container's limits. `/tmp/search-speed.json` has every time (`docker cp` it out if wanted). Run it at a quiet time: staging's own traffic shares the database's one CPU.
5. **Drop the database and the files**, always, also after a failure:

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'DROP DATABASE IF EXISTS poii_search_speed WITH (FORCE)'
   docker exec <api container> sh -c 'rm -rf /tmp/synthetic.log /tmp/search-speed.json /tmp/poii-search-speed-*'
   ```

6. **Record** the figures, the date, the image's commit and "staging, 1 CPU and 1 GB for the database" in the Search row of `docs/release-one-status.md`.

## 4. Reading the result

- Since the rank limit (§5), a broad query costs about as much as the limit, not as the number of its matches: one search reads at most `POII_SEARCH_RANK_LIMIT` passages holding its words. What is left grows slowly with the matches: the index lookup that lists them all (about 30 to 70 ms for 170,000 matches at full size). The report's `passages in sources` column shows how much each query matches, `(cut)` the queries that hit the limit.
- Before the limit, times grew with how many passages a query matched: every matching passage was read and ranked. The figures of 2026-12-04 in `docs/release-one-status.md` show that.
- `no-match` and `rare-name` times are the floor: an HTTP round trip and two index lookups. On a shared machine, compare them between runs before comparing anything else: a floor two or three times higher means the machine was busy, and that run says little.

## 5. The rank limit

`GET /v1/search` looks at no more than `POII_SEARCH_RANK_LIMIT` passages holding all the words of the query (default **5,000**), and separately no more than that many records (`apps/api/src/modules/search/search.service.ts`, `DEFAULT_SEARCH_RANK_LIMIT` in `apps/api/src/config.ts`). When more hold them, the answer says `truncated: true`, and every list built from a search says so in the same sentence (`searchCutSentence` in `apps/web/src/lib/format.ts`, shown by `apps/web/src/components/SearchCutNotice.tsx` with `data-code="truncated"`): the search page, the reading view's "Find the record" (adding a passage as evidence) and "Add a link" on a source. The MCP tool `poii_search` (stdio server and connector) adds the same sentence as `note`, before the hits, and its description tells an agent to add a word rather than read the list as complete (`searchCutNote` in `packages/mcp-tools/src/index.ts`). How it works:

- **Which passages are kept.** The first ones in the order the GIN bitmap scan meets them, which is the order the table stores them: mostly the order they were added, oldest first (space freed by deletions can be reused). This order costs nothing: the scan stops as soon as it has the limit plus one. Any other order (newest first, best rank first) needs every match read first, which is the cost being avoided. Parallel plans are off for these queries (`SEARCH_PLANNER_SETTINGS`), so the same database gives the same answer. The planner cannot see the query's words (they come from a CTE), so it estimates about 0.5% of the passages and keeps the bitmap scan; it never switches to a sequential scan for a common word.
- **Phrases.** The index keeps no word positions, so a phrase is checked against each passage that holds all its words. The limit counts those passages, not the phrase matches: `"version team"` matched 217 passages out of 33,937 holding both words, and reading all of them took 0.7 to 2 s. So a phrase can find nothing among the passages looked at while more hold its words; the answer then has no hits and still says `truncated: true`, and the search page says none of the first ones matches. A phrase inside a negation (`cost -"error message"`) is checked as it is.
- **Never-send.** In AI context never-send sources and the records derived from them are left out before the limit, so they are neither returned nor counted, and never make `truncated` true.
- **What is still read for each passage looked at.** Its search vector, from TOAST, to rank it (and to check a phrase). At `work_mem` 4 MB the bitmap of a common word is lossy, so about four more rows per kept passage are rechecked; that is in the figures below. A larger `work_mem` (32 MB) made the bitmap exact but did not make the search faster at 20,000: ranking reads the same vectors.

Measured on 2026-12-05 at 2,000 sources and 1 GB (seed `poii`, 5 rounds, 205 timed requests each), on a shared development machine whose processor was 70 to 97% busy with other work. p95 over all requests, and the floor (`rare-name` p50) to compare runs:

| Limit | p95 | p50 | Common words p50 / p95 | Phrases p50 / p95 | Queries cut (of 41) | Floor | Target |
| --- | --- | --- | --- | --- | --- | --- | --- |
| none (before) | 11.1 s | 593 ms | 7.8 s / 13.6 s | 734 ms / 2.0 s | 0 | 27 ms | missed |
| 20,000 | 1.88 s | 465 ms | 1.10 s / 2.15 s | 546 ms / 1.49 s | 23 | 36 ms | missed |
| 10,000 | 478 ms | 185 ms | 365 ms / 538 ms | 285 ms / 397 ms | 24 | 24 ms | met, narrowly |
| **5,000** | 303 ms; 331 ms | 113 ms; 131 ms | 215 ms / 356 ms; 210 ms / 473 ms | 170 ms / 224 ms; 169 ms / 331 ms | 27 | 23 ms; 22 ms | met |
| 2,000 | 319 ms | 92 ms | 159 ms / 425 ms | 117 ms / 215 ms | 29 | 25 ms | met |

Below 5,000 the time hardly falls: the index lookup that lists every match and the HTTP round trip are left. A run at 2,000 with a floor of 69 ms (the processor at 97%) gave a p95 of 719 ms and is not in the table. At 200 sources and 100 MB the limit costs nothing: p95 389 ms before and 380 ms after, and in a second pair 605 ms and 255 ms; 12 of the 41 queries are cut there (a common word is in about 20,000 of 168,436 passages).

The figures that count are staging's (§3: one processor and 1 GB of memory for the database, which then holds 4.8 GB on disk): not run yet.
