# Cloudflare proxy

How to put POII's hosts behind Cloudflare's proxy (ADR-0015 §8, step 3), how to check each step, and how to switch back. The hosts are `poii-staging.cetechbpa.com` (live) and `poii.cetechbpa.com` (reserved). Today both are DNS-only A records in the `cetechbpa.com` zone: browsers talk straight to the server's Traefik.

**Status: written, never run.** POII's side is built and tested (below). Nothing on Cloudflare, Dokploy or the server has been changed for it. The Dokploy and Traefik steps follow Traefik's and Cloudflare's documentation; the names of buttons in Dokploy may differ on the installed version. Where a step says "check", do not go on until the check passes.

Each step is marked with where it happens:

- **[Cloudflare]**: the Cloudflare dashboard of the `cetechbpa.com` zone.
- **[Dokploy]**: the Dokploy panel, including Traefik's files and Traefik's settings under Settings → Web Server.
- **[POII]**: the Environment tab of the POII Compose service in Dokploy, then Deploy. These are POII's own settings.

Do staging first, all the way, and leave it running for a few days before production.

## What POII already does

The ADR allows the proxy only when four things hold. POII's side of each:

1. **No request waits longer than about 100 seconds.** Cloudflare drops a request whose answer has not started within 100 s (error 524). The web app now waits at most 80 s for the API on any call (`apps/web/src/lib/timeouts.ts`, checked by `apps/web/test/timeouts.test.ts`), and work that can take longer runs as a background job that the page checks on.

   | Route | Longest wait before | Longest wait now |
   |---|---|---|
   | Send to AI (`POST /v1/ai/execute`) | the provider's answer, up to `POII_AI_TIMEOUT_MS` (600 s by default); the page waited up to 930 s | the page stops after 80 s and says the text was sent and the answer is still coming. The API keeps waiting, saves the drafted records as awaiting review and records the cost (`apps/api/test/ai.caller-gone.test.ts`). Should become a background job. |
   | AI preview | no provider call | 15 s |
   | Conversation import (`POST /v1/imports/conversations`, page limit 50 MB) | measured 29 s for a 99 MB export; the page waited up to 930 s | 80 s. Larger exports go through the import library, which runs as a job. |
   | Context pack, agent instructions, export downloads | under 1 s for 3000 records; the page waited up to 930 s | 80 s |
   | Search | under 0.3 s | 15 s |
   | Upload parts (`PUT /api/uploads/…/parts/…`) | the transfer of one part | unchanged: up to 930 s to receive the part from a slow connection. This is bytes arriving, not a wait for an answer: the API answers as soon as the last byte is stored. |
   | Finishing an upload, restore, import batch, backup | jobs: they answer at once | unchanged |
   | `POST /v1/backup` and the old JSON restore | about 4 s for 163 MB | unchanged; not reachable through the proxy (of the API only `/health` is routed, and the connector's own paths when it is on) |
   | Every other call | 15 s | 15 s; the sign-in check before each page 5 s |

2. **Uploads go in parts.** Files go up in parts of 8 MiB (ADR-0017), well under Cloudflare's 100 MB limit per request. `POII_UPLOAD_CHUNK_BYTES` changes the size (for example `16777216` for 16 MiB; at most 32 MiB). Whole-file forms (restore of an old backup, conversation import) are limited to 64 MB by the web app.
3. **Real client addresses, only from Cloudflare.** With `POII_CLIENT_IP_HEADER=cf-connecting-ip`, the API takes the browser's address from Cloudflare's `CF-Connecting-IP` header, but only when the request came from one of Cloudflare's published addresses (the list in `apps/api/src/adapters/identity-cloudflare-ranges.ts`). From anyone else the header is ignored, so a request that reaches the server directly cannot choose its own address. Details: [How the client address is found](#how-the-client-address-is-found).
4. **HTTP/3.** The staging smoke accepts an HTTP/3 offer when the answer shows it came through Cloudflare (`server: cloudflare` and a `cf-ray` header) and the offer is for the same host on port 443. An offer from the server itself still fails it.

Caching: every page, server action, route handler and redirect says `cache-control: private, no-store`; Next's build files under `/_next/static/` say `public, max-age=31536000, immutable` (their names change with their content). The API says `no-store` on every answer, `/health` included. `apps/web/test/caching.spec.ts` checks all of it. By default Cloudflare caches only files with static extensions (scripts, styles, images) and never an answer marked `private` or `no-store`, so it keeps the build files and the icon and nothing else. Never add a "Cache Everything" rule for these hosts.

## Before you start

- A Cloudflare API token for certificates (step 1). Nothing else from Cloudflare needs a token.
- A password manager entry for that token. It is shown once.
- The server IP address, for the checks that go around Cloudflare. It is written below as `<server IP>`.
- Have Dokploy open on the staging Compose service and on Traefik's files (Settings → Web Server → Traefik, or Traefik File System).

## Part A: certificates that renew behind the proxy

Today Traefik gets POII's certificates from Let's Encrypt by the HTTP challenge: Let's Encrypt calls the server on port 80. Behind Cloudflare that call passes through Cloudflare first, and redirects or security settings there can break it without anyone noticing, until the certificate expires. The DNS challenge does not call the server at all: Traefik proves control of the name by writing a TXT record through Cloudflare's API. It works the same with the proxy on or off.

Not recommended: Cloudflare's 15-year Origin CA certificate. It never renews, so nothing tests renewal, and it is trusted only by Cloudflare, so switching back to DNS-only needs a new certificate first.

1. **[Cloudflare] Create the token.** My Profile → API Tokens → Create Token → Custom token. Permissions: **Zone → DNS → Edit**. Zone Resources: **Include → Specific zone → `cetechbpa.com`**. Nothing else. Optionally restrict Client IP Address Filtering to `<server IP>`. Save it in the password manager.
   Check: the token's summary page lists exactly one permission on one zone.
2. **[Dokploy] Give Traefik the token.** Settings → Web Server → Traefik → Modify Environment (Dokploy's name for Traefik's environment variables). Add `CF_DNS_API_TOKEN=<the token>`. Save; Dokploy recreates the Traefik container.
   Check: every application on the server still loads.
   If this Dokploy has no place for Traefik's environment, stop here: the token must not be written into `traefik.yml`.
3. **[Dokploy] Add a second certificate resolver.** Traefik File System → `traefik.yml` → Unlock. Under `certificatesResolvers`, keep the existing `letsencrypt` resolver unchanged and add a second one next to it:

   ```yaml
   certificatesResolvers:
     letsencrypt:
       # … unchanged …
     cloudflare-dns:
       acme:
         email: <the same address as the letsencrypt resolver>
         storage: /etc/dokploy/traefik/dynamic/acme-cloudflare-dns.json
         dnsChallenge:
           provider: cloudflare
           resolvers:
             - "1.1.1.1:53"
             - "1.0.0.1:53"
   ```

   The storage file is separate from Dokploy's `acme.json`, so it only ever holds POII's certificates and can be removed to test renewal (step 6) without touching any other application. Update, then Settings → Web Server → Traefik → Reload.
   Check: Traefik's logs (Settings → Web Server → Traefik → Watch logs) show no error about `cloudflare-dns`. Other applications keep their certificates: they still name `letsencrypt`.
4. **[Dokploy] Point POII's staging domains at it.** Staging Compose service → Domains → edit `poii-staging.cetechbpa.com` path `/` and path `/health`, and each of the connector's paths if its domains exist ([staging-deploy.md, "The connector"](staging-deploy.md#the-connector)): HTTPS on, Certificate Provider **Custom**, resolver name `cloudflare-dns`. Save each, then Deploy. A domain added later for this host gets the same.
   Check, from any computer:

   ```sh
   openssl s_client -connect poii-staging.cetechbpa.com:443 -servername poii-staging.cetechbpa.com </dev/null 2>/dev/null | openssl x509 -noout -issuer -dates
   ```

   The issuer is Let's Encrypt and `notBefore` is today. In Traefik File System, `acme-cloudflare-dns.json` now lists `poii-staging.cetechbpa.com`. The staging smoke of the next deploy passes.

   On Windows without `openssl`, the same check in PowerShell:

   ```powershell
   $name = 'poii-staging.cetechbpa.com'
   $tcp = [System.Net.Sockets.TcpClient]::new($name, 443)
   $ssl = [System.Net.Security.SslStream]::new($tcp.GetStream(), $false, [System.Net.Security.RemoteCertificateValidationCallback]{ $true })
   $ssl.AuthenticateAsClient($name, $null, [System.Security.Authentication.SslProtocols]::Tls12, $false)
   $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($ssl.RemoteCertificate)
   "issuer=$($cert.Issuer)"
   "notBefore=$($cert.NotBefore.ToUniversalTime().ToString('u'))"
   "notAfter=$($cert.NotAfter.ToUniversalTime().ToString('u'))"
   $cert.Dispose(); $ssl.Dispose(); $tcp.Dispose()
   ```

   Let's Encrypt dates `notBefore` one hour before it issues a certificate: one issued at 17:35 UTC shows 16:35.

   To see which names a certificate file holds without showing its keys, in a terminal on the server:

   ```sh
   python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print([c['domain'] for r in d.values() for c in (r.get('Certificates') or [])])" /etc/dokploy/traefik/dynamic/acme-cloudflare-dns.json
   ```

   Never paste or screenshot the contents of `acme.json` or `acme-cloudflare-dns.json`: they hold private keys.

   **If nothing changes** (after a few minutes `notBefore` is still the old date, no `acme-cloudflare-dns.json` appears, and Traefik's log says nothing): the old `letsencrypt` resolver still holds a certificate for the host in Dokploy's `acme.json`. Traefik asks a resolver for a certificate only when no certificate it already holds covers the name, and it logs that only at debug level. The old resolver also keeps renewing every certificate in its own file, used or not, so the old certificate would never go away by itself. Remove that one certificate from `acme.json`, and `cloudflare-dns` requests a new one. Do it when no deploy is running: for a minute or two the host has no valid certificate, and a deploy's smoke check would fail.

   1. Keep a copy, in a terminal on the server (SSH, or Dokploy's server terminal). It holds private keys, so it goes in root's own folder:

      ```sh
      cp -p /etc/dokploy/traefik/dynamic/acme.json /root/acme.json.before-cloudflare-dns
      ```

   2. Remove only that host's certificate. The script changes nothing unless it finds exactly one:

      ```sh
      HOST=poii-staging.cetechbpa.com python3 - <<'PY'
      import json, os
      p = '/etc/dokploy/traefik/dynamic/acme.json'
      host = os.environ['HOST']
      d = json.load(open(p))
      removed = 0
      for r in d.values():
          certs = r.get('Certificates') or []
          keep = [c for c in certs if c.get('domain', {}).get('main') != host]
          removed += len(certs) - len(keep)
          r['Certificates'] = keep
      if removed != 1:
          raise SystemExit(f'expected 1 certificate for {host}, found {removed}; acme.json not changed')
      with open(p, 'w') as f:
          json.dump(d, f, indent=2)
      print('removed 1 certificate; acme.json saved')
      PY
      ls -l /etc/dokploy/traefik/dynamic/acme.json
      ```

      It prints `removed 1 certificate`, and the `ls` line starts with `-rw-------` (if not: `chmod 600` on the file).
   3. Settings → Web Server → Traefik → **Reload**.
   4. After about 2 minutes, run the check above again: `notBefore` is today, and `acme-cloudflare-dns.json` exists and lists the host.

   If after 5 minutes the host shows a certificate error or the old date, put the copy back with `cp -p /root/acme.json.before-cloudflare-dns /etc/dokploy/traefik/dynamic/acme.json`, Reload as in step 3, and send the agent the Traefik log lines that mention `acme` or `cloudflare`, after checking that no token appears in them. Once it works, delete the copy in `/root` after a few days. This happened on staging on 2026-12-03: the old certificate from 24 November still covered the host until it was removed.

   If the Domains form has no Custom choice: stop and tell the agent. The fallback is a small Traefik file that requests the certificate through `cloudflare-dns` for a router of its own; it needs writing for the installed Traefik version.
5. Leave it for a day. Nothing else changes yet.
6. **Renewal test** (do it again after Part C, with the proxy on). Traefik renews 30 days before expiry by the same DNS challenge. To make it happen now: Traefik File System → delete `acme-cloudflare-dns.json` → Settings → Web Server → Traefik → Reload. Traefik finds no certificate for the POII hosts and requests new ones; for a minute or two the POII hosts may show a certificate error (behind the proxy, Cloudflare's error 526).
   Check: within a few minutes the `openssl` command above shows a `notBefore` of today and a later time than before, and the site loads. Let's Encrypt allows 5 identical certificates a week, so do not repeat this more than twice a week.

## Part B: authenticated origin pulls, prepared

Authenticated origin pulls make the server refuse any HTTPS connection that does not present Cloudflare's client certificate. Only POII's hosts ask for it, through a Traefik TLS option attached to POII's routers alone; every other application on the server stays as it is.

What the certificate proves. Cloudflare offers two kinds:

- **Zone-level, with Cloudflare's certificate** (recommended to start): switched on in the dashboard, no keys to manage. It proves the connection comes from Cloudflare's network, not that it comes from *this* Cloudflare account: another Cloudflare customer could point their own zone at `<server IP>`. That is still enough for POII's client addresses, which only need "from Cloudflare".
- **Per hostname, with your own certificate**: proves the connection comes from this zone. Cloudflare's own certificate cannot be used per hostname; it needs a client certificate you create and upload through Cloudflare's API (at most 10 per zone). Worth doing later; not needed to switch the proxy on.

The steps below are zone-level.

7. **[Dokploy] Put Cloudflare's CA certificate on the server.** Download the origin-pull CA certificate from Cloudflare's documentation page "Zone-level authenticated origin pulls" (the file is called `authenticated_origin_pull_ca.pem`). Check on that page whether Cloudflare has announced a new certificate; if so, follow its instructions for which one to trust. In Traefik File System create `/etc/dokploy/traefik/dynamic/certificates/cloudflare-origin-pull-ca.pem` with its contents.
8. **[Dokploy] Define the TLS option.** In the same folder as Dokploy's other dynamic files (`/etc/dokploy/traefik/dynamic`), create `poii-origin-pull.yml`:

   ```yaml
   # POII only (docs/runbooks/cloudflare.md in the POII repository). Attached to POII's routers by a label;
   # no other router uses it.
   tls:
     options:
       poii-origin-pull:
         minVersion: VersionTLS12
         clientAuth:
           caFiles:
             - /etc/dokploy/traefik/dynamic/certificates/cloudflare-origin-pull-ca.pem
           clientAuthType: RequireAndVerifyClientCert
   ```

   Check: Traefik's logs show no error for `poii-origin-pull.yml` (Traefik reads the folder by itself; no reload needed). Nothing uses the option yet, so nothing changes.
9. **[Cloudflare] Switch on authenticated origin pulls.** SSL/TLS → Origin Server → Authenticated Origin Pulls → On. Cloudflare now offers its certificate to every origin of the zone; an origin that does not ask for one never sees it.
   Check: every proxied application of the zone still loads.
10. **[Dokploy] Find the names of all of POII's HTTPS routers.** Every Dokploy domain is a Traefik router of its own. Dokploy names it `<app name>-<domain number>-websecure`: the Compose service's app name, then a number the domain gets when it is created. The staging host has one router on `web` (path `/`) and, on `api`, one for `/health` plus one for each connector path whose domain exists ([staging-deploy.md, "The connector"](staging-deploy.md#the-connector): up to seven more). Two ways to read them:
    - Staging Compose service → Preview Compose. Under `web` and under `api`, every label `traefik.http.routers.<name>.rule` whose value starts with ``Host(`poii-staging.cetechbpa.com`)`` (on `api` it goes on with ``&& PathPrefix(`<path>`)``). Note each `<name>` that ends in `-websecure`, with its path. Preview Compose also shows domains added since the last Deploy.
    - After a Deploy, in a terminal on the server, for the staging `api` container (its name starts with the app name and ends in `-api-1`; `docker ps --format '{{.Names}}'` lists them), then the same for the `web` container:

      ```sh
      docker inspect -f '{{range $k, $v := .Config.Labels}}{{println $k $v}}{{end}}' <api container> | grep 'websecure\.rule'
      ```

      One line per router: `traefik.http.routers.<name>.rule Host(…) && PathPrefix(…)`.

    Count them: one on `web`, and on `api` as many as it has domains. If a domain is ever deleted and added again, its router gets a new name, and this step and step 15 must be repeated.

## Part C: switch on the proxy for staging

11. **[Cloudflare] SSL mode Full (strict)** for the POII hosts. SSL/TLS → Overview. If no other application in the zone is proxied, or all of them have valid certificates, set the zone to **Full (strict)**. Otherwise leave the zone setting and add Rules → Configuration Rules → Create: when Hostname equals `poii-staging.cetechbpa.com` (and later `poii.cetechbpa.com`), SSL → **Strict**.
    Check: nothing changes yet (the POII record is still DNS-only).
12. **[Cloudflare] Settings that must stay off for POII's hosts**, because they rewrite pages and break POII's script policy (each page allows only scripts carrying that page's nonce): Rocket Loader, Email Address Obfuscation, Cloudflare Web Analytics' automatic setup, Zaraz. Bot Fight Mode would also challenge the deploy workflow's smoke check (it runs `curl` from GitHub); keep it off for these hosts. HTTP/3 (with QUIC) under Network: switch it **off** for now (step 18 is about switching it on).
13. **[POII] Set the client-address setting.** Staging Compose service → Environment: `POII_CLIENT_IP_HEADER=cf-connecting-ip` (keep `POII_TRUST_PROXY=true`, the default). Deploy.
    It is safe before the proxy: while the record is DNS-only no request comes from a Cloudflare address, so the header is ignored.
    Check: the API starts (an unknown value would stop it with a message naming this runbook), sign-in works.
14. **[Cloudflare] Orange cloud.** DNS → Records → `poii-staging` → Proxy status **Proxied**. Within about 5 minutes browsers reach Cloudflare instead of the server.
    Checks:
    - `curl -sI https://poii-staging.cetechbpa.com/signin` shows `server: cloudflare`, a `cf-ray` header, and `cache-control: private, no-store, max-age=0`.
    - Run Deploy staging (or wait for the next deploy): the smoke passes.
    - Sign in. Then compare addresses: open `https://poii-staging.cetechbpa.com/cdn-cgi/trace` and note the `ip=` line. In the staging database (`db` container terminal): `psql -U poii -d poii -c "select ip_address, created_at from auth_session order by created_at desc limit 1"`. The address is the same as `ip=`. If it is a Cloudflare address instead (for example one starting `162.158.` or `172.6`/`172.7`), step 13 is missing or the server's view of the client address goes through another proxy: switch back (below) and tell the agent.
    - A build file is cached: fetch the same `/_next/static/…/*.js` URL (from the page's source) twice with `curl -sI`; the second answer says `cf-cache-status: HIT`. A page never does: `/signin` says `DYNAMIC` or `BYPASS`.
15. **[POII] Make the server refuse everyone but Cloudflare.** Staging Compose service → Environment, one line per router from step 10: the `web` router in `POII_TRAEFIK_WEB_LABEL`, and each `api` router in a slot of its own, `POII_TRAEFIK_API_LABEL`, then `POII_TRAEFIK_API_LABEL_2` up to `POII_TRAEFIK_API_LABEL_8`:

    ```
    POII_TRAEFIK_WEB_LABEL=traefik.http.routers.<web router>.tls.options=poii-origin-pull@file
    POII_TRAEFIK_API_LABEL=traefik.http.routers.<api router of /health>.tls.options=poii-origin-pull@file
    POII_TRAEFIK_API_LABEL_2=traefik.http.routers.<api router of /v1/mcp>.tls.options=poii-origin-pull@file
    ```

    and so on, one more `POII_TRAEFIK_API_LABEL_<n>` per `api` router: two lines without the connector, up to nine with all of its domains. A slot left unset changes nothing; never put the same router in two slots. Deploy.

    Every router of the host, always. Traefik chooses TLS options per host name, during the handshake, before it sees the path. If one router of the host names no option (or another one), Traefik drops the option for the whole host and uses its default options. Traefik 3.5 logs a warning ("Found different TLS options for routers on the same host"); Traefik 3.8, Dokploy's current default, marks those routers with an error in Traefik's dashboard instead. Nothing looks broken: the site still loads through Cloudflare, but the server accepts direct connections again. Only the check below shows it.

    Checks:
    - Through Cloudflare the site still loads and the smoke passes.
    - Around Cloudflare, straight to the server, every path is refused, the connector's included. In a terminal on any computer (Git Bash on Windows):

      ```sh
      for path in /signin /health/live /v1/mcp /v1/auth/oauth2/authorize /v1/auth/oauth2/token /v1/auth/oauth2/revoke \
          /v1/auth/oauth2/register /.well-known/oauth-protected-resource/v1/mcp /.well-known/oauth-authorization-server/v1/auth; do
        printf '%-48s ' "$path"
        curl -s -o /dev/null -w '%{http_code}\n' --resolve poii-staging.cetechbpa.com:443:<server IP> "https://poii-staging.cetechbpa.com$path"
      done
      ```

      Every line ends in `000`: no answer at all, because the server refused the connection without Cloudflare's certificate. A number on any line (`200`, `302`, `401`, `404` …) means a router of the host lacks its label: compare step 10's list with the Environment, fix it, Deploy, and run the loop again. To see the refusal itself, `curl -sSI --resolve poii-staging.cetechbpa.com:443:<server IP> https://poii-staging.cetechbpa.com/signin` fails with a TLS alert (certificate required); a wrong `<server IP>` also gives `000` in the loop, but here it says it could not connect. With the host name only in the `Host` header (`curl -skI https://<server IP>/signin -H 'Host: poii-staging.cetechbpa.com'`) Traefik answers `421 Misdirected Request` or `404`, never a POII page.
    - Another application on the server still loads, directly and (if proxied) through Cloudflare.

    Later changes to the host's domains: a domain added (for example the connector's, [staging-deploy.md, "The connector"](staging-deploy.md#the-connector) step 3) gets its label in a free slot in the same Deploy; a domain deleted has its slot cleared. Then run the loop again.
16. **Renewal test with the proxy on:** step 6 again. Then the smoke once more.
17. Leave staging like this for a few days, signed in and in use.
18. **Optional: HTTP/3 to Cloudflare.** [Cloudflare] Network → HTTP/3 (with QUIC) → On. Browsers may then speak HTTP/3 to Cloudflare; Cloudflare still reaches the server over HTTP/2 or HTTP/1.1 on TCP, and Traefik's own HTTP/3 stays off (`traefik.yml`, [staging-deploy.md](staging-deploy.md) step 7). The smoke accepts this offer: it passes only when the answer carries `server: cloudflare`, a `cf-ray` header and `h3=":443"`.
    Check: in the owner's Chrome, signed in on staging, open several records and Current decisions; the developer tools' Network panel shows protocol `h3` and no request hangs. The stall of 2026-11-25 happened in that browser over HTTP/3 to the server directly (`LIVE-ENVIRONMENT-FACTS.md`); if anything hangs again, switch this off.

## Part D: production

When production is active, repeat for `poii.cetechbpa.com` and the production Compose service: steps 4 (its domains), 10, 11 (only if a Configuration Rule is used), 13, 14, 15 (a label for every router of the production host) and the checks, with the production host in the `curl` loop. Steps 1 to 3, 7 to 9 and 12 are per server or per zone and are already done.

## Switching back

In this order, so the site is never unreachable:

1. **[POII]** Clear `POII_TRAEFIK_WEB_LABEL`, `POII_TRAEFIK_API_LABEL` and each of `POII_TRAEFIK_API_LABEL_2` to `POII_TRAEFIK_API_LABEL_8` that is set (leave them empty or remove them), Deploy. The server accepts direct connections again. Clearing only some of them has the same effect for the host (step 15 says why), but clear them all, so no label names a router that may later be deleted.
   Check: the `curl` loop of step 15 prints an HTTP status on every line again.
2. **[Cloudflare]** DNS → the record → **DNS only** (grey cloud). Within about 5 minutes browsers reach the server directly.
   Check: `curl -sI https://poii-staging.cetechbpa.com/signin` shows no `server: cloudflare`; the smoke passes.
3. Nothing else is needed. `POII_CLIENT_IP_HEADER` may stay: without Cloudflare no request comes from a Cloudflare address, so the API uses the connecting address as before. The DNS certificate resolver keeps renewing with or without the proxy. Authenticated origin pulls in Cloudflare and the `poii-origin-pull.yml` file harm nothing while no router names them.

If the site breaks right after step 15, undoing step 15 alone (step 1 above) is enough.

## How the client address is found

The sign-in limit (3 attempts in 10 s per address) and the address saved with each session need the browser's own address. The path is browser → Cloudflare → Traefik → web container → API.

- Traefik puts the address that connected to it last in `X-Forwarded-For` (with Dokploy's default settings it also drops whatever `X-Forwarded-For` the request brought, because it trusts no proxy). Behind the proxy that last entry is a Cloudflare edge address; nobody outside can change it.
- The web container passes two headers to the API's sign-in call: the right-most `X-Forwarded-For` entry (Traefik's) and `CF-Connecting-IP` if it looks like an address (`apps/web/src/app/signin/client-address.ts`). It decides nothing.
- The API (`clientAddress` in `apps/api/src/adapters/identity-secrets.ts`) takes the `X-Forwarded-For` entry as the peer (with `POII_TRUST_PROXY=true`, because the API is reachable only through the web container). If `POII_CLIENT_IP_HEADER=cf-connecting-ip` is set **and** that peer is inside Cloudflare's published ranges, the address is `CF-Connecting-IP`; otherwise it is the peer.

So someone who reaches the server directly and sends `CF-Connecting-IP` gets nothing: their peer is their own address, not Cloudflare's, and the header is ignored. That holds even before step 15 and even if authenticated origin pulls are off. Cloudflare itself always overwrites `CF-Connecting-IP` with the address that connected to it.

Why not Traefik's `forwardedHeaders.trustedIPs`: it is set per entry point, and the HTTPS entry point is shared with every other application on the server, so it would change what they see too. It would also leave the right-most `X-Forwarded-For` entry as the Cloudflare edge, so POII would still need the ranges.

**Cloudflare's address list.** `node infra/scripts/cloudflare-ranges.mjs check` confirms the checked-in list is in its generated form; `node infra/scripts/cloudflare-ranges.mjs refresh` reads `https://www.cloudflare.com/ips-v4` and `ips-v6` (no credentials), rewrites the list and prints what changed; open a pull request with the result. Cloudflare changes the list rarely. If an edge address is missing from POII's list, requests through that edge are limited by the edge's address instead of the browser's: some people may share a sign-in limit, but nobody can pick their own address.

## What Cloudflare sees

Behind the proxy, Cloudflare ends the HTTPS connection from the browser and opens a new one to the server. In between, Cloudflare's machines handle everything in plain form: pages with source text and records, search terms, uploads, session cookies, and the password typed at sign-in. Cloudflare also logs request details such as addresses and URLs under its own terms. POII's never-send marks govern AI providers, not the network path; ADR-0015 §8 records that the owner accepted this. The settings in step 12 stay off so that Cloudflare passes pages through unchanged.

## Sources

- Cloudflare: authenticated origin pulls, [set-up](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/set-up), [zone level](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/set-up/zone-level/), [per hostname](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/set-up/per-hostname/); IP ranges [ips-v4](https://www.cloudflare.com/ips-v4), [ips-v6](https://www.cloudflare.com/ips-v6).
- Traefik: [TLS options](https://doc.traefik.io/traefik/master/reference/routing-configuration/http/tls/tls-options/) (client authentication, and `421 Misdirected Request` when the host name and the TLS name disagree). A 2026 advisory (CVE-2026-48491) reports that client-certificate options on wildcard host rules can be bypassed; POII's routers use exact host names, but keep Traefik up to date.
- Traefik, one option per host (read on 2026-12-05): [Conflicting TLS options](https://doc.traefik.io/traefik/reference/routing-configuration/http/tls/tls-options/#conflicting-tls-options) (v3.8 documentation: options belong to the host names of a router's `Host` rule, not to the router; two different options for one host on one entry point fall back to the `default` options). In the source, a router without options counts as `default`: [v3.5 `manager.go`](https://github.com/traefik/traefik/blob/v3.5/pkg/server/router/tcp/manager.go) logs "Found different TLS options for routers on the same host", [v3.8 `manager.go`](https://github.com/traefik/traefik/blob/v3.8/pkg/server/router/tcp/manager.go) marks each such router with an error instead.
- Dokploy, one router per domain (its source on the `canary` branch, read on 2026-12-05): [utils/docker/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/docker/domain.ts) (`createDomainLabels` names each router `<appName>-<uniqueConfigKey>-<entrypoint>`, a `-web` one and, with HTTPS, a `-websecure` one per domain; `removeDomainLabels` removes only labels with its own prefixes, so POII's `${…}` labels stay), [db/schema/domain.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/db/schema/domain.ts) (`uniqueConfigKey` is a number given when the domain is created), [setup/traefik-setup.ts](https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/setup/traefik-setup.ts) (Traefik 3.8.0 by default; the installed one may differ), [docs: domains](https://docs.dokploy.com/docs/core/docker-compose/domains) (Preview Compose shows the labels Dokploy adds).
- Compose: the [specification's schema](https://github.com/compose-spec/compose-spec/blob/main/schema/compose-spec.json) (`list_or_dict`, `uniqueItems`) allows no repeated entry in a list of labels, so each unset slot renders a different inert label.
