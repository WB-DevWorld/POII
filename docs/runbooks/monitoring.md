# Monitoring: POII's own metrics

How the monitoring agent on the app server reads POII's metrics, and what has to be set for it. ADR-0015 §8 ("Monitoring, self-hosted and lightweight"). The owner chose a separate monitoring server running Prometheus, Grafana and Alertmanager; its stack and the agent's configuration live in a separate private repository. This runbook covers only POII's side.

**Status: set up for staging on 2026-12-02.** Staging has `POII_METRICS_TOKEN`, and the agent scrapes it through its staging relay (`CURRENT-WORK.md`, 2026-12-02). Production does not exist yet; set it up the same way when it does.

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
- **Two environments on one server.** Staging and production each have a `backend` network with the same alias `poii-api-internal`. An agent joined to both cannot tell them apart by that name. Run one scrape per environment from an agent joined to that environment's network only, or ask for an environment-specific alias (a change to `compose.dokploy.yaml`, which is gated).

## 3. Nothing here opens a port

- `compose.dokploy.yaml` publishes no host port (the Compose check fails the build if one appears); the API only `expose`s 3001 inside Docker.
- Dokploy routes only paths starting with `/health` to the API (`staging-deploy.md`, Domains). `/metrics` is outside that prefix, so it is not reachable from the internet. Do not add a Dokploy domain for it.
- The web app reaches only `/v1` and `/health` on the API (`apps/web/src/lib/api.ts`, tested in `apps/web/test/api.test.ts`), so no page or route handler forwards to `/metrics`, whatever a URL segment holds.
- The agent sends its data outward with `remote_write`. The monitoring server never connects to the app server.

## 4. Check that it works

These print status codes or metric lines only, never the token.

- **The route is on and guarded** (from the web container, which has no token):
  `docker exec <web container> node -e "fetch('http://poii-api-internal:3001/metrics').then(r=>console.log(r.status))"` prints `401` once the token is set, `404` before.
- **Not public**: `curl -s -o /dev/null -w '%{http_code}\n' https://<staging host>/metrics` answers from the web app (a redirect to `/signin` or a 404), never with metrics.
- **The agent reads it**: on the monitoring server, `up{job="poii-api"}` is `1` for the environment, and `poii_build_info` shows the commit staging serves.

## 5. Reading the speed and error targets

ADR-0015's Targets for page speed, API speed and errors are measured on `/metrics` and read with the queries in [`infra/monitoring/poii-targets.yml`](../../infra/monitoring/poii-targets.yml). That file is a set of Prometheus recording rules; the monitoring server does not load it today. To read a figure, paste the rule's `expr` into Grafana's **Explore** with the Prometheus data source (nothing to install or change on the server), or have the monitoring repository load the file to get the figures as named series. Every figure is over the last 7 days and per `environment`.

- **Verdict first, percentile second.** Each target has a `..._within_target:ratio_7d` figure: the share of requests or page views at or under the target. The targets are bucket edges (300 ms, 800 ms, 2.5 s, 200 ms, 0.1), so that share is exact. The API target is met when it is at least 0.95, a page target when it is at least 0.75 (per device). The `:p95_7d` and `:p75_7d` figures estimate the percentile itself within one bucket; use them to see how far off a figure is, not for the verdict.
- **API speed.** Reads are GET and HEAD, writes POST, PUT, PATCH and DELETE. Each request carries a `kind`: `ai` (preview and run) and `import` (conversation imports, uploads, import batches, restore) are left out as the ADR says; `monitoring` (`/metrics`, `/health/*`, page timing reports) is nobody's request and is left out too; `transfer` (backup and export downloads) counts. `poii:api_route_duration_seconds:p95_7d` names the slow routes.
- **Errors.** `poii:api_server_errors:ratio_7d` is the share of the API's answers that were 5xx, monitoring left out; the target is under 0.005. Every error answer, the API's and the web app's route handlers' (page timing and error counts), carries a `requestId` (covered by `api.invariants.test.ts`, `page-timing.test.ts` and `error-tracking-counts.test.ts`).
- **Errors of pages and web requests.** `poii:web_errors:ratio_7d` is the share of signed-in page loads that failed; the target is the same, under 0.005. A load failed when the web server failed it (a page render, server action, route handler or the proxy threw: `poii_web_server_errors_total`), or when the browser showed the error page for an error the server never saw (`poii_web_browser_errors_total` of kind `page`, or `form` when it came within a minute of sending a form, for example a form loaded before an update whose action no longer exists). The page loads are the visits the root layout records, one per page it renders with the menu (`POST /v1/me/visit`, `poii:web_page_loads:increase_7d`); every link in POII loads a whole page. Uncaught errors and unhandled rejections in the browser (kinds `error` and `rejection`) are counted too, but a page can work despite them, so they are not in the share: `poii:web_browser_errors:increase_7d` lists them by page. `poii:web_server_errors:increase_7d` names the failing routes. A browser counts each kind at most once per page view; the API takes at most 60 counts a minute from one person, and `poii:web_error_reports:increase_7d` shows how many it dropped (`rate_limited`).
- **Page speed.** Only pages with the menu, that is for a signed-in person, report, and only with JavaScript on. A view reports once, the first time the page is hidden or left, whichever way: a link, a form, the back button, closing the tab, typing an address. The report goes as the page unloads. POII's service worker sends `/api/*` straight to the network with static routing, so the report does not wait for the worker; while it did, Chromium lost most of them (browser tests, 2026-12-04, one report per page left by a link: 0 to 6 of 10 arrived under the worker, 10 of 10 with the route, as with no worker at all). A browser without static routing (Chromium has it) still passes the report through the worker's fetch handler, which leaves it alone; whether some are lost there has not been measured, as the browser tests run Chromium only. A report can still be lost when a browser or a connection dies, so the counts can be lower than the page views. LCP is only for pages loaded in full and in view; CLS is not measured by Safari and Firefox; INP only when there was an interaction, the click that leaves the page included.
- **How many it rests on.** `poii:web_vitals_reports:increase_7d` counts reports (`outcome="recorded"`) and those the per-person limit dropped (`rate_limited`: more than 60 a minute from one person, counted per API process). Each figure's own count, for example `sum by (environment, device) (increase(poii_web_vitals_lcp_seconds_count[7d]))`, says how many views it rests on: a few dozen views is no verdict. Staging serves the owner's and testers' sessions on a small server; its figures say how staging behaves, not production.
- **Page routes.** A report holds a route template from the web app's own list (`PAGE_ROUTES` in `apps/web/src/lib/page-timing.ts`); the web app refuses any other. The API keeps at most 100 distinct page routes; any beyond that are counted as `other`.
- **The lab half.** Lighthouse measures six key pages on a mid-range phone over slow 4G in CI, on every pull request. It is not a monitoring figure and nothing here reads it: [`docs/lighthouse.md`](../lighthouse.md) says what runs, where the results are and the budgets.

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
