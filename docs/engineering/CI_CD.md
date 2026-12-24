# CI and delivery

How a change becomes something running. The binding rules are in the [release policy](../release-policy.md). **VERIFIED** against the workflow files on 2026-12-24.

```mermaid
flowchart LR
  pr[Pull request] --> checks[verify · classify<br/>dependency-review · analyze]
  checks -- routine --> merge[Squash to main]
  checks -- gated --> owner{{Owner approves<br/>on GitHub}} --> merge
  merge --> ci[CI again on main] --> pub[Publish two images<br/>to GHCR by digest]
  pub --> stag[Deploy to staging<br/>and check it]
  stag -. switched off .-> prod[Promote the same<br/>images to production]
```

## Workflows

| File | Runs | Does |
| --- | --- | --- |
| `ci.yml` | Pull requests and `main` | `verify`: everything below. `dependency-review` |
| `risk-classify.yml` | Pull requests, reviews | `classify`: routine or gated. On gated, fails until the owner approved this exact commit |
| `codeql.yml` | Pull requests and `main` | `analyze`: security analysis |
| `publish.yml` | After CI on `main` | Builds, scans and pushes the images |
| `deploy-staging.yml` | After publish | Points Dokploy at the digests, waits for health, runs a smoke test, writes a manifest |
| `deploy-production.yml` | After staging | The same for production. **Switched off; never deployed** |
| `main-ci-catchup.yml` | After checks, and every six hours | Starts what GitHub does not start after an automatic merge ([L-06](../lessons/LESSONS_LEARNED.md#l-06)) |

`verify` runs in one job, in this order: secret scan over the whole history, forbidden files, monitoring rules, policy coverage, install, dependency audit, lint, types, migrations, snapshots, restore drill, tests, build, page weight, browser tests, sign-in tests, page speed (report only), Compose check, image builds, image scans, and a start of the API image. It takes 30 to 40 minutes, and an early failure hides the later steps ([KI-16](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-16)).

## Routine or gated

Decided by path, never by opinion. Gated: sign-in and permissions, information policy, schema, export format, AI and spending, licence, the release machinery, and the first production start. A label can make a pull request stricter, never looser. A push after an approval cancels it. The list: [risk-classes.json](../../.github/release-policy/risk-classes.json).

**Text files:** most of `docs/` is routine. The ADRs, the baseline, AGENTS, OWNERSHIP, SOURCE-OF-TRUTH and the release policy need the owner's review.

## Releases

POII has no version numbers, tags or changelog. A release is a commit and two image digests, recorded as a manifest in [infra/releases/](../../infra/releases/README.md). `/health/ready` shows the running commit. **RECOMMENDED:** decide on version numbers when someone outside the project needs to name one.

To go back, point Dokploy at the previous digests ([steps](../runbooks/rollback-and-restore.md#1-roll-back-the-application-one-step)).

## Dependencies

- Exact versions, one lockfile, `--frozen-lockfile` everywhere.
- Dependabot proposes updates weekly. Major versions of Node, TypeScript, NestJS, Next.js and React are held back on purpose, as decisions.
- CI fails on a high or critical advisory, and on such a finding in an image when a fix exists. An exception needs a reason and an end date ([how](../runbooks/security-checks.md#4-accepting-a-finding)).
- Base images are named by digest.
- Whether a change to the lockfile alone should be gated is open ([KI-13](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-13)).

## Good to know

- Every merge to `main` deploys to staging, documents included.
- Workflow logs are public.
- The deploy tool is shared with other products. Agree on times ([L-23](../lessons/LESSONS_LEARNED.md#l-23)).
- When a workflow fails: [staging](../runbooks/staging-deploy.md#when-it-fails), [production](../runbooks/production-deploy.md#when-it-fails), [troubleshooting](TROUBLESHOOTING.md).
