# Error tracking: POII's side

What POII reports to the self-hosted GlitchTip, what it never sends, and how to switch it on, check it and switch it off. ADR-0015 §8 ("error tracking that never captures request bodies or source text"). GlitchTip runs on the separate monitoring server and accepts Sentry's ingest protocol; its setup lives with the monitoring server, outside this repository. This runbook covers only POII's side.

**Status: on for staging since 2026-12-03; production not yet.** Staging has `POII_ERROR_TRACKING_DSN` and `POII_ERROR_TRACKING_ENVIRONMENT=staging` set, and the test report of section 2 arrived and was resolved that day. Production sends nothing until the same is done there. Tested on 2026-12-02 against a local GlitchTip 6.2.6, the version the monitoring server runs: a real 500 from the API and a report from the web reporter arrived with only the fields below, and none of what the failing request carried.

What a report may contain is gated: the reporter files are in the information-policy class ([`docs/release-policy.md`](../release-policy.md)), so widening the fields needs the owner's approval.

## What is reported

- **API:** every request that ends with a 5xx answer in the API's error handler (the same errors `poii_unhandled_errors_total` counts, see [`monitoring.md`](monitoring.md)), except a deliberate refusal; a background job that fails for good with an unexpected error; a failure in background work no request waits for (the job runner's polling, a job's lease heartbeat or its hand-back on shutdown, the passage backfill, the daily AI result sweep), which is also logged and tried again; an uncaught exception or unhandled rejection just before the process exits.
- **Web app:** errors on the server side of a page, route handler, server action or the proxy, which Next hands to `onRequestError` in `apps/web/src/instrumentation.ts`.
- **Not reported:** 4xx answers; `503 ai_disabled`, which is how every AI endpoint answers while AI is switched off (a deliberate refusal, still counted in the metrics); a job's expected refusals (`bad_input`, `encrypted`, `hash_mismatch`, `upload_missing` and the other `JobFailed` codes, or a 4xx error); errors in the browser (see "Not covered" below).

POII uses no Sentry SDK and nothing that patches HTTP, `console` or `fetch`. Its own small reporter (`apps/api/src/error-tracking/`, `apps/web/src/lib/error-tracking.ts`) builds each report from a fixed list of fields and sends it as one Sentry envelope with `fetch`. Nothing is scrubbed afterwards, because nothing else is ever read.

### The fields, all of them

