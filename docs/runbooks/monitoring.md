# Monitoring: POII's own metrics

How the monitoring agent on the app server reads POII's metrics, and what has to be set for it. ADR-0015 §8 ("Monitoring, self-hosted and lightweight"). The owner chose a separate monitoring server running Prometheus, Grafana and Alertmanager; its stack and the agent's configuration live in a separate private repository. This runbook covers only POII's side.

**Status: set up for staging on 2026-12-02.** Staging has `POII_METRICS_TOKEN`, and the agent scrapes it through its staging relay (`CURRENT-WORK.md`, 2026-12-02). **Production is prepared, not scraped.** The alert and target rules already cover it (they group by `environment`); its token goes into its Dokploy environment before its first start, and its scrape is added on launch day, after the first deploy, in the order of §7. Until then the monitoring server has no production series, so nothing about production can alert.

## What POII offers

- `GET /metrics` on the API, in the Prometheus text format. The metric names, their labels and the alert rules are in [`infra/monitoring/README.md`](../../infra/monitoring/README.md); the route is listed in [`docs/api.md`](../api.md) under Health.
- It needs the header `Authorization: Bearer <POII_METRICS_TOKEN>`. Without that variable the route does not exist (404); with it, any other header gets 401. No signed-in person is involved.
- Labels never carry a path, an id, a title, a query, a request body or source text; AI figures are amounts only.
- Page timing from signed-in people's browsers (§5): the web app's `POST /api/page-timing` passes a page's route template, its device class and up to three numbers to the API's `POST /v1/page-timing`, which adds them to histograms on `/metrics` and keeps nothing else. It is counted while the token is set, and dropped otherwise.
- Error counts from the web app (§5): the web app has no `/metrics` of its own, so it counts its failures in the API's, through `POST /v1/web-errors`, the same way. Its server sends `{ side: "server", kind, route }` for each page render, server action, route handler or proxy that throws for a signed-in person (from `onRequestError` in `apps/web/src/instrumentation.ts`, with that request's session); a signed-in person's browser sends `{ kind, route }` to the web app's `POST /api/web-errors` for an uncaught error, an unhandled rejection or an error page the server did not see. The API adds one to `poii_web_server_errors_total` or `poii_web_browser_errors_total` and keeps nothing else. Never a message, a stack, an address, a query, a title, the user agent or any other text: the error itself is never read.

## 1. Set the token in Dokploy

1. Make a random token of at least 32 characters, for example the output of `openssl rand -hex 32`. Use a different one per environment. Never paste it into an issue, a PR or a chat.
2. In Dokploy open the POII project, the Compose service of the environment (staging first), tab **Environment**. Add a line `POII_METRICS_TOKEN=<the token>` and save. The deploy workflow changes only `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` there and keeps every other line; it hides any value whose name contains `TOKEN` in its logs.
3. **Deploy** the service (or wait for the next merge). `compose.dokploy.yaml` passes the variable to the `api` container only; the web app never receives it (`infra/scripts/check_compose.py` fails the build otherwise). The API refuses to start with a token shorter than 32 characters or one containing spaces.
4. Give the same token to the agent through the monitoring repository's own secret handling, never through this repository.

To change the token later, change it in both places and redeploy POII; the API reads it at start.

## 2. Let the agent reach the API

The agent scrapes **`http://poii-api-internal:3001/metrics`**. `poii-api-internal` is the API's alias on the POII Compose service's private network `backend` (the same alias the web app uses as `API_INTERNAL_URL`). That network is internal: it has no way out, and nothing outside it can reach in.

