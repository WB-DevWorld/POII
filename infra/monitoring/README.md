# POII alert rules

`poii-alerts.yml` holds the Prometheus alert rules for POII's own metrics (ADR-0015 §8, Monitoring). The monitoring server (Prometheus, Grafana and Alertmanager) and its configuration live in a separate private repository; it loads this file.

`poii-targets.yml` holds the queries for ADR-0015's speed and error targets as recording rules (API reads p95 ≤ 300 ms and writes p95 ≤ 800 ms, 5xx under 0.5%, failed page loads under 0.5%, LCP, INP and CLS at p75 per device class), over 7 days, and seven warning alerts for when one of those 7-day figures misses its target (below). The monitoring server does not load it today, so neither the figures nor those alerts exist there yet; how to read them, in Grafana's Explore or as recorded series: [`docs/runbooks/monitoring.md`](../../docs/runbooks/monitoring.md) §5; what the alerts mean and the owner's step to load the file: §6. How the metrics reach it, and the token they need: [`docs/runbooks/monitoring.md`](../../docs/runbooks/monitoring.md).

## What the rules expect

- The agent on the app server scrapes each POII API at `http://poii-api-internal:3001/metrics` with `job="poii-api"`, and adds an `environment` label (`staging` or `production`) to the target. The alerts group by `environment` and name it in their summary.
- Staging is scraped today. Production is covered by the same rules without a change, and is scraped from launch day only, after its first deploy ([`docs/runbooks/monitoring.md`](../../docs/runbooks/monitoring.md) §7): until then it has no series, so nothing about it can fire, and no silence or inhibit is needed. Only its two outside uptime monitors exist before launch, created paused; resuming them is a launch-day step. Its scrape keeps `job="poii-api"` (§2 there has the scrape config).
- Recording and remote-write settings are up to the monitoring repository; these rules use only the series below and `up`.

## Alerts

| Alert | Fires when | Severity |
| --- | --- | --- |
| `PoiiApiDown` | `up` is 0 for 2 minutes | critical |
| `PoiiMetricsMissing` | no `up` for `job="poii-api"` has arrived for 10 minutes (the agent or its sending is down; nothing else can fire then) | warning |
| `PoiiHighErrorRate` | more than 1% of answers were 5xx over 5 minutes | critical |
| `PoiiSlowResponses` | the 95th percentile of response time is above 1.5 s over 10 minutes. Left out by the `kind` label the API puts on every request (`ai`, `import`, `transfer`), because they move whole files or wait for a provider by design: AI preview, execute and run (`/v1/ai/run` too), uploads and their parts, conversation imports, restore, backup and its download, exports and their files, and a source's held original (ADR-0023 §8) | warning |
| `PoiiBackupMissing` | no scheduled backup has succeeded for 26 hours (also when none ever has) | critical |
| `PoiiBackupFailed` | the newest scheduled backup run failed | critical |
| `PoiiDiskFilling` | the storage disk is more than 75% full for 5 minutes (the same figure as `/health/disk`) | warning |
| `PoiiJobsFailing` | a background job of some kind failed for good in the last hour | warning |
| `PoiiJobsWaiting` | a queued job has been due for more than 15 minutes | warning |
| `PoiiAiSpendNearCap` | spent plus reserved AI spend is above 80% of a provider's monthly cap | warning |
| `PoiiMetricsPartUnreadable` | POII could not read one part of its figures (jobs, backups, disk, AI) more than twice in 15 minutes, so the alerts built on it may stay silent | warning |

Memory, CPU and PostgreSQL alerts for the server itself, and certificate expiry, belong to the monitoring repository (node and PostgreSQL exporters, the uptime service); they are not POII's own metrics.

### Alerts on the targets (`poii-targets.yml`)

Each reads the recorded 7-day figure of its target, needs a minimum of traffic so that a miss rests on at least 25 requests or page views on the wrong side of the target, and must hold for 1 hour. All are warnings: a ticket, not a page. They exist on the monitoring server only once it loads `poii-targets.yml` ([`docs/runbooks/monitoring.md`](../../docs/runbooks/monitoring.md) §6).