| Field | What it holds |
|---|---|
| `event_id`, `timestamp` | A random id; when the report was made. |
| `platform`, `level` | Always `node` and `error`. |
| `server_name` | `api` or `web`. |
| `release` | The build's commit (`GIT_SHA`), as `/health/ready` shows it. |
| `environment` | `POII_ERROR_TRACKING_ENVIRONMENT`, for example `staging`; left out when unset. |
| tags (API) | `request_id` (only when it is a UUID: a client can send its own `x-request-id`), `method`, `route` (the route template such as `/v1/sources/:id`, the same as the metrics use; `unmatched` when no route answered), `status_class` (`5xx`), `code` (POII's error code such as `internal`), and for a database error `db_code` (the SQLSTATE) and `db_constraint` (the constraint name). For a job: `job_kind` (a kind the code registers, otherwise `other`) and `job_code` (its failure code, `job_error` when it has none). For background work, fixed names from the code: `job_kind` is `job.runner` (or the job's kind for a failed lease heartbeat), `passages.backfill` or `ai.results.expiry`, and `job_code` the step (`tick_failed`, `lease_renew_failed`, `lease_release_failed`, `backfill_failed`, `expiry_failed`). For a process crash: `origin` (`uncaughtException` or `unhandledRejection`). |
| tags (web) | `route` (Next's route template such as `/sources/[id]`), `route_type` (`render`, `route`, `action` or `proxy`), `method`, `digest` (the number Next shows on its error page, so a report can be found from what a person saw), and when a call to the API failed, the API's `code` and `request_id`. |
| exception type | The error's class name, for example `DrizzleQueryError`, `TypeError`, `AppError`. |
| exception value | A fixed text: `Unhandled <class name>`. For an `AppError`, its message only when it is one of POII's fixed texts (`AI execution is off; use the manual path`, `Request context was not resolved`), otherwise `AppError <code>`: most `AppError` messages are built with a name, a status or a file name in them. |
| stack frames | Function name, file path relative to the app (`apps/api/dist/…`, `node_modules/pg/…`, `node:internal/…`), line and column. A path outside the app is left out. Only the lines after the error's message are read, so a message that looks like a frame is never taken for one. |

Every tag has a fixed shape (for example a route is `/` followed by letters, digits and `/:._{}*-` only); a value of another shape is left out rather than cleaned.

### What is never sent

Request or response bodies, headers, cookies, query strings, raw paths or URLs, ids in paths, titles, search queries, record wording, file names, user ids, email addresses, IP addresses, breadcrumbs, `extra`, `contexts`, environment variables, source lines of the code (`context_line`), variables (`vars`), and an error's own message: a PostgreSQL message or detail can quote row values, and a Drizzle error holds the statement and its parameters, which can be source text. The DSN is not in the envelope (the public key travels in the `X-Sentry-Auth` header only) and never in a log line.

`apps/api/test/error-tracking.test.ts`, `apps/api/test/error-tracking.api.test.ts` and `apps/web/test/error-tracking.test.ts` put a canary in the body, path, query and headers of a failing request, in a database error's message and detail, and in a created source's title and text, and check that it appears nowhere in what is sent.

### An example

What the API sent when a database check, added for the test, refused a new revision of a source (from a local run of the compiled API; the commit and the environment are filled in as staging would have them):

```json
{
  "event_id": "c8292d8f7f6642989933908721d3c7e4",
  "timestamp": "2026-12-02T20:55:51.105Z",
  "platform": "node",
  "level": "error",
  "server_name": "api",
  "tags": {
    "request_id": "01a2388a-d033-7472-8a3d-a270037bb5d2",
    "method": "POST",
    "route": "/v1/sources/:id/revisions",
    "status_class": "5xx",
    "code": "internal",
    "db_code": "23514",
    "db_constraint": "test_fault_injection"
  },
  "exception": {
    "values": [
      {
        "type": "DrizzleQueryError",
        "value": "Unhandled DrizzleQueryError",
        "stacktrace": {
          "frames": [
            { "filename": "node_modules/@nestjs/core/router/router-execution-context.js", "lineno": 88, "colno": 48, "in_app": false },
            { "function": "async SourcesController.addRevision", "filename": "apps/api/dist/modules/sources/sources.controller.js", "lineno": 84, "colno": 35, "in_app": true },
            { "function": "async SourcesService.addRevision", "filename": "apps/api/dist/modules/sources/sources.service.js", "lineno": 344, "colno": 20, "in_app": true },
            { "function": "async NodePgSession.transaction", "filename": "node_modules/drizzle-orm/node-postgres/session.js", "lineno": 186, "colno": 22, "in_app": false },
            { "filename": "node_modules/drizzle-orm/node-postgres/session.js", "lineno": 117, "colno": 22, "in_app": false },
            { "function": "process.processTicksAndRejections", "filename": "node:internal/process/task_queues", "lineno": 104, "colno": 5, "in_app": false },
            { "function": "NodePgPreparedQuery.queryWithCache", "filename": "node_modules/drizzle-orm/pg-core/session.js", "lineno": 41, "colno": 15, "in_app": false }
          ]
        }
      }
    ]
  },
  "release": "0123456789abcdef0123456789abcdef01234567",
  "environment": "staging"
}
```

The request that caused it carried the revision's text in its body; the database's own error message named the table and its detail quoted the row. None of that is in the report.

### Limits

- Fire and forget: a report never delays the request, job or shutdown that caused it by more than 2 seconds, and never throws into it.
- At most 30 reports a minute per process; more are counted and dropped, and one `error_tracking.rate_limited` line is logged per minute in which that happens.
- The same error (class, code, route and newest frame) is sent at most once a minute.
- No queue: a report that cannot be sent is lost. The first failure is logged once as `{"event":"error_tracking.send_failed","reason":"…"}` (a reason such as `ECONNREFUSED`, `TimeoutError` or `status_429`, never the DSN); `error_tracking.sending_again` follows once a report gets through.
- On an uncaught exception the API waits at most 2 seconds for the report, then prints the error and exits with code 1, as Node does without error tracking. While the DSN is unset Node's own handling is untouched.

## The two settings

| Variable | Services | What it is |
|---|---|---|
| `POII_ERROR_TRACKING_DSN` | `api`, `web` | The GlitchTip project's DSN, of the form `https://<public key>@<host>/<project id>` (a path before the project id is allowed). https only; plain http is accepted only to `localhost`, `127.0.0.1` or `[::1]`, for tests. No secret key, query or fragment. Empty or unset: off, nothing is built or sent. |
| `POII_ERROR_TRACKING_ENVIRONMENT` | `api`, `web` | Optional: the environment the reports name, 1 to 64 letters, digits, `.`, `_` or `-`, for example `staging`. |

- The release is the build's `GIT_SHA`; nothing to set.
- A bad DSN or environment stops the API from starting with a message that never repeats the value (`POII_ERROR_TRACKING_DSN must look like https://<public key>@<host>/<project id> (…)`). The web app does not stop: it logs one `error_tracking.invalid_setting` line with the same message and sends nothing. Both read the same Dokploy variable, so a bad value is caught by the API's failed start.
- `compose.dokploy.yaml` passes both variables to `api` and `web` only, with no default. `infra/scripts/check_compose.py` fails the build if either gets a default value, if any other service receives them, or if `api` or `web` loses them.
- The browser never sees the DSN: the reporter runs on the server only, and the page policy keeps `connect-src 'self'` (`apps/web/src/lib/security-headers.ts`), so nothing changes there.

## 1. Switch it on for staging (Dokploy)

0. **GlitchTip's first user, right after GlitchTip is installed.** Self-signup closes after the first user, so create that user before anyone else can. In Dokploy, open the monitoring service's container `glitchtip`, **Terminal**, `sh`. Dokploy's terminal opens in `/`, while the GlitchTip image keeps `manage.py` in `/code`:

   ```sh
   cd /code
   ./manage.py createsuperuser
   ```

   It asks for an email and a new password, twice. Then the GlitchTip address shows its sign-in page, and that email and password sign in. If `/code` is missing in a later image, `find / -maxdepth 3 -name manage.py 2>/dev/null` shows where it moved.
1. In GlitchTip, open (or create) the project for POII and copy its DSN from the project's client key settings. One project per environment keeps their issues and alerts apart; the `environment` field tells them apart as well.
2. In Dokploy open the POII project, the Compose service of staging, tab **Environment**. Add two lines and save:

   ```
   POII_ERROR_TRACKING_DSN=<the DSN>
   POII_ERROR_TRACKING_ENVIRONMENT=staging
   ```

   The deploy workflow changes only `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` there and keeps every other line; it hides every value of 8 characters or more in its logs, so the DSN does not appear there either. Never paste the DSN into an issue, a PR or a chat.
3. **Deploy** the service (or wait for the next merge). The API's start line shows it is on: `{"event":"api.started",…,"errorTracking":true}`.
4. The `api` and `web` containers send to the GlitchTip host over HTTPS. They reach the internet through Dokploy's shared network, as the API does for AI providers; the private `backend` network stays internal. GlitchTip accepts a report by the DSN's key, not by the sender's address.

## 2. Check that a test report arrives

These print a status or one word, never the DSN.

- **From the API container**, send one test report the way the API does (an `Error` with the tag `origin: uncaughtException`; nothing else of the running API is touched):

  ```sh
  docker exec <api container> node --input-type=module -e "
  import { ErrorReporter } from './dist/error-tracking/reporter.js';
  import { errorTrackingSettings } from './dist/error-tracking/event.js';
  const reporter = new ErrorReporter(errorTrackingSettings(process.env), process.env.GIT_SHA ?? 'unknown');
  reporter.captureProcess(new Error('runbook check'), 'uncaughtException');
  await reporter.flush();
  console.log(reporter.enabled ? 'done' : 'off: POII_ERROR_TRACKING_DSN is not set');"
  ```

  It prints `done`. If the report could not be sent, an `error_tracking.send_failed` line with its reason comes first.

  **Without the server's own terminal:** in Dokploy, open staging's Compose service, tab **Containers**, the row ending in `-api-1`, and its terminal (`sh`). Dokploy's terminal opens in `/`, not in the image's working directory, so run `cd /app/apps/api` first. Then run the same `node --input-type=module -e "…"` command, without `docker exec <api container>`. The web check below works the same way from the row ending in `-web-1`; it needs no `cd`.
- **In GlitchTip**, the project shows a new issue `Error: Unhandled Error` with the release of the commit staging serves, environment `staging` and the tag `origin`. Open the event (its JSON view, where GlitchTip offers one) and check that it holds only the fields listed above. Then resolve the issue.
- **From the web container**, check that it reaches the GlitchTip host (the web app reports only real server errors, so there is no test report to send from it):

  ```sh
  docker exec <web container> node -e "fetch(new URL(process.env.POII_ERROR_TRACKING_DSN).origin, { method: 'HEAD' }).then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.name))"
  ```

  Any HTTP status means the host is reachable; `ENOTFOUND`, `ECONNREFUSED` or `ETIMEDOUT` means it is not.

## 3. Switch it off

In Dokploy's **Environment** tab, delete the `POII_ERROR_TRACKING_DSN` line (or leave it empty), save and deploy. The API's start line then shows `"errorTracking":false`, and nothing is sent. Nothing else in POII changes, and no data stays behind on POII's side. Reports already in GlitchTip are deleted there.

If GlitchTip is down or unreachable, nothing needs to be done on POII's side: requests and jobs are unaffected, one `error_tracking.send_failed` line is logged, and reports made during the outage are lost.

## Memory

ADR-0015 §8 asks that the memory each tool uses is reported before it is added. Measured on 2026-12-02 with the compiled API (Node 25 on Windows, so a rough guide for the Node 24 Linux image):

- The reporter loaded and made: about 0.2 MB of JavaScript heap and under 0.6 MB resident.
- A full minute of reports (30 sent at once to a local fake GlitchTip, then 2,000 more dropped by the limits): about 1.4 MB of heap and 4 to 5 MB resident above that, mostly the open connections, which close again.
- If the process has not used `fetch` before, its first use loads Node's built-in HTTP client: about 2.8 MB of heap and 9 MB resident. The API already uses `fetch` for the AI providers; the web app uses it on every page.
- The whole API after the same workload (100 rounds of a 200, a 404 and a 500), with error tracking on against off: about 0.3 to 0.4 MB more heap; resident memory within the run-to-run noise of about 1.5 MB.

## Not covered here

- **Browser-side errors** are not reported. Reporting them would put a DSN in the page and need the GlitchTip host in the page policy's `connect-src`; that is a separate decision and change (follow-up). They are counted, by page route template and a coarse kind only, in the API's metrics ([`monitoring.md`](monitoring.md) §5), as are the web app's own server errors.
- The GlitchTip server, its projects, users, retention and alerts: the monitoring server's own setup.
- Metrics and alerts: [`monitoring.md`](monitoring.md).
