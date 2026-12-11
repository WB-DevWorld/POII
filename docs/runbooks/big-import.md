# Big import at full size

How to check the ADR-0015 target **500 conversations (about 300 MB) without exceeding 1 GB of API memory; resumes after a dropped connection**: write a made-up chat archive of that size, send it through POII's real upload and import path to an API process of its own on a database of its own, sample that process's memory the whole time, and remove everything again. The figures measured so far and the verdict are in [`docs/release-one-status.md`](../release-one-status.md), row "Big import".

Nothing here runs in CI at size. CI runs only `apps/api/test/big-import.api.test.ts` (12 conversations, about 2 MB, the upload resumed) and `apps/api/test/synthetic-archive.unit.test.ts`.

## 1. What the two tools do

**`synthetic-archive`** (`apps/api/src/ops/synthetic-archive.ts`, text from `synthetic-text.ts`) writes a ZIP in the shape a person downloads from ChatGPT (default) or Claude (`--kind claude`), deterministically from a seed:

- `conversations.json` of about `--mb` million bytes holding `--conversations` conversations. The conversations are written in the same made-up voice as the synthetic workspace of [`search-speed.md`](search-speed.md): ordinary and invented words, two topics each, code names, code blocks, numbers. Sizes follow the same log-normal spread (many short conversations, a few very long ones, at most 20 times the mean); at 500 conversations and 300 MB the largest is 7.1 MB. Nothing is real: no conversations of anyone, no names, no addresses, no `@`.
- A ChatGPT archive holds each conversation as a `mapping` tree with a hidden system message, a model name, and in about one conversation in ten an older reply on another branch (a regenerated answer); one conversation in five sits in one of three projects (`gizmo_id`). Beside it: `user.json` (no address), `message_feedback.json`, `shared_conversations.json`, a short `chat.html` and three made-up pictures, all of which POII lists as not read.
- A Claude archive lists `chat_messages` with the text in both `text` and `content`, as Claude's export does, beside `users.json` and `projects.json`.
- `conversations.json` is deflated, as the services ship it (about a third of its size). `--store` keeps it uncompressed, so the upload is as large as the JSON. The same options give the same `conversations.json`, byte for byte; on the same Node.js, the same ZIP.

**`import:big`** (`apps/api/src/ops/big-import.ts`) measures one import:

1. It refuses a database that has a workspace, so it never imports into a real one. Without `--file` it writes the archive above to a temporary folder.
2. It starts the API as a child process (`apps/api/src/ops/big-import-api.ts`: the same modules, body parsers, job runner and error reporting as `main.ts`, listening on `127.0.0.1:<--port>` only; the local-owner identity, AI off, a temporary storage folder, none of the shell's other settings). The child sends its memory over an IPC channel every `--sample-ms` (default 250 ms): resident size (RSS), heap used and total, external and array buffers, its CPU time, and the operating system's peak RSS, so a peak between two samples is not missed.
3. Through the real HTTP API, as the web uploader does: `POST /v1/uploads`, every part (`PUT …/parts/:i`, 8 MiB by default), `POST …/complete`, then the `upload.assemble` job; `POST /v1/import-batches` and the `import.read` job that lists every conversation; `POST …/decisions` (every conversation "bring in"); `POST …/import` and the `import.items` job that makes a source of each one, with its passages for search.
4. It reports, per stage, the time and the API's memory (largest and median) and CPU seconds; the jobs' own times; the peak RSS; the API's RSS before the upload and after the import once garbage is collected; how many conversations were listed, imported, failed or unreadable; sources, revisions, passages and the database's size; anything refused. The target is met when the run is at the target's size, every conversation is imported once, nothing is refused and the peak RSS stays at or below 1 GB (10^9 bytes; staging's API container is limited to 1 GiB). It exits 1 on any failure, whatever the size.
5. With `--resume`: on the first pass every fourth part is held back, as a dropped connection would lose it; completing the upload must then be refused (`upload_incomplete`), the API is asked which parts arrived and the missing ones are sent again. Part-way through the import job (at 40%) the API process is killed outright, with no shutdown, and started again: the job, still holding its lease, must be claimed again once the lease runs out (up to 60 s) and finish the remaining items, with no conversation imported twice.

