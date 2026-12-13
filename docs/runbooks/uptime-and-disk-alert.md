# Uptime and disk alert

One free outside service checks POII every minute and emails the owner when POII stops answering or when its disk is filling up. ADR-0015 §8 ("Monitoring": one external uptime service that calls only `/health`) and its targets (alert within 2 minutes; alert at 75% disk).

**Status: set up for staging by the owner (reported 2026-12-05, `docs/release-one-status.md`); production monitors created paused, resumed on launch day ([below](#production-created-paused-resumed-on-launch-day)).** The monitors and their history live in the uptime service, not in this repository. Only the owner can create or change them, because the alerts go to the owner's email.

## What the service will call

Both addresses are on each environment's web host: `https://poii-staging.cetechbpa.com` for staging and, from launch day, `https://poii.cetechbpa.com` for production. Dokploy sends every path that starts with `/health` to the API (`staging-deploy.md`, Domains; `production-deploy.md`, In Dokploy step 5); nothing else of the API is public.

| Address | Healthy answer | What a failure means |
| --- | --- | --- |
| `https://<staging host>/health/ready` | `200`, and the page contains the word `ready` | POII is down, or it is up but cannot reach its database (`503`, the word `unavailable`). |
| `https://<staging host>/health/disk` | `200` (the page says `ok`) | The disk that holds the stored originals is at least 75% full (`503`, the page says `low`), or POII cannot read how full it is (also `503 low`; the API's log says which). |

Neither answer contains a number, a path or any private content. `/health/ready` also shows the running commit, which is already public in this repository.

The 75% comes from `POII_DISK_ALERT_PERCENT` in the API (default 75). The Compose file does not pass that variable today, so staging and production use 75; changing it means adding it to `compose.dokploy.yaml`, which is a gated change. The percentage is counted as the Linux command `df` counts it. On Dokploy the storage volume sits on the server's main disk, so this is in practice the server's disk, the same one the database uses.

## Which free service

Free plans as read on 2026-11-30:

| Service | Free plan: how often it checks | Monitors | Email alerts | Checks the page text | Source |
| --- | --- | --- | --- | --- | --- |
| **HetrixTools** | **every minute** ("Every minute on every plan") | 15 | yes (one recipient on the free plan) | yes (keyword), plus a list of accepted HTTP codes | [pricing](https://hetrixtools.com/pricing/uptime-monitor/), [website monitor](https://hetrixtools.com/feature/website-monitor/), [keyword setup](https://docs.hetrixtools.com/how-to-set-up-keyword-monitoring) |
| Better Stack | every 3 minutes ("from 3 minutes for free plans to 30 seconds for paid plans") | 10 monitors and heartbeats together | yes | yes (keyword) | [check frequency](https://betterstack.com/docs/uptime/check-frequency/), [pricing](https://betterstack.com/pricing) |
| UptimeRobot | every 5 minutes | 50 | yes | yes (keyword) | [pricing](https://uptimerobot.com/pricing/) |
| StatusCake | every 5 minutes | 10 | not clear from the pricing page ("alerts through integrations") | not stated | [pricing](https://www.statuscake.com/pricing/) |

**Recommendation: HetrixTools.** It is the only one of these whose free plan checks every minute, which the 2-minute alert target needs (Better Stack's 3 minutes and UptimeRobot's 5 minutes cannot meet it). It also watches the certificate's expiry for free. Its free-plan conditions: sign in to HetrixTools at least once every 90 days or the free account is closed; one email address per alert list; checks run from 4 of its 12 locations. Free plans change; if HetrixTools no longer offers one-minute checks when you sign up, use Better Stack and tell the agent, so the target can be noted as not met.

## Set it up (about 15 minutes)

1. Go to [hetrixtools.com](https://hetrixtools.com), choose **Sign up**, use the email address that should receive the alerts, and confirm it from the email HetrixTools sends.
2. **Contact list.** Open **Contact Lists**. A default list with your email exists; if not, add one named `POII owner` with your email address and confirm the address. This list is where the alerts go.
3. **First monitor: is POII up?** Open **Uptime Monitors**, click **Add Monitor**, choose **Website Monitor**, and fill in:
   - Name: `POII staging ready`
   - URL: `https://<staging host>/health/ready`
   - Keyword: `ready`
   - Accepted HTTP codes (in the advanced settings, if shown): `200` only (remove any others listed)
   - Checkup frequency: **1 minute**
   - Locations: any 4 (the free plan allows 4; HetrixTools asks for at least 4)
   - Contact list: the list from step 2
   - Leave everything else as it is, then click **Add Monitor**.
4. **Second monitor: is the disk filling up?** **Add Monitor** again, **Website Monitor**:
   - Name: `POII staging disk`
   - URL: `https://<staging host>/health/disk`
   - Keyword: `ok`
   - Accepted HTTP codes: `200` only
   - Checkup frequency: **1 minute**, the same 4 locations, the same contact list, then **Add Monitor**.
5. Wait about 3 minutes. Both monitors should show as up (green). If one is red, open it and read the location fail log: `keyword not found` or a `503` means POII answered but is not healthy; a timeout means the address did not answer at all. Send the agent the monitor name and what the log says.
6. **Test that an alert reaches you** (changes nothing on the server). Edit `POII staging disk` and change its URL to `https://<staging host>/health/disk-test` (an address that does not exist, so it answers `404`). Within about 2 minutes an email should say the monitor is down. Change the URL back to `https://<staging host>/health/disk`; a second email should say it is up again. If no email arrives within 5 minutes, check the spam folder and the contact list's confirmation.
7. Tell the agent the date the two monitors were created and whether the test email arrived, so it can be recorded in `LIVE-ENVIRONMENT-FACTS.md`. Monitor settings live only in HetrixTools; nothing is stored in this repository.

## Production: created paused, resumed on launch day

Production's host is `https://poii.cetechbpa.com` ([production-deploy.md](production-deploy.md)). Until the first production deploy it serves nothing: a 404 with the server's untrusted default certificate (`LIVE-ENVIRONMENT-FACTS.md`). An active monitor would email at once and keep emailing, so the two production monitors are created now **paused**, and resumed on launch day.

**Resuming them is a step on the launch checklist** ([production-deploy.md, First activation](production-deploy.md#first-activation) step 8, right after the first deploy is green in step 6), because a paused monitor stays silent until someone resumes it, and nothing in this repository can see that it is paused. A production outage after launch would then go unreported by the outside check.

### Before launch: create them paused

1. Step 3 above again, with Name `POII production ready` and URL `https://poii.cetechbpa.com/health/ready`; everything else the same (keyword `ready`, `200` only, 1 minute, 4 locations, the same contact list).
2. Step 4 above again, with Name `POII production disk` and URL `https://poii.cetechbpa.com/health/disk` (keyword `ok`, `200` only).
3. Pause both right away, before their first check can email. If an email about either arrives before launch, the monitor is not paused: pause it.
4. Tell the agent the date they were created and that both are paused, for `LIVE-ENVIRONMENT-FACTS.md`.

### On launch day: resume them

1. After the first production deploy is green, in a browser `https://poii.cetechbpa.com/health/ready` shows `ready` and `https://poii.cetechbpa.com/health/disk` shows `ok`. If not, production is not ready to be watched yet: leave the monitors paused and tell the agent.
2. Resume `POII production ready` and `POII production disk`.
3. Step 5 above: after about 3 minutes both are green. The alert test (step 6) does not need repeating: the contact list is the one staging's test proved. Doing it once on `POII production disk` is harmless if you want to see it.
4. Tell the agent the time they were resumed, for `LIVE-ENVIRONMENT-FACTS.md`.

That makes four monitors of the free plan's 15. Staging's and production's disk monitors read the same disk (both environments run on one server), so when it fills, both email. Keep both: staging may move or be removed one day, and production's must stay.

## When an alert email arrives

- **`ready` is down.** Open the site in a browser. If it does not load, or shows an error, tell the agent; the steps are in `staging-deploy.md` ("When it fails") for staging and `production-deploy.md` ("When it fails") for production, and, for going back to the previous version, `rollback-and-restore.md` §1. A deploy in progress can make it fail for a minute or two and recover by itself: an "up" email follows.
- **`disk` is down.** The disk is at least 75% full (or POII cannot read it). Nothing is lost yet, and POII keeps working until the disk is actually full. Tell the agent within a day. The exact numbers are in the API's log: in Dokploy, the POII Compose service → **Logs** → `api`, search for `health.disk_low` (it shows how full the disk is and how many bytes are left) or `health.disk_unreadable`. Common causes on a shared server are old Docker images and build cache; do not delete Docker volumes, which hold POII's database and originals.
- **The monitor shows a certificate warning.** The HTTPS certificate is close to expiry or invalid; tell the agent.

## Not covered here

- Memory, CPU, slow responses, failed backups and errors: these need the server-side monitoring of ADR-0015 §8. POII's own part, `GET /metrics` for the monitoring agent and the alert rules, is in [`monitoring.md`](monitoring.md); the monitoring server itself is set up from a separate repository. A failed backup is also visible in `GET /health/version` (`backup.lastStatus`).
- The monitors check from outside, so they also fail when the server's network or Traefik is down. That is intended: it is what a person using POII would see.
