# Security checks: headers, images and dependencies

What checks the security target of ADR-0015 ("security headers rated A; no high or critical known vulnerabilities in dependencies or images at release"), what the owner may do by hand, and what to do when a check fails. The verdict is kept in `docs/release-one-status.md` (Targets, Security).

| Check | Where it runs | Fails on |
| --- | --- | --- |
| Header grade (`apps/web/test/header-grade.ts`) | `apps/web/test/security.spec.ts`, in CI's browser smoke: a second server of the built app with an https `WEB_BASE_URL`, as staging runs it | any page or route handler below A+ |
| Image scan (`infra/scripts/image-vuln-scan.mjs`, Trivy pinned by version and digest) | `ci.yml` on the images it builds; `publish.yml` before it pushes | a HIGH or CRITICAL finding with a fixed version |
| Image provenance and parts list (`infra/scripts/image-provenance.sh`) | `deploy-staging.yml` and `deploy-production.yml`, before Dokploy is touched | nothing yet: report-only (section 7) |
| Dependency audit | `ci.yml`: `pnpm audit --prod --audit-level high`, then `pnpm audit --audit-level high` | a high or critical advisory in any dependency, development dependencies included |

Agents never send POII's addresses to an outside scanning service. Section 1 is the owner's, by hand.

## 1. Grade staging's headers with a public scanner (owner, optional)

CI grades the built app, not staging. The proxy in front of staging (Dokploy's Traefik, later Cloudflare) could add, change or drop a header, which only a scan of staging itself shows.

1. Open a public header scanner, for example securityheaders.com. Tick "Hide results" if it offers it, so the host is not listed publicly, and "Follow redirects".
2. Enter the staging address: `https://<staging host>/`. Signed out it redirects to the sign-in page, which carries the same headers as every page.
3. Expect **A or A+**, with these six present: Content-Security-Policy (a nonce and `'strict-dynamic'` for scripts, no `unsafe-inline`), Strict-Transport-Security (one year, `includeSubDomains`, no `preload`), X-Content-Type-Options, X-Frame-Options, Referrer-Policy (`strict-origin-when-cross-origin`) and Permissions-Policy.
4. Anything lower: tell the agent the grade and the scanner's list of missing or flagged headers. Mozilla's HTTP Observatory scores more than headers (cookies, redirects, subresource integrity), so its grade can differ for reasons that are not headers.

## 2. Before a release: read the image report (release checklist)

The image scan fails only on findings that have a fixed version. A HIGH or CRITICAL finding without one is listed, not failed, and the target says none at release.

1. Find the `Publish immutable images` run of the commit to be released (Actions; the release record under `infra/releases/` names the commit).
2. Its summary has "Known vulnerabilities in the images": one row per image. **"No fixed version yet" must be 0 for both.** "Accepted" counts exceptions in force (section 4); each is listed below the table with its reason and expiry.
3. The database grows every day. If the release goes out days after the publish run, ask the agent to scan the pair again by digest: `docker pull` each digest of the release record, then `node infra/scripts/image-vuln-scan.mjs <api digest> <web digest>`.
4. A finding without a fixed version at release: wait for the fix, accept it with an exception (section 4), or release with the decision recorded in `CURRENT-WORK.md`. That decision is the owner's.

## 3. When the image scan fails

The log has one `FAIL` line per finding: severity, id, package, installed version, where it sits and the fixed version.

- **A system package** (Alpine): move both Dockerfiles to a newer Node image, version and digest together (`docker buildx imagetools inspect mirror.gcr.io/library/node:<version>-alpine` prints the digest; images come from mirror.gcr.io, Google's copy of Docker Hub, since 2026-12-23, when public.ecr.aws refused GitHub's runners with "Data limit exceeded"). Dependabot proposes new versions weekly.
- **A Node package of the application** (under `/app`): raise it in the lockfile, `pnpm update -r <package>` (it also stays within the declared ranges), or a direct dependency in its `package.json`. The dependency audit usually fails on the same package.
- **A Node package of the base image** (under `/usr/local`): the runtime images carry no npm, npx, corepack or Yarn, so this should not occur; if it does, find what put the package there.

What the scan does not see: packages compiled into another package's files (Next.js bundles many in `next/dist/compiled`; Next's own version is what counts there), Node.js itself (the base image installs it from a release archive, not as a package; its version follows the base image), and anything no package database names.