| Alert | Fires when, over the last 7 days | Minimum traffic | Labels |
| --- | --- | --- | --- |
| `PoiiReadsSlowerThanTarget` | under 95% of reads answered within 300 ms (`poii:api_read_within_target:ratio_7d < 0.95`) | 500 reads (`poii:api_reads:increase_7d`) | `environment` |
| `PoiiWritesSlowerThanTarget` | under 95% of writes answered within 800 ms (`poii:api_write_within_target:ratio_7d < 0.95`) | 500 writes (`poii:api_writes:increase_7d`) | `environment` |
| `PoiiErrorShareAboveTarget` | 0.5% or more of the answers were 5xx (`poii:api_server_errors:ratio_7d >= 0.005`) | 5,000 requests (`poii:api_requests:increase_7d`) | `environment` |
| `PoiiPageLcpAboveTarget` | under 75% of page views showed their main content within 2.5 s (`poii:web_vitals_lcp_within_target:ratio_7d < 0.75`) | 100 views with an LCP (`poii:web_vitals_lcp_views:increase_7d`) | `environment`, `device` |
| `PoiiPageInpAboveTarget` | under 75% of page views with an interaction answered within 200 ms (`poii:web_vitals_inp_within_target:ratio_7d < 0.75`) | 100 views with an INP (`poii:web_vitals_inp_views:increase_7d`) | `environment`, `device` |
| `PoiiPageClsAboveTarget` | under 75% of page views kept their layout shift at 0.1 or less (`poii:web_vitals_cls_within_target:ratio_7d < 0.75`) | 100 views with a CLS (`poii:web_vitals_cls_views:increase_7d`) | `environment`, `device` |
| `PoiiWebErrorShareAboveTarget` | 0.5% or more of signed-in page loads failed (`poii:web_errors:ratio_7d >= 0.005`) | 5,000 page loads (`poii:web_page_loads:increase_7d`) | `environment` |

The API figures leave out `ai`, `import` and `monitoring` requests, the error share `monitoring` only, as their recording rules in `poii-targets.yml` say.

## Metrics

All labels come from a small fixed set. None carries a path, an id, a title, a query, a request body or source text.

