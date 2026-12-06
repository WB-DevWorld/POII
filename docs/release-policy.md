# Release policy — continuous deployment with gated classes

Version 3 · 2026-10-10 · Version 1 was approved by the owner with the build commission of 2026-10-09. Version 2 (2026-10-10, gate-hardening PR) described what was enforced. Version 3 was approved by the owner in chat on 2026-10-10 ("POII GATED APPROVED: one PR that (a) makes the classify check fail on every gated PR until I have approved it on GitHub, and (b) adds AGENTS.md and SOURCE-OF-TRUTH.md to the gated classes and CODEOWNERS"); it turns the owner's GitHub review into the technical gate for every gated PR. Later changes to this file are gated.

## Pull requests and CI

- Trunk-based work with small PRs and squash merges. Every change goes through a PR; nothing is pushed to `main` directly after the seed commit.
- CI on every PR: frozen install, lint, typecheck, unit tests, integration tests against PostgreSQL, migrations from empty and from the previous release, build, Playwright smoke of the core journey, secret scanning (gitleaks plus GitHub push protection), dependency review and Dependabot, CodeQL, and the release-policy coverage check (below).
- A ruleset protects `main` and requires these checks.
- Routine PRs auto-merge when green. Gated PRs wait for the owner's approval: the phrase in chat is the record, the approving review on GitHub is the gate.

## Release path

1. On merge to `main`, CI builds one immutable image per app and pushes it to GHCR, tagged with the commit SHA and identified by digest.
2. That digest is deployed to staging automatically (active since 2026-11-24: `deploy-staging.yml`, ADR-0010).
3. Smoke, acceptance and migration checks run on staging.
4. If the change is routine and staging is green, the same digest is promoted to production automatically (not before the first production activation). `deploy-production.yml` implements this step (ADR-0013, `docs/runbooks/production-deploy.md`). It is switched off (repository variable `POII_PRODUCTION_ENABLED`) until the first production activation and has never run; no production exists yet.

Gated changes go through the `production-gated` GitHub environment with the owner as required reviewer. Anything unclassified counts as gated. The workflow decides this for everything a promotion carries: it is routine only if every commit since the previous production deploy came in through a merged pull request labelled `risk:routine`; otherwise, and for the first deploy, it waits in `production-gated`.

## Gated classes

- Identity, auth, sessions, permissions or tokens.
- Information policy: disclosure, retention, deletion, and what an error report sends out of the server (error tracking).
- Canonical ownership, the data model, schema and migrations, and the export and context-pack format.
- Destructive or backward-incompatible migrations.
- New spending, provider code, or changes to the caps.
- Licence or repository visibility.
- Changes to other peers.
- The release workflows, the risk classifier, the coverage check, the approval check, `CODEOWNERS`, the Compose file, `AGENTS.md`, `SOURCE-OF-TRUTH.md`, the agent scripts under `scripts/` and this policy itself. Their initial setup was approved by the commission; every later change is gated.
- The first production activation.

"First implementation" of a gated area is not an exemption. Only the initial setup of the release workflows, the risk classifier and this policy was pre-approved. Every other gated change waits until the owner types `POII GATED APPROVED: PR #N` in chat **and** approves the PR on GitHub.

## Classification