## 4. Accepting a finding

Only when it cannot be fixed now. `infra/scripts/image-vuln-exceptions.json` is in a gated path, so every change waits for the owner's approval. Each entry:

```json
{ "id": "CVE-2026-00000", "package": "busybox", "reason": "No fixed version for Alpine 3.25 yet; the affected applet is never run in POII.", "expires": "2027-01-31" }
```

- `id`: a CVE or GHSA id. `package` is optional and narrows the entry to that package.
- `reason`: why it is accepted and why it cannot be fixed now.
- `expires`: at most 90 days ahead. The entry covers its finding through that day; afterwards the finding fails again and the log prints `EXPIRED` until the entry is removed. An entry that matches nothing any more prints `UNUSED`.

A file that breaks these rules stops the scan, and `infra/scripts/image-vuln-scan.test.mjs` fails on it in CI.

## 5. The dependency audit

`verify` runs both audits and fails if either finds a high or critical advisory. Production dependencies ship in the images. Development dependencies (TypeScript, Next's build tools, Playwright, test tools) never ship, but they run in CI and in the image builds of `publish.yml`, whose output is pushed with the token that writes images; that is why they fail the build too (an owner choice; the alternative is to report them only).

- Fix: `pnpm update -r <package>` when a fixed version is within the declared ranges (the lockfile changes only). Otherwise raise the dependency that brings it in, or add an override in `pnpm-workspace.yaml` with a comment naming the advisory and when to remove it, as for esbuild.
- An advisory published today fails every run from today, pull requests that do not touch dependencies included. Fix it in a pull request of its own first, so the others can merge.

## 6. An urgent repair while the image scan fails

Written 2026-12-23, after 21 December. That day a new busybox finding (CVE-2026-124747) failed every image scan on `main`, so nothing was published, and staging, down since 17 December, could not get the repair that let its API start (#383) until #388 fixed busybox. The scan runs in `verify` (`ci.yml`) and in `publish.yml` before it pushes. A scan that fails blocks every merge and every image, the repair's too. These are the ways past it that the release policy already allows, fastest first. None of them turns the scan off.

1. **Roll back instead of building (no scan needed).** If the outage comes from a release, set the previous digests again ([rollback-and-restore.md](rollback-and-restore.md) §1). Those images were scanned when they were published, so nothing has to be built. On 21 December this was not enough: the outage came from a Dokploy setting, not from the code.
2. **Fix the finding first, in a pull request of its own.** The scan fails only on a finding that has a fixed version (§3), so a fix exists. For an Alpine package, add `apk upgrade --no-cache <package>` to the runtime stage of both Dockerfiles, as #388 did, with a comment saying when to drop it. Otherwise move to a newer base image by version and digest (§3), or change the lockfile for a Node package (§5). The Dockerfiles and the lockfile are routine paths, so the pull request merges when it is green, without the owner (#388 was `risk:routine`). Then merge `main` into the repair, and its scan passes.
3. **Accept the finding for a few days (owner's approval).** Use this only when the fix cannot be applied now, for example when Alpine has not built the fixed package for the base image's version. Add an entry to `image-vuln-exceptions.json` (§4) with the finding's id and package, a reason that names the urgent repair and the pull request that will remove it, and an `expires` no more than 7 days ahead, even though 90 are allowed. The file is a gated path, so the pull request waits for the owner's approval phrase and GitHub review, like any gated change. Put the entry in its own pull request, or in the repair's. Remove it in the pull request that applies the fix. The scan prints `UNUSED` for an entry that no longer matches anything.

Do not: mark the scan step `continue-on-error`, skip it on a label, re-run CI hoping the finding goes away, or push images built outside `publish.yml`. Each of those weakens the check for every later change, and the workflows are gated anyway.

What would need a policy change: an exception the agent could add without the owner (today any change to the exceptions file waits for the owner's review), or a repair path that publishes despite a failed scan. **A proposal for the owner, not adopted:** if waiting for the owner's review during an outage proves too slow, the owner could decide on a standing rule, for example: "an exception of at most 3 days, for a finding in a package POII never runs, may merge with the owner's chat phrase alone and be reviewed afterwards." That would be a change to `docs/release-policy.md` and the approval check, both gated.

## 7. Image provenance and parts list

**Status: written 2026-12-25, never run on GitHub.** The first run check is below.

`publish.yml` adds two things to each image it pushes:

- **A parts list (SBOM, SPDX format)**, made by BuildKit's scanner while the image is pushed and stored inside the image index in GHCR. Read it with `docker buildx imagetools inspect <image>@<digest> --format '{{json .SBOM}}'` after `docker login ghcr.io`.
- **Signed build provenance** for the digest, made by the `sign` job with GitHub's `actions/attest` after every image scan passed. It says which repository, workflow and run made the image. The parts list is named in the index by digest, so this signature covers it too. For overlapping merges the commit in the signature is the head of `main` when the publish started, which can be later than the commit that was built (staging-deploy.md, "Overlapping merges"). The built commit is the one in the release record and the `sha-` tag, so the check does not compare commits.

What is public, and what it costs:

- What counts is that the **repository** is public, not that the packages are private. GitHub then signs through Sigstore's public service and writes to a public log that cannot be erased ([GitHub's description](https://docs.github.com/en/enterprise-cloud@latest/actions/concepts/security/artifact-attestations)). Anyone can read the image names, digests, repository, workflow, commit and run link. All of these are already public in this repository.
- The parts list is **not** signed as an attestation of its own, because that would put it in GitHub's public attestation list. It stays with the private image. A copy may also be in the build record that Docker's build action attaches to the run, which signed-in GitHub users can download. It names packages of the public lockfile and base image, nothing private.
- Signing is free for public repositories on every current plan. If the repository became private, it would need GitHub Enterprise Cloud: switch the requirement off first.
- Digests, deploys and Dokploy pulls work as before. The pushed images already were an index with Docker's own unsigned build record; the parts list is one more small entry in it. Docker pulls only the entry for its platform. Signatures are kept with GitHub, not in GHCR. GHCR storage is free today.
- No script here deletes images from GHCR. If one is ever added, it must keep the untagged versions that a kept index names: the image itself is one of them.

**First run check**, after the first merge to `main` that has this change:

1. The `Publish immutable images` run is green, **and** its jobs `sign (api)` and `sign (web)` are green. A failed `sign` job does not fail the run while the check is report-only.
2. The `Deploy staging` run that follows shows, under "Image provenance" in its summary, four lines and no "Not verified": signed provenance and a parts list with a package count above 0, for `api` and for `web`.
3. By hand, signed in to GHCR: `gh attestation verify oci://ghcr.io/wb-devworld/poii-api@<digest> --repo WB-DevWorld/POII --cert-identity https://github.com/WB-DevWorld/POII/.github/workflows/publish.yml@refs/heads/main --deny-self-hosted-runners` ends with 0. The same for `poii-web`.
4. `/health/ready` on staging reports the new commit, so Dokploy pulled the image as before.

**Making it required.** When several deploys in a row showed no "Not verified", the owner sets the repository variable `POII_REQUIRE_IMAGE_PROVENANCE` to `true` (Settings → Secrets and variables → Actions → Variables). From then on a failed `sign` job fails the publish, and a deploy of an image without valid provenance or parts list stops before Dokploy is touched. Any other value, or none, is report-only.

**When it fails while required.** Signature missing: use "Re-run failed jobs" on the publish run; it signs the same digests again. Parts list missing: publish the commit again. Images published before this change have neither, so a deploy or rollback of one through the workflows needs the variable off for that run; a rollback by hand in Dokploy is not checked. If GitHub or Sigstore is down and a repair cannot wait, the owner switches the variable off and on again afterwards.

The scanner's version and digest are in `publish.yml` (`SBOM`); Dependabot does not raise them. It does raise `actions/attest`.