`--heap-mb N` starts the API with `--max-old-space-size=N`. Node sizes its heap from the memory it may use: in a 1 GiB container (staging's API) the heap limit is about 587 MB, on a 32 GB development machine about 4.5 GB. `--heap-mb 512` makes a development machine's API collect garbage about as early as staging's.

## 2. Run it locally

On a development machine with the local PostgreSQL from `compose.yaml`. At 500 conversations and 300 MB it needs about 2 GB of free disk while it runs (a database of about 1 GB, the API's storage folder of about 0.6 GB, the 100 MB archive; with `--store` about 0.4 GB more) and took 8 to 10 minutes on a shared 16-thread development machine on 2026-12-05; 100 conversations and 40 MB take about 2 minutes. Everything but the database goes when the run ends. Measure the built API (`node dist/…`): from the TypeScript sources (`pnpm import:big`) the API runs under `tsx`, which adds its compiler to the API's memory and about 20 s to its start.

```bash
cd apps/api
# A database of its own on the local PostgreSQL (compose.yaml), never your working one. PGPASSWORD as in your .env.
export PGPASSWORD=<the local password>
docker compose exec postgres createdb -U poii poii_big_import
export DATABASE_URL=postgres://poii@localhost:5433/poii_big_import
pnpm migrate
pnpm --filter @poii/contracts build && pnpm --filter @poii/mcp-tools build && pnpm build
node dist/ops/big-import.js --conversations 500 --mb 300 --seed poii --port 4984 --out "${TMPDIR:-/tmp}/big-import-report.json"
# Drop it afterwards; a second run needs a fresh database (the measurement refuses one with a workspace).
docker compose exec postgres dropdb -U poii --force poii_big_import
```

Other runs: `--resume` (held-back parts and a killed API), `--heap-mb 512` (staging's heap), `--store` (a 300 MB upload), `--kind claude`, `--file <archive.zip>` (any archive, for example a real export of your own on your own machine; the report then names no generated sizes). `pnpm synthetic:archive --out <file.zip> --conversations 500 --mb 300` writes the archive alone. The report file and any archive go outside the repository (`*.zip` is ignored there anyway): they are a run's output, not source.

## 3. Run it on the staging server (owner step, not done yet)

Staging's API runs in a container limited to 1 GiB of memory and 1 CPU, and its database to 1 CPU and 1 GiB (`POII_API_MEMORY_LIMIT`, `POII_DB_CPUS`, `POII_DB_MEMORY_LIMIT`), so its figures are the ones that count. **Not run yet.** It needs an API image that contains `dist/ops/big-import.js` (the first image built after this change merges). Ask the owner first: it keeps staging's one database CPU busy for the whole import (8 minutes on a development machine whose PostgreSQL could use several cores; expect longer), puts about 1 GB on the server's disk until the database is dropped, and about 1 GB more inside the short-lived container while it runs.

The measurement runs in a **separate, short-lived container** from the same API image, with the API container's own limits (`--memory 1g --cpus 1`), on staging's private network, against a database of its own (`poii_big_import`) next to staging's `poii` database, which it never touches. It is never run inside the live API container: both processes would share that container's 1 GiB, and the measured one could push the live API out of memory. `<api container>` and `<db container>` are the staging containers whose names end in `-api-1` and `-db-1` (`docker ps`).

Before you start: work as root on the server (`sudo -i` first; `sudo docker run … <( … )` fails, because sudo closes the extra file the password comes through), and inside `tmux`, so a dropped SSH connection does not end a long step. **Pick the staging pair, not production's**: both have names ending in `-api-1`. `for c in $(docker ps --format '{{.Names}}' | grep -E -- '-api-1$'); do echo "$c $(docker exec "$c" printenv WEB_BASE_URL)"; done` shows each with its address; then `API=<the name whose address is staging's>` (typed without the `< >`) and `DB=${API%-api-1}-db-1`, so the two belong together. A new terminal forgets these names: set them again there.

1. **Check the disk.** `docker exec <db container> df -h /var/lib/postgresql/data`. The disk alert fires at 75% (`docs/runbooks/uptime-and-disk-alert.md`); production shares the server. If the run would cross 75%, use `--conversations 500 --mb 150` and say so with the figures, or stop.
2. **Find the image and the network** of the running API:

   ```bash
   docker inspect <api container> --format '{{.Config.Image}}'
   docker inspect <api container> --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}'   # the one ending in _backend
   ```

3. **Make the database and migrate it** with the image's own migrations (the API container already holds the database password; never type it):

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'CREATE DATABASE poii_big_import'
   docker exec -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_big_import <api container> node dist/migrate.js
   ```

   If `CREATE DATABASE` says `already exists`, an earlier run was not cleaned up: do step 5, then this step again.

4. **Measure** in the separate container. The password is handed over from the API container without being printed or typed (`--env-file` reads the one line; bash is needed for `<( … )`):

   ```bash
   docker run --rm --init --name poii-big-import --memory 1g --cpus 1 --network <backend network> \
     --env-file <(docker exec <api container> printenv | grep '^PGPASSWORD=') \
     -e DATABASE_URL=postgres://poii@poii-db-internal:5432/poii_big_import \
     <api image> node dist/ops/big-import.js --conversations 500 --mb 300 --seed poii --port 4984 --resume 2>&1 | tee ~/big-import-report.txt
   ```

   `--init` lets Ctrl-C stop it within seconds; without it the run ignores Ctrl-C and goes on to the end (to stop it then, `docker stop poii-big-import` from a second terminal). Either way, do step 5 afterwards. `tee` keeps a copy of what it prints in `~/big-import-report.txt` on the server. The verdict is the last line, `Target: …`; peak RSS is on the `Memory:` line. The `Context:` line shows the server's CPUs and memory, not the container's limits; its `heapLimitMb` (about 590 under 1 GiB) is what shows the limit took effect.

   It prints a line per stage and the report. The archive, the API's storage folder and the report live inside that container and go with it (`--rm`); add `-v /tmp:/out` and `--out /out/big-import.json` to keep the report. The measuring process shares the container's 1 GiB with the API it measures (it holds one 8 MiB part at a time), so the limit is a little stricter than the live API's. Run it at a quiet time: staging's own traffic shares the database's one CPU.
5. **Drop the database**, always, also after a failure:

   ```bash
   docker exec <db container> psql -U poii -d poii -c 'DROP DATABASE IF EXISTS poii_big_import WITH (FORCE)'
   ```

6. **Record** the figures, the date, the image's commit and "staging: API 1 CPU and 1 GiB, database 1 CPU and 1 GiB" in the Big import row of `docs/release-one-status.md`.

## 4. Reading the result

- **Peak RSS** is the figure the target names: the operating system's own peak for the API process, not only the highest sample. With `--resume` there are two API processes; the higher peak counts. RSS at rest differs between systems (290 to 320 MB before any upload on the Windows development machine); read a peak next to the idle figure the report gives.
- **Heap used** shows what the import holds in JavaScript; **external** and **array buffers** show file and network buffers (upload parts, ZIP reading). A heap that rises across the import stage and stays up after the garbage collection at the end would be a leak; one that falls back to the idle figure is not.
- **Where the memory went** on 2026-12-05 (500 conversations, 300 MB): the highest heap was while the batch was read (290 MB), because the read job writes the listed conversations 200 at a time and holds those 200, parsed, until then (`FLUSH_EVERY` in `apps/api/src/modules/import-library/import-library.service.ts`); importing holds one conversation at a time (heap median 119 MB). An archive of a few hundred very long conversations (several MB each) would raise the reading peak in proportion; flushing by size as well as by count would bound it. Not changed: the target is met.
- **Time** is mostly the database's: the stage's **API CPU** seconds next to its wall time say how much of it the API itself spent. Each conversation is one transaction that stores the text, builds its whole-text and per-passage search vectors and their indexes, records an arrival and an audit event, and looks for the same text elsewhere in the workspace.
- `refused` lists anything the API refused or failed that the run did not ask for. A held-back part's refusal (`upload_incomplete`) is asked for and is reported under Resume instead.
