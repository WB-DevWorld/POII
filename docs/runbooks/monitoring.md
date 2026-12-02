# Monitoring: POII's own metrics

How the monitoring agent on the app server reads POII's metrics, and what has to be set for it. ADR-0015 §8 ("Monitoring, self-hosted and lightweight"). The owner chose a separate monitoring server running Prometheus, Grafana and Alertmanager; its stack and the agent's configuration live in a separate private repository. This runbook covers only POII's side.

**Status: set up for staging on 2026-12-02.** Staging has `POII_METRICS_TOKEN`, and the agent scrapes it through its staging relay (`CURRENT-WORK.md`, 2026-12-02). Production does not exist yet; set it up the same way when it does.

## What POII offers

- `GET /metrics` on the API, in the Prometheus text format. The metric names, their labels and the alert rules are in [`infra/monitoring/README.md`](../../infra/monitoring/README.md); the route is listed in [`docs/api.md`](../api.md) under Health.
- It needs the header `Authorization: Bearer <POII_METRICS_TOKEN>`. Without that variable the route does not exist (404); with it, any other header gets 401. No signed-in person is involved.
- Labels never carry a path, an id, a title, a query, a request body or source text; AI figures are amounts only.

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

## Memory

ADR-0015 §8 asks that the memory each tool uses is reported before it is added. Measured on 2026-12-02 in a bare Node process (Node 25 on Windows, so a rough guide for the Node 24 Linux image): loading the library with Node's default metrics added about 2.4 MB of JavaScript heap and 16 MB of resident memory; with series for 100 routes, about 2.7 MB of heap and 18 MB resident. A scrape today is about 18 KB of text (300 lines). While `POII_METRICS_TOKEN` is unset, requests are not timed and Node's default metrics are not started. After the first deploy with the token, `process_resident_memory_bytes` shows the real figure for the API container. The agent's own memory belongs to the monitoring repository's report.

## Not covered here

- The monitoring server, the agent's own configuration, server and PostgreSQL exporters, dashboards and where alerts are sent: the monitoring repository.
- Certificate expiry and the outside view of `/health`: [`uptime-and-disk-alert.md`](uptime-and-disk-alert.md).
- Error tracking with stack traces: [`error-tracking.md`](error-tracking.md). The same 5xx errors this page counts by code are reported there, from an allowlist of fields that never holds a request body or source text.