| Metric | Type | Labels |
| --- | --- | --- |
| `poii_http_requests_total` | counter | `method` (GET, POST, … or OTHER), `route` (template such as `/v1/sources/:id`, `/v1/auth/*` for sign-in, `unmatched` for no route), `status_class` (`2xx` … `5xx`, `aborted` when the client left first), `kind` (below) |
| `poii_http_request_duration_seconds` | histogram, buckets 5 ms to 10 s (0.3 s, 0.8 s and 1.5 s are three, so the targets and the alert read exactly) | `method`, `route`, `status_class`, `kind`, as above |
| `poii_http_server_errors_total` | counter of 5xx answers | `route` |
| `poii_web_vitals_lcp_seconds`, `poii_web_vitals_inp_seconds`, `poii_web_vitals_cls` | histograms of page timing from signed-in people's browsers (`POST /v1/page-timing`): LCP buckets 0.5 s to 20 s, INP 25 ms to 2 s, CLS 0.01 to 1 (2.5 s, 200 ms and 0.1 are edges) | `route` (a page's route template such as `/sources/[id]/read`; past 100 distinct ones, `other`), `device` (`phone` under 600 px, `desktop`) |
| `poii_web_vitals_reports_total` | counter of page timing reports | `outcome` (`recorded`, `rate_limited`) |
| `poii_web_server_errors_total` | counter of the web app's own server errors for a signed-in person, sent by the web server (`POST /v1/web-errors`) | `kind` (`page` render, server `action`, `route` handler, `proxy`), `route` (a route template of the web app such as `/sources/[id]` or `/api/uploads/[id]`; `other` for one it does not list, and past 100 distinct ones) |
| `poii_web_browser_errors_total` | counter of failures only a signed-in person's browser saw (`POST /v1/web-errors` through the web app) | `kind` (`error` uncaught, `rejection` unhandled, `page`: the error page for an error raised in the browser, `form`: the error page right after a form was sent), `route` (a page's route template, as above) |
| `poii_web_error_reports_total` | counter of those error counts | `side` (`server`, `browser`), `outcome` (`recorded`, `rate_limited`) |
| `poii_unhandled_errors_total` | counter of errors that the API's error handler turned into a 5xx answer | `code` (the API's error code, such as `internal`; anything unexpected is `other`) |
| `poii_jobs` | gauge: jobs now queued, running or failed (ADR-0017) | `kind` (the kinds the code registers; anything else `other`), `status` |
| `poii_job_oldest_queued_age_seconds` | gauge: how long the oldest queued job has been due (a job waiting out a retry back-off counts from when it is due again) | `kind` |
| `poii_job_last_failure_timestamp_seconds` | gauge: when a job last failed for good, 0 if never | `kind` |
| `poii_backup_last_success_timestamp_seconds` | gauge: when the newest successful scheduled run finished (`ops_backup_run`), 0 if never | |
| `poii_backup_last_run_timestamp_seconds` | gauge: when the newest scheduled run started, 0 if none | |
| `poii_backup_last_run_status` | gauge: 1 for the newest run's status, 0 for the others | `status` (`running`, `succeeded`, `failed`) |
| `poii_backup_page_last_timestamp_seconds` | gauge: when the newest backup made from the Backup page was made (an `export_run` of kind `backup` that no scheduled run wrote), 0 if none; `time() - x` is the time since | |
| `poii_storage_disk_used_ratio` | gauge, 0 to 1 | |
| `poii_ai_month_spent_usd`, `poii_ai_month_reserved_usd`, `poii_ai_month_cap_usd` | gauges: this calendar month (UTC), amounts only; the cap is the one in force (stored by the owner in POII, else `POII_AI_MONTHLY_CAP_USD_*`) | `provider` (`anthropic`, `openai`) |
| `poii_db_pool_connections`, `poii_db_pool_max_connections` (the connections for requests and those for long work, together) | gauges | `state` (`total`, `idle`, `waiting`) |
| `poii_metrics_collect_errors_total` | counter | `part` (`jobs`, `backups`, `disk`, `ai`) |
| `poii_build_info` | gauge, always 1 | `version` (the commit) |
| `process_*`, `nodejs_*` | Node's default metrics: CPU, resident memory, heap, event loop lag and use, GC, handles | as the library sets them |

`kind` says which ADR-0015 target a request belongs to: `ai` (AI preview and run) and `import` (conversation imports, uploads, import batches, the raw-export backfill, restore) are left out of the API speed target; `transfer` (backup and export downloads, and a source's held original) counts; `monitoring` (`/metrics`, `/health/*`, page timing reports) is nobody's request; `standard` is every other route. The list is `ROUTE_KINDS` in `apps/api/src/metrics/metrics.ts`, and `metrics.api.test.ts` checks that every route named there exists.

Times are Unix timestamps rather than ages, so they stay right however long a scrape is delayed; an age is `time() - <metric>`.

## Checking the rules

CI runs all four on every pull request (the `verify` job's step "Monitoring rules (promtool check and test)", with the same image pinned by digest). By hand, each command runs Prometheus's own tool from its image (no install), from this directory:

```sh
docker run --rm --entrypoint promtool -v "$PWD:/rules:ro" -w /rules prom/prometheus:v3.16.0 check rules poii-alerts.yml
docker run --rm --entrypoint promtool -v "$PWD:/rules:ro" -w /rules prom/prometheus:v3.16.0 test rules poii-alerts.test.yml
docker run --rm --entrypoint promtool -v "$PWD:/rules:ro" -w /rules prom/prometheus:v3.16.0 check rules poii-targets.yml
docker run --rm --entrypoint promtool -v "$PWD:/rules:ro" -w /rules prom/prometheus:v3.16.0 test rules poii-targets.test.yml
```

`poii-alerts.test.yml` feeds each alert the data it is meant for and checks that it fires, with its exact wording, and that it stays quiet otherwise. `poii-targets.test.yml` feeds the target queries made-up traffic and checks each figure, including that AI, import and monitoring requests stay out of the API figures, and checks each target alert three ways: it fires on a miss with enough traffic (and not before its hour), stays quiet when the target is met, and stays quiet on a miss with too little traffic. In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` in front so the container paths are not rewritten.