- **Join the agent to that network.** Docker names it after the Compose project, `<project>_backend`; on the server, `docker network ls --filter name=backend` lists it. In the agent's own Compose file declare it as an external network with that name; the agent keeps its usual network for sending its data out.
- **Scrape settings** (Prometheus in agent mode; Grafana Alloy's `prometheus.scrape` takes the same values):

  ```yaml
  scrape_configs:
    - job_name: poii-api              # the alert rules expect this name
      scrape_interval: 30s
      metrics_path: /metrics
      authorization:
        type: Bearer
        credentials_file: /run/secrets/poii-metrics-token   # holds POII_METRICS_TOKEN, nothing else
      static_configs:
        - targets: ["poii-api-internal:3001"]
          labels:
            environment: staging      # the alert rules group and name alerts by it
  ```

- **Do not use the plain name `api`.** Because `api` serves `/health` through a Dokploy domain, Dokploy also joins it to the shared `dokploy-network`, where the name `api` can belong to other applications, including the other POII environment. That shared network is also why the route needs a token at all.
- **Two environments on one server.** Staging and production each have a `backend` network with the same alias `poii-api-internal`. An agent joined to both cannot tell them apart by that name. Run one scrape per environment from an agent joined to that environment's network only, or ask for an environment-specific alias (a change to `compose.dokploy.yaml`, which is gated). The monitoring repository does the first: one relay per POII environment, each joined to that environment's network only (`CURRENT-WORK.md`, 2026-12-02).
- **Production's scrape.** Each environment has its own token, and an agent's `authorization` belongs to a scrape config, so production needs a second scrape config. Prometheus refuses two scrape configs with the same `job_name`, so the second one gets its own name and sets `job` back to `poii-api`, which the alert rules expect:

  ```yaml
    - job_name: poii-api-production     # its own name; the relabel below makes its series job="poii-api"
      scrape_interval: 30s
      metrics_path: /metrics
      authorization:
        type: Bearer
        credentials_file: /run/secrets/poii-metrics-token-production   # production's POII_METRICS_TOKEN only
      static_configs:
        - targets: ["<the production relay, as the monitoring repository names it>"]
          labels:
            environment: production   # exactly this word: the alerts name it in their summary
      relabel_configs:
        - target_label: job
          replacement: poii-api
  ```

  If the relay itself adds the token, the production target can instead sit in the staging scrape config as a second `static_configs` entry with `environment: production`, and no relabel is needed. Checked on 2026-12-12 with Prometheus v3.16.0, the image CI uses: `promtool check config` accepts both scrape configs side by side, and a throwaway Prometheus running them reported `up{job="poii-api", environment="production"}` for the second one. Its value was `0` there, because the relay did not exist: that is exactly what would raise `PoiiApiDown` for production if this scrape were added before launch (§7).

## 3. Nothing here opens a port

- `compose.dokploy.yaml` publishes no host port (the Compose check fails the build if one appears); the API only `expose`s 3001 inside Docker.
- Dokploy routes only paths starting with `/health` to the API (`staging-deploy.md`, Domains). `/metrics` is outside that prefix, so it is not reachable from the internet. Do not add a Dokploy domain for it.
- The web app reaches only `/v1` and `/health` on the API (`apps/web/src/lib/api.ts`, tested in `apps/web/test/api.test.ts`), so no page or route handler forwards to `/metrics`, whatever a URL segment holds.
- The agent sends its data outward with `remote_write`. The monitoring server never connects to the app server.

## 4. Check that it works

These print status codes or metric lines only, never the token.

- **The route is on and guarded** (from the web container, which has no token):
  `docker exec <web container> node -e "fetch('http://poii-api-internal:3001/metrics').then(r=>console.log(r.status))"` prints `401` once the token is set, `404` before.
- **Not public**: `curl -s -o /dev/null -w '%{http_code}\n' https://<host of the environment>/metrics` answers from the web app (a redirect to `/signin` or a 404), never with metrics. The hosts: `https://poii-staging.cetechbpa.com` and, once it runs, `https://poii.cetechbpa.com`.
- **The agent reads it**: on the monitoring server, `up{job="poii-api", environment="<env>"}` is `1`, and `poii_build_info{environment="<env>"}` shows the commit that environment serves (its `/health/ready`).

## 5. Reading the speed and error targets

ADR-0015's Targets for page speed, API speed and errors are measured on `/metrics` and read with the queries in [`infra/monitoring/poii-targets.yml`](../../infra/monitoring/poii-targets.yml). That file is a set of Prometheus recording rules, with seven warning alerts on them (§6); the monitoring server does not load it today. To read a figure, paste the rule's `expr` into Grafana's **Explore** with the Prometheus data source (nothing to install or change on the server), or have the monitoring repository load the file to get the figures as named series. Every figure is over the last 7 days and per `environment`.

- **Verdict first, percentile second.** Each target has a `..._within_target:ratio_7d` figure: the share of requests or page views at or under the target. The targets are bucket edges (300 ms, 800 ms, 2.5 s, 200 ms, 0.1), so that share is exact. The API target is met when it is at least 0.95, a page target when it is at least 0.75 (per device). The `:p95_7d` and `:p75_7d` figures estimate the percentile itself within one bucket; use them to see how far off a figure is, not for the verdict.
- **API speed.** Reads are GET and HEAD, writes POST, PUT, PATCH and DELETE. Each request carries a `kind`: `ai` (preview and run) and `import` (conversation imports, uploads, import batches, restore) are left out as the ADR says; `monitoring` (`/metrics`, `/health/*`, page timing reports) is nobody's request and is left out too; `transfer` (backup and export downloads) counts. `poii:api_route_duration_seconds:p95_7d` names the slow routes.
- **Errors.** `poii:api_server_errors:ratio_7d` is the share of the API's answers that were 5xx, monitoring left out; the target is under 0.005. Every error answer, the API's and the web app's route handlers' (page timing and error counts), carries a `requestId` (covered by `api.invariants.test.ts`, `page-timing.test.ts` and `error-tracking-counts.test.ts`).
- **Errors of pages and web requests.** `poii:web_errors:ratio_7d` is the share of signed-in page loads that failed; the target is the same, under 0.005. A load failed when the web server failed it (a page render, server action, route handler or the proxy threw: `poii_web_server_errors_total`), or when the browser showed the error page for an error the server never saw (`poii_web_browser_errors_total` of kind `page`, or `form` when it came within a minute of sending a form, for example a form loaded before an update whose action no longer exists). The page loads are the visits the root layout records, one per page it renders with the menu (`POST /v1/frame`, and `POST /v1/me/visit` from before it; `poii:web_page_loads:increase_7d`); every link in POII loads a whole page. Uncaught errors and unhandled rejections in the browser (kinds `error` and `rejection`) are counted too, but a page can work despite them, so they are not in the share: `poii:web_browser_errors:increase_7d` lists them by page. `poii:web_server_errors:increase_7d` names the failing routes. A browser counts each kind at most once per page view; the API takes at most 60 counts a minute from one person, and `poii:web_error_reports:increase_7d` shows how many it dropped (`rate_limited`).
- **Page speed.** Only pages with the menu, that is for a signed-in person, report, and only with JavaScript on. A view reports once, the first time the page is hidden or left, whichever way: a link, a form, the back button, closing the tab, typing an address. The report goes as the page unloads. POII's service worker sends `/api/*` straight to the network with static routing, so the report does not wait for the worker; while it did, Chromium lost most of them (browser tests, 2026-12-04, one report per page left by a link: 0 to 6 of 10 arrived under the worker, 10 of 10 with the route, as with no worker at all). A browser without static routing (Chromium has it) still passes the report through the worker's fetch handler, which leaves it alone; whether some are lost there has not been measured, as the browser tests run Chromium only. A report can still be lost when a browser or a connection dies, so the counts can be lower than the page views. LCP is only for pages loaded in full and in view; CLS is not measured by Safari and Firefox; INP only when there was an interaction, the click that leaves the page included.
- **How many it rests on.** `poii:web_vitals_reports:increase_7d` counts reports (`outcome="recorded"`) and those the per-person limit dropped (`rate_limited`: more than 60 a minute from one person, counted per API process). Each figure's own count, `poii:web_vitals_lcp_views:increase_7d` (and `_inp_`, `_cls_`), that is `sum by (environment, device) (increase(poii_web_vitals_lcp_seconds_count[7d]))`, says how many views it rests on: a few dozen views is no verdict. Staging serves the owner's and testers' sessions on a small server; its figures say how staging behaves, not production.
- **Page routes.** A report holds a route template from the web app's own list (`PAGE_ROUTES` in `apps/web/src/lib/page-timing.ts`); the web app refuses any other. The API keeps at most 100 distinct page routes; any beyond that are counted as `other`.
- **The lab half.** Lighthouse measures six key pages on a mid-range phone over slow 4G in CI, on every pull request. It is not a monitoring figure and nothing here reads it: [`docs/lighthouse.md`](../lighthouse.md) says what runs, where the results are and the budgets.

## 6. Alerts on the targets

`poii-targets.yml` has seven alerts, one per target figure: six in the group `poii-targets`, and the failed page loads in the group `poii-targets-web-errors`, which ends the file. Each reads the recorded figure of §5, so the alert and the figure read in Explore always agree, and each fires only when the miss rests on enough traffic and has lasted an hour. They are warnings: a ticket for the next working day, never a page. The fast alerts in `poii-alerts.yml` (`PoiiSlowResponses` above 1.5 s over 10 minutes, `PoiiHighErrorRate` above 1% over 5 minutes, both unchanged) catch a sudden fault; these catch a slow slide that the fast ones never see.

| Alert | Fires when, over the last 7 days, per `environment` | Minimum traffic in the 7 days | `for` |
| --- | --- | --- | --- |
| `PoiiReadsSlowerThanTarget` | `poii:api_read_within_target:ratio_7d < 0.95`: under 95% of reads answered within 300 ms | `poii:api_reads:increase_7d >= 500` | 1h |
| `PoiiWritesSlowerThanTarget` | `poii:api_write_within_target:ratio_7d < 0.95`: under 95% of writes answered within 800 ms | `poii:api_writes:increase_7d >= 500` | 1h |
| `PoiiErrorShareAboveTarget` | `poii:api_server_errors:ratio_7d >= 0.005`: 0.5% or more of the answers were 5xx | `poii:api_requests:increase_7d >= 5000` | 1h |
| `PoiiPageLcpAboveTarget` | `poii:web_vitals_lcp_within_target:ratio_7d < 0.75`, per `device` | `poii:web_vitals_lcp_views:increase_7d >= 100` | 1h |
| `PoiiPageInpAboveTarget` | `poii:web_vitals_inp_within_target:ratio_7d < 0.75`, per `device` | `poii:web_vitals_inp_views:increase_7d >= 100` | 1h |
| `PoiiPageClsAboveTarget` | `poii:web_vitals_cls_within_target:ratio_7d < 0.75`, per `device` | `poii:web_vitals_cls_views:increase_7d >= 100` | 1h |
| `PoiiWebErrorShareAboveTarget` | `poii:web_errors:ratio_7d >= 0.005`: 0.5% or more of signed-in page loads failed | `poii:web_page_loads:increase_7d >= 5000` | 1h |

- **The minimums** are chosen so that a miss rests on at least 25 requests or page views on the wrong side of the target: 5% of 500, 25% of 100, 0.5% of 5,000 (requests, or page loads). Below them an alert stays silent whatever the figure, so a quiet staging server does not raise one for a handful of slow requests; its figure and count can still be read in Explore. To judge on less traffic, lower the number in `poii-targets.yml` and its test in `poii-targets.test.yml`.
- **`for: 1h`** is 12 rounds of the 5-minute group. A figure that only touches its target, or a count that has just reached its minimum, does not raise an alert.
- **The value** of each alert is the figure itself: its description names the share within the target.
- **Clearing takes up to 7 days.** A 7-day figure recovers only as the bad days leave the window, so the alert can keep firing for a week after the cause is fixed. Once the fix is deployed, check it over one day: paste the figure's `expr` from `poii-targets.yml` into Explore with `[1d]` in place of `[7d]`. If the one-day figure meets the target, silence the alert in Alertmanager for 7 days with a comment naming the fix.

### What to do

- **`PoiiReadsSlowerThanTarget`, `PoiiWritesSlowerThanTarget`.**
  1. Which routes: `topk(10, poii:api_route_duration_seconds:p95_7d{environment="<env>", kind=~"standard|transfer"})` in Explore. One route far ahead of the rest is usually one slow query or one large answer; look at that route's code and its database query.
  2. Still happening, or a past bad day: the same figure over one day, as under "Clearing" above.
  3. The whole API slow: the database pool (`poii_db_pool_connections{state="waiting"}` above 0 means requests wait for a connection), event loop lag (`nodejs_eventloop_lag_seconds`), the API's memory (`process_resident_memory_bytes`), and the server's CPU and memory on the monitoring server's own dashboards. A long import or backup job runs inside the API and can slow everything else while it runs (`poii_jobs{status="running"}`).
  4. A route that by design waits for an AI provider or brings in a file, and is still counted as `standard`, belongs in `ROUTE_KINDS` (`apps/api/src/metrics/metrics.ts`). Naming it there narrows what the target covers, so only for a route that truly is AI or an import, and say so in the pull request.
- **`PoiiErrorShareAboveTarget`.**
  1. Where: `topk(10, sum by (route) (increase(poii_http_server_errors_total{environment="<env>"}[7d])))` and, by the API's error code, `sum by (code) (increase(poii_unhandled_errors_total{environment="<env>"}[7d]))`.
  2. Why: error tracking ([error-tracking.md](error-tracking.md)) groups the same errors with their stack traces, and the API's log has an `api.error` line for each, with its request id.
  3. One bad day (a database outage, a faulty release) can carry the 7-day share for a week: see "Clearing" above.
- **`PoiiPageLcpAboveTarget`, `PoiiPageInpAboveTarget`, `PoiiPageClsAboveTarget`.**
  1. Which pages: `poii:web_vitals_lcp_route_seconds:p75_7d{environment="<env>", device="<device>"}` for LCP; for INP and CLS, the same with the metric changed, for example `histogram_quantile(0.75, sum by (environment, device, route, le) (rate(poii_web_vitals_inp_seconds_bucket{environment="<env>", device="<device>"}[7d])))`.
  2. How many views it rests on (§5, "How many it rests on"): on staging they come from the owner's and testers' own devices and networks, and a few slow sessions can move them.
  3. Usual causes. LCP: a slow API answer behind the page (see the reads alert), or more JavaScript or HTML than the page needs (CI's page weight check passes under 170 KB, so look at what the page fetches after load). INP: work in the browser after a tap or click, such as a long list rendered at once. CLS: content that arrives after the first paint and pushes the page down, such as an image or a notice without a reserved space.

- **`PoiiWebErrorShareAboveTarget`.**
  1. Where: `topk(10, poii:web_server_errors:increase_7d{environment="<env>"})` for what the web server failed (by kind: `page`, `action`, `route`, `proxy`, and page route template), and `poii:web_browser_errors:increase_7d{environment="<env>", kind=~"page|form"}` for the error pages only the browser saw.
  2. Why: error tracking ([error-tracking.md](error-tracking.md)) has the web server's errors with their stack traces when it is on; the browser's counts have only the route and the kind, so open that page on staging and repeat what its people do.
  3. A share that rests on few loads is noisy, and one bad day carries it for a week: see "Clearing" above. `poii:web_error_reports:increase_7d` says how many counts the per-person limit dropped (`rate_limited`): the figure is that much low.

### Loading the targets on the monitoring server (owner)

The monitoring server loads `poii-alerts.yml` only, so today neither the figures of §5 nor these alerts exist there. To load them:

1. **In the monitoring repository**, copy POII's `infra/monitoring/poii-targets.yml` from `main` beside its copy of `poii-alerts.yml`, in the same way and with the same kind of header naming the POII commit, so that its Prometheus loads it as a rule file.
2. **Check the copy** there as `poii-alerts.yml` is checked: `promtool check rules` on it, and POII's own tests against it (`poii-targets.test.yml` beside the copy, then `promtool test rules poii-targets.test.yml`), with the same Prometheus image.
3. **Commit and redeploy** the monitoring service.
4. **Check:** Prometheus's rule page (`/rules`) lists the groups `poii-targets` and `poii-targets-web-errors` with no error; its alert page lists the seven alerts above, inactive unless staging misses a target with enough traffic; in Grafana's Explore, `poii:api_read_within_target:ratio_7d` answers for `staging` (allow one 5-minute round).
5. **Cost:** every 5 minutes the group reads 7 days of samples. `prometheus_rule_group_last_duration_seconds` for each group (its `rule_group` label ends in `;poii-targets` or `;poii-targets-web-errors`) says how long a round takes; if it comes near 5 minutes, raise the group's `interval` in POII's file through a pull request, never in the copy.

Copy it again whenever POII's `poii-targets.yml` changes, as for `poii-alerts.yml`. CI checks and tests both files on every pull request (`.github/workflows/ci.yml`, step "Monitoring rules (promtool check and test)"), so a copy taken from `main` has passed them.

## 7. Production on launch day

Production is monitored exactly as staging is: the same rules, grouped by `environment`, read `environment="production"` as soon as its series arrive (`poii-alerts.test.yml` checks that `PoiiApiDown` names production alone when only production is down). No rule names staging. What production lacks before launch is its scrape, which is added on launch day, and active uptime monitors: the two production monitors are created paused before launch and resumed on launch day. The order is below.

### Why on launch day, and not earlier with a silence

Before launch the monitoring server has no production series at all, so no POII alert can fire for production, and `PoiiMetricsMissing` keeps reading staging (both checked in `poii-alerts.test.yml`). Nothing in Prometheus or Alertmanager has to be muted, so nothing there has to be remembered to unmute. The other ways were weighed and not chosen:

- **A silence in Alertmanager** expires on its own date, which may come before launch (then it pages) or after (then it hides a real production outage).
- **An inhibit rule, or a `paused` label on the target that the rules skip**, lives in the monitoring repository, outside this one's tests, and keeps hiding production alerts after launch until someone removes it. A forgotten mute fails silently; a forgotten scrape shows up as an open step in the launch checklist ([production-deploy.md](production-deploy.md#first-activation), step 8) and in §4's check.
- **Scraping early cannot work anyway.** The relay must join production's `backend` network, which Docker creates only when Dokploy first starts the production service; and an API without `POII_METRICS_TOKEN` answers 404, so `up` is 0 and `PoiiApiDown` fires (as on staging until its token was set on 2026-12-02).

The uptime monitors are the one thing muted before launch: the owner creates `POII production ready` and `POII production disk` paused, so they are ready and need only resuming ([uptime-and-disk-alert.md](uptime-and-disk-alert.md#production-created-paused-resumed-on-launch-day)). For the reason given above for an inhibit, a paused monitor stays silent until someone resumes it, and nothing in this repository can see that it is paused; so resuming them is an explicit step of the launch checklist ([production-deploy.md](production-deploy.md#first-activation), step 8), right after the first deploy is green.

### The steps

1. **Before the first start** (Dokploy, [production-deploy.md](production-deploy.md#in-dokploy) step 2): add production's own `POII_METRICS_TOKEN`, made as in §1, never the staging one. The API then serves `/metrics` from its first start, and the token is ready for the agent.
2. **Right after the first deploy is green** ([production-deploy.md](production-deploy.md#first-activation) step 6): **resume the two paused production uptime monitors** ([uptime-and-disk-alert.md](uptime-and-disk-alert.md#on-launch-day-resume-them)). Not before: until production answers, they would email at once.
3. **Run the production backup schedule once** ([backup-and-restore-drill.md](backup-and-restore-drill.md) §4, "Run now"), and see `backup.lastStatus` `succeeded` in `https://poii.cetechbpa.com/health/version`. Without that run `PoiiBackupMissing` (critical) fires about 5 minutes after the first scrape, because a database that never had a backup counts as missing one.
4. **In the monitoring repository**: start the production relay, joined to production's `backend` network only; give the agent production's token through that repository's own secret handling; add the production scrape (§2, "Production's scrape"); redeploy the agent. Anything else that repository does for staging by name (the blackbox prober, dashboards, Alertmanager routes or receivers), add for production the same way there; this repository cannot see those.
5. **Check** as in §4 with `<env>` = `production`: `up` is `1`; `poii_build_info` shows the commit `https://poii.cetechbpa.com/health/ready` reports; Prometheus's alert page shows no POII alert for `production`; `/metrics` on the production host answers from the web app, never with metrics. In the uptime service, both production monitors are active (not paused) and green.
6. **Record** what was observed (time, `up`, the commit in `poii_build_info`, the time the monitors were resumed) in `LIVE-ENVIRONMENT-FACTS.md`.

### What to expect once production is scraped

- **`PoiiDiskFilling`** fires for staging and production together: both store their originals on the server's one disk. One cause, two alerts.
- **The target alerts** (§6) stay quiet for a new production until it has had their minimum traffic in 7 days: a few days at least for the API, longer for the page figures.
- **`PoiiMetricsMissing`** still fires only when nothing at all arrives. If only the production relay stops, `PoiiApiDown` fires for production (`up` is 0), as for staging today.
- **Where alerts go** is the monitoring repository's Alertmanager. Today staging's critical alerts go where every alert goes. Once production runs, the owner may want staging's to stop paging and only production's to page (a route on `environment`); that is a choice for that repository, not made here.

## 8. Prove that an alert reaches a person (before launch)

Written 2026-12-23. Staging's API was down from about 16:36 UTC on 17 December to 21 December (`LIVE-ENVIRONMENT-FACTS.md`, `CURRENT-WORK.md`). Two checks should have caught it within minutes: the outside uptime monitor `POII staging ready` ([uptime-and-disk-alert.md](uptime-and-disk-alert.md)) and `PoiiApiDown` here (2 minutes, critical). Nothing in this repository records that either reached a person: no alert email, page or acknowledgement is mentioned. What is on record is that the monitors and the scrape were set up (2026-12-02 and 2026-12-05). The uptime runbook's own alert test (its step 6) was asked for, but its result was never recorded. So, before production is switched on, it has not been shown that a POII alert reaches anyone.

What exists, and where it sends:

| Check | Watches | Sends to | Where it is set | Production |
| --- | --- | --- | --- | --- |
| Uptime monitors (HetrixTools) | `/health/ready` and `/health/disk` from outside, every minute | the owner's email, through the HetrixTools contact list | the uptime service only | two monitors created paused, resumed on launch day |
| Prometheus rules in `infra/monitoring/` (`PoiiApiDown`, `PoiiMetricsMissing`, `PoiiHighErrorRate`, `PoiiBackupMissing`, `PoiiDiskFilling` and others) | the API's `/metrics`, through the agent on the app server | the monitoring server's Alertmanager, whose receivers live in the separate monitoring repository; this repository cannot see them | the monitoring repository | the scrape is added on launch day (§7) |
| Error tracking | errors thrown on POII's server | the error-tracking project's own notifications | the error-tracking service ([error-tracking.md](error-tracking.md)) | not set up yet |
| `GET /health/version` | the last backup and the AccessLobby state | nobody: it is read, not sent | — | — |

The smallest safe tests touch nothing on staging or production. All three are the owner's, because each account is the owner's:

1. **Uptime email.** Follow [uptime-and-disk-alert.md](uptime-and-disk-alert.md#set-it-up-about-15-minutes), step 6. Point `POII staging disk` at `/health/disk-test`, which answers 404. Within about 2 minutes a "down" email should arrive. Change the URL back, and an "up" email follows. POII sees only one more request for an address that does not exist.
2. **Alertmanager.** On the monitoring server, send one made-up alert straight to Alertmanager. It reaches the same receivers that a critical POII alert does, and Prometheus and POII are not involved:

   ```sh
   amtool alert add alertname=PoiiAlertPathTest severity=critical environment=test \
     --annotation=summary="Test: an alert from POII reaches a person" \
     --end="$(date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ)" \
     --alertmanager.url=http://localhost:9093
   ```

   It should arrive wherever critical alerts are sent (email, phone or chat, whatever the monitoring repository routes them to), within `group_wait`, usually 30 seconds. It ends on its own after 10 minutes. If the routes match on `job` or `alertname`, add the labels that make it follow `PoiiApiDown`'s route. If nothing arrives, the route or the receiver is wrong; fix that in the monitoring repository.
3. **Error tracking** was proven for staging on 2026-12-03 (a test report arrived, `docs/release-one-status.md`, Errors). For production, repeat [error-tracking.md](error-tracking.md) §2 once production is set up.

Record each result in `LIVE-ENVIRONMENT-FACTS.md`, with the time, the check, and where the message arrived. "An email reached the owner's inbox" counts as a result. "The monitor is green" does not.

## Memory

ADR-0015 §8 asks that the memory each tool uses is reported before it is added. Measured on 2026-12-02 in a bare Node process (Node 25 on Windows, so a rough guide for the Node 24 Linux image): loading the library with Node's default metrics added about 2.4 MB of JavaScript heap and 16 MB of resident memory; with series for 100 routes, about 2.7 MB of heap and 18 MB resident. A scrape was then about 18 KB of text (300 lines). While `POII_METRICS_TOKEN` is unset, requests are not timed and Node's default metrics are not started. After the first deploy with the token, `process_resident_memory_bytes` shows the real figure for the API container. The agent's own memory belongs to the monitoring repository's report.

Measured again on 2026-12-03 the same way, after the speed targets added `method`, `status_class` and `kind` to the duration histogram and added the page timing histograms: with 100 routes each answering two status classes and 33 pages on two device classes, about 3.3 MB of heap and 19 MB resident, and a scrape of about 460 KB (6,200 lines); in the worst case, all 137 routes answering three status classes, 3.9 MB of heap, 21 MB resident and 800 KB per scrape (10,000 lines). Only combinations that have occurred appear, so a real scrape lies between today's and these. The series count matters more to the monitoring server's storage and remote write than to the API.

Error counts from the web app (2026-12-04) add at most one series per kind and route template the web app has (four kinds each side, at most 100 routes each, so 800 in the worst case; in practice only the routes that failed), and no new tool.

## Not covered here

- The monitoring server, the agent's own configuration, server and PostgreSQL exporters, dashboards and where alerts are sent: the monitoring repository.
- Certificate expiry and the outside view of `/health`: [`uptime-and-disk-alert.md`](uptime-and-disk-alert.md).
- Error tracking with stack traces: [`error-tracking.md`](error-tracking.md). The same 5xx errors this page counts by code are reported there, from an allowlist of fields that never holds a request body or source text, and the web app's server errors too; browser errors only as counts, here.
- **Web errors that are not counted** (§5, "Errors of pages and web requests"):
  - a request without a signed-in person: the sign-in and invitation pages, and a guest's shared page. The API counts only for a person, as it does page timing; error tracking still reports their server errors;
  - in the browser: pages without JavaScript, errors before the page has hydrated (the counting starts then), and errors from scripts of other origins (browser extensions);
  - a route handler that answers `502 api_unreachable` itself: the API it would count in is the one that cannot be reached (the uptime check and `PoiiApiDown` see that);
  - counts the web server cannot deliver (the API is down or slow): they are lost, and the web app logs `web_error_counts.send_failed` once. One server process sends at most 60 a minute (`web_error_counts.rate_limited` in its log);
  - a page with two parts that fail counts two server errors; an error raised on the server and again in the browser while the page hydrates can count once on each side.
- No alert reads the web figures yet; `PoiiHighErrorRate` is the API's.