- Classification is path-based and lives in `.github/release-policy/risk-classes.json`. The `risk-classify` workflow applies the policy from the base branch (never the PR's copy) to every PR and reports the class as the required check `classify` and as a label.
- `.github/release-policy/sensitive-areas.json` describes where sensitive code actually lives as path patterns. `check-coverage.mjs` runs in the required `verify` check and fails when any tracked file in a sensitive area is not matched by a gated rule, so a new identity, token, deletion, AI, export, schema or release file cannot be routine by omission.
- Labels can raise the risk class (`risk:gated`), never lower it. A PR that touches a gated path is gated whatever its labels say. The labels and the draft state are read from the PR as it is at the time of the run, never from the event that started it: a re-run replays its first event, which may predate the label (#279 on 2026-12-06 was classed routine by such a re-run, and merged as soon as the owner approved it). Auto-merge is turned on only for a routine PR that is not a draft, and only by a run on the PR's current head.
- A renamed or copied file touches both its old and its new path, so moving a gated file to a routine path is gated; the classification shows it as `old → new`. A removed file touches the path it was removed from.
- A PR that cannot be classified is gated. GitHub lists at most 3000 files of a PR: when it lists fewer than the PR's `changed_files` (or the count cannot be read), the rest cannot be checked and the PR is gated, and the classification says so.
- **Approval check.** On a gated PR the required `classify` check fails until every login in the policy's `approvers` list (today: `wbdevworld`, the owner) has an approving review on the PR's current head commit (`.github/release-policy/owner-approval.mjs`, imported from the base branch). The check re-runs when a review is submitted, edited or dismissed. GitHub counts every `classify` run on the head commit, so a passing `classify` run also re-runs the others on that head that failed or were cancelled: the run from the last push, a run from an earlier review (a bot's comment, a dismissal), a run cancelled by a newer event. It finds them through the commit's check runs, not the filtered run list, which lags behind. Review runs and re-runs each have a concurrency group of their own, so they never cancel each other or a push run (#156, 2026-12-02). GitHub can start the review run minutes late (#158: four and a half minutes); re-running any one failed `classify` run by hand then re-runs the rest. A push after the approval needs a new approval (the ruleset also dismisses stale reviews). Reviews by bots, by anyone not in the list, comments and labels never satisfy it. A gated PR therefore cannot merge without the owner's click, whether or not it touches a code-owner path.

## What is enforced today (10 October 2026, version 3)

Enforced by GitHub or CI:

- PRs are required for `main`; squash only; linear history; no bypass actors; required checks `verify`, `classify`, `dependency-review`, `analyze`; stale reviews are dismissed on push.
- Agents commit and open PRs as the GitHub App identity `wbdevworld-poii-agent[bot]` (installed on this repository only), never through the owner's account, so an approval by the owner on GitHub approves someone else's PR. `scripts/agent-token.mjs` mints the bot's token; see `docs/runbooks/owner-setup.md` section 2.
- Every gated PR: `classify` (a required check) fails until the owner's approving review exists on the head commit (approval check above).
- The `Protect main` ruleset additionally requires code-owner review. `CODEOWNERS` names the owner (`@wbdevworld`) for the release policy, workflows, classifier, scripts, ADRs, baseline, ownership, `AGENTS.md`, `SOURCE-OF-TRUTH.md`, schema, migrations, Compose and `infra/`.
- The `production-gated` environment has the owner as required reviewer with prevent-self-review on.
- `classify` labels every PR `risk:gated` or `risk:routine`, enables auto-merge only for routine PRs and disables it on gated ones.
- Auto-merge is enabled with the workflow token, and GitHub starts no workflow for a push made with that token. Nor does it raise a follow-up event when a run started with that token finishes. `main-ci-catchup.yml` therefore walks the release path itself for a head commit of `main` that has no CI run: it starts CI, then the image publish, then the staging deploy, each only after the step before succeeded and while `main` still points at that commit, and finally starts the production promotion, which decides its class as always. It runs after a pull request's CI or risk classification finishes, every six hours, or by hand; a later run picks up a chain that broke after CI. The logic is `infra/scripts/main-ci-catchup.sh`, with tests. A manual start of `publish.yml` builds the head of `main` only when CI passed for exactly that commit. Without the catch-up an auto-merged commit has no CI, no images and no deploy.
- The coverage check fails `verify` when a sensitive file is not gated.
- Secret scanning with push protection, gitleaks over the full history, dependency review, CodeQL.

Still held by the rule and the record, not by a setting:

- The chat phrase `POII GATED APPROVED: PR #N` is recorded in `CURRENT-WORK.md` by the agent; GitHub does not know about it. The technical gate is the review.
- Routine PRs auto-merge with zero approving reviews by design (`required_approving_review_count` is 0). What counts as routine is decided by the classifier and the coverage check, both on the base branch.
- Gated PRs by the owner's own account cannot be approved by the owner (GitHub refuses self-approval); the policy expects agents, Dependabot or the bot to author gated PRs, never the owner.
- The approval check reads `risk-classes.json` and `CODEOWNERS` from the base branch (a base policy without an `approvers` list falls back to the user logins in `CODEOWNERS`, which is how the PR introducing the list was itself gated). The check's code is inlined in `risk-classify.yml` and mirrored in `owner-approval.mjs`; a test keeps them identical.
- GitHub runs the workflow file of the PR, not of the base branch, so a PR that edits `.github/workflows/` could change what `classify` does. That is why `.github/workflows/` is a code-owner path: such a PR cannot merge without the owner's review whatever its own workflow reports.

## Rules that keep it safe

- Deploys run one at a time. A running migration is never cancelled. The previous digest is kept for one-step rollback. Rolling back the app and restoring the database are separate procedures with separate runbooks.
- Agents never read, print or hold production credentials. Deploy credentials live in GitHub environments and in Dokploy, scoped to `main`.
- **Approval identity.** Agents act as `wbdevworld-poii-agent[bot]`. Gated items wait for the owner's approval phrase in chat, recorded in `CURRENT-WORK.md`, and for the owner's approving review on GitHub, which the `classify` check and the ruleset enforce. Agents never call approval or bypass endpoints.
- **First production activation** needs the owner's phrase `POII PRODUCTION ACTIVATION APPROVED`, given after staging is shown green, the restore drill has passed and the secrets are set. After that, routine releases go out without the owner.

## What is recorded where

- CI results: on the PR and in `CURRENT-WORK.md` with exact SHAs and run links.
- Published digests: in the publish workflow summary and in `infra/releases/`.
- Observed deployments and health: in `LIVE-ENVIRONMENT-FACTS.md`, separately from CI success.
- Owner approvals of gated items: in `CURRENT-WORK.md`, quoting the approval phrase and date, and in the owner's private POII instance; the GitHub review itself stays on the PR.
